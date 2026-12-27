/**
 * R57–R66 autonomy core. No cordis. File store is always available.
 */
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { resolveProjectStateDir } from './state-root.js'

const SECRET_RE = /password|passwd|secret|token|api_key|bearer|authorization/iu
const FACT_RE = /запомн|решил|использовать|backend|нельзя|always|never|YOLO|ACP|память/iu
export const SESSION_GONE_STATUS = 'сессия завершена, сообщение не доставлено'

/** HTTP API памяти; MCP endpoint — отдельный протокол, не адрес этого клиента. */
export const REACT_SYSTEM_PROMPT = [
  'Цикл ReAct для автономной работы: Thought → Action → Observation.',
  'Thought: сформулируй гипотезу и следующий шаг.',
  'Action: вызови инструмент или измени файл; не пропускай действие.',
  'Observation: зафиксируй факт результата и только потом следующий Thought.',
  'Секреты в память не пиши.',
].join('\n')

function formatInterval(ms) {
  const n = Number(ms) || 0
  if (n >= 3_600_000 && n % 3_600_000 === 0) return `${n / 3_600_000}h`
  if (n >= 60_000 && n % 60_000 === 0) return `${n / 60_000}m`
  if (n >= 1000 && n % 1000 === 0) return `${n / 1000}s`
  return `${n}ms`
}

function redactPublic(text) {
  const value = String(text ?? '')
  return SECRET_RE.test(value) ? '[скрыто]' : value
}

export function formatSessionStatus(autonomy) {
  const pulse = autonomy?.heartbeat?.status?.().text ?? 'Пульс: нет данных.'
  const later = typeof autonomy?.schedule?.list === 'function' ? autonomy.schedule.list() : []
  const checks = typeof autonomy?.checks?.list === 'function' ? autonomy.checks.list() : []
  const laterBlock = later.length
    ? later.map((item) => `- ${item.id} · ${new Date(item.at).toISOString()} · ${redactPublic(item.text)}`).join('\n')
    : 'Отложенных нет.'
  const checkBlock = checks.length
    ? checks.map((item) => `- ${item.id} · каждые ${formatInterval(item.everyMs)} · ${item.mode === 'observe' ? 'наблюдение' : 'выполнение'} · ${redactPublic(item.prompt)} · ${new Date(item.nextAt).toISOString()}`).join('\n')
    : 'Проверок нет.'
  return `${pulse}\n\nОтложено:\n${laterBlock}\n\nПроверки:\n${checkBlock}`
}

export function parseDelay(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.trunc(value))
  const match = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h)?$/iu.exec(String(value ?? '').trim())
  if (!match) return 0
  const amount = Number(match[1])
  const unit = (match[2] || 'ms').toLowerCase()
  if (unit === 'h') return Math.round(amount * 3_600_000)
  if (unit === 'm') return Math.round(amount * 60_000)
  if (unit === 's') return Math.round(amount * 1000)
  return Math.round(amount)
}

export function extractCompactFacts(text) {
  const facts = []
  for (const part of String(text ?? '').split(/(?:\r?\n|[.!?])+/u)) {
    const chunk = part.trim().slice(0, 400)
    if (chunk && FACT_RE.test(chunk)) facts.push(chunk)
    if (facts.length >= 8) break
  }
  return facts
}

/**
 * Токены по Unicode-буквам (кириллица включительно), ≥4 символов, lowercase,
 * сведённые к 4-символьной основе: «реквизит»/«реквизита», «проверь»/«проверять»
 * совпадают без морфологического словаря.
 */
export function lessonTokens(text) {
  const tokens = new Set()
  for (const match of String(text ?? '').toLowerCase().matchAll(/\p{L}[\p{L}\p{N}_]{3,}/gu)) tokens.add(match[0].slice(0, 4))
  return tokens
}

/**
 * Отобрать строки уроков, пересекающиеся по токенам с запросом: больше общих
 * токенов — выше, при равенстве свежее (последние строки файла) — выше.
 * Без токенов запроса или без совпадений — пустой список.
 */
export function relevantLessons(lines, query, { limit = 5, maxChars = 600 } = {}) {
  const wanted = lessonTokens(query)
  if (!wanted.size) return []
  const scored = []
  lines.forEach((line, index) => {
    const own = lessonTokens(line.replace(/^\d{4}-\d{2}-\d{2}T[^\s]+\s*/u, ''))
    let score = 0
    for (const token of own) if (wanted.has(token)) score += 1
    if (score > 0) scored.push({ line: line.trim(), score, index })
  })
  scored.sort((a, b) => b.score - a.score || b.index - a.index)
  const picked = []
  let chars = 0
  for (const item of scored) {
    if (picked.length >= limit || chars + item.line.length > maxChars) break
    picked.push(item.line)
    chars += item.line.length
  }
  return picked
}


