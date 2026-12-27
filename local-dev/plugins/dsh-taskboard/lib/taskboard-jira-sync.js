/**
 * R360: задача DSH, связанная с тикетом Jira, синхронизируется в обе стороны через
 * подключённый Atlassian MCP (служба `atlassianBoard`) под авторизацией пользователя.
 *
 * - Название, описание и статус: главная — Jira. Изменение в Jira с прошлой сверки
 *   переносится в задачу; иначе местная правка отправляется в Jira.
 * - Статус DSH переводится в переход Jira по категории статуса. Если однозначного
 *   перехода нет, на карточке показываются переходы, которые предлагает Jira.
 * - При переходе задачи на проверку или в завершённые результат уходит комментарием.
 *
 * Состояние хранится в `source.jira`; учётные данные сюда не попадают.
 */
import { createHash } from 'node:crypto'

const actor = { kind: 'human', actorId: 'jira-sync' }
export const REVIEW = /review|провер|ревью|\bqa\b|тестир|testing/iu
export const CANCEL = /cancel|отмен|won.?t|reject|отклон|declin|invalid|не будет/iu
export const BLOCKED = /block|заблок|on hold|приостан|ожидан/iu
const DEFAULT_NAMES = {
  new: /^(?:to ?do|open|backlog|selected for development|к выполнению|открыт[аоы]?|новая|новый|сделать)$/iu,
  indeterminate: /^(?:in progress|в работе|выполняется)$/iu,
  done: /^(?:done|closed|resolved|готово|закрыт[аоы]?|выполнено|решено)$/iu,
}
const KEY = /^[A-Z][A-Z0-9_]*-\d+$/u
const RESULT_STATUSES = new Set(['in_review', 'done'])
export const hashOf = value => createHash('sha256').update(String(value ?? '')).digest('hex').slice(0, 24)
const message = error => (error instanceof Error ? error.message : String(error)).slice(0, 500)

export function jiraLink(task) {
  const source = task.source ?? {}
  let key = typeof source.key === 'string' ? source.key.toUpperCase() : ''
  let jiraUrl = false
  try { const match = /\/browse\/([A-Za-z][A-Za-z0-9_]*-\d+)\/?$/u.exec(new URL(source.ticket).pathname); if (match) { key ||= match[1].toUpperCase(); jiraUrl = true } } catch { /* не ссылка */ }
  if (!KEY.test(key) || !(source.tracker?.provider === 'jira' || (source.tracker === undefined && jiraUrl))) return undefined
  return { key, cloudId: typeof source.tracker?.cloudId === 'string' ? source.tracker.cloudId : undefined }
}

/** Цель в Jira для статуса DSH; undefined — статус не отправляется. */
export function desiredOf(status) {
  return {
    backlog: { category: 'new' }, todo: { category: 'new' },
    in_progress: { category: 'indeterminate', avoid: REVIEW },
    in_review: { category: 'indeterminate', prefer: REVIEW },
    blocked: { category: 'indeterminate', prefer: BLOCKED, only: true },
    done: { category: 'done', avoid: CANCEL },
    canceled: { category: 'done', prefer: CANCEL, only: true },
  }[status]
}

/** Статус DSH для статуса Jira; при той же категории местный статус сохраняется. */
export function localStatusFor(remote, current) {
  const name = remote?.name ?? ''
  if (remote?.categoryKey === 'new') return ['backlog', 'todo'].includes(current) ? current : 'todo'
  if (remote?.categoryKey === 'indeterminate') return REVIEW.test(name) ? 'in_review' : BLOCKED.test(name) ? 'blocked' : 'in_progress'
  if (remote?.categoryKey === 'done') return CANCEL.test(name) ? 'canceled' : 'done'
  return current
}

/**
 * Выбор перехода: { done } — Jira уже в нужном состоянии, { transition } — единственный
 * подходящий переход, { choice } — решать человеку.
 */
export function planTransition(desired, current, transitions, names = DEFAULT_NAMES) {
  if (!desired) return { done: true }
  const label = transition => `${transition.toName} ${transition.name}`
  const inCategory = transitions.filter(transition => transition.toCategoryKey === desired.category)
  // Обычные имена по порядку предпочтения (YouTrack): берётся первое, под которое подходит ровно один вариант.
  const pick = list => {
    if (list.length === 1) return { transition: list[0] }
    for (const pattern of [names[desired.category]].flat().filter(Boolean)) {
      const named = list.filter(transition => pattern.test(transition.toName) || pattern.test(transition.name))
      if (named.length === 1) return { transition: named[0] }
    }
    return { choice: list.length ? list : transitions }
  }
  const preferred = desired.prefer ? inCategory.filter(transition => desired.prefer.test(label(transition))) : []
  if (current?.categoryKey === desired.category) {
    if (desired.prefer && !desired.prefer.test(current.name)) return preferred.length ? pick(preferred) : { done: true }
    if (desired.avoid && desired.avoid.test(current.name)) {
      const others = inCategory.filter(transition => !desired.avoid.test(label(transition)))
      return others.length ? pick(others) : { done: true }
    }
    return { done: true }
  }
  if (desired.only) return preferred.length ? pick(preferred) : desired.prefer === BLOCKED ? { done: true } : { choice: transitions }
  let candidates = preferred.length ? preferred : inCategory
  if (desired.avoid) { const others = candidates.filter(transition => !desired.avoid.test(label(transition))); if (others.length) candidates = others }
  return pick(candidates)
}

