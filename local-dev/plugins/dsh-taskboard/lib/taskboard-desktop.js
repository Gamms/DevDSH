/** Общие задачи Desktop: штатные проекты, чаты и команды OpenSpec. */
import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { dirname, join, resolve } from 'node:path'
import { deriveTurnTokenUsage } from '@deepseek-ai/dsh-token-meter/client'
import { readDiscussion } from './taskboard-discussion.js'
import { organization, redmineIssue, yandexKey, yandexSite } from '../../dsh-openspec-workflow/lib/tracker-address.js'
import { runOpenSpecWorkflow } from '../../dsh-openspec-workflow/lib/openspec-workspace.js'
import { TaskboardError } from './domain/error.js'
import { createProjectBudgets, patchBudget } from './taskboard-budgets.js'
import {
  createRateTable, EXACT_FILES, mergeRun, openRunFile, projectBudgetView, projectMonthSpend,
  runCost, runFiles, runTrigger, taskBudgetState, usageModels,
} from './taskboard-runs.js'
import { createProjectTaskFiles, readProjectKeySync } from './taskboard-project-files.js'
import { createJiraTaskSync, jiraLink } from './taskboard-jira-sync.js'
import { createYouTrackTaskSync, youtrackLink } from './taskboard-youtrack-sync.js'

export const name = 'taskboard-desktop'
export const inject = ['taskboard', 'sessionController', 'workspaceRegistry', 'agents', 'commands']
const human = { kind: 'human', actorId: 'desktop' }
const signal = () => new AbortController().signal
const pathKey = value => process.platform === 'win32' ? resolve(value).toLowerCase() : resolve(value)
const fail = (code, message) => { throw new TaskboardError(message, code) }
const meta = task => task.source?.dsh ?? {}
const unknownTokens = () => ({ input: null, output: null, total: null, complete: false })
const text = (value, limit = 4000) => String(value ?? '').trim().slice(0, limit)
const jiraKeyOf = url => /\/browse\/([A-Za-z][A-Za-z0-9_]*-\d+)\/?$/u.exec(url.pathname)?.[1]?.toUpperCase()
// R362: YouTrack issue link, with an optional summary slug after the key.
const youtrackIssueOf = url => /^(.*?)\/issue\/([A-Za-z][A-Za-z0-9_]*-\d+)(?:\/[^/]*)?\/?$/u.exec(url.pathname)
const ticketKey = value => {
  let url
  try { url = new URL(value) } catch { return String(value) }
  const bitrixId = /\/tasks\/task\/view\/(\d+)\/?$/u.exec(url.pathname)?.[1]
  if (bitrixId) return `${url.origin}/tasks/task/view/${bitrixId}`
  // R357: one Jira issue is site + key; query, hash and key case do not create a copy.
  const jiraKey = jiraKeyOf(url)
  if (jiraKey) return `${url.origin}/browse/${jiraKey}`
  const youtrack = youtrackIssueOf(url)
  if (youtrack) return `${url.origin}${youtrack[1]}/issue/${youtrack[2].toUpperCase()}`
  url.hash = ''
  return url.href
}
const MCP_SERVER = /^[A-Za-z0-9_.-]{1,100}$/u
/** Tracker identity needed later to read the full ticket; never credentials. */
function trackerOf(issue, url) {
  const source = issue.source && typeof issue.source === 'object' ? issue.source : {}
  if (source.provider === 'yandex') return { provider: 'yandex', ...organization(source) }
  const provider = ['jira', 'bitrix24', 'youtrack', 'redmine', 'url'].includes(source.provider) ? source.provider
    : jiraKeyOf(url) ? 'jira' : /\/tasks\/task\/view\/\d+\/?$/u.test(url.pathname) ? 'bitrix24' : youtrackIssueOf(url) ? 'youtrack' : 'url'
  const tracker = { provider }
  if (provider !== 'url' && typeof source.server === 'string' && MCP_SERVER.test(source.server)) tracker.server = source.server
  if (provider === 'jira' && typeof source.cloudId === 'string' && source.cloudId && source.cloudId.length <= 128 && !/[\s\u0000-\u001f]/u.test(source.cloudId)) tracker.cloudId = source.cloudId
  return tracker
}
function ticketReadHint(task) {
  const tracker = task.source?.tracker ?? {}
  let url
  try { url = new URL(task.source.ticket) } catch { url = null }
  const jiraKey = url && jiraKeyOf(url)
  const provider = tracker.provider ?? (jiraKey ? 'jira' : url && /\/tasks\/task\/view\/\d+\/?$/u.test(url.pathname) ? 'bitrix24' : url && youtrackIssueOf(url) ? 'youtrack' : 'url')
  if (['redmine', 'yandex'].includes(provider)) {
    return 'Прочитай задачу через openspec_ticket с action="read-ticket", ticket=' + JSON.stringify(task.source.ticket)
      + ' и source=' + JSON.stringify(tracker) + '. Не запрашивай секреты подключения. Если нет доступа, попроси полное описание у пользователя.'
  }
  const read = provider === 'jira'
    ? 'Для Jira прочитай тикет ' + (jiraKey || task.source.key || task.source.ticket) + ' подключённым Atlassian MCP: ' + (tracker.server ? 'mcp__' + tracker.server + '__getJiraIssue (либо mcp__' + tracker.server + '__jira_get_issue)' : 'getJiraIssue либо jira_get_issue, найденным через mcp_search')
      + ' по фактической схеме инструмента' + (tracker.cloudId ? ', cloudId ' + JSON.stringify(tracker.cloudId) : '') + '. Не начинай с web_fetch страницы входа Jira.'
    : provider === 'bitrix24' ? 'Для Bitrix24 используй штатный openspec_ticket с action=read-ticket.'
    : provider === 'youtrack' ? 'Для YouTrack используй штатный openspec_ticket с action="read-ticket", ticket=' + JSON.stringify(task.source.ticket) + ', source=' + JSON.stringify({ provider: 'youtrack', ...(tracker.server ? { server: tracker.server } : {}) })
      + '. Он читает через подключённый YouTrack MCP или токен проекта на стороне DSH; токен не запрашивай.'
      : 'Ссылку прочитай доступным web_fetch; если схема скрыта, найди его через capability_search.'
  return 'Перед реализацией прочитай полное описание исходного тикета по ссылке и связанную спецификацию OpenSpec. ' + read
    + ' Если инструмент отключён или доступа нет, запроси полное содержание у пользователя. Не считай заголовок и краткое описание полной постановкой и не начинай реализацию по ним.'
}

