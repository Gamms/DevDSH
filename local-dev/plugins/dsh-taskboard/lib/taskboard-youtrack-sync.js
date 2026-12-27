/**
 * Уточнение владельца к п.362 (20.11.2026): задача DSH, связанная с тикетом YouTrack,
 * синхронизируется в обе стороны по образцу Jira (п.360).
 *
 * - Название, описание и состояние: главный — YouTrack. Изменение в YouTrack с прошлой
 *   сверки переносится в задачу; иначе местная правка отправляется в YouTrack.
 * - Статус DSH переводится в значение поля состояния (State/Статус) по смыслу значения
 *   и признаку «решена». Если однозначного значения нет, карточка показывает варианты.
 * - При переходе задачи на проверку или в завершённые результат уходит комментарием.
 *
 * Обмен ведёт Host через REST YouTrack по постоянному токену YOUTRACK_TOKEN проекта задачи
 * и только с сайтом, сохранённым в «Системе учёта задач» этого проекта. Состояние связи
 * хранится в `source.youtrack`; токен туда не попадает.
 */
import { join } from 'node:path'
import { BLOCKED, REVIEW, desiredOf, hashOf, localStatusFor, planTransition, signatureOf } from './taskboard-jira-sync.js'
import { youtrackBaseOf, youtrackRestClient, youtrackTokenSite } from '../../dsh-openspec-workflow/lib/openspec-youtrack.js'
import { readTicketSourceConfig } from '../../dsh-openspec-workflow/lib/openspec-tickets.js'

const actor = { kind: 'human', actorId: 'youtrack-sync' }
const ISSUE = /\/issue\/([A-Za-z][A-Za-z0-9_]*-\d+)(?:\/[^/]*)?\/?$/u
const KEY = /^[A-Z][A-Z0-9_]*-\d+$/u
const STATE = /^(?:state|status|состояние|статус)$/iu
const PROGRESS = /progress|в работе|выполня|develop|разработ|doing/iu
// Обычные имена состояний по порядку предпочтения: значения YouTrack не делятся на категории.
const NAMES = {
  new: [/^(?:open|открыт[аоы]?)$/iu, /^(?:to ?do|к выполнению|сделать|backlog)$/iu, /^(?:submitted|new|нов(?:ая|ый))$/iu],
  indeterminate: [/^(?:in progress|в работе|выполняется)$/iu],
  done: [/^(?:done|готово|выполнен[аоы]?)$/iu, /^(?:fixed|исправлен[аоы]?)$/iu, /^(?:closed|resolved|закрыт[аоы]?|реш[её]н[аоы]?)$/iu, /^(?:verified|проверен[аоы]?)$/iu],
}
const RESULT_STATUSES = new Set(['in_review', 'done'])
const FIELDS = 'idReadable,summary,description,updated,customFields(name,$type,value(name,isResolved),projectCustomField(field(name),bundle(values(name,isResolved,archived))))'
const POLL_FIELDS = 'idReadable,summary,updated,customFields(name,$type,value(name))'
const MESSAGES = {
  YOUTRACK_SYNC_PROJECT_REQUIRED: 'Привяжите задачу к проекту DSH: токен YouTrack берётся из настроек проекта.',
  OPENSPEC_YOUTRACK_TOKEN_SITE_REQUIRED: 'Укажите ссылку YouTrack в «Системе учёта задач» проекта задачи: токен отправляется только на этот сайт. Затем нажмите «Обновить из YouTrack».',
  OPENSPEC_YOUTRACK_SITE_MISMATCH: 'Тикет относится к другому сайту YouTrack, чем указан в «Системе учёта задач» проекта. Токен на этот сайт не отправляется.',
  OPENSPEC_YOUTRACK_CONNECTION_REQUIRED: 'Для связи с YouTrack задайте постоянный токен YOUTRACK_TOKEN в «Системе учёта задач» проекта задачи, затем нажмите «Обновить из YouTrack».',
  OPENSPEC_YOUTRACK_CONNECTION_INVALID: 'Проверьте постоянный токен YouTrack в настройках проекта: нужна одна строка без пробелов (perm:…).',
  OPENSPEC_YOUTRACK_HTTPS_REQUIRED: 'Токен YouTrack отправляется только по HTTPS. Укажите HTTPS-адрес сайта YouTrack в «Системе учёта задач».',
  OPENSPEC_YOUTRACK_ACCESS_DENIED: 'YouTrack отказал в доступе. Проверьте токен и права аккаунта на чтение и изменение задач проекта.',
  OPENSPEC_YOUTRACK_NOT_FOUND: 'YouTrack не нашёл тикет. Проверьте, что он не удалён и доступен аккаунту токена.',
  OPENSPEC_YOUTRACK_RATE_LIMIT: 'YouTrack ограничил запросы. Обмен повторится автоматически.',
  OPENSPEC_YOUTRACK_REJECTED: 'YouTrack не принял изменение: его отклонило правило процесса или не хватает прав.',
  OPENSPEC_TICKET_RESPONSE_INVALID: 'YouTrack вернул неожиданный ответ. Проверьте адрес сайта в «Системе учёта задач».',
}
const clean = (value, length) => String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, ' ').slice(0, length)
const code = value => Object.assign(new Error(value), { code: value })
function textOf(error) {
  const known = MESSAGES[error?.message]
  if (!known) return 'Не удалось обменяться с YouTrack. Проверьте соединение и доступность сайта; обмен повторится автоматически.'
  return error.message === 'OPENSPEC_YOUTRACK_REJECTED' && error.detail ? known + ' Ответ YouTrack: ' + error.detail : known
}
// Значение с пробелами в команде YouTrack берётся в фигурные скобки.
const quote = value => /[\s{}]/u.test(value) ? '{' + value.replace(/[{}]/gu, '') + '}' : value