// R175: one in-flight write per project/fact; no background extraction or extra store.
const pendingLessons = new Map();
function lessonText(value) { return String(value ?? '').normalize('NFKC').trim().replace(/\s+/gu, ' '); }
function lessonScope(cwd) { const value = resolve(cwd).replace(/\\/gu, '/'); return process.platform === 'win32' ? value.toLowerCase() : value; }
function lessonRows(file, cwd) {
  let body;
  try { body = readFileSync(file, 'utf8').replace(/^\uFEFF/u, ''); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  return body.split(/\r?\n/u).filter(Boolean).map(line => {
    const [visible, receipt] = line.split('\t');
    let data;
    try { data = JSON.parse(receipt); } catch { /* legacy line */ }
    const fact = data?.fact ?? visible.replace(/^\d{4}-\d{2}-\d{2}T\S+\s+/u, '');
    return { line, visible, fact, scope: data?.scope ?? lessonScope(cwd), source: data?.source, confirmation: data?.confirmation };
  });
}
function sameLessonReceipt(previous, current) {
  try {
    const a = JSON.parse(previous), b = JSON.parse(current);
    return a.scope === b.scope && lessonText(a.fact).toLowerCase() === lessonText(b.fact).toLowerCase();
  } catch { return previous === current; }
}
function showLesson(row) {
  return row.source ? row.visible + ' · источник: ' + row.source + ' · область: ' + row.scope + ' · ' + (row.confirmation === 'user-command' ? 'явно сообщено пользователем' : 'сообщено агентом; внешняя проверка не подтверждена') : row.visible;
}

function isSecret(text, secretTest) {
  return typeof secretTest === 'function' ? secretTest(text) === true : SECRET_RE.test(String(text ?? ''))
}

function ensureDir(dir) {
  mkdirSync(dir, { recursive: true })
}

function readJson(path, fallback) {
  try {
    return { ...fallback, ...JSON.parse(readFileSync(path, 'utf8')) }
  } catch {
    return fallback
  }
}

function writeJson(path, value) {
  ensureDir(join(path, '..'))
  const temporary = path + '.' + randomUUID() + '.tmp'
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  renameSync(temporary, path)
}

function readSections(path) {
  if (!existsSync(path)) return []
  const sections = []
  let current = null
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/u)) {
    const heading = /^##\s+(.+)$/u.exec(line)
    if (heading) {
      current = { topic: heading[1].trim(), lines: [] }
      sections.push(current)
      continue
    }
    current?.lines.push(line)
  }
  return sections.map((section) => ({ topic: section.topic, text: section.lines.join('\n').trim() }))
}

function writeSections(path, sections) {
  ensureDir(join(path, '..'))
  const body = sections.map((section) => `## ${section.topic}\n${section.text}\n`).join('\n')
  writeFileSync(path, body ? `# память DSH development\n\n${body}` : '# память DSH development\n', 'utf8')
}

function appendSection(path, topic, text) {
  ensureDir(join(path, '..'))
  const prefix = existsSync(path) ? '' : '# память DSH development\n\n'
  writeFileSync(path, `${prefix}${existsSync(path) ? readFileSync(path, 'utf8') : ''}`.replace(/\s*$/u, '') + `\n\n## ${topic}\n${text}\n`, 'utf8')
}

function promptText(params = {}) {
  const prompt = params.prompt ?? params.text ?? ''
  if (typeof prompt === 'string') return prompt
  if (Array.isArray(prompt)) return prompt.map((item) => item?.text ?? item?.content ?? '').join('\n').trim()
  if (prompt && typeof prompt === 'object') return String(prompt.text ?? prompt.content ?? '')
  return String(prompt)
}