/** Exact native turn accounting includes retries; absent provider usage stays unknown. */
export function summarizeTaskRuns(runs) {
  const observed = runs.filter(run => run.tokens?.complete === true)
  if (!observed.length) return unknownTokens()
  const sum = key => observed.reduce((total, run) => total + run.tokens[key], 0)
  const result = { input: sum('input'), output: sum('output'), total: sum('total'), complete: observed.length === runs.length }
  return Object.values(result).filter(value => typeof value === 'number').every(Number.isSafeInteger) ? result : unknownTokens()
}

/** Native counts cover all attempts. Unpriced models keep a null estimate. */
export function turnRecord(session, events, summaryOf, rateTable) {
  const start = events[0], end = events.at(-1)
  if (start?.type !== 'turn/start' || end?.type !== 'turn/end') return null
  const usage = deriveTurnTokenUsage(events)
  const message = events.findLast(event => event.type === 'assistant/message')?.data?.message
  const changed = runFiles(session, events, summaryOf)
  const models = usageModels(usage)
  const said = (message?.content?.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? '').trim()
  const record = {
    key: `${session.id}:${start.seq}`, sessionId: session.id, turn: start.data.turn,
    startSeq: start.seq, endSeq: end.seq, status: 'finished',
    ...(Number.isFinite(start.time) ? { startedAt: start.time } : {}), ...(Number.isFinite(end.time) ? { at: end.time } : {}),
    trigger: runTrigger(events),
    tokens: usage ? { input: usage.totalTokens - usage.outputTokens, output: usage.outputTokens, total: usage.totalTokens, complete: true } : unknownTokens(),
    ...(usage ? { cost: runCost(usage, rateTable, end.time) } : {}),
    ...(models.length ? { models } : {}),
    result: text(said, 2000),
    ...(changed ? { files: changed.files, ...(changed.total > changed.files.length ? { filesTotal: changed.total } : {}) } : {}),
  }
  if (changed?.exact) { record[EXACT_FILES] = true; record.filesSeq = changed.seq }
  return record
}

