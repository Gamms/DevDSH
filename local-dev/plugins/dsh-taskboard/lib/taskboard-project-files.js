/**
 * R360: задачи проекта хранятся в папке проекта, по файлу на задачу в `.dsh/tasks/`.
 *
 * Локальная база SQLite остаётся рабочей копией: чат, расход, привязка к
 * спецификации и назначения живут только в ней. В файл попадает общая часть
 * задачи. Второй участник видит её через общую папку или Git проекта. Учёт
 * синхронизации (хеш последнего согласованного файла) хранится рядом с базой,
 * чтобы обмен с файлами не менял версию задачи и не мешал действиям карточки.
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export const TASKS_DIR = join('.dsh', 'tasks')
export const PROJECT_FILE = 'project.json'
const TASK_FORMAT = 'dsh-task', PROJECT_FORMAT = 'dsh-project-tasks'
const MAX_FILE_BYTES = 1024 * 1024
const FILE_NAME = /^[A-Za-z0-9_-]{1,100}\.json$/u
const IDENTIFIER = /^[A-Z][A-Z0-9]{1,9}-\d{1,9}$/u
const PROJECT_KEY = /^[A-Z][A-Z0-9]{1,9}$/u
const STATUSES = new Set(['backlog', 'todo', 'in_progress', 'in_review', 'blocked', 'done', 'canceled'])
const PRIORITIES = new Set(['urgent', 'high', 'medium', 'low', 'none'])
const DATE = /^\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:\d{2})?)?$/u
const MCP_SERVER = /^[A-Za-z0-9_.-]{1,100}$/u
const SHARED_DSH = ['phase', 'acceptanceRequired', 'result']
// Состояние связи с Jira, которое должно совпадать у всех участников, иначе второй
// участник повторно отправит переход или комментарий. Ошибки и выбор перехода — местные.
export const SHARED_JIRA = ['status', 'category', 'summaryHash', 'descriptionHash', 'resultHash', 'localStatus', 'sig']
// Уточнение к п.362: связь с YouTrack хранит те же общие поля. Блок пишется только у задач YouTrack,
// поэтому файлы остальных задач и их хеши не меняются.
const sharedTracker = (object, key) => { const value = pick(object?.[key], SHARED_JIRA); return Object.keys(value).length ? { [key]: value } : {} }
const actor = { kind: 'human', actorId: 'project-files' }

const text = (value, limit) => typeof value === 'string' ? value.slice(0, limit) : ''
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted)
  if (!plain(value)) return value
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]))
}
const canonical = value => JSON.stringify(sorted(value))
export const digest = value => createHash('sha256').update(canonical(value)).digest('hex')
const pick = (object, keys) => Object.fromEntries(keys.filter(key => plain(object) && object[key] !== undefined && object[key] !== null).map(key => [key, object[key]]))
const pathKey = value => process.platform === 'win32' ? value.toLowerCase() : value

export function sharedIdOf(task) {
  const id = task.source?.shared?.id
  return typeof id === 'string' && FILE_NAME.test(id + '.json') ? id : task.id
}

/** Общая часть задачи: только то, что имеет смысл на другом компьютере. */
export function projectionOf(task) {
  const source = task.source ?? {}
  const shared = {}
  if (typeof source.ticket === 'string') shared.ticket = source.ticket
  if (typeof source.key === 'string' && source.key) shared.key = source.key
  if (typeof source.status === 'string' && source.status) shared.status = source.status
  if (plain(source.tracker)) shared.tracker = pick(source.tracker, ['provider', 'server', 'cloudId', 'organizationType', 'organizationId'])
  return {
    id: sharedIdOf(task), identifier: task.identifier, title: task.title, description: task.description ?? '',
    status: task.status, priority: task.priority ?? 'none', labels: [...(task.labels ?? [])],
    startDate: task.startDate ?? null, dueDate: task.dueDate ?? null, archived: task.archivedAt !== undefined,
    dsh: pick(source.dsh, SHARED_DSH), source: shared, jira: pick(source.jira, SHARED_JIRA), ...sharedTracker(source, 'youtrack'),
  }
}