/** Сайт и ключ тикета YouTrack; только для задач, импортированных из YouTrack. */
export function youtrackLink(task) {
  const source = task.source ?? {}
  if (source.tracker?.provider !== 'youtrack' || typeof source.ticket !== 'string') return undefined
  try {
    const key = ISSUE.exec(new URL(source.ticket).pathname)?.[1]?.toUpperCase()
    return key ? { key, base: youtrackBaseOf(source.ticket) } : undefined
  } catch { return undefined }
}

/** Категория в терминах Jira: решённое — done, работа и проверка — indeterminate, остальное — new. */
export function categoryOf(value) {
  if (value?.isResolved === true) return 'done'
  return REVIEW.test(value?.name ?? '') || BLOCKED.test(value?.name ?? '') || PROGRESS.test(value?.name ?? '') ? 'indeterminate' : 'new'
}

/** Поле состояния тикета: текущее значение и допустимые значения из набора проекта. */
export function stateField(issue) {
  const fields = Array.isArray(issue?.customFields) ? issue.customFields : []
  const nameOf = field => String(field?.name ?? field?.projectCustomField?.field?.name ?? '')
  const single = field => !Array.isArray(field?.value)
  const field = fields.find(item => /State/u.test(String(item?.$type ?? '')) && STATE.test(nameOf(item)))
    ?? fields.find(item => /State/u.test(String(item?.$type ?? '')))
    ?? fields.find(item => STATE.test(nameOf(item)) && single(item))
  if (!field) return undefined
  const value = item => item && typeof item === 'object' && typeof item.name === 'string' && item.name ? { name: clean(item.name, 80), isResolved: item.isResolved === true } : undefined
  const values = (Array.isArray(field.projectCustomField?.bundle?.values) ? field.projectCustomField.bundle.values : []).filter(item => item?.archived !== true).map(value).filter(Boolean)
  return { name: clean(nameOf(field), 80), current: value(field.value), values }
}