export function createTaskboardDesktop(ctx, config = {}) {
  const rateTable = createRateTable(config?.rates)
  const projectBudgets = createProjectBudgets(ctx.taskboard.config?.databasePath)
  const provider = ctx.taskboard.provider
  const controller = ctx.sessionController
  const locks = new Set()
  const sessionLocks = new Set()
  const links = new Map()
  const get = name => ctx.get?.(name) ?? ctx[name]

  function allTasks() {
    const rows = []
    for (let offset = 0; ; offset += 100) {
      const page = provider.listTasks({ limit: 100, offset, includeArchived: true })
      rows.push(...page)
      if (page.length < 100) return rows
    }
  }
  function index(task) {
    for (const ids of links.values()) ids.delete(task.id)
    if (task.archivedAt) return
    for (const id of [meta(task).sessionId, meta(task).reviewSessionId].filter(Boolean)) {
      if (!links.has(id)) links.set(id, new Set())
      links.get(id).add(task.id)
    }
  }
  for (const task of allTasks()) index(task)
  function update(task, patch, actor = human) {
    const saved = provider.updateTask(task.id, task.version, { source: { ...task.source, dsh: { ...meta(task), ...patch } } }, actor)
    index(saved)
    return saved
  }
  function check(input) {
    const task = provider.getTaskDetail(input.taskId).task
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion !== task.version) fail('TASK_STALE_VERSION', 'Задача изменилась. Обновите карточку и повторите действие.')
    if (task.archivedAt) fail('TASK_ARCHIVED', 'Сначала восстановите задачу из архива.')
    return task
  }
  function projects() {
    const existing = provider.listProjects()
    return (ctx.workspaceRegistry.list() ?? []).filter(workspace => workspace.path).map(workspace => {
      let project = existing.find(project => project.workspaceId === workspace.id)
      if (!project) {
        // R360: общий ключ из папки проекта даёт всем участникам одинаковые номера задач.
        const shared = readProjectKeySync(workspace.path)
        const key = shared && !existing.some(item => item.key === shared) ? shared
          : 'DSH' + createHash('sha256').update(workspace.id).digest('hex').slice(0, 7).toUpperCase()
        project = provider.createProject({ key, name: workspace.title || workspace.path, workspaceId: workspace.id }, human)
        existing.push(project)
      }
      return { ...project, path: workspace.path, title: workspace.title || workspace.path }
    })
  }
  function workspaceFor(task) {
    const project = provider.listProjects().find(project => project.id === task.projectId)
    const workspace = ctx.workspaceRegistry.list().find(workspace => workspace.id === project?.workspaceId)
    if (!workspace?.path) fail('TASK_WORKSPACE_REQUIRED', 'Привяжите задачу к существующему проекту DSH.')
    return workspace
  }
  async function resolveAgent(sessionId, task) {
    if (ctx.workspaceRegistry.archivedSessionIds?.includes(sessionId)) fail('TASK_SESSION_ARCHIVED', 'Чат в архиве. Сначала восстановите его.')
    const found = await controller.resolveAgent(sessionId)
    if (found.error) throw found.error
    const agent = found.agent
    if (!agent?.session || agent.session.header?.parentSessionId || agent.session.header?.parentSession || agent.session.header?.origin === 'subagent') fail('TASK_SESSION_INVALID', 'Выберите самостоятельный чат проекта.')
    if (pathKey(agent.session.header.cwd) !== pathKey(workspaceFor(task).path)) fail('TASK_PROJECT_MISMATCH', 'Чат должен относиться к проекту задачи.')
    reconcile(agent.session)
    return agent
  }
  async function ensureIdle(agent) {
    const state = await controller.state({ sessionId: agent.session.id }, signal())
    if (state.running || state.pendingInput?.length || state.queue?.length || agent.status !== 'idle') fail('TASK_SESSION_BUSY', 'Чат занят или ожидает ответа. Завершите текущий ход перед новым запуском.')
  }
  function assertUnusedSession(task, sessionId) {
    const conflict = [...(links.get(sessionId) ?? [])].find(id => id !== task.id && !['done', 'canceled'].includes(provider.getTaskDetail(id).task.status))
    if (conflict) fail('TASK_SESSION_IN_USE', 'Этот чат уже выполняет другую незавершённую задачу.')
  }
  function bindMetadata(task, agent, reviewer = false, actor = human) {
    const id = agent.session.id
    assertUnusedSession(task, id)
    const dsh = meta(task), bindings = { ...dsh.bindings }
    if (!bindings[id] || bindings[id].untilSeq !== undefined) bindings[id] = { afterSeq: agent.session.seq, boundAt: Date.now() }
    for (const previousId of [...(links.get(id) ?? [])]) {
      if (previousId === task.id) continue
      const previous = provider.getTaskDetail(previousId).task, previousBinding = meta(previous).bindings?.[id]
      if (previousBinding && previousBinding.untilSeq === undefined) update(previous, { bindings: { ...meta(previous).bindings, [id]: { ...previousBinding, untilSeq: agent.session.seq } } }, actor)
    }
    return update(task, { [reviewer ? 'reviewSessionId' : 'sessionId']: id, bindings }, actor)
  }
  async function chooseAgent(task, reviewer, actor = human, guard) {
    let id = reviewer ? meta(task).reviewSessionId : meta(task).sessionId
    if (reviewer && (!id || id === meta(task).sessionId)) fail('TASK_REVIEWER_REQUIRED', 'Для отдельной проверки выберите другой чат.')
    if (!id) id = (await controller.create({ workspaceId: workspaceFor(task).id })).sessionId
    const agent = await resolveAgent(id, task)
    await ensureIdle(agent)
    const current = provider.getTaskDetail(task.id).task
    guard?.(current, agent)
    task = bindMetadata(current, agent, reviewer, actor)
    return { task, agent }
  }
  async function options(input) {
    const items = projects()
    const project = items.find(item => item.id === input.projectId)
    if (!project) return { projects: items, chats: [], specs: [] }
    const rows = (await controller.list({}, signal())).items ?? []
    const chats = rows.filter(row => !row.parentSessionId && row.origin !== 'subagent').map(row => {
      const item = items.find(item => row.cwd && pathKey(item.path) === pathKey(row.cwd))
      const title = row.projections?.values?.title
      return { sessionId: row.sessionId, title: (typeof title === 'string' ? title : title?.title) || 'Без названия', projectId: item?.id, running: row.running === true }
    }).filter(row => row.projectId && (!project || row.projectId === project.id))
    let specs = []
    const selected = chats.find(chat => chat.sessionId === input.sessionId)?.sessionId || chats.find(chat => !chat.running)?.sessionId
    if (selected && get('openSpecWorkspace')) {
      try {
        const workspace = await get('openSpecWorkspace').forRequest(selected)
        specs = workspace.snapshot().changes.map(change => ({ target: change.id, title: change.title || change.id }))
      } catch { /* Project may intentionally have OpenSpec disabled. */ }
    }
    return { projects: items, chats, specs }
  }
  async function assignProject(input, actor) {
    let task = check(input)
    const projectId = input.projectId === '' ? null : input.projectId
    if (projectId !== null && (typeof projectId !== 'string' || !provider.listProjects().some(project => project.id === projectId))) {
      fail('TASK_PROJECT_REQUIRED', 'Выберите проект из списка либо «Без проекта».')
    }
    if (task.projectId === projectId) return { task, sent: false }
    if (provider.getTaskDetail(task.id).activeClaim || ['dispatching', 'delivered', 'running'].includes(task.source?.coordination?.state)) {
      fail('TASK_ACTIVE_CLAIM', 'Сначала завершите текущее исполнение и передайте задачу на проверку.')
    }
    for (const sessionId of new Set([meta(task).sessionId, meta(task).reviewSessionId].filter(Boolean))) {
      const state = await controller.state({ sessionId }, signal())
      if (state.running || state.pendingInput?.length || state.queue?.length) fail('TASK_SESSION_BUSY', 'Связанный чат занят или ожидает ответа. Завершите его ход перед сменой проекта.')
    }
    task = check(input)
    const bindings = Object.fromEntries(Object.entries(meta(task).bindings ?? {}).map(([id, binding]) => [id, {
      ...binding, untilSeq: binding.untilSeq ?? ctx.agents.get(id)?.session?.seq ?? Math.max(binding.afterSeq ?? 0, ...(meta(task).runs ?? []).filter(run => run.sessionId === id).map(run => run.endSeq + 1)),
    }]))
    // Provider clears current chat/spec pointers atomically with the project;
    // previous runs and their accounting remain attached to this same task.
    task = provider.updateTask(task.id, task.version, { projectId, source: { dsh: { ...meta(task), bindings } } }, actor)
    index(task)
    return { task, sent: false }
  }
  async function configure(input, actor) {
    let task = check(input)
    const patch = {}
    for (const key of ['sessionId', 'reviewSessionId']) if (input[key] !== undefined) {
      if (!input[key]) patch[key] = null
      else {
        if (key === 'sessionId') {
          const claim = provider.getTaskDetail(task.id).activeClaim
          if (claim && claim.sessionId !== input[key]) fail('TASK_FOREIGN_CLAIM', 'Перед сменой чата переведите задачу из реализации в проверку.')
        }
        const agent = await resolveAgent(input[key], task)
        await ensureIdle(agent)
        assertUnusedSession(task, input[key])
        patch[key] = input[key]
        const prior = meta(task)[key] === input[key] && meta(task).bindings?.[input[key]]
        const binding = prior && prior.untilSeq === undefined ? prior : { afterSeq: agent.session.seq, boundAt: Date.now() }
        patch.bindings = { ...(patch.bindings ?? meta(task).bindings), [input[key]]: binding }
      }
    }
    if ((patch.reviewSessionId ?? meta(task).reviewSessionId) && (patch.reviewSessionId ?? meta(task).reviewSessionId) === (patch.sessionId ?? meta(task).sessionId)) fail('TASK_REVIEWER_REQUIRED', 'Отдельный проверяющий должен работать в другом чате.')
    if (input.acceptanceRequired !== undefined) {
      if (typeof input.acceptanceRequired !== 'boolean') fail('TASK_INVALID_INPUT', 'Некорректный выбор приёмки.')
      patch.acceptanceRequired = input.acceptanceRequired
    }
    if (input.specTarget !== undefined) {
      if (input.specTarget && !/^[a-z0-9][a-z0-9-]{0,127}$/u.test(input.specTarget)) fail('TASK_SPEC_INVALID', 'Выберите активное изменение OpenSpec.')
      if (input.specTarget) {
        const id = patch.sessionId ?? meta(task).sessionId
        if (!id) fail('TASK_SESSION_REQUIRED', 'Сначала выберите чат задачи.')
        const workspace = await get('openSpecWorkspace')?.forRequest(id)
        if (!workspace) fail('TASK_OPENSPEC_DISABLED', 'OpenSpec недоступен для выбранного чата.')
        workspace.activeChange(input.specTarget)
      }
      patch.spec = input.specTarget ? { target: input.specTarget } : null
    }
    task = update(check(input), patch, actor)
    return { task, sessionId: meta(task).sessionId, workspaceId: task.projectId ? workspaceFor(task).id : undefined }
  }
  async function start(input, actor, action, reviewer = false, assistant = false) {
    let task = check(input)
    workspaceFor(task)
    if (!['open-spec', 'verify'].includes(action) && ['done', 'canceled', 'blocked'].includes(task.status)) fail('TASK_NOT_READY', 'Сначала верните задачу в работу.')
    const billed = !['open-spec', 'verify'].includes(action)
    if (billed) requireBudget(task)
    const selected = await chooseAgent(task, reviewer, actor, assistant ? (current, agent) => {
      if (current.version !== input.expectedVersion) fail('TASK_STALE_VERSION', 'Задача изменилась. Перечитайте её перед запуском.')
      requireAssistantTask(current, actor, agent.session.id)
    } : undefined)
    task = selected.task
    const agent = selected.agent, sessionId = agent.session.id
    if (sessionLocks.has(sessionId)) fail('TASK_SESSION_BUSY', 'Запуск в этот чат уже отправляется.')
    sessionLocks.add(sessionId)
    try {
      await ensureIdle(agent)
      if (billed) requireBudget(provider.getTaskDetail(task.id, { activityLimit: 0 }).task)
      if (assistant) {
        const current = provider.getTaskDetail(task.id).task
        if (current.version !== task.version) fail('TASK_STALE_VERSION', 'Задача изменилась. Перечитайте её перед запуском.')
        requireAssistantTask(current, actor, sessionId)
      }
      if (action) {
        const workspace = await get('openSpecWorkspace')?.forRequest(sessionId)
        if (!workspace) fail('TASK_OPENSPEC_DISABLED', 'OpenSpec недоступен для выбранного чата.')
        const target = meta(task).spec?.target
        if (action !== 'propose' && !target) fail('TASK_SPEC_REQUIRED', 'Сначала привяжите изменение OpenSpec.')
        if (action === 'open-spec') { workspace.select(target); return { sessionId, workspaceId: workspaceFor(task).id, openSpec: true, target } }
        if (action === 'verify') {
          const validation = workspace.validate(target)
          task = update(task, { validation, result: validation.output || (validation.valid ? 'Структура OpenSpec проверена.' : 'Проверка OpenSpec не пройдена.') }, actor)
          return { sessionId, task, validation }
        }
        if (!['apply', 'propose'].includes(action)) fail('TASK_ACTION_INVALID', 'Неизвестное действие OpenSpec.')
        const response = await runOpenSpecWorkflow(ctx, workspace, { workflow: action, sessionId, change: target,
          description: [task.title, task.description, task.source?.ticket ? 'Тикет: ' + task.source.ticket : ''].filter(Boolean).join('\n').slice(0, 4000) })
        return { sessionId, workspaceId: workspaceFor(task).id, ...response }
      }
      if (!reviewer) {
        if (task.status === 'backlog') task = provider.approve(task.id, task.version, actor)
        if (task.status === 'todo') {
          task = provider.claim(task.id, { expectedVersion: task.version, sessionId, agentId: agent.id }, { kind: 'agent', actorId: agent.id, sessionId, agentId: agent.id }).task
        } else if (task.status === 'in_progress') {
          const claim = provider.getTaskDetail(task.id).activeClaim
          if (claim && claim.sessionId !== sessionId) fail('TASK_FOREIGN_CLAIM', 'Задача уже назначена другому чату.')
          if (!claim) {
            if (assistant) fail('TASK_FOREIGN_CLAIM', 'У работающей задачи нет действующего назначения. Проверьте её вручную.')
            task = provider.bindHumanSession(task.id, task.version, { sessionId, agentId: agent.id }, actor).task
          }
        }
      }
      const requestId = assistant ? 'taskboard-assistant:' + randomUUID() : randomUUID()
      if (reviewer) {
        if (task.status !== 'in_review') task = provider.moveStatus(task.id, task.version, 'in_review', actor)
        task = update(task, { phase: 'review' }, actor)
      }
      task = update(task, { lastDispatch: { requestId, sessionId, at: Date.now() } }, actor)
      const prompt = [reviewer ? 'Проверь результат задачи как отдельный проверяющий. Не принимай её за человека.' : 'Продолжи работу над задачей в этом чате с текущими правами и настройками.',
        `Задача ${task.identifier}: ${task.title}`, task.description, task.source?.ticket ? 'Источник: ' + task.source.ticket : '',
        task.source?.ticket ? ticketReadHint(task) : '',
        meta(task).spec?.target ? 'OpenSpec: ' + meta(task).spec.target : '',
        meta(task).result ? 'Последний результат: ' + meta(task).result : '',
        assistant && input.checkpoint ? 'Сохранённый контекст продолжения:\n' + input.checkpoint : '',
        'Сохраняй одну задачу и этот чат. Завершение хода не означает приёмку. Сообщи результат и выполненные проверки.'].filter(Boolean).join('\n\n')
      await controller.prompt({ requestId, sessionId, mode: 'queue', content: [{ type: 'text', text: prompt }] }, signal())
      return { sessionId, workspaceId: workspaceFor(task).id, task, sent: true }
    } finally { sessionLocks.delete(sessionId) }
  }
  function phase(input, actor) {
    let task = check(input)
    const status = { implementation: 'in_progress', review: 'in_review', delivery: 'in_review', done: 'done' }[input.phase]
    if (!status) fail('TASK_PHASE_INVALID', 'Неизвестный этап задачи.')
    if (input.phase === 'delivery' && meta(task).acceptanceRequired !== true) fail('TASK_DELIVERY_DISABLED', 'Этап сдачи для этой задачи не включён.')
    if (input.phase === 'done' && meta(task).acceptanceRequired === true) {
      if (meta(task).phase !== 'delivery') fail('TASK_DELIVERY_REQUIRED', 'Сначала переведите задачу на сдачу человеку.')
      task = provider.accept(task.id, task.version, actor)
    } else if (task.status !== status) task = provider.moveStatus(task.id, task.version, status, actor)
    const patch = { phase: input.phase }
    if (input.phase === 'done') {
      patch.bindings = Object.fromEntries(Object.entries(meta(task).bindings ?? {}).map(([id, binding]) => [id, { ...binding,
        untilSeq: ctx.agents.get(id)?.session?.seq ?? Math.max(binding.afterSeq, ...(meta(task).runs ?? []).filter(run => run.sessionId === id).map(run => run.endSeq + 1)),
      }]))
    }
    return { task: update(task, patch, actor) }
  }
  const summaryOf = (sessionId, seq) => optional('workspaceChanges')?.summary?.(sessionId, seq)

  // A fork or side conversation also has a parent. Only agent delegations belong to its task.
  function linkedId(session) {
    const seen = new Set()
    let current = session
    while (current && !seen.has(current.id)) {
      if (links.get(current.id)?.size) return current.id
      if (current.header?.origin !== 'subagent') return
      seen.add(current.id)
      const parent = current.header.parentSession ?? current.header.parentSessionId
      if (!parent) return
      if (links.get(parent)?.size) return parent
      current = ctx.agents?.get(parent)?.session
    }
  }

  function sameWorkspace(session, task) {
    if (!session.header?.cwd) return false
    try { return pathKey(workspaceFor(task).path) === pathKey(session.header.cwd) }
    catch (error) {
      if (error.code === 'TASK_WORKSPACE_REQUIRED') return false
      throw error
    }
  }

  function record(session, linked, turn) {
    const run = turnRecord(session, turn, summaryOf, rateTable)
    if (!run) return
    const subagent = session.id !== linked
    for (const id of [...links.get(linked)]) {
      const task = provider.getTaskDetail(id, { activityLimit: 0 }).task, dsh = meta(task)
      const binding = dsh.bindings?.[linked]
      if (![dsh.sessionId, dsh.reviewSessionId].includes(linked) || !binding || task.archivedAt || ['done', 'canceled'].includes(task.status)) continue
      if (subagent) {
        if (binding.untilSeq !== undefined || run.startedAt < binding.boundAt) continue
      } else if (run.startSeq < binding.afterSeq || run.startSeq >= (binding.untilSeq ?? Infinity)) continue
      const runs = [...(dsh.runs ?? [])]
      const previous = runs.findIndex(item => item.key === run.key)
      const entry = { ...run, projectId: task.projectId, ...(subagent ? { subagent: true, parentSessionId: linked } : {}) }
      if (entry.files && !sameWorkspace(session, task)) {
        delete entry.files
        delete entry.filesTotal
        delete entry.filesSeq
        delete entry[EXACT_FILES]
      }
      const merged = mergeRun(runs[previous], entry)
      if (previous >= 0 && isDeepStrictEqual(runs[previous], merged)) continue
      if (previous >= 0) runs[previous] = merged
      else runs.push(merged)
      // Enriching historic turns must not roll the current result back to an older answer.
      const current = previous < 0 && !subagent && run.result && !runs.some(item => !item.subagent && item.at > merged.at)
      update(task, { runs, tokens: summarizeTaskRuns(runs), ...(current ? { result: run.result } : {}) },
        { kind: 'agent', actorId: session.id, agentId: session.id, sessionId: session.id })
    }
  }

  function recordFiles(session, linked, event) {
    const changes = runFiles(session, [event], summaryOf)
    if (!changes?.exact) return
    for (const id of [...links.get(linked)]) {
      const task = provider.getTaskDetail(id, { activityLimit: 0 }).task
      const runs = [...(meta(task).runs ?? [])]
      const index = runs.findLastIndex(run => run.sessionId === session.id && run.turn === event.data.turn && run.endSeq < event.seq)
      if (index < 0 || task.archivedAt || runs[index].filesSeq >= event.seq || !sameWorkspace(session, task)) continue
      const next = { ...runs[index], files: changes.files, filesSeq: event.seq }
      if (changes.total > changes.files.length) next.filesTotal = changes.total
      else delete next.filesTotal
      runs[index] = next
      update(task, { runs }, { kind: 'agent', actorId: session.id, agentId: session.id, sessionId: session.id })
    }
  }

  function observe(session, event) {
    if (event.type !== 'turn/end' && event.type !== 'workspace/changes') return
    const linked = linkedId(session)
    if (!linked) return
    if (event.type === 'workspace/changes') return recordFiles(session, linked, event)
    const own = session.ownEvents()
    const end = own.findLastIndex(item => item.seq === event.seq)
    if (end < 0) return
    let start = end
    while (start >= 0 && own[start].type !== 'turn/start') start--
    if (start >= 0) record(session, linked, own.slice(start, end + 1))
  }

  function reconcile(session) {
    const linked = linkedId(session)
    if (!linked) return
    const own = session.ownEvents()
    let start = -1
    for (const [index, event] of own.entries()) {
      if (event.type === 'turn/start') start = index
      if (event.type === 'turn/end' && start >= 0) {
        record(session, linked, own.slice(start, index + 1))
        start = -1
      }
    }
  }

  function status(task) {
    const budget = taskBudgetState(task)
    if (!task.projectId) return { budget }
    const limits = projectBudgets.get(task.projectId)
    const spent = projectMonthSpend(allTasks(), Date.now(), task.projectId)
    return { budget, projectBudget: projectBudgetView(limits, spent), projectRevision: limits.revision }
  }

  function setBudget(input, actor) {
    let task = check(input)
    if (input.scope === 'project') projectBudgets.set(task.projectId, input)
    else if (input.scope === 'task') task = update(task, { budget: patchBudget(meta(task).budget, input) }, actor)
    else fail('TASK_BUDGET_INVALID', 'Выберите бюджет задачи или проекта.')
    return { task, ...status(task) }
  }

  function requireBudget(task) {
    const limits = task.projectId && projectBudgets.get(task.projectId)
    const budget = taskBudgetState(task)
    const projectBudget = limits?.tokens || limits?.usd
      ? projectBudgetView(limits, projectMonthSpend(allTasks(), Date.now(), task.projectId)) : undefined
    if (budget.state === 'exceeded' || projectBudget?.state === 'exceeded') {
      fail('TASK_BUDGET_EXCEEDED', 'Бюджет задачи или проекта исчерпан. Измените лимит в карточке перед новым запуском.')
    }
  }

  async function importTickets(input) {
    if (!Array.isArray(input.issues) || !input.issues.length || input.issues.length > 50) fail('TASK_IMPORT_INVALID', 'Выберите от 1 до 50 тикетов.')
    const project = projects().find(item => input.workspaceId ? item.workspaceId === input.workspaceId : input.cwd && pathKey(item.path) === pathKey(input.cwd))
    if (!project) fail('TASK_WORKSPACE_REQUIRED', 'Выберите существующий проект для импорта.')
    const importKey = (ticket, tracker, projectId) => tracker?.provider === 'yandex'
      ? JSON.stringify([projectId, tracker.organizationType, tracker.organizationId, ticket]) : ticketKey(ticket)
    const existing = new Map(allTasks().filter(task => task.source?.ticket).map(task => [importKey(task.source.ticket, task.source.tracker, task.projectId), task]))
    const imported = [], skipped = []
    const issues = input.issues.map(issue => {
      let url
      try { url = new URL(issue.ticket) } catch { fail('TASK_TICKET_INVALID', 'Для импорта нужна полная ссылка на тикет.') }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || /\/rest\/\d+\/[^/]+/u.test(url.pathname) || [...url.searchParams.keys()].some(key => /^(?:access_token|auth|token|api_key|secret)$/iu.test(key))) fail('TASK_TICKET_INVALID', 'Сохраните обычную ссылку на тикет без секретов.')
      url.hash = ''
      const tracker = trackerOf(issue, url)
      if (tracker.provider === 'yandex') return { ...issue, ticket: yandexSite + '/' + yandexKey(url.href), tracker }
      if (tracker.provider === 'redmine') {
        const { base, id } = redmineIssue(url.href)
        return { ...issue, ticket: base + '/issues/' + id, tracker }
      }
      return { ...issue, ticket: url.href, tracker }
    })
    for (const issue of issues) {
      const ticket = issue.ticket, key = importKey(ticket, issue.tracker, project.id)
      if (existing.has(key)) { skipped.push(existing.get(key).id); continue }
      const task = provider.createTask({ projectId: project.id, title: text(issue.summary || issue.key || ticket, 300), description: text(issue.description, 24000), creator: 'desktop',
        source: { ticket, key: text(issue.key, 128), status: text(issue.status, 128), tracker: issue.tracker, dsh: { phase: 'implementation', acceptanceRequired: false, tokens: unknownTokens(), runs: [] } } }, human)
      existing.set(key, task)
      imported.push(task)
    }
    return { imported, skipped, projectId: project.id }
  }
  /** R360: «Обновить из Jira» и выбор перехода, который Jira предложила для статуса задачи. */
  async function jiraAction(input, transitionId) {
    const task = provider.getTaskDetail(input.taskId, { activityLimit: 0 }).task
    if (!jiraLink(task)) fail('TASK_JIRA_REQUIRED', 'Задача не связана с тикетом Jira.')
    if (transitionId !== undefined && (typeof transitionId !== 'string' || !task.source?.jira?.transitions?.some(item => item.id === transitionId))) {
      fail('TASK_JIRA_TRANSITION', 'Выберите переход из предложенных Jira.')
    }
    return { task: await jira.sync(task.id, transitionId === undefined ? {} : { transitionId }) }
  }
  /** Уточнение к п.362: «Обновить из YouTrack» и выбор состояния из предложенных YouTrack. */
  async function youtrackAction(input, value) {
    const task = provider.getTaskDetail(input.taskId, { activityLimit: 0 }).task
    if (!youtrackLink(task)) fail('TASK_YOUTRACK_REQUIRED', 'Задача не связана с тикетом YouTrack.')
    if (value !== undefined && (typeof value !== 'string' || !task.source?.youtrack?.transitions?.some(item => item.id === value))) {
      fail('TASK_YOUTRACK_STATE', 'Выберите состояние из предложенных YouTrack.')
    }
    return { task: await youtrack.sync(task.id, value === undefined ? {} : { transitionId: value }) }
  }
  async function dispatch(endpoint, input = {}, actor = human) {
    if (actor.kind !== 'human') fail('TASK_HUMAN_REQUIRED', 'Это действие выполняет пользователь.')
    if (endpoint === 'desktop.discussion') {
      const task = check(input)
      try {
        const items = await readDiscussion(ctx, task, workspaceFor(task).path)
        check(input)
        return { items }
      } catch {
        fail('TASK_DISCUSSION_UNAVAILABLE', 'Проверьте источник, доступ к обсуждению и версию карточки.')
      }
    }
    if (endpoint === 'desktop.status') return status(check(input))
    if (endpoint === 'desktop.openFile') {
      const task = check(input)
      return openRunFile(task, workspaceFor(task).path, input.path, optional('desktopFiles'))
    }
    if (endpoint === 'desktop.options') {
      if (process.env.DEVDSH_TRACKER_SYNC === 'on' && typeof input.taskId === 'string') { jira.opened(input.taskId); youtrack.opened(input.taskId) }
      return options(input)
    }
    if (locks.has(input.taskId)) fail('TASK_BUSY', 'Действие с задачей уже выполняется.')
    locks.add(input.taskId)
    try {
      if (endpoint === 'desktop.budget') return setBudget(input, actor)
      if (endpoint === 'desktop.jiraSync') return await jiraAction(input)
      if (endpoint === 'desktop.jiraTransition') return await jiraAction(input, input.transitionId)
      if (endpoint === 'desktop.youtrackSync') return await youtrackAction(input)
      if (endpoint === 'desktop.youtrackState') return await youtrackAction(input, input.transitionId)
      if (endpoint === 'desktop.assignProject') return await assignProject(input, actor)
      if (endpoint === 'desktop.configure') return await configure(input, actor)
      if (endpoint === 'desktop.continue') return await start(input, actor)
      if (endpoint === 'desktop.review') return await start(input, actor, null, true)
      if (endpoint === 'desktop.action') return await start(input, actor, input.action)
      if (endpoint === 'desktop.phase') return phase(input, actor)
      fail('TASK_ACTION_INVALID', 'Неизвестное действие задачи.')
    } finally { locks.delete(input.taskId) }
  }
  function requireAssistantTask(task, actor, sessionId) {
    const approved = task.source?.coordination?.approvedBy
    const caller = actor?.sessionId ? ctx.agents.get(actor.sessionId) : null
    if (actor?.kind !== 'agent' || !caller || caller.id !== actor.agentId || actor.actorId !== caller.id
      || task.source?.coordination?.managed !== true || approved?.kind !== 'agent'
      || ['actorId', 'agentId', 'sessionId'].some(key => !actor[key] || actor[key] !== approved[key])) {
      fail('TASK_ASSISTANT_UNAPPROVED', 'Задача не поручена этому действующему ассистенту. Сначала подтвердите назначение.')
    }
    if (!['todo', 'in_progress'].includes(task.status) || task.source.coordination.state === 'paused') fail('TASK_NOT_READY', 'Ассистент запускает только задачи, подтверждённые человеком и готовые к работе.')
    if (task.status === 'in_progress') {
      const claim = provider.getTaskDetail(task.id).activeClaim
      if (!sessionId || claim?.state !== 'active' || claim.sessionId !== sessionId || claim.agentId !== sessionId) {
        fail('TASK_FOREIGN_CLAIM', 'Продолжить можно только задачу с действующим назначением этого чата.')
      }
    }
  }
  /** Trusted Host seam for the approved R336 coordinator; never exposed as a human RPC. */
  async function dispatchAssistant(input = {}, actor) {
    if (!['assign', 'assign_project', 'start'].includes(input.action)) fail('TASK_ACTION_INVALID', 'Неизвестное действие ассистента с задачей.')
    if (input.checkpoint !== undefined && (typeof input.checkpoint !== 'string' || input.checkpoint.length > 4000)) fail('TASK_INVALID_INPUT', 'Контекст продолжения должен быть строкой до 4000 символов.')
    if (locks.has(input.taskId)) fail('TASK_BUSY', 'Действие с задачей уже выполняется.')
    locks.add(input.taskId)
    try {
      let task = check(input)
      if (input.action === 'assign_project') {
        const caller = actor?.sessionId ? ctx.agents.get(actor.sessionId) : null
        if (actor?.kind !== 'agent' || !caller || caller.id !== actor.agentId || actor.actorId !== caller.id) {
          fail('TASK_ASSISTANT_UNAPPROVED', 'Для распределения задачи нужен действующий чат ассистента.')
        }
        return await assignProject(input, actor)
      }
      const target = input.sessionId || meta(task).sessionId
      requireAssistantTask(task, actor, target)
      if (input.action === 'assign') {
        if (typeof input.sessionId !== 'string' || !input.sessionId) fail('TASK_SESSION_REQUIRED', 'Для назначения выберите существующий чат.')
        // Only the selected session changes; OpenSpec, phases and human acceptance stay outside this seam.
        const agent = await resolveAgent(input.sessionId, task)
        await ensureIdle(agent)
        task = check(input)
        requireAssistantTask(task, actor, input.sessionId)
        task = bindMetadata(task, agent, false, actor)
        return { task, sessionId: agent.session.id, workspaceId: workspaceFor(task).id, sent: false }
      }
      if (input.sessionId && input.sessionId !== meta(task).sessionId) fail('TASK_SESSION_REQUIRED', 'Сначала явно назначьте выбранный чат через assign.')
      return await start(input, actor, undefined, false, true)
    } finally { locks.delete(input.taskId) }
  }
  // Как у ассистента: необязательная служба берётся через ctx.get, без обращения к свойству контекста.
  const optional = name => { try { return typeof ctx.get === 'function' ? ctx.get(name) : undefined } catch { return undefined } }
  const databasePath = ctx.taskboard.config?.databasePath
  // R360: задачи проекта — в `.dsh/tasks` его папки; задачи без проекта остаются в базе DSH.
  const files = createProjectTaskFiles({
    provider, workspaces: () => ctx.workspaceRegistry.list() ?? [], projects,
    storePath: ctx.taskboard.projectFilesStorePath ?? (databasePath ? join(dirname(databasePath), 'project-files.json') : undefined),
    logger: ctx.logger,
  })
  const jira = createJiraTaskSync({ provider, board: () => optional('atlassianBoard'), identifierLink: task => task.identifier, logger: ctx.logger })
  // Токен YouTrack Host берёт из настроек проекта задачи; модель и файлы задачи его не видят.
  const youtrack = createYouTrackTaskSync({
    provider, identifierLink: task => task.identifier, logger: ctx.logger,
    pathOf: task => { try { return workspaceFor(task).path } catch { return undefined } },
    tokenFor: (path, site) => optional('ticketConnections')?.youtrackTokenFor?.({ session: { header: { cwd: path } } }, site) ?? '',
  })
  /** Подписка на изменения и периодическая сверка; возвращает отключение. */
  function startSync({ filesEveryMs = 15_000, jiraEveryMs = 180_000 } = {}) {
    let closed = false, fileTimer
    const syncFiles = (delay = 500) => {
      clearTimeout(fileTimer)
      fileTimer = setTimeout(() => { files.syncAll().catch(error => ctx.logger?.warn?.('taskboard-desktop: файлы задач проекта не сверены (%s)', error.code ?? error.message)) }, delay)
      fileTimer.unref?.()
    }
    const pollJira = () => {
      const tasks = allTasks()
      jira.poll(tasks).catch(error => ctx.logger?.warn?.('taskboard-desktop: сверка с Jira не выполнена (%s)', error.code ?? error.message))
      youtrack.poll(tasks).catch(error => ctx.logger?.warn?.('taskboard-desktop: сверка с YouTrack не выполнена (%s)', error.code ?? error.message))
    }
    const off = provider.subscribe(event => {
      if (closed) return
      syncFiles()
      if (event.taskId) { jira.changed(event.taskId); youtrack.changed(event.taskId) }
    })
    const timers = [setInterval(() => syncFiles(0), filesEveryMs), setInterval(pollJira, jiraEveryMs), setTimeout(pollJira, 30_000)]
    for (const timer of timers) timer.unref?.()
    syncFiles(0)
    return () => {
      closed = true
      off()
      clearTimeout(fileTimer)
      for (const timer of timers) clearTimeout(timer)
      jira.dispose()
      youtrack.dispose()
      files.save()
    }
  }
  return { dispatch, dispatchAssistant, importTickets, observe, reconcile, projects, files, jira, youtrack, startSync }
}