function ticketOf(value) {
  if (typeof value !== 'string') return undefined
  let url
  try { url = new URL(value) } catch { return undefined }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return undefined
  if ([...url.searchParams.keys()].some(key => /^(?:access_token|auth|token|api_key|secret)$/iu.test(key))) return undefined
  url.hash = ''
  return url.href
}

/** Файл из папки проекта приходит от других участников: всё сужается до известных полей. */
export function parseTaskFile(raw, name) {
  let data
  try { data = JSON.parse(raw.replace(/^﻿/u, '')) } catch { return undefined }
  if (!plain(data) || data.format !== TASK_FORMAT || data.version !== 1) return undefined
  if (typeof data.id !== 'string' || data.id + '.json' !== name) return undefined
  const identifier = typeof data.identifier === 'string' ? data.identifier.toUpperCase() : ''
  const title = text(data.title, 300).trim()
  if (!IDENTIFIER.test(identifier) || !title || !STATUSES.has(data.status)) return undefined
  const source = {}
  const ticket = ticketOf(data.source?.ticket)
  if (ticket) source.ticket = ticket
  if (typeof data.source?.key === 'string' && data.source.key) source.key = text(data.source.key, 128)
  if (typeof data.source?.status === 'string' && data.source.status) source.status = text(data.source.status, 128)
  const tracker = data.source?.tracker
  if (plain(tracker) && ['jira', 'bitrix24', 'youtrack', 'redmine', 'yandex', 'url'].includes(tracker.provider)) {
    source.tracker = { provider: tracker.provider }
    if (tracker.provider === 'yandex') {
      if (!['cloud', '360'].includes(tracker.organizationType) || typeof tracker.organizationId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/u.test(tracker.organizationId)) return undefined
      source.tracker.organizationType = tracker.organizationType
      source.tracker.organizationId = tracker.organizationId
    }
    if (typeof tracker.server === 'string' && MCP_SERVER.test(tracker.server)) source.tracker.server = tracker.server
    if (typeof tracker.cloudId === 'string' && tracker.cloudId.length <= 128 && !/[\s\u0000-\u001f]/u.test(tracker.cloudId)) source.tracker.cloudId = tracker.cloudId
  }
  const dsh = {}
  if (['implementation', 'review', 'delivery', 'done'].includes(data.dsh?.phase)) dsh.phase = data.dsh.phase
  if (typeof data.dsh?.acceptanceRequired === 'boolean') dsh.acceptanceRequired = data.dsh.acceptanceRequired
  if (typeof data.dsh?.result === 'string' && data.dsh.result) dsh.result = text(data.dsh.result, 2000)
  const jira = {}
  for (const key of SHARED_JIRA) if (typeof data.jira?.[key] === 'string' && data.jira[key]) jira[key] = text(data.jira[key], 256)
  const youtrack = {}
  for (const key of SHARED_JIRA) if (typeof data.youtrack?.[key] === 'string' && data.youtrack[key]) youtrack[key] = text(data.youtrack[key], 256)
  const date = value => typeof value === 'string' && DATE.test(value) ? value : null
  const projection = {
    id: data.id, identifier, title, description: text(data.description, 24000), status: data.status,
    priority: PRIORITIES.has(data.priority) ? data.priority : 'none',
    labels: Array.isArray(data.labels) ? data.labels.filter(label => typeof label === 'string' && label.trim()).slice(0, 50).map(label => label.slice(0, 100)) : [],
    startDate: date(data.startDate), dueDate: date(data.dueDate), archived: data.archived === true, dsh, source, jira,
    ...(Object.keys(youtrack).length ? { youtrack } : {}),
  }
  const updatedAt = Date.parse(data.updatedAt)
  return { projection, hash: digest(projection), updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0 }
}

export function readProjectKeySync(workspacePath) {
  try {
    const data = JSON.parse(readFileSync(join(workspacePath, TASKS_DIR, PROJECT_FILE), 'utf8').replace(/^﻿/u, ''))
    return data?.format === PROJECT_FORMAT && PROJECT_KEY.test(data.key) ? data.key : undefined
  } catch { return undefined }
}

