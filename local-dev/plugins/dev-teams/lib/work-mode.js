/**
 * R119: режимы ASK / PLAN / BUILD (DESIGN.md раздел 4) на поверхности DSH.
 *
 * Что делает плагин:
 *
 *   1. `/mode ask|plan|build|status` — переключение и просмотр; режим хранится на сессию
 *      (Map sessionId → mode в mode-core.js) и дублируется в файл состояния проекта
 *      `<state>/work-mode/sessions.json`, поэтому переживает перезапуск хоста.
 *      Дочерние субагенты наследуют режим родителя (header.parentSession).
 *   2. Гейт `tools/pre-execute` ограничивает запись для ASK/PLAN.
 *      и dev-teams-mcp-first: в ASK блокируются write/edit/shell/мутаторы, в PLAN shell выключен,
 *      запись — только под openspec/, .ai-rules/knowledge/drafts/, .ai-rules/knowledge/plans/;
 *      BUILD ничего не добавляет; штатные подтверждения инструментов сохраняются.
 *   3. Секция системного промпта `dev-teams:mode` (order 5, сразу за dev-teams:contract): постоянные правила
 *      режимов; текущие значения сессии — runtime context `dev-teams:mode` (R204).
 *   4. Глобальный флаг для других плагинов: globalThis.__DEV_TEAMS_MODE__ = 'ask'|'plan'|'build'
 *      (режим последней активной сессии); goal-policy/autonomy читают его через mode-core.js.
 *
 * Значение по умолчанию — DEV_TEAMS_MODE_DEFAULT (build). Второго футера/статуса нет: поле «Режим»
 * добавлено в существующий снимок developer-experience (buildPreSendStatus).
 *
 * @module dev-teams-bundle/work-mode
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'

import {
  MODES, effectiveMode, registerNativePlanReader, sessionNativePlan,
  QUALITY_MODES,
  normalizeQuality,
  modeRulesPrompt,
  modeStateContext,
  sessionQuality,
  setSessionQuality,
  forgetSessionQuality,
  agentMode,
  currentMode,
  evaluateToolCall,
  forgetSessionMode,
  modeDescription,
  modeLabel,
  normalizeMode,
  parseModeArg,
  readDefaultMode,
  sessionMode,
  setSessionMode,
  PROCESS_CHOICES, processDefaults, validProcessSettings, sessionProcess, setSessionProcess, forgetSessionProcess, processLabel, taskModeLabel,
} from './mode-core.js'
import { resolveProjectStateDir } from './state-root.js'
import { loadRedactedDevEnv } from './devenv.js'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { featuresFor } from './project-presets.js'

/** Имя плагина Cordis. */
export const name = 'dev-teams-work-mode'

/** Команды, гейт инструментов и секция системного промпта. */
export const inject = ['commands', 'tools', 'systemPrompt']

/** Порядок секции: сразу за `dev-teams:contract` (4). */
const ORDER_MODE = 5
const MAX_STORED_SESSIONS = 64

function sessionCwd(agent, config = {}) {
  const cwd = agent?.session?.header?.cwd
  return typeof cwd === 'string' && cwd.trim() !== '' ? cwd : config.cwd ?? (config.devEnvPath ? dirname(config.devEnvPath) : process.cwd())
}

/** Путь файла состояния режимов проекта; null — состояние недоступно (каталога проекта нет). */
export function modeStatePath(cwd, stateRoot) {
  try {
    return join(resolveProjectStateDir(cwd, stateRoot), 'work-mode', 'sessions.json')
  } catch {
    return null
  }
}

export function readStoredModes(cwd, stateRoot) {
  const path = modeStatePath(cwd, stateRoot)
  if (!path || !existsSync(path)) return {}
  try {
    const data = JSON.parse(readFileSync(path, 'utf8'))
    const sessions = data && typeof data.sessions === 'object' && data.sessions !== null ? data.sessions : {}
    return Object.fromEntries(Object.entries(sessions).filter(([, mode]) => MODES.includes(mode)))
  } catch {
    return {}
  }
}