// ponytail: in-process ACP map for tests; plugin/HTTP pass createAcpProxy
function createFallbackAcp() {
  const sessions = new Map()
  return {
    open(request = {}) {
      if (request.secrets && Object.keys(request.secrets).length > 0) {
        return Object.freeze({ ok: false, error: 'SECRETS_FORBIDDEN', status: 'blocked' })
      }
      if (request.mutating === true && request.readOnly !== true) {
        return Object.freeze({ ok: false, error: 'MUTATING_ACP_FORBIDDEN', status: 'blocked' })
      }
      const id = request.id ?? randomUUID()
      const session = { id, status: 'open', workspace: request.workspace ?? '', role: request.role ?? 'research' }
      sessions.set(id, session)
      return Object.freeze({ ok: true, id, ...session })
    },
    disconnect(id) {
      const session = sessions.get(id)
      if (!session) return Object.freeze({ ok: false, error: 'ACP_SESSION_MISSING' })
      session.status = 'disconnected'
      return Object.freeze({ ok: true, status: 'disconnected', id })
    },
    list() {
      return [...sessions.values()]
    },
  }
}

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id: id ?? null, result }
}

function rpcError(id, code, message, data) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data ? { data } : {}) } }
}

export async function handleAcpRpc(request = {}, options = {}) {
  const acp = options.acp ?? createFallbackAcp()
  const id = request.id
  const method = String(request.method ?? '')
  const params = request.params ?? {}
  if (method === 'initialize') {
    return rpcResult(id, {
      protocolVersion: '0.1.0',
      agentInfo: { name: 'dev-teams-autonomy', version: '0.1.0' },
      capabilities: { sessions: true },
    })
  }
  if (method === 'session/new') {
    const opened = acp.open({
      workspace: params.cwd ?? params.workspace,
      role: params.role,
      readOnly: params.readOnly !== false,
      mutating: params.mutating === true,
      secrets: params.secrets,
      tools: params.tools,
    })
    if (opened.ok === false) return rpcError(id, -32000, opened.error, opened)
    return rpcResult(id, { sessionId: opened.id, ...opened })
  }
  if (method === 'session/prompt') {
    const sessionId = params.sessionId ?? params.id
    const known = typeof acp.list === 'function' && acp.list().some((item) => item.id === sessionId)
    if (!sessionId || !known) return rpcError(id, -32000, 'ACP_SESSION_MISSING')
    const text = promptText(params)
    if (typeof options.send !== 'function') return rpcError(id, -32001, 'SEND_UNAVAILABLE')
    await options.send(text)
    return rpcResult(id, { ok: true, sessionId })
  }
  if (method === 'session/cancel') {
    const closed = acp.disconnect(params.sessionId ?? params.id, { force: true })
    if (closed.ok === false) return rpcError(id, -32000, closed.error, closed)
    return rpcResult(id, closed)
  }
  if (method === 'session/list') {
    return rpcResult(id, { sessions: typeof acp.list === 'function' ? acp.list() : [] })
  }
  return rpcError(id, -32601, 'Method not found')
}

// Одноразовый перенос состояния старых деревьев: файл проекта читается, но не удаляется.
const autonomyByProject = new Map()

export function getAutonomy(projectDir = process.cwd(), options = {}) {
  const key = resolveProjectStateDir(projectDir, options.stateRoot)
  let instance = autonomyByProject.get(key)
  if (!instance) {
    instance = createAutonomy({ ...options, cwd: projectDir })
    autonomyByProject.set(key, instance)
  }
  return instance
}

// R258: новые /check и /loop идут в режиме наблюдения — только чтение и отчёт «что сделал бы».
// Прежние сохранённые проверки без поля mode сохраняют выполнение.
export function checkDeliveryText(item) {
  if (item?.mode !== 'observe') return `[DEV_TEAMS_CHECK] ${item.prompt}`
  return `[DEV_TEAMS_CHECK · наблюдение ${item.id}] Режим наблюдения: ничего не изменяй — без записи файлов, shell, субагентов и изменяющих вызовов MCP. `
    + `Проверь только чтением и коротко опиши, что именно сделал бы и почему. Включить выполнение: /check act ${item.id}.\nЗадача проверки: ${item.prompt}`
}