/** Подпись местных полей, которые уходят в Jira: без изменений сеть не трогаем. */
export const signatureOf = task => hashOf(JSON.stringify([task.status, task.title, task.description ?? '']))

export function createJiraTaskSync({ provider, board, identifierLink, logger, now = Date.now }) {
  const running = new Map()
  const timers = new Map()
  // Подпись, с которой уже был обмен: запись состояния ошибки не должна запускать новый обмен.
  const attempted = new Map()
  const warn = (text, error) => logger?.warn?.('taskboard: синхронизация с Jira — ' + text + ' (%s)', error?.code ?? error?.message ?? error)

  function writeState(taskId, patch) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const task = provider.getTask(taskId)
      const jira = { ...task.source?.jira, ...patch }
      if (JSON.stringify(jira) === JSON.stringify(task.source?.jira ?? {})) return task
      try { return provider.updateTask(task.id, task.version, { source: { jira } }, actor) }
      catch (error) { if (error.code !== 'TASK_STALE_VERSION') throw error }
    }
    return provider.getTask(taskId)
  }
  const fail = (taskId, text) => writeState(taskId, { state: 'error', message: text, transitions: undefined, at: now() })

  async function run(taskId, options = {}) {
    let task = provider.getTask(taskId)
    const link = jiraLink(task)
    if (!link || task.archivedAt !== undefined) return task
    attempted.set(taskId, signatureOf(task))
    const target = board()
    if (!target || typeof target.detail !== 'function' || !target.available?.()) {
      return fail(taskId, 'Atlassian не подключён. Откройте «Настройки → Atlassian» и выполните вход, затем нажмите «Обновить из Jira».')
    }
    try {
      const cloudId = await target.cloudId()
      if (link.cloudId && cloudId && link.cloudId !== cloudId) return fail(taskId, 'Тикет относится к другому сайту Jira. Подключите Atlassian к его сайту.')
      const remote = await target.detail(link.key, options.timeoutMs)
      task = provider.getTask(taskId)
      const jira = task.source?.jira ?? {}
      const remoteStatus = { name: remote.issue.status?.name ?? '', categoryKey: remote.issue.status?.categoryKey ?? 'undefined' }
      const remoteSummary = remote.issue.summary ?? '', remoteDescription = remote.description ?? ''
      const local = {}, fields = {}
      // Поле, которое Jira изменила с прошлой сверки (или ещё не сверялось), берётся из Jira.
      if (jira.summaryHash === undefined || hashOf(remoteSummary) !== jira.summaryHash) { if (remoteSummary && remoteSummary !== task.title) local.title = remoteSummary.slice(0, 300) }
      else if (hashOf(task.title) !== jira.summaryHash) fields.summary = task.title
      if (jira.descriptionHash === undefined || hashOf(remoteDescription) !== jira.descriptionHash) { if (remoteDescription !== (task.description ?? '')) local.description = remoteDescription.slice(0, 24000) }
      else if (hashOf(task.description ?? '') !== jira.descriptionHash) fields.description = task.description ?? ''
      const claim = provider.getTaskDetail(taskId, { activityLimit: 0 }).activeClaim
      let statusKnown = remoteStatus.name, category = remoteStatus.categoryKey, statusNote = ''
      let localStatus = task.status
      const remoteChanged = jira.status === undefined || remoteStatus.name !== jira.status
      if (remoteChanged) {
        const mapped = localStatusFor(remoteStatus, task.status)
        if (mapped !== task.status && claim && task.status === 'in_progress') {
          // Чат ещё работает над задачей: статус DSH не трогаем и сверим позже.
          statusKnown = jira.status
          category = jira.category
          statusNote = `В Jira статус «${remoteStatus.name}»; задача выполняется в чате, статус DSH не изменён.`
        } else localStatus = mapped
      }
      if (Object.keys(local).length) task = provider.updateTask(task.id, task.version, local, actor)
      if (localStatus !== task.status) task = provider.moveStatus(task.id, task.version, localStatus, actor)
      if (Object.keys(fields).length) await target.edit(link.key, fields, options.timeoutMs)
      let state = 'ok', text = statusNote, offered
      const desired = desiredOf(task.status)
      const settled = !desired || (remoteStatus.categoryKey === desired.category
        && (!desired.prefer || desired.prefer.test(remoteStatus.name)) && (!desired.avoid || !desired.avoid.test(remoteStatus.name)))
      if ((!remoteChanged && !settled) || options.transitionId) {
        const transitions = await target.transitions(link.key, options.timeoutMs)
        const chosen = options.transitionId ? transitions.find(item => item.id === options.transitionId) : undefined
        if (options.transitionId && !chosen) return fail(taskId, 'Jira больше не предлагает этот переход. Нажмите «Обновить из Jira».')
        const plan = chosen ? { transition: chosen } : planTransition(desired, remoteStatus, transitions)
        if (plan.transition) {
          await target.transition(link.key, plan.transition.id, options.timeoutMs)
          statusKnown = plan.transition.toName
          category = plan.transition.toCategoryKey
          text = `Отправлено в Jira: «${plan.transition.toName}».`
          if (chosen) {
            const mapped = localStatusFor({ name: chosen.toName, categoryKey: chosen.toCategoryKey }, task.status)
            if (mapped !== task.status) task = provider.moveStatus(task.id, task.version, mapped, actor)
          }
        } else if (plan.choice) {
          state = 'choice'
          offered = plan.choice.slice(0, 20).map(item => ({ id: item.id, name: item.name, toName: item.toName }))
          text = offered.length ? 'Выберите переход в Jira для статуса задачи.' : 'Jira не предлагает переходов из текущего статуса.'
        }
      }
      task = provider.getTask(taskId)
      const result = typeof task.source?.dsh?.result === 'string' ? task.source.dsh.result.trim() : ''
      let resultHash = jira.resultHash
      if (RESULT_STATUSES.has(task.status) && jira.localStatus !== task.status && result && hashOf(result) !== jira.resultHash) {
        await target.comment(link.key, `Результат DSH${identifierLink ? ' ' + identifierLink(task) : ''}:\n\n${result}`, options.timeoutMs)
        resultHash = hashOf(result)
        if (state === 'ok') text = text ? text + ' Результат добавлен комментарием.' : 'Результат добавлен в Jira комментарием.'
      }
      if (fields.summary !== undefined || fields.description !== undefined) text = text || 'Изменения отправлены в Jira.'
      return writeState(taskId, {
        status: statusKnown, category, summaryHash: hashOf(task.title), descriptionHash: hashOf(task.description ?? ''), resultHash,
        localStatus: task.status, sig: signatureOf(task), updated: remote.issue.updated,
        state, message: text || 'Сверено с Jira.', transitions: offered, at: now(),
      })
    } catch (error) {
      warn('ошибка обмена', error)
      return fail(taskId, 'Не удалось обменяться с Jira: ' + message(error))
    }
  }

  /** Один обмен на задачу за раз; повторный запрос во время обмена выполняется после него. */
  function sync(taskId, options = {}) {
    const current = running.get(taskId)
    if (current) return current.promise.then(() => sync(taskId, options))
    const promise = run(taskId, options).finally(() => running.delete(taskId))
    running.set(taskId, { promise })
    return promise
  }
  function schedule(taskId, delay = 1500) {
    clearTimeout(timers.get(taskId))
    const timer = setTimeout(() => { timers.delete(taskId); sync(taskId).catch(error => warn('отложенный обмен', error)) }, delay)
    timer.unref?.()
    timers.set(taskId, timer)
  }
  /** После изменения задачи: в Jira уходит только то, что поменялось в отправляемых полях. */
  function changed(taskId) {
    let task
    try { task = provider.getTask(taskId) } catch { return }
    if (!jiraLink(task) || task.archivedAt !== undefined) return
    const sig = signatureOf(task)
    if (task.source?.jira?.sig !== sig && attempted.get(taskId) !== sig) schedule(taskId)
  }
  /** Открытие карточки: подтянуть свежие данные, не чаще раза в 20 секунд. */
  function opened(taskId) {
    let task
    try { task = provider.getTask(taskId) } catch { return }
    if (jiraLink(task) && task.archivedAt === undefined && !(now() - (task.source?.jira?.at ?? 0) < 20_000)) schedule(taskId, 0)
  }
  /** Периодическая сверка: одним JQL узнаём, что изменилось в Jira, полный обмен — только им. */
  async function poll(tasks) {
    const target = board()
    if (!target?.available?.()) return
    const linked = tasks.filter(task => task.archivedAt === undefined && jiraLink(task))
    for (const task of linked) if (task.source?.jira?.state === 'error' || task.source?.jira?.sig !== signatureOf(task)) schedule(task.id, 0)
    for (let offset = 0; offset < linked.length; offset += 50) {
      const part = linked.slice(offset, offset + 50)
      try {
        const payload = await target.load({ jql: `key in (${part.map(task => jiraLink(task).key).join(', ')})`, limit: part.length })
        const found = new Map(payload.issues.map(issue => [issue.key.toUpperCase(), issue]))
        for (const task of part) {
          const issue = found.get(jiraLink(task).key), jira = task.source?.jira ?? {}
          if (issue && (issue.status?.name !== jira.status || hashOf(issue.summary) !== jira.summaryHash || (issue.updated && issue.updated !== jira.updated))) schedule(task.id, 0)
        }
      } catch (error) { warn('периодическая сверка', error) }
    }
  }
  function dispose() { for (const timer of timers.values()) clearTimeout(timer); timers.clear() }
  return { sync, changed, opened, poll, dispose }
}