export function createYouTrackTaskSync({ provider, pathOf, tokenFor, fetcher = globalThis.fetch, identifierLink, logger, now = Date.now }) {
  const running = new Map()
  const timers = new Map()
  // Подпись, с которой уже был обмен: запись состояния ошибки не должна запускать новый обмен.
  const attempted = new Map()
  let polling = false
  const warn = (text, error) => logger?.warn?.('taskboard: синхронизация с YouTrack — ' + text + ' (%s)', error?.code ?? error?.message ?? error)

  function writeState(taskId, patch) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const task = provider.getTask(taskId)
      const youtrack = { ...task.source?.youtrack, ...patch }
      if (JSON.stringify(youtrack) === JSON.stringify(task.source?.youtrack ?? {})) return task
      try { return provider.updateTask(task.id, task.version, { source: { youtrack } }, actor) }
      catch (error) { if (error.code !== 'TASK_STALE_VERSION') throw error }
    }
    return provider.getTask(taskId)
  }
  function fail(taskId, text) {
    // Та же ошибка не переписывается: иначе задача без токена меняла бы версию при каждой сверке.
    const current = provider.getTask(taskId).source?.youtrack
    if (current?.state === 'error' && current.message === text) return provider.getTask(taskId)
    return writeState(taskId, { state: 'error', message: text, transitions: undefined, at: now() })
  }
  function connect(task, link) {
    const path = pathOf(task)
    if (!path) throw code('YOUTRACK_SYNC_PROJECT_REQUIRED')
    let saved = null
    try { saved = readTicketSourceConfig(join(path, 'openspec')) } catch { /* повреждённая настройка: сайт не указан */ }
    const site = youtrackTokenSite(saved)
    if (!site) throw code('OPENSPEC_YOUTRACK_TOKEN_SITE_REQUIRED')
    if (site !== link.base) throw code('OPENSPEC_YOUTRACK_SITE_MISMATCH')
    return youtrackRestClient(site, tokenFor(path, site), fetcher)
  }
  const issuePath = link => 'issues/' + encodeURIComponent(link.key)

  async function run(taskId, options = {}) {
    let task = provider.getTask(taskId)
    const link = youtrackLink(task)
    if (!link || task.archivedAt !== undefined) return task
    attempted.set(taskId, signatureOf(task))
    try {
      const call = connect(task, link)
      const issue = await call(issuePath(link), { fields: FIELDS })
      if (!KEY.test(String(issue?.idReadable ?? '').toUpperCase())) throw code('OPENSPEC_TICKET_RESPONSE_INVALID')
      task = provider.getTask(taskId)
      const youtrack = task.source?.youtrack ?? {}
      const field = stateField(issue)
      const remoteStatus = { name: field?.current?.name ?? '', categoryKey: field?.current ? categoryOf(field.current) : 'undefined' }
      const remoteSummary = clean(issue.summary, 300), remoteDescription = String(issue.description ?? '')
      const local = {}, fields = {}
      // Поле, которое YouTrack изменил с прошлой сверки (или ещё не сверялось), берётся из YouTrack.
      if (youtrack.summaryHash === undefined || hashOf(remoteSummary) !== youtrack.summaryHash) { if (remoteSummary && remoteSummary !== task.title) local.title = remoteSummary }
      else if (hashOf(task.title) !== youtrack.summaryHash) fields.summary = task.title
      if (youtrack.descriptionHash === undefined || hashOf(remoteDescription) !== youtrack.descriptionHash) { if (remoteDescription !== (task.description ?? '')) local.description = remoteDescription.slice(0, 24000) }
      else if (hashOf(task.description ?? '') !== youtrack.descriptionHash) fields.description = task.description ?? ''
      const claim = provider.getTaskDetail(taskId, { activityLimit: 0 }).activeClaim
      let statusKnown = remoteStatus.name, category = remoteStatus.categoryKey, statusNote = ''
      let localStatus = task.status
      const remoteChanged = field !== undefined && (youtrack.status === undefined || remoteStatus.name !== youtrack.status)
      if (remoteChanged) {
        const mapped = localStatusFor(remoteStatus, task.status)
        if (mapped !== task.status && claim && task.status === 'in_progress') {
          // Чат ещё работает над задачей: статус DSH не трогаем и сверим позже.
          statusKnown = youtrack.status
          category = youtrack.category
          statusNote = `В YouTrack состояние «${remoteStatus.name}»; задача выполняется в чате, статус DSH не изменён.`
        } else localStatus = mapped
      }
      if (Object.keys(local).length) task = provider.updateTask(task.id, task.version, local, actor)
      if (localStatus !== task.status) task = provider.moveStatus(task.id, task.version, localStatus, actor)
      if (Object.keys(fields).length) await call(issuePath(link), { fields: 'idReadable' }, { method: 'POST', body: fields })
      let state = 'ok', text = statusNote, offered
      const desired = desiredOf(task.status)
      if (field) {
        const settled = !desired || (remoteStatus.categoryKey === desired.category
          && (!desired.prefer || desired.prefer.test(remoteStatus.name)) && (!desired.avoid || !desired.avoid.test(remoteStatus.name)))
        if ((!remoteChanged && !settled) || options.transitionId) {
          const values = field.values.filter(value => value.name !== remoteStatus.name)
            .map(value => ({ id: value.name, name: value.name, toName: value.name, toCategoryKey: categoryOf(value) }))
          const chosen = options.transitionId ? values.find(item => item.id === options.transitionId) : undefined
          if (options.transitionId && !chosen) return fail(taskId, 'YouTrack больше не предлагает это состояние. Нажмите «Обновить из YouTrack».')
          const plan = chosen ? { transition: chosen } : planTransition(desired, remoteStatus, values, NAMES)
          if (plan.transition) {
            await call('commands', {}, { method: 'POST', body: { query: quote(field.name) + ' ' + quote(plan.transition.toName), issues: [{ idReadable: link.key }] } })
            statusKnown = plan.transition.toName
            category = plan.transition.toCategoryKey
            text = `Отправлено в YouTrack: «${plan.transition.toName}».`
            if (chosen) {
              const mapped = localStatusFor({ name: chosen.toName, categoryKey: chosen.toCategoryKey }, task.status)
              if (mapped !== task.status) task = provider.moveStatus(task.id, task.version, mapped, actor)
            }
          } else if (plan.choice) {
            state = 'choice'
            offered = plan.choice.slice(0, 20).map(item => ({ id: item.id, name: item.name }))
            text = offered.length ? 'Выберите состояние YouTrack для статуса задачи.' : 'YouTrack не предлагает других состояний.'
          }
        }
      } else if (desired) text ||= 'В тикете YouTrack нет поля состояния (State); статус задачи туда не отправляется.'
      task = provider.getTask(taskId)
      const result = typeof task.source?.dsh?.result === 'string' ? task.source.dsh.result.trim() : ''
      let resultHash = youtrack.resultHash
      if (RESULT_STATUSES.has(task.status) && youtrack.localStatus !== task.status && result && hashOf(result) !== youtrack.resultHash) {
        await call(issuePath(link) + '/comments', { fields: 'id' }, { method: 'POST', body: { text: `Результат DSH${identifierLink ? ' ' + identifierLink(task) : ''}:\n\n${result}` } })
        resultHash = hashOf(result)
        if (state === 'ok') text = text ? text + ' Результат добавлен комментарием.' : 'Результат добавлен в YouTrack комментарием.'
      }
      if (fields.summary !== undefined || fields.description !== undefined) text = text || 'Изменения отправлены в YouTrack.'
      return writeState(taskId, {
        status: statusKnown, category, summaryHash: hashOf(task.title), descriptionHash: hashOf(task.description ?? ''), resultHash,
        localStatus: task.status, sig: signatureOf(task), updated: typeof issue.updated === 'number' ? issue.updated : undefined,
        state, message: text || 'Сверено с YouTrack.', transitions: offered, at: now(),
      })
    } catch (error) {
      warn('ошибка обмена', error)
      return fail(taskId, textOf(error))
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
  /** После изменения задачи: в YouTrack уходит только то, что поменялось в отправляемых полях. */
  function changed(taskId) {
    let task
    try { task = provider.getTask(taskId) } catch { return }
    if (!youtrackLink(task) || task.archivedAt !== undefined) return
    const sig = signatureOf(task)
    if (task.source?.youtrack?.sig !== sig && attempted.get(taskId) !== sig) schedule(taskId)
  }
  /** Открытие карточки: подтянуть свежие данные, не чаще раза в 20 секунд. */
  function opened(taskId) {
    let task
    try { task = provider.getTask(taskId) } catch { return }
    if (youtrackLink(task) && task.archivedAt === undefined && !(now() - (task.source?.youtrack?.at ?? 0) < 20_000)) schedule(taskId, 0)
  }
  /** Периодическая сверка: короткое чтение тикета, полный обмен — только при изменениях. */
  async function poll(tasks) {
    if (polling) return
    polling = true
    try {
      for (const task of tasks.filter(item => item.archivedAt === undefined && youtrackLink(item))) {
        const youtrack = task.source?.youtrack ?? {}
        if (youtrack.state === 'error' || youtrack.sig !== signatureOf(task)) { schedule(task.id, 0); continue }
        try {
          const link = youtrackLink(task)
          const issue = await connect(task, link)(issuePath(link), { fields: POLL_FIELDS })
          if ((stateField(issue)?.current?.name ?? '') !== (youtrack.status ?? '') || hashOf(clean(issue?.summary, 300)) !== youtrack.summaryHash
            || (typeof issue?.updated === 'number' && issue.updated !== youtrack.updated)) schedule(task.id, 0)
        } catch (error) { warn('периодическая сверка', error); schedule(task.id, 0) }
      }
    } finally { polling = false }
  }
  function dispose() { for (const timer of timers.values()) clearTimeout(timer); timers.clear() }
  return { sync, changed, opened, poll, dispose }
}