export function createAutonomy(options = {}) {
  const cwd = options.cwd ?? process.cwd()
  const now = options.now ?? Date.now
  const scheduleTimeout = options.setTimeout
  const clearScheduleTimeout = options.clearTimeout ?? clearTimeout
  let dueTimer
  let disposed = false
  // п.84/101: состояние живёт вне каталога проекта; путь из .dev-teams читается один раз при переносе.
  const persistDir = options.persistDir ?? join(resolveProjectStateDir(cwd, options.stateRoot), 'autonomy')
  const memoryPath = join(persistDir, 'memory.md')
  const lessonsPath = join(persistDir, 'lessons.md')
  const statePath = join(persistDir, 'autonomy.json')
  const send = options.send
  const log = options.log
  const secretTest = options.secretTest
  const acp = options.acp ?? createFallbackAcp()
  const intervalMs = Math.max(5000, Number(options.heartbeatMs) || 60_000)

  const empty = {
    later: [],
    checks: [],
    heartbeat: { running: true, lastPulse: 0, intervalMs },
    yolo: String(options.yolo ?? process.env.YOLO_MODE ?? 'on').toLowerCase() === 'off' ? 'off' : 'on',
  }
  let state = readJson(statePath, empty)
  state.later = Array.isArray(state.later) ? state.later : []
  state.checks = Array.isArray(state.checks) ? state.checks : []
  state.heartbeat = { running: state.heartbeat?.running !== false, lastPulse: Number(state.heartbeat?.lastPulse) || 0, intervalMs }
  state.yolo = String(options.yolo ?? process.env.YOLO_MODE ?? state.yolo ?? 'on').toLowerCase() === 'off' ? 'off' : 'on'
  const persist = () => writeJson(statePath, state)

  async function remember(topic, text) {
    const name = String(topic || 'note').trim()
    const body = String(text ?? '').trim()
    if (!name || !body || /[\r\n]/u.test(name) || isSecret(body, secretTest)) return { ok: false, reason: 'INVALID_NOTE' }
    appendSection(memoryPath, name, body)
    return { ok: true, backend: 'file', topic: name }
  }

  async function recall(query) {
    const terms = lessonTokens(query)
    return { ok: true, backend: 'file', matches: readSections(memoryPath).filter(({ topic, text }) =>
      [...lessonTokens(topic + ' ' + text)].some(term => terms.has(term))).slice(-8) }
  }

  function forget(topic) {
    const name = String(topic ?? '').trim()
    writeSections(memoryPath, readSections(memoryPath).filter((section) => section.topic !== name))
    return Object.freeze({ ok: true, topic: name, forgotten: true })
  }

  async function distillFacts(text) {
    // No regex writes from summaries: this is an unverified candidate for /learn.
    const candidate = lessonText(text)
    if (!candidate || candidate.length > 4000 || isSecret(candidate, secretTest)) return Object.freeze({ ok: false, stored: 0, candidates: [], reason: 'CANDIDATE_INVALID' })
    return Object.freeze({ ok: true, stored: 0, candidates: [candidate], next: '/learn <факт и первичный источник>' })
  }

  const sendingLater = new Set()
  async function tickLater() {
    const delivered = []
    for (const item of state.later) {
      if (item.sent || item.failed || item.cancelled || item.at > now() || sendingLater.has(item.id)) continue
      if (typeof send !== 'function') continue
      sendingLater.add(item.id)
      try {
        item.startedAt = now()
        item.status = 'running'
        persist()
        const result = await send(item.text, item)
        item.sent = true
        item.finishedAt = now()
        item.status = result?.result ? (result.ok === false ? 'failed' : 'completed') : 'delivered'
        if (result?.commandId) item.commandId = result.commandId
        if (result?.result) item.result = { kind: result.result.kind, text: redactPublic(String(result.result.text ?? '')).slice(0, 65536) }
        delivered.push(item)
      } catch (error) {
        if (error?.code === 'TARGET_GONE') {
          item.failed = 'NO_SESSION'
          item.status = SESSION_GONE_STATUS
          log?.(`later ${item.id}: target ${item.targetId} gone`)
        } else { item.status = 'waiting'; item.lastError = redactPublic(String(error?.message ?? 'Ошибка доставки')).slice(0, 500) }
      } finally { sendingLater.delete(item.id) }
    }
    persist()
    return delivered
  }

  const sendingChecks = new Set()
  async function tickChecks() {
    const delivered = []
    for (const item of state.checks) {
      if (item.failed || item.nextAt > now() || sendingChecks.has(item.id)) continue
      if (typeof send !== 'function') continue
      sendingChecks.add(item.id)
      try {
        await send(checkDeliveryText(item), item)
        item.nextAt = now() + item.everyMs
        delivered.push(item)
      } catch (error) {
        // R258: занятый чат — повтор наблюдения не позже чем через минуту, без ожидания heartbeat.
        if (error?.code === 'TARGET_BUSY') item.nextAt = now() + Math.min(item.everyMs, 60_000)
        if (error?.code === 'TARGET_GONE') {
          item.failed = 'NO_SESSION'
          item.status = SESSION_GONE_STATUS
          log?.(`check ${item.id}: target ${item.targetId} gone`)
        }
      } finally { sendingChecks.delete(item.id) }
    }
    persist()
    return delivered
  }

  function nextFutureDueAt() {
    const t = now()
    let soonest = Infinity
    for (const item of state.later) {
      if (item.sent || item.failed || item.cancelled || !(item.at > t)) continue
      if (item.at < soonest) soonest = item.at
    }
    for (const item of state.checks) {
      if (item.failed || !(item.nextAt > t)) continue
      if (item.nextAt < soonest) soonest = item.nextAt
    }
    return Number.isFinite(soonest) ? soonest : null
  }

  // ponytail: already-due jobs retry on heartbeat pulse, not setTimeout(0)
  function armDue() {
    if (disposed) return
    if (typeof scheduleTimeout !== 'function') return
    clearScheduleTimeout(dueTimer)
    dueTimer = undefined
    const at = nextFutureDueAt()
    if (at == null) return
    dueTimer = scheduleTimeout(() => {
      dueTimer = undefined
      Promise.resolve(tickLater()).then(() => tickChecks()).finally(armDue).catch(() => {})
    }, Math.max(0, at - now()))
    dueTimer?.unref?.()
  }

  const yoloStatus = () => (state.yolo === 'off'
    ? 'Автоподтверждение: выкл.'
    : 'Автоподтверждение: вкл.')

  const heartbeatText = () => {
    const stale = state.heartbeat.lastPulse > 0 && now() - state.heartbeat.lastPulse > state.heartbeat.intervalMs * 2
    if (!state.heartbeat.running) return `Пульс: остановлен; интервал ${Math.round(state.heartbeat.intervalMs / 1000)} с.`
    if (stale) return `Пульс сорвался; восстановление при следующем такте. Интервал ${Math.round(state.heartbeat.intervalMs / 1000)} с.`
    return `Пульс: жив; интервал ${Math.round(state.heartbeat.intervalMs / 1000)} с.`
  }

  armDue()

  return {
    memory: {
      remember,
      recall,
      forget,
      distillFacts,
      extractCompactFacts,
    },
    schedule: {
      later(input = {}) {
        const delayMs = parseDelay(input.delayMs ?? input.delay ?? 0)
        const item = { id: input.id ?? randomUUID(), at: now() + delayMs, text: String(input.text ?? ''), sent: false, project: input.project ?? cwd, createdAt: now(), status: 'scheduled' }
        if (input.targetId != null && input.targetId !== '') item.targetId = String(input.targetId)
        state.later.push(item)
        try { persist() } catch (error) {
          state.later = state.later.filter((pending) => pending !== item)
          throw error
        }
        armDue()
        return Object.freeze({ ...item, delayMs })
      },
      async tick() {
        const delivered = await tickLater()
        armDue()
        return delivered
      },
      list({ includeFinished = false } = {}) {
        return state.later.filter((item) => includeFinished || (!item.sent && !item.failed && !item.cancelled)).map((item) => Object.freeze({ ...item, project: item.project ?? cwd }))
      },
      cancel(id) {
        const item = state.later.find((row) => row.id === id && !row.sent && !row.cancelled && !sendingLater.has(row.id))
        if (item) { item.cancelled = true; item.status = 'cancelled'; item.finishedAt = now() }
        persist()
        armDue()
        return Object.freeze({ ok: true, cancelled: Boolean(item) })
      },
    },
    heartbeat: {
      pulse() {
        if (state.heartbeat.running) state.heartbeat.lastPulse = now()
        persist()
        return Object.freeze({ at: state.heartbeat.lastPulse, intervalMs: state.heartbeat.intervalMs, text: heartbeatText() })
      },
      status() {
        return Object.freeze({ running: state.heartbeat.running, lastPulse: state.heartbeat.lastPulse, intervalMs: state.heartbeat.intervalMs, text: heartbeatText() })
      },
      start() {
        state.heartbeat.running = true
        state.heartbeat.lastPulse = now()
        persist()
        return Object.freeze({ running: true, lastPulse: state.heartbeat.lastPulse, intervalMs: state.heartbeat.intervalMs, text: heartbeatText() })
      },
      stop() {
        state.heartbeat.running = false
        persist()
        return Object.freeze({ running: false, lastPulse: state.heartbeat.lastPulse, intervalMs: state.heartbeat.intervalMs, text: heartbeatText() })
      },
    },
    checks: {
      add(input = {}) {
        const item = {
          id: input.id ?? randomUUID(),
          everyMs: Math.max(1000, Number(input.everyMs) || 60_000),
          prompt: String(input.prompt ?? ''),
          nextAt: now() + Math.max(1000, Number(input.everyMs) || 60_000),
          mode: input.mode === 'act' ? 'act' : 'observe',
        }
        if (input.targetId != null && input.targetId !== '') item.targetId = String(input.targetId)
        state.checks.push(item)
        persist()
        armDue()
        return Object.freeze({ ...item })
      },
      async tick() {
        const delivered = await tickChecks()
        armDue()
        return delivered
      },
      list() {
        return state.checks.map((item) => Object.freeze({ ...item }))
      },
      setMode(id, mode) {
        const item = state.checks.find((row) => row.id === id)
        if (!item || !['act', 'observe'].includes(mode)) return Object.freeze({ ok: false })
        item.mode = mode
        persist()
        return Object.freeze({ ok: true, item: Object.freeze({ ...item }) })
      },
      cancel(id) {
        const before = state.checks.length
        state.checks = state.checks.filter((item) => item.id !== id)
        persist()
        armDue()
        return Object.freeze({ ok: true, cancelled: before !== state.checks.length })
      },
    },
    yolo: {
      get() {
        return state.yolo
      },
      set(value) {
        state.yolo = String(value).toLowerCase() === 'off' ? 'off' : 'on'
        persist()
        return state.yolo
      },
      status: yoloStatus,
    },
    lessons: {
    async record(text, { source, confirmation, settings } = {}) {
      const factText = lessonText(text), scope = lessonScope(cwd);
      const origin = lessonText(source || 'источник не указан');
      const confirm = confirmation === 'user-command' ? 'user-command' : 'agent-statement';
      const rejected = reason => ({ ok: false, reason: reason === 'secret' ? 'SECRET_REJECTED' : reason.toUpperCase() });
      const receipt = { fact: factText, scope, source: origin, confirmation: confirm, date: new Date(now()).toISOString().slice(0, 10) };
      if (!factText || factText.length > 4000 || origin.length > 1000) return rejected('invalid');
      if (isSecret(JSON.stringify(receipt), secretTest)) return rejected('secret');
      const key = lessonScope(persistDir) + '\0' + scope + '\0' + factText.toLowerCase();
      const pending = pendingLessons.get(key);
      if (pending) return pending.then(result => result.ok ? rejected('duplicate') : result);
      const write = Promise.resolve().then(async () => {
        const file = lessonsPath;
        const rows = lessonRows(file, cwd);
        if (rows.some(row => row.scope === scope && lessonText(row.fact).toLowerCase() === factText.toLowerCase())) return rejected('duplicate');
        const remembered = await remember('lesson', JSON.stringify(receipt), settings);
        if (!remembered.ok) return remembered;
        ensureDir(persistDir);
        const visible = `${new Date(now()).toISOString()} ${factText}`;
        let previous = '';
        try { previous = readFileSync(file, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        appendFileSync(file, (previous && !previous.endsWith('\n') ? '\n' : '') + visible + '\t' + JSON.stringify(receipt) + '\n', 'utf8');
        return { ...remembered, ok: true, topic: 'lesson', line: showLesson({ visible, ...receipt }) };
      }).catch(() => rejected('write_failed'));
      pendingLessons.set(key, write);
      try { return await write; } finally { if (pendingLessons.get(key) === write) pendingLessons.delete(key); }
    },
      list() {
        return lessonRows(lessonsPath, cwd).filter(row => row.scope === lessonScope(cwd)).map(showLesson)
      },
      /** R118: bounded recall — пересечение токенов запроса с lessons.md, самые свежие, без хода модели. */
      relevant(query, { limit = 5, maxChars = 600 } = {}) {
        return relevantLessons(this.list(), query, { limit, maxChars })
      },
    },
    react: { REACT_SYSTEM_PROMPT },
    acp: {
      handleRpc(request) {
        return handleAcpRpc(request, { acp, send })
      },
    },
    persistDir,
    armDue,
    dispose() {
      disposed = true
      for (const [key, owner] of autonomyByProject) if (owner.persistDir === persistDir) autonomyByProject.delete(key)
      clearScheduleTimeout(dueTimer)
      dueTimer = undefined
    },
  }
}