export function writeStoredMode(cwd, stateRoot, sessionId, mode) {
  const path = modeStatePath(cwd, stateRoot)
  if (!path || !sessionId) return false
  const sessions = readStoredModes(cwd, stateRoot)
  delete sessions[sessionId]
  sessions[sessionId] = normalizeMode(mode)
  const keys = Object.keys(sessions)
  for (const key of keys.slice(0, Math.max(0, keys.length - MAX_STORED_SESSIONS))) delete sessions[key]
  try {
    mkdirSync(dirname(path), { recursive: true })
    const temp = `${path}.${randomUUID()}.tmp`
    writeFileSync(temp, `${JSON.stringify({ schema: 'dev-teams-work-mode/v1', sessions }, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
    renameSync(temp, path)
    return true
  } catch {
    return false
  }
}

export function readStoredQualities(cwd, stateRoot) {
  const path = modeStatePath(cwd, stateRoot)
  try { return JSON.parse(readFileSync(join(dirname(path), 'quality.json'), 'utf8')).sessions ?? {} }
  catch { return {} }
}

function writeStoredQuality(cwd, stateRoot, sessionId, quality) {
  const path = modeStatePath(cwd, stateRoot)
  if (!path || !sessionId) return false
  try {
    const sessions = readStoredQualities(cwd, stateRoot)
    delete sessions[sessionId]
    sessions[sessionId] = normalizeQuality(quality)
    const keys = Object.keys(sessions).filter((key) => key !== '@default')
    for (const key of keys.slice(0, Math.max(0, keys.length - MAX_STORED_SESSIONS))) delete sessions[key]
    mkdirSync(dirname(path), { recursive: true })
    const target = join(dirname(path), 'quality.json')
    const temp = `${target}.${randomUUID()}.tmp`
    writeFileSync(temp, `${JSON.stringify({ sessions }, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
    renameSync(temp, target)
    return true
  } catch { return false }
}

export function updateSessionQuality(cwd, stateRoot, sessionId, quality) {
  if (!featuresFor({ cwd, sessionId }, { stateRoot }).full) throw new Error('PROJECT_PRESET_REQUIRES_FULL')
  if (!sessionId || !QUALITY_MODES.includes(quality)) throw new Error('QUALITY_INVALID')
  const keepAsk = quality === 'analysis' || readModeSettings(cwd, stateRoot, sessionId).taskMode === 'analysis'
  if (sessionId !== '@default') {
    setSessionQuality(sessionId, quality)
    if (keepAsk) setSessionMode(sessionId, 'ask')
  }
  const savedAccess = !keepAsk || writeStoredMode(cwd, stateRoot, sessionId, 'ask')
  const savedQuality = writeStoredQuality(cwd, stateRoot, sessionId, quality)
  return savedAccess && savedQuality
}

export function readStoredProcess(cwd, stateRoot) {
  try {
    const data = JSON.parse(readFileSync(join(dirname(modeStatePath(cwd, stateRoot)), 'process.json'), 'utf8'))
    return Object.fromEntries(Object.entries(data.sessions ?? {}).map(([id, state]) => [id, validProcessSettings(state)]))
  } catch { return {} }
}

export function readProcessSettings(cwd, stateRoot, sessionId, values = {}) {
  if (!featuresFor({ cwd, sessionId }, { stateRoot }).full) return processDefaults({})
  const stored = readStoredProcess(cwd, stateRoot)
  return sessionProcess(sessionId, { ...processDefaults(values), ...stored['@default'], ...stored[sessionId] })
}

export function updateSessionProcess(cwd, stateRoot, sessionId, patch) {
  if (!featuresFor({ cwd, sessionId }, { stateRoot }).full) throw new Error('PROJECT_PRESET_REQUIRES_FULL')
  const valid = validProcessSettings(patch)
  if (!sessionId || Object.keys(valid).length !== Object.keys(patch ?? {}).length || !Object.keys(valid).length) throw new Error('PROCESS_INVALID')
  if (sessionId !== '@default') setSessionProcess(sessionId, valid)
  try {
    const target = join(dirname(modeStatePath(cwd, stateRoot)), 'process.json')
    const sessions = readStoredProcess(cwd, stateRoot)
    const previous = sessions[sessionId]
    delete sessions[sessionId]
    sessions[sessionId] = { ...previous, ...valid }
    const keys = Object.keys(sessions).filter((key) => key !== '@default')
    for (const key of keys.slice(0, Math.max(0, keys.length - MAX_STORED_SESSIONS))) delete sessions[key]
    mkdirSync(dirname(target), { recursive: true })
    const temp = `${target}.${randomUUID()}.tmp`
    writeFileSync(temp, `${JSON.stringify({ schema: 'dev-teams-process/v1', sessions }, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
    renameSync(temp, target)
    return true
  } catch { return false }
}

/** Единый снимок для инструментов, команд и UI; чужая активная сессия не fallback. */
export function readModeSettings(cwd, stateRoot, sessionId, values = {}, fallback = readDefaultMode()) {
  const modes = readStoredModes(cwd, stateRoot), tasks = readStoredQualities(cwd, stateRoot)
  const full = featuresFor({ cwd, sessionId }, { stateRoot }).full
  const taskMode = full ? sessionQuality(sessionId, tasks[sessionId] ?? tasks['@default'] ?? values.QUALITY_MODE) : 'auto'
  // Старые сохранения analysis/build также сужаются до ASK до первого вызова.
  const accessMode = taskMode === 'analysis' ? 'ask' : sessionMode(sessionId, modes[sessionId] ?? modes['@default'] ?? values.DEV_TEAMS_MODE_DEFAULT ?? fallback)
  const native = sessionNativePlan(sessionId)
  return { accessMode, taskMode, ...native, effectiveMode: effectiveMode(accessMode, taskMode, native.nativePlan) }
}

export function updateSessionAccess(cwd, stateRoot, sessionId, mode) {
  if (!sessionId || !MODES.includes(mode)) throw new Error('MODE_INVALID')
  if (mode !== 'ask' && readModeSettings(cwd, stateRoot, sessionId).taskMode === 'analysis') throw new Error('ANALYSIS_REQUIRES_ASK')
  if (sessionId !== '@default') setSessionMode(sessionId, mode)
  return writeStoredMode(cwd, stateRoot, sessionId, mode)
}

/**
 * Смонтировать режимы.
 * @param {any} ctx контекст Cordis с сервисами commands, tools, systemPrompt.
 * @param {{ defaultMode?: string, devEnvPath?: string, stateRoot?: string, env?: NodeJS.ProcessEnv }} [config] строка патча.
 */
export function apply(ctx, config = {}) {
  const defaultMode = normalizeMode(config.defaultMode, readDefaultMode(config.env ?? process.env))
  const stateRoot = config.stateRoot
  const disposers = []
  const liveAgents = new Map()
  const service = (scope, name) => { try { return scope?.get?.(name) ?? scope?.[name] } catch { return undefined } }
  disposers.push(registerNativePlanReader((sessionId, suppliedAgent) => {
    if (!sessionId) return { nativePlan: false, nativePlanPending: null }
    const agent = suppliedAgent ?? liveAgents.get(sessionId) ?? service(ctx, 'agents')?.get?.(sessionId)
    const session = agent?.session ?? service(ctx, 'sessions')?.get?.(sessionId)
    const projections = service(agent?.ctx, 'sessionProjections') ?? service(ctx, 'sessionProjections')
    // Web presets isolate planMode; use the native registry's per-agent reader.
    const controller = (agent && service(ctx, 'agentPresets')?.serviceFor?.(agent, 'planMode')) ?? service(agent?.ctx, 'planMode') ?? service(ctx, 'planMode')
    if (!session) return { nativePlan: controller || projections?.registrations?.has('plan') ? null : false, nativePlanPending: null }
    const state = controller?.get?.(agent ?? { session }) ?? projections?.stateOf?.(session, 'plan')
    const pending = state?.pending ?? state?.running?.wanted ?? state?.wanted ?? null
    return { nativePlan: state?.active === true || pending === true, nativePlanPending: pending === null ? null : pending ? 'enter' : 'exit' }
  }))
  const valuesFor = (agent) => featuresFor(agent).full ? config.values?.(agent) ?? loadRedactedDevEnv(join(sessionCwd(agent, config), '.dev.env')).values : {}
  const defaultQuality = (agent) => readStoredQualities(sessionCwd(agent, config), stateRoot)['@default'] ?? valuesFor(agent).QUALITY_MODE ?? config.quality
  const modeFor = (agent) => readModeSettings(sessionCwd(agent, config), stateRoot, agent?.session?.id, { ...valuesFor(agent), QUALITY_MODE: defaultQuality(agent) }, defaultMode)
  const nativeNote = (agent) => modeFor(agent).nativePlan === false ? '' : modeFor(agent).nativePlan === null ? ' Штатный план DSH пока не проверен: откройте сессию перед изменениями.' : ' Штатный /plan DSH: пока только чтение; выход не меняет выбранные Mode и доступ.'
  const qualityFor = (agent) => modeFor(agent).taskMode
  const processFor = (agent) => readProcessSettings(sessionCwd(agent, config), stateRoot, agent?.session?.id, valuesFor(agent))
  if (!MODES.includes(globalThis.__DEV_TEAMS_MODE__)) globalThis.__DEV_TEAMS_MODE__ = defaultMode

  const persist = (agent, mode) => writeStoredMode(sessionCwd(agent, config), stateRoot, agent?.session?.id, mode)

  const restore = (agent) => {
    const sessionId = agent?.session?.id
    if (!sessionId) return defaultMode
    liveAgents.set(sessionId, agent)
    const parent = agent.session?.header?.parentSession
    const stored = readStoredModes(sessionCwd(agent, config), stateRoot)
    const inherited = parent ? sessionMode(parent, stored[parent] ?? stored['@default'] ?? defaultMode) : undefined
    const mode = normalizeMode(stored[sessionId] ?? inherited ?? stored['@default'] ?? defaultMode, defaultMode)
    setSessionMode(sessionId, mode)
    const qualities = readStoredQualities(sessionCwd(agent, config), stateRoot)
    setSessionQuality(sessionId, featuresFor(agent).full ? qualities[sessionId] ?? (parent ? sessionQuality(parent, qualities[parent] ?? defaultQuality(agent)) : defaultQuality(agent)) : 'auto')
    if (qualityFor(agent) === 'analysis' && stored[sessionId] !== 'ask') writeStoredMode(sessionCwd(agent, config), stateRoot, sessionId, 'ask')
    const processState = readStoredProcess(sessionCwd(agent, config), stateRoot)
    const inheritedProcess = parent ? readProcessSettings(sessionCwd(agent, config), stateRoot, parent, valuesFor(agent)) : processState['@default']
    setSessionProcess(sessionId, { ...inheritedProcess, ...processState[sessionId] })
    // Fork получает снимок выбора родителя один раз; дальнейший resume не
    // должен подхватить изменённый выбор родителя или последней активной сессии.
    if (parent) {
      if (!stored[sessionId]) writeStoredMode(sessionCwd(agent, config), stateRoot, sessionId, modeFor(agent).accessMode)
      if (!qualities[sessionId]) writeStoredQuality(sessionCwd(agent, config), stateRoot, sessionId, qualityFor(agent))
      if (featuresFor(agent).full && !processState[sessionId]) updateSessionProcess(sessionCwd(agent, config), stateRoot, sessionId, processFor(agent))
    }
    return mode
  }

  // R201 D-11 (решение координатора, владелец может изменить): /profile — совместимый алиас
  // /mode: explore → ASK, plan → PLAN, build → BUILD. Отдельного профиля и блокировки записи в ИБ нет.
  const PROFILE_MODES = Object.freeze({ explore: 'ask', plan: 'plan', build: 'build' })
  for (const command of [
    { name: 'mode', description: 'Доступ ASK/PLAN/BUILD: ask — чтение, plan — запись только в openspec/ и .ai-rules/knowledge/, build — полная работа; status — текущий. Вид задачи — /taskmode (в Pi /mode — вид задачи)', hint: '[ask|plan|build|status]' },
    { name: 'profile', description: 'Совместимость: алиас /mode — explore = ASK, plan = PLAN, build = BUILD; status — текущий доступ', hint: '[explore|plan|build|status]', alias: true },
  ]) disposers.push(ctx.commands.register({
    name: command.name,
    description: command.description,
    input: { hint: command.hint },
    recordInput: false,
    async handler(invocation) {
      const [rawFirstLine, ...lines] = String(invocation?.rawInput ?? invocation?.input ?? '').split(/\r?\n/u)
      const firstLine = command.alias ? PROFILE_MODES[rawFirstLine.trim().toLowerCase().replace(/[.,;:]+$/u, '')] ?? rawFirstLine : rawFirstLine
      const prefix = command.alias ? '/profile — алиас /mode. ' : ''
      const continuation = lines.join('\n').trim()
      const parsed = parseModeArg(firstLine)
      if (!parsed) return { kind: 'error', text: command.alias ? 'Использование: /profile explore|plan|build|status — то же, что /mode ask|plan|build|status' : 'Использование: /mode ask|plan|build|status' }
      const agent = invocation?.agent
      const sessionId = agent?.session?.id
      if (parsed.action === 'status') {
        const mode = modeFor(agent).accessMode
        return {
          kind: 'success',
          text: `${prefix}Доступ: ${modeLabel(mode)}.${nativeNote(agent)}${modeFor(agent).taskMode === 'analysis' ? ' Mode: анализ без правок — остаётся только чтение.' : ''}`,
          data: { mode, ...modeFor(agent), defaultMode, sessionId: sessionId ?? null },
        }
      }
      if (!sessionId) return { kind: 'error', text: 'Выберите сессию для изменения доступа.' }
      if (parsed.mode !== 'ask' && qualityFor(agent) === 'analysis') return { kind: 'error', text: 'Анализ без правок требует ASK. Сначала выберите другой /taskmode, затем явно задайте доступ.' }
      if (continuation && typeof agent.followup !== 'function') return { kind: 'error', text: 'Продолжение задачи недоступно в этой сессии.' }
      const mode = setSessionMode(sessionId, parsed.mode)
      const persisted = persist(agent, mode)
      if (continuation && !invocation.signal?.aborted) await agent.followup(createUserMessage({ content: [{ type: 'text', text: continuation }], source: { kind: 'user' } }))
      return {
        kind: 'success',
        text: `${prefix}Доступ: ${modeDescription(mode)}.${nativeNote(agent)}${modeFor(agent).taskMode === 'analysis' ? ' Mode: анализ без правок — остаётся только чтение.' : ''}${persisted ? '' : ' Сохранить на сессию не удалось: каталог проекта недоступен, режим действует до перезапуска.'}`,
        data: { mode, ...modeFor(agent), persisted, sessionId: sessionId ?? null },
      }
    },
  }))

  for (const row of [
    { name: 'sdlc', key: 'quality', description: 'Проверки: быстрые, стандартные (по умолчанию) или полные; отдельно от глубины рассуждений модели', hint: '[lite|standard|full|status]' },
    { name: 'economymode', key: 'orchestration', description: 'Оркестрация: обычная или экономная; настроенные модели используются в обоих вариантах', hint: '[standard|economy|on|off|status]' },
    { name: 'uitests', key: 'uiTests', description: 'Проверки интерфейса: автоматически, по запросу (по умолчанию) или отключены', hint: '[on|manual|off|status]' },
    { name: 'litemode', key: 'quality', description: 'Совместимость: on = /sdlc lite, off = /sdlc standard; UI-тесты не меняются', hint: '[on|off|lite|standard|full|status]' },
  ]) disposers.push(ctx.commands.register({
    name: row.name, description: row.description, input: { hint: row.hint }, recordInput: false,
    handler(invocation) {
      if (!featuresFor(invocation?.agent).full) return { kind: 'error', text: 'Расширенные параметры доступны только в development mode.' }
      let value = String(invocation?.rawInput ?? invocation?.input ?? '').trim().toLowerCase()
      const agent = invocation?.agent, sessionId = agent?.session?.id
      if (row.name === 'economymode') value = ({ on: 'economy', off: 'standard' })[value] ?? value
      if (row.name === 'litemode') value = ({ on: 'lite', off: 'standard' })[value] ?? value
      const status = (persisted) => {
        const state = processFor(agent)
        return { kind: 'success', text: `Проверки: ${processLabel('quality', state.quality)} (/sdlc). Оркестрация: ${processLabel('orchestration', state.orchestration)} (/economymode). Проверки интерфейса: ${processLabel('uiTests', state.uiTests)} (/uitests). Mode: ${taskModeLabel(qualityFor(agent))} (/taskmode); доступ ${modeLabel(modeFor(agent).accessMode)} не меняется.${persisted === undefined ? '' : persisted ? ' Сохранено для текущей сессии.' : ' Действует до перезапуска: сохранить состояние не удалось.'}`, data: { ...state, sessionId: sessionId ?? null, ...(persisted === undefined ? {} : { persisted }) } }
      }
      if (!value || value === 'status') return status()
      if (!PROCESS_CHOICES[row.key].includes(value)) return { kind: 'error', text: `Использование: /${row.name} ${row.hint}` }
      if (!sessionId) return { kind: 'error', text: 'Выберите сессию для изменения настроек процесса.' }
      return status(updateSessionProcess(sessionCwd(agent, config), stateRoot, sessionId, { [row.key]: value }))
    },
  }))

  for (const commandName of ['taskmode', 'quality']) disposers.push(ctx.commands.register({
    name: commandName,
    description: commandName === 'quality' ? 'Совместимость: алиас /taskmode — вид задачи. Глубина проверок — /sdlc (в Pi /quality — глубина проверок)' : 'Mode — тип задачи: документация, спецификация, анализ без правок, быстрый фикс, полный цикл или auto по запросу',
    input: { hint: '[auto|doc|spec|analysis|bugfix|full|status]' },
    recordInput: false,
    handler(invocation) {
      if (!featuresFor(invocation?.agent).full) return { kind: 'error', text: 'Типы задач доступны только в development mode. Используйте /mode ask|plan|build.' }
      const value = String(invocation?.rawInput ?? invocation?.input ?? '').trim().toLowerCase()
      const agent = invocation?.agent, sessionId = agent?.session?.id
      if (value && value !== 'status' && !QUALITY_MODES.includes(value)) return { kind: 'error', text: 'Использование: /taskmode auto|doc|spec|analysis|bugfix|full|status' }
      if (value && value !== 'status' && !sessionId) return { kind: 'error', text: 'Выберите сессию для изменения Mode.' }
      const persisted = value && value !== 'status' ? updateSessionQuality(sessionCwd(agent, config), stateRoot, sessionId, value) : undefined
      const state = modeFor(agent)
      return { kind: 'success', text: 'Mode: ' + taskModeLabel(state.taskMode) + nativeNote(agent) + '. Доступ: ' + modeLabel(state.accessMode) + '. ' + (state.taskMode === 'analysis' ? 'Только чтение; ASK установлен автоматически. Выход из анализа не повышает доступ. ' : state.accessMode !== 'build' ? 'Выполняется только доступный этап; реализация и исполнение проверок ждут BUILD. ' : '') + 'Глубина проверок (' + processLabel('quality', processFor(agent).quality) + ') не изменена; используйте /sdlc.' + (persisted === false ? ' Действует до перезапуска: сохранить не удалось.' : ''), data: { ...state, legacyTaskMode: state.taskMode, sessionId, ...(persisted === undefined ? {} : { persisted }) } }
    },
  }))

  // R204: секция system — постоянные правила; текущие доступ, Mode, этап /plan, процесс и CAVEMAN —
  // runtime context с тем же именем. Смена режима не меняет системный промпт и не сбрасывает кэш.
  disposers.push(ctx.systemPrompt.section({ name: 'dev-teams:mode', order: ORDER_MODE, text: context => {
    const features = featuresFor(context?.agent ?? context?.scope)
    return features.full ? modeRulesPrompt(features) : 'Соблюдай выбранный доступ: ASK — чтение и ответ; PLAN — планирование, запись только документов плана; BUILD — работа с обычными подтверждениями DSH. Смена пресета не повышает доступ.'
  } }))
  disposers.push(ctx.systemPrompt.context?.({
    name: 'dev-teams:mode',
    order: ORDER_MODE,
    text: (context) => {
      const agent = context?.agent, values = valuesFor(agent), state = modeFor(agent)
      if (!featuresFor(agent).full) return `Доступ: ${modeLabel(state.accessMode)}.${state.nativePlan !== false ? ' Штатный план DSH дополнительно ограничивает работу чтением.' : ''}`
      const caveman = ['on', 'off', 'auto'].includes(values.CAVEMAN_MODE ?? values.CAVEMAN) ? (values.CAVEMAN_MODE ?? values.CAVEMAN) : 'auto'
      return modeStateContext({ accessMode: state.accessMode, taskMode: state.taskMode, nativePlan: state.nativePlan, process: processFor(agent), caveman, openspec: featuresFor(agent).openspec })
    },
  }))

  const toolDenial = (exec) => {
    const { accessMode, effectiveMode: mode, taskMode, nativePlan } = modeFor(exec?.agent)
    const verdict = evaluateToolCall({
      mode, taskMode: nativePlan !== false ? 'analysis' : featuresFor(exec?.agent).full ? taskMode : undefined,
      toolName: exec?.name,
      input: exec?.arguments ?? {},
      cwd: sessionCwd(exec?.agent, config),
      nativePlan,
    })
    if (verdict.allow) return undefined
    return nativePlan !== false ? 'Штатный /plan DSH: только чтение до завершения плана; выбранный доступ ' + modeLabel(accessMode) + ' и Mode не меняются. Для выхода используйте /plan off или exit_plan_mode.' : verdict.reason
  }
  // Team host delivery does not execute a tool. Reuse the same policy before
  // dispatch, and persist the child's own snapshot before its first activation.
  ctx.provide('devTeamsWorkMode', {
    assertMessage(agent) {
      const reason = toolDenial({ agent, name: 'send_message', arguments: {} })
      if (reason) throw Object.assign(new Error(reason), { code: 'DEV_TEAMS_TEAM_MODE' })
    },
    assertLaunch(agent) {
      const reason = toolDenial({ agent, name: 'spawn_teammate', arguments: {} })
      if (reason) throw Object.assign(new Error(reason), { code: 'DEV_TEAMS_TEAM_MODE' })
    },
    prepareChild(parent, childId) {
      const cwd = sessionCwd(parent, config), state = modeFor(parent)
      const inherited = featuresFor(parent, { stateRoot })
      // A planned child must inherit its chat's composition, even if the
      // project's default changed since the lead was created.
      const modes = readStoredModes(cwd, stateRoot), qualities = readStoredQualities(cwd, stateRoot), processes = readStoredProcess(cwd, stateRoot)
      const saved = [
        modes[childId] !== undefined || writeStoredMode(cwd, stateRoot, childId, state.accessMode),
        qualities[childId] !== undefined || writeStoredQuality(cwd, stateRoot, childId, state.taskMode),
        !inherited.full || processes[childId] !== undefined || updateSessionProcess(cwd, stateRoot, childId, processFor(parent)),
      ]
      if (saved.some(value => !value)) throw Object.assign(new Error('Не удалось сохранить доступ участника команды; запуск отменён.'), { code: 'DEV_TEAMS_TEAM_MODE_PERSISTENCE' })
    },
    async assertContinuation(parent, childId) {
      const cwd = sessionCwd(parent, config)
      const access = readStoredModes(cwd, stateRoot)[childId], taskMode = readStoredQualities(cwd, stateRoot)[childId]
      if (!access || !taskMode) throw Object.assign(new Error('Сохранённые разрешения участника команды недоступны; продолжение отменено.'), { code: 'DEV_TEAMS_TEAM_MODE_SNAPSHOT' })
      const verdict = evaluateToolCall({ mode: access, taskMode, toolName: 'spawn_teammate', input: {}, cwd })
      if (!verdict.allow) throw Object.assign(new Error(verdict.reason), { code: 'DEV_TEAMS_TEAM_MODE' })
      const live = liveAgents.get(childId)
      if (live) this.assertLaunch(live)
      else {
        // The native query replays exactly this child's saved projection without
        // publishing an agent. Do not infer cold /plan from its parent's mode.
        const query = service(ctx, 'sessionQuery')
        if (!query?.observeSession) throw Object.assign(new Error('Сохранённое состояние штатного /plan участника недоступно; продолжение отменено.'), { code: 'DEV_TEAMS_TEAM_MODE_SNAPSHOT' })
        const observation = await query.observeSession(childId)
        try {
          if (observation.header.parentSession !== parent.session.id) throw Object.assign(new Error('Участник не принадлежит этой команде.'), { code: 'DEV_TEAMS_TEAM_MODE_SNAPSHOT' })
          const plan = observation.projections?.values?.plan
          if (!plan || plan.active || plan.pending) throw Object.assign(new Error('Штатный /plan участника активен или не проверен; холодное продолжение отменено.'), { code: 'DEV_TEAMS_TEAM_MODE' })
        } finally { observation[Symbol.dispose]() }
      }
    },
  })
  disposers.push(ctx.on('tools/pre-execute', async (exec, next) => {
    const reason = toolDenial(exec)
    return reason ? { kind: 'deny', reason } : next()
  }))
  // R176: окончательный монотонный guard ядра после всех policy-listeners.
  // Ни approval, ни чужой pre-execute listener не превращает deny в allow.
  if (typeof ctx.tools.guard !== 'function') throw new Error('R176_TOOL_GUARD_REQUIRED')
  disposers.push(ctx.tools.guard(toolDenial))

  disposers.push(ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    if (exec?.name !== 'exit_plan_mode' || result.isError || decision.kind !== 'accept') return decision
    const state = modeFor(exec.agent)
    const remaining = effectiveMode(state.accessMode, state.taskMode)
    const text = remaining === 'build' ? 'План принят. После штатного выхода действуют выбранные Mode и BUILD; обычные разрешения и подтверждения DSH сохраняются.' : 'План принят. Выход из штатного /plan не разрешает реализацию: сохраняются ' + modeLabel(state.accessMode) + ' и Mode «' + taskModeLabel(state.taskMode) + '». Продолжайте только разрешённый этап.'
    return { ...decision, content: [{ type: 'text', text }] }
  }))

  disposers.push(ctx.on('agent/created', ({ agent }) => { restore(agent) }))
  disposers.push(ctx.on('agent/disposed', ({ agent }) => { liveAgents.delete(agent?.session?.id); forgetSessionMode(agent?.session?.id); forgetSessionQuality(agent?.session?.id); forgetSessionProcess(agent?.session?.id) }))

  ctx.logger?.(name)?.info?.('dev-teams-work-mode: режим по умолчанию %s', modeLabel(defaultMode))
  return () => {
    for (const dispose of disposers.toReversed()) {
      try { dispose?.() } catch { /* уже снято */ }
    }
  }
}

export default { name, inject, apply }