export function apply(ctx, config) {
  const service = createTaskboardDesktop(ctx, config)
  ctx.provide('taskboardDesktop', service)
  if (process.env.DEVDSH_TRACKER_SYNC === 'on') ctx.effect(() => service.startSync(), 'taskboard-desktop: R360 project files, Jira and YouTrack')
  ctx.effect(() => {
    const unbind = ctx.taskboard.bindDesktopBridge(service)
    let disposed = false
    const off = ctx.on('session/event', (session, event) => {
      if (event.type !== 'turn/end' && event.type !== 'workspace/changes') return
      const observe = () => {
        if (disposed) return
        try { service.observe(session, event) }
        catch (error) { ctx.logger?.warn?.('taskboard-desktop: наблюдение хода не сохранено (%s)', error.code ?? error.name) }
      }
      // The rc.4 recorder publishes the summary immediately after appending the announcement.
      if (event.type === 'workspace/changes') queueMicrotask(observe)
      else observe()
    }, { global: true })
    const restored = ctx.on('session/created', session => {
      try { service.reconcile(session) } catch (error) { ctx.logger?.warn?.('taskboard-desktop: восстановление статистики не выполнено (%s)', error.code ?? error.name) }
    }, { global: true })
    return () => { disposed = true; off?.(); restored?.(); unbind?.() }
  })
  service.projects()
}

export default { name, inject, apply }