async function writeAtomic(path, content) {
  const temporary = join(dirname(path), '.' + randomUUID() + '.tmp')
  await writeFile(temporary, content, { flag: 'wx' })
  try { await rename(temporary, path) } catch (error) { await unlink(temporary).catch(() => {}); throw error }
}

export function createProjectTaskFiles({ provider, workspaces, projects, storePath, logger, now = Date.now }) {
  // Учёт: localTaskId → { workspaceId, file, hash, missing? }. Без пути — только в памяти.
  let store = { version: 1, tasks: {} }
  if (storePath) {
    try {
      const loaded = JSON.parse(readFileSync(storePath, 'utf8'))
      if (loaded?.version === 1 && plain(loaded.tasks)) store = loaded
    } catch { /* первый запуск или повреждённый учёт: файлы проекта остаются главными */ }
  }
  let dirty = false
  const fileCache = new Map()
  const disabled = new Set()
  const warn = (message, error) => logger?.warn?.('taskboard: файлы задач проекта — ' + message + ' (%s)', error?.code ?? error?.message ?? error)
  function save() {
    if (!dirty || !storePath) return
    try {
      const temporary = storePath + '.' + randomUUID() + '.tmp'
      writeFileSync(temporary, JSON.stringify(store, null, 1) + '\n', { flag: 'wx' })
      renameSync(temporary, storePath)
      dirty = false
    } catch (error) { warn('учёт синхронизации не сохранён', error) }
  }
  const setEntry = (taskId, entry) => { store.tasks[taskId] = entry; dirty = true }
  const dropEntry = taskId => { if (store.tasks[taskId]) { delete store.tasks[taskId]; dirty = true } }

  function allTasks() {
    const rows = []
    for (let offset = 0; ; offset += 100) {
      const page = provider.listTasks({ limit: 100, offset, includeArchived: true })
      rows.push(...page)
      if (page.length < 100) return rows
    }
  }
  function nextFree(key) {
    const project = provider.listProjects().find(item => item.key === key)
    for (let number = Math.max(1, project?.nextIssueNumber ?? 1); ; number++) {
      try { provider.getTask(`${key}-${number}`) } catch { return `${key}-${number}` }
    }
  }
  function renumber(task, identifier) {
    if (task.identifier === identifier) return task
    let holder
    try { holder = provider.getTask(identifier) } catch { holder = undefined }
    if (holder && holder.id !== task.id) {
      // Номер занят ещё не опубликованной местной задачей: ей достаётся следующий свободный.
      if (store.tasks[holder.id]) return task
      provider.renumberTask(holder.id, nextFree(identifier.split('-')[0]), actor)
    }
    return provider.renumberTask(task.id, identifier, actor)
  }
  function applyStatus(task, status) {
    if (task.status === status) return task
    try { return provider.moveStatus(task.id, task.version, status, actor) } catch (error) { warn('статус из файла не применён', error); return provider.getTask(task.id) }
  }
  function mergedSource(task, projection) {
    const source = task.source ?? {}
    return { ...projection.source, dsh: { ...source.dsh, ...projection.dsh }, jira: { ...source.jira, ...projection.jira },
      ...(source.youtrack || projection.youtrack ? { youtrack: { ...source.youtrack, ...projection.youtrack } } : {}) }
  }
  function createFrom(projection, project) {
    let task = provider.createTask({
      projectId: project.id, title: projection.title, description: projection.description, priority: projection.priority, labels: projection.labels,
      ...(projection.startDate ? { startDate: projection.startDate } : {}), ...(projection.dueDate ? { dueDate: projection.dueDate } : {}),
      creator: 'project-files',
      source: { ...projection.source, dsh: { ...projection.dsh, tokens: { input: null, output: null, total: null, complete: false }, runs: [] }, jira: projection.jira, ...(projection.youtrack ? { youtrack: projection.youtrack } : {}), shared: { id: projection.id } },
    }, actor)
    try { task = renumber(task, projection.identifier) } catch (error) { warn('номер задачи из файла занят', error) }
    return applyStatus(provider.getTask(task.id), projection.status)
  }
  function applyFrom(task, projection, project) {
    if (task.projectId !== project.id) task = provider.updateTask(task.id, task.version, { projectId: project.id }, actor)
    if (task.archivedAt !== undefined && !projection.archived) task = provider.restore(task.id, task.version, actor)
    const patch = {}
    for (const key of ['title', 'description', 'priority']) if (task[key] !== projection[key]) patch[key] = projection[key]
    if (canonical(task.labels ?? []) !== canonical(projection.labels)) patch.labels = projection.labels
    for (const key of ['startDate', 'dueDate']) if ((task[key] ?? null) !== projection[key]) patch[key] = projection[key]
    const current = projectionOf(task)
    if (canonical([current.source, current.dsh, current.jira, current.youtrack ?? null]) !== canonical([projection.source, projection.dsh, projection.jira, projection.youtrack ?? null])) patch.source = mergedSource(task, projection)
    if (Object.keys(patch).length) task = provider.updateTask(task.id, task.version, patch, actor)
    try { task = renumber(task, projection.identifier) } catch (error) { warn('номер задачи из файла не применён', error) }
    task = applyStatus(provider.getTask(task.id), projection.status)
    if (projection.archived && task.archivedAt === undefined) {
      try { task = provider.archive(task.id, task.version, actor) } catch (error) { warn('архивация из файла не применена', error) }
    }
    return task
  }

  async function ensureProjectFile(dir, project) {
    const path = join(dir, PROJECT_FILE)
    if (existsSync(path)) return
    await mkdir(dir, { recursive: true })
    await writeAtomic(path, JSON.stringify({ format: PROJECT_FORMAT, version: 1, key: project.key }, null, 2) + '\n')
  }
  async function writeTask(dir, project, task, projection, hash, workspaceId) {
    await ensureProjectFile(dir, project)
    const file = projection.id + '.json', path = join(dir, file)
    const content = JSON.stringify({ format: TASK_FORMAT, version: 1, ...projection, updatedAt: new Date(now()).toISOString() }, null, 2) + '\n'
    await writeAtomic(path, content)
    const info = await stat(path)
    fileCache.set(pathKey(path), { mtimeMs: info.mtimeMs, size: info.size, parsed: { projection, hash, updatedAt: now() } })
    setEntry(task.id, { workspaceId, file, hash })
  }
  async function removeFile(entry) {
    const workspace = workspaces().find(item => item.id === entry.workspaceId)
    if (!workspace?.path) return
    const path = join(workspace.path, TASKS_DIR, entry.file)
    try {
      // Чужую правку, пришедшую после нашей последней записи, не удаляем.
      const parsed = parseTaskFile(await readFile(path, 'utf8'), entry.file)
      if (!parsed || parsed.hash === entry.hash) await unlink(path)
    } catch (error) { if (error.code !== 'ENOENT') warn('старый файл задачи не удалён', error) }
    fileCache.delete(pathKey(path))
  }

  /** Сверка одной папки проекта; true — местная база изменилась и список задач нужно перечитать. */
  async function syncWorkspace(workspace, project, tasks, items) {
    if (disabled.has(workspace.id)) return false
    const dir = join(workspace.path, TASKS_DIR)
    try { if (!(await stat(workspace.path)).isDirectory()) return false } catch { return false }
    let touched = false
    const sharedKey = readProjectKeySync(workspace.path)
    if (sharedKey && sharedKey !== project.key) {
      try { project = provider.rekeyProject(project.id, sharedKey, actor) } catch (error) {
        // Без общего ключа номера разойдутся: обмен по этому проекту не ведём, а предупреждаем.
        // Так бывает у копии папки проекта вместе с .dsh/tasks.
        disabled.add(workspace.id)
        warn(`ключ проекта ${sharedKey} уже занят другим проектом`, error)
        return false
      }
      tasks = allTasks()
      touched = true
    }
    let names = []
    try { names = (await readdir(dir)).filter(name => FILE_NAME.test(name) && name !== PROJECT_FILE) }
    catch (error) { if (error.code !== 'ENOENT') { warn('папка задач недоступна', error); return touched } }
    const bySharedId = new Map(tasks.map(task => [sharedIdOf(task), task]))
    const seen = new Set()
    for (const name of names) {
      const path = join(dir, name)
      let parsed
      try {
        const info = await stat(path)
        if (!info.isFile() || info.size > MAX_FILE_BYTES) continue
        const cached = fileCache.get(pathKey(path))
        if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) parsed = cached.parsed
        else {
          parsed = parseTaskFile(await readFile(path, 'utf8'), name)
          fileCache.set(pathKey(path), { mtimeMs: info.mtimeMs, size: info.size, parsed })
        }
      } catch (error) { warn('файл задачи не прочитан', error); continue }
      if (!parsed) continue
      const { projection, hash } = parsed
      seen.add(projection.id)
      let task = bySharedId.get(projection.id)
      try {
        if (!task) {
          // Если номер или статус применить не удалось, выгрузка ниже запишет местный вариант.
          if (!projection.archived) { setEntry(createFrom(projection, project).id, { workspaceId: workspace.id, file: name, hash }); touched = true }
          continue
        }
        if (task.projectId !== project.id) {
          // Задача переносится сюда, только если в папке её прежнего проекта файла уже нет.
          const previous = items.find(item => item.id === task.projectId)
          if (previous?.path && existsSync(join(previous.path, TASKS_DIR, name))) continue
        }
        const entry = store.tasks[task.id]
        if (entry && entry.hash === hash && entry.workspaceId === workspace.id && !entry.missing) continue
        const localHash = digest(projectionOf(task))
        if (localHash === hash) { setEntry(task.id, { workspaceId: workspace.id, file: name, hash }); continue }
        // Обе стороны изменились: побеждает более поздняя правка, ответ запишет выгрузка ниже.
        const localChanged = !entry || localHash !== entry.hash
        if (localChanged && task.updatedAt > parsed.updatedAt) continue
        applyFrom(task, projection, project)
        touched = true
        setEntry(task.id, { workspaceId: workspace.id, file: name, hash })
      } catch (error) { warn('задача из файла не применена', error) }
    }
    const fresh = (touched ? allTasks() : tasks).filter(task => task.projectId === project.id)
    for (const task of fresh) {
      const entry = store.tasks[task.id]
      if (!entry || entry.workspaceId !== workspace.id || seen.has(sharedIdOf(task))) continue
      // Файл исчез (удалён, перенесён в другой проект или другая ветка Git). Архивная копия
      // просто перестаёт отслеживаться; рабочая остаётся как есть и не пишется обратно сама.
      if (task.archivedAt !== undefined) dropEntry(task.id)
      else if (!entry.missing) setEntry(task.id, { ...entry, missing: true })
    }
    for (const task of fresh) {
      const entry = store.tasks[task.id]
      if (task.archivedAt !== undefined && !entry) continue
      const projection = projectionOf(task), hash = digest(projection)
      if (entry && entry.hash === hash && (entry.missing || (entry.workspaceId === workspace.id && seen.has(projection.id)))) continue
      try {
        if (entry && entry.workspaceId !== workspace.id) await removeFile(entry)
        await writeTask(dir, project, task, projection, hash, workspace.id)
      } catch (error) { warn('файл задачи не записан', error) }
    }
    return touched
  }

  let running = null, again = false
  async function syncAll() {
    if (running) { again = true; return running }
    running = (async () => {
      do {
        again = false
        const items = projects()
        // Поиск по всем задачам: участник мог перенести задачу в другой проект.
        let tasks = allTasks()
        for (const project of items) if (project.path && await syncWorkspace({ id: project.workspaceId, path: project.path }, project, tasks, items)) tasks = allTasks()
        // Задача ушла из проекта или удалена: её файл в прежней папке убирается.
        const live = new Map(tasks.map(task => [task.id, task]))
        for (const [taskId, entry] of Object.entries(store.tasks)) {
          const task = live.get(taskId)
          const project = task && items.find(item => item.id === task.projectId)
          if (task && project?.workspaceId === entry.workspaceId) continue
          if (task && project) continue
          await removeFile(entry)
          dropEntry(taskId)
        }
        save()
      } while (again)
    })().finally(() => { running = null })
    return running
  }
  return { syncAll, store: () => store, save }
}
