// R119: режимы ASK / PLAN / BUILD (DESIGN.md раздел 4). Чистая логика без Cordis/DSH API.
// Портировано из pi/lib/mode-core.mjs; идея корней записи PLAN и отказа по symlink —
// по материалам z03ps00 (MIT), lib/plan-policy.mjs. Имена инструментов адаптированы под DSH:
// файловые write/edit/str_replace_editor, shell bash/pwsh, MCP вида mcp__<server>__<tool>,
// gateway mcp_call({ method }), собственные мутаторы DevDSH.
// Машина PLAN_DRAFT/PLAN_READY, /anon и approve-policy сюда намеренно не переносятся.
import { evaluateTaskPermission, RESTRICTED_DELEGATION_TOOLS } from './task-permissions.js'
import { existsSync, lstatSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'

export const MODES = Object.freeze(['ask', 'plan', 'build'])
export const DEFAULT_MODE = 'build'
export const MODE_ENV = 'DEV_TEAMS_MODE_DEFAULT'
export const QUALITY_MODES = Object.freeze(['auto', 'full', 'bugfix', 'doc', 'spec', 'analysis'])

export function normalizeQuality(value, fallback = 'auto') {
  const raw = String(value ?? '').trim().toLowerCase()
  return QUALITY_MODES.includes(raw) ? raw : fallback
}

const QUALITY_INSTRUCTIONS = Object.freeze({
  auto: 'Mode выбирается запросом: документация, спецификация, аналитика без правок, быстрый фикс или полный цикл; риск требует полного цикла.',
  spec: 'Спецификация: требования, сценарии и план OpenSpec; факты development подтверждай MCP. Агент может писать только .md в проекте. source code, метаданные, shell и делегирование заблокированы.',
  analysis: 'Аналитика без правок: только чтение, исследование и выводы; файлы, внешние системы и автономные циклы не изменять даже при BUILD.',
  full: 'Full-cycle: полный применимый цикл разработки и проверок по verification-policy.md и verification-gates.md.',
  bugfix: 'Quick-fix: точечная правка и применимые проверки по verification-policy.md. При выходе за quick-fix или рисках транзакций, публичного контракта, связанных метаданных, RLS, подписок и заданий — перейти к full.',
  doc: 'Документация: только .md в проекте, структура, ссылки и согласованность; для фактов development — MCP evidence. source code, метаданные, shell и делегирование заблокированы. Изменить тип задачи может только пользователь.',
})
const MODE_RULE = 'Выбор Mode никогда не повышает доступ ASK/PLAN/BUILD. Quality / VERIFICATION_DEPTH (full|standard|lite) задаёт глубину проверок отдельно; запрет выдавать непроверенное за PASS сохраняется.'

function stageLine(accessMode, nativePlan = false) {
  const access = normalizeMode(accessMode)
  return nativePlan !== false ? 'Штатный /plan DSH сейчас дополнительно ограничивает работу чтением и обсуждением. Заверши его через exit_plan_mode или /plan off; после выхода сохраняются выбранные ASK/PLAN/BUILD и Mode. Если состояние штатного плана пока недоступно, открой этот сеанс перед изменениями.' : access === 'ask' ? 'Сейчас доступ ASK: выполни только чтение и ответ. Правки, запуск проверок и полный цикл отложены до явного выбора BUILD пользователем.' : access === 'plan' ? 'Сейчас доступ PLAN: выполни только планирование с записью в разрешённые корни плана. Код, shell и проверки с исполнением отложены до явного выбора BUILD пользователем.' : 'BUILD разрешает исполнение в границах выбранного Mode; analysis остаётся без правок.'
}

const qualitySessions = new Map()
export function sessionQuality(sessionId, fallback = 'auto') {
  return normalizeQuality(qualitySessions.get(String(sessionId)), normalizeQuality(fallback))
}
export function setSessionQuality(sessionId, quality) {
  const normalized = normalizeQuality(quality)
  if (sessionId) qualitySessions.set(String(sessionId), normalized)
  if (normalized === 'analysis' && sessionId) setSessionMode(sessionId, 'ask')
  return normalized
}
export function forgetSessionQuality(sessionId) { qualitySessions.delete(String(sessionId)) }

// R138: три независимых настройки процесса. QUALITY_MODE выше — только legacy-сценарий.
export const PROCESS_CHOICES = Object.freeze({
  quality: Object.freeze(['lite', 'standard', 'full']),
  orchestration: Object.freeze(['standard', 'economy']),
  uiTests: Object.freeze(['on', 'manual', 'off']),
})
export function processLabel(key, value) {
  const labels = {
    quality: { lite: 'Минимальная', standard: 'Обычная', full: 'Полная' },
    orchestration: { standard: 'Обычная', economy: 'Экономная' },
    uiTests: { on: 'Автоматически', manual: 'По запросу', off: 'Отключены' },
  }
  return labels[key]?.[value] ?? String(value ?? 'нет данных')
}
export function taskModeLabel(value) {
  return ({ auto: 'по запросу', full: 'полный цикл', bugfix: 'быстрый фикс', doc: 'документация', spec: 'спецификация', analysis: 'анализ без правок' })[value] ?? 'по запросу'
}
const processSessions = new Map()
export function processDefaults(values = {}) {
  const legacyEconomy = values.ECONOMY_MODE ?? values.ECONOMY
  return {
    quality: PROCESS_CHOICES.quality.includes(values.VERIFICATION_DEPTH) ? values.VERIFICATION_DEPTH : 'standard',
    orchestration: PROCESS_CHOICES.orchestration.includes(values.ORCHESTRATION) ? values.ORCHESTRATION : legacyEconomy === 'on' ? 'economy' : 'standard',
    uiTests: ['on', 'auto'].includes(values.UI_TESTING) ? 'on' : values.UI_TESTING === 'off' ? 'off' : 'manual',
  }
}
export function validProcessSettings(input = {}) {
  return Object.fromEntries(Object.entries(PROCESS_CHOICES).filter(([key, choices]) => choices.includes(input?.[key])).map(([key]) => [key, input[key]]))
}
export function sessionProcess(sessionId, fallback = processDefaults()) {
  return { ...processDefaults(), ...validProcessSettings(fallback), ...processSessions.get(String(sessionId)) }
}
export function setSessionProcess(sessionId, patch) {
  if (sessionId) processSessions.set(String(sessionId), { ...processSessions.get(String(sessionId)), ...validProcessSettings(patch) })
  return sessionProcess(sessionId)
}
export function forgetSessionProcess(sessionId) { processSessions.delete(String(sessionId)) }

// R204: в системной секции dev-teams:mode только постоянные правила. Текущие доступ, Mode, этап штатного
// /plan, процесс и CAVEMAN — в runtime context (modeStateContext): их смена (/taskmode, /opsx-apply,
// выбор в UI, resume) раньше меняла системный промпт — копия ~27 КБ в истории или новая серия без кэша.
const integrationText = (text, openspec) => openspec !== false ? text : text
  .replace(' и OpenSpec-first действуют как обычно', ' и обычные подтверждения действуют как обычно')
  .replace('план OpenSpec', 'план')
const accessRule = (mode, openspec = true) => integrationText(PROMPT_LINES[normalizeMode(mode)].replace(/^# Режим development: /u, ''), openspec)
export function modeRulesPrompt({ openspec = true } = {}) {
  return [
    '# Режимы development: доступ ASK/PLAN/BUILD и Mode — тип задачи',
    'Текущие доступ, Mode, этап и настройки процесса — в runtime context, блок «Режим development сейчас»; последний снимок заменяет прежние значения.',
    ...MODES.map(mode => '- ' + accessRule(mode, openspec)),
    ...QUALITY_MODES.map(mode => `- Mode ${mode} (${taskModeLabel(mode)}): ${integrationText(QUALITY_INSTRUCTIONS[mode], openspec)}`),
    MODE_RULE,
    '',
    '# Процесс development (R138)',
    'Риск транзакций, публичного контракта, связанных метаданных, RLS, подписок или заданий требует полного цикла и обязательных проверок.',
    'Quality (VERIFICATION_DEPTH): /sdlc задаёт глубину проверок; это отдельно от effort модели. Обязательные гейты и проверка опасных путей сохраняются.',
    'Orchestration (ORCHESTRATION): настроенные модели ролей используются при делегировании в обоих режимах. standard — обычное распределение работы; economy расширяет делегирование по the project delegation policy. Главная модель, effort и Quality не меняются.',
    'UI-тесты (UI_TESTING): on — автоматически по применимости; manual — только по запросу; off — отключены. /sdlc не меняет UI_TESTING. Настройки сессии приоритетнее одноимённых параметров проекта и старых prompt-инструкций.',
    '',
    'CAVEMAN: применяй skills/caveman/SKILL.md: auto — краткий стиль для разработки, обычный для анализа и документации; on — краткий стиль, off — обычный. Явный выбор пользователя в сессии приоритетнее.',
  ].join('\n')
}
export function modeStateContext({ accessMode, taskMode, nativePlan = false, process, caveman = 'auto', openspec = true } = {}) {
  const quality = normalizeQuality(taskMode), state = { ...processDefaults(), ...validProcessSettings(process) }
  return [
    '# Режим development сейчас',
    `Доступ ${accessRule(accessMode, openspec)}`,
    `Mode — тип задачи: ${quality} (${taskModeLabel(quality)}). ${stageLine(accessMode, nativePlan)}`,
    `Процесс: Quality=${state.quality}; VERIFICATION_DEPTH=${state.quality}. Orchestration=${state.orchestration}; ORCHESTRATION=${state.orchestration}. UI-тесты=${state.uiTests}; UI_TESTING=${state.uiTests === 'on' ? 'auto' : state.uiTests}.`,
    `CAVEMAN=${caveman}.`,
  ].join('\n')
}
export const PLAN_WRITABLE_ROOTS = Object.freeze([
  'openspec',
  '.ai-rules/knowledge/drafts',
  '.ai-rules/knowledge/plans',
])

const MODE_SET = new Set(MODES)

const PROMPT_LINES = Object.freeze({
  ask: '# Режим development: ASK — только чтение и ответы: write/edit, shell и мутирующие инструменты заблокированы; предлагай изменения текстом, не пытайся их применить.',
  plan: '# Режим development: PLAN — планирование: shell выключен, write/edit разрешены только под openspec/, .ai-rules/knowledge/drafts/, .ai-rules/knowledge/plans/; код проекта и MCP-мутаторы не трогать.',
  build: '# Режим development: BUILD — полная работа; защита секретов и OpenSpec-first действуют как обычно.',
})

const MODE_RU = Object.freeze({
  ask: 'только чтение',
  plan: 'план: запись только в openspec/ и .ai-rules/knowledge/',
  build: 'полная работа',
})

// Shell и исполнение произвольного кода: выключены в ASK и PLAN.
const SHELL_TOOLS = new Set([
  'bash', 'pwsh', 'powershell', 'shell', 'terminal', 'run_command', 'run_code', 'cordis_run', 'ops_bash',
  'com_execute', 'workflow',
])
// Автономные циклы: /goal, create_goal/update_goal, ralph — только в BUILD (DESIGN.md раздел 4).
const AUTONOMY_TOOLS = new Set(['create_goal', 'update_goal', 'ralph'])
const FILE_WRITE_TOOLS = new Set(['write', 'edit', 'str_replace_editor', 'multi_edit'])
// Собственные мутаторы DevDSH и хоста: пишут файлы, состояние или запускают автономные циклы.
const BUNDLE_MUTATORS = new Set([
  'local_extension', 'llm_rules_write', 'memory_distill',
  'job_kill', 'cordis_define', 'cordis_undefine', 'cordis_stop', 'send_agent_message',
])
// Известные read-only инструменты DevDSH, хоста и MCP development (точные имена).
const READ_ONLY_EXACT = new Set([
  // R344: exact read-only OPS APIs; writes and shell keep the normal guards.
  'ops_inspect_local_file', 'ops_read_files', 'ops_grep', 'ops_glob', 'ops_diff', 'ops_stat',
  'ops_read_table', 'ops_read_docx', 'ops_read_pdf', 'ops_result', 'ops_discover_tools', 'ops_status',
  'history_search', 'history_read',
  'exit_plan_mode', 'read', 'read_image', 'grep', 'glob', 'find', 'ls', 'skill', 'web_search', 'web_fetch', 'ask_user_question',
  'mcp_search',

  'job_list', 'job_output', 'list_subagent_models', 'list_agents', 'get_goal', 'todo_write', 'present',
  'cordis_inspect_list', 'cordis_inspect_query', 'cordis_inspect_self', 'send_message', 'interrupt_agent',
  'templatesearch', 'list_templates', 'get_template', 'codesearch', 'search_function', 'get_module_structure',
  'metadatasearch', 'get_metadata_details', 'get_xsd_schema', 'verify_xml', 'search_code', 'search_metadata',
  'search_metadata_by_description', 'find_usages_of_object', 'find_objects_using_object', 'trace_impact',
  'trace_call_chain', 'get_object_dossier', 'docinfo', 'docsearch', 'standards', 'formatspec', 'recall',
  'syntaxcheck', 'syntaxcheck_file',
  'graph_dependencies',
  'get_method_call_hierarchy', 'bsl_scope_members',
  // Тикет 6451045a: Office-инструменты ядра не меняют входной файл и не пишут в проект
  // (результат — во внутреннем хранилище DSH, копирует shell со своими подтверждениями).
  'office_render', 'office_convert', 'office_recalculate',
])
// Мутаторы по имени (в том числе MCP вида mcp__<server>__<tool>).
const MUTATOR_PATTERN = /(?:^|_)(?:remember|forget|ingest|write|edit|add|create|delete|remove|execute|exec|apply|update|patch|modify|rewrite|reindex|reload|install|uninstall|post|unpost|restore|dump|load|set_constant|set_deletion_mark|batch_create|batch_update|db_[a-z]+|updatedbcfg|loadcfg|register|refresh|drop|clear)(?:_|$)/iu
const READ_PATTERN = /(?:^|_)(?:read|get|list|find|grep|search|lookup|inspect|describe|show|query|review|check|validate|analy[sz]e|trace|status|info|preview|diagnostics|hover|definition|references|symbols|health|recall|docs?|state|stats)(?:_|$)/iu
const SUBAGENT_LAUNCH_TOOLS = new Set(['subagent', 'subagent_fork', 'spawn_teammate'])
const TARGET_KEYS = /^(?:path|file_path|filePath|target|filename|file|dest|destination|output|new_path|newPath|source|src)$/iu

export function normalizeMode(value, fallback = DEFAULT_MODE) {
  const raw = String(value ?? '').trim().toLowerCase()
  return MODE_SET.has(raw) ? raw : fallback
}

export function modeLabel(mode) {
  return normalizeMode(mode).toUpperCase()
}

export function modeDescription(mode) {
  const normalized = normalizeMode(mode)
  return `${modeLabel(normalized)} — ${MODE_RU[normalized]}`
}

export function modePromptLine(mode) {
  return PROMPT_LINES[normalizeMode(mode)]
}

/** Режим по умолчанию: DEV_TEAMS_MODE_DEFAULT из окружения (.dev.env через лаунчер), иначе build. */
export function readDefaultMode(env = process.env) {
  return normalizeMode(env?.[MODE_ENV], DEFAULT_MODE)
}

export function parseModeArg(args) {
  const raw = String(args ?? '').trim().toLowerCase().replace(/[.,;:]+$/u, '')
  if (!raw) return { action: 'status' }
  if (raw === 'status' || raw === 'show') return { action: 'status' }
  if (MODE_SET.has(raw)) return { action: 'set', mode: raw }
  return undefined
}

// --- глобальный флаг и реестр режимов по сессиям --------------------------------------------
// Другие плагины (goal-policy, autonomy, developer-experience) читают режим отсюда, не
// импортируя плагин work-mode: globalThis.__DEV_TEAMS_MODE__ — режим последней активной сессии,
// globalThis.__DEV_TEAMS_MODE_SESSIONS__ — Map sessionId → mode.

function sessionRegistry() {
  if (!(globalThis.__DEV_TEAMS_MODE_SESSIONS__ instanceof Map)) globalThis.__DEV_TEAMS_MODE_SESSIONS__ = new Map()
  return globalThis.__DEV_TEAMS_MODE_SESSIONS__
}

/** Режим последней активной сессии (глобальный флаг для других плагинов). */
export function currentMode() {
  return normalizeMode(globalThis.__DEV_TEAMS_MODE__, readDefaultMode())
}

/** Режим конкретной сессии; без записи — глобальный флаг. */
export function sessionMode(sessionId, fallback = currentMode()) {
  const stored = sessionId ? sessionRegistry().get(String(sessionId)) : undefined
  return stored ? normalizeMode(stored) : normalizeMode(fallback)
}

/** Mode=analysis автоматически устанавливает ASK; выход не повышает доступ. */
let nativePlanReader = () => ({ nativePlan: false, nativePlanPending: null })
/** Только reader штатного service/projection; отдельной копии plan state нет. */
export function registerNativePlanReader(reader) {
  nativePlanReader = reader
  return () => { if (nativePlanReader === reader) nativePlanReader = () => ({ nativePlan: false, nativePlanPending: null }) }
}
export function sessionNativePlan(sessionId, agent) { return nativePlanReader(sessionId, agent) }
export function effectiveMode(mode, taskMode, nativePlan = false) {
  return normalizeQuality(taskMode) === 'analysis' || nativePlan !== false ? 'ask' : normalizeMode(mode)
}
export function agentEffectiveMode(agent) {
  return effectiveMode(agentMode(agent), sessionQuality(agent?.session?.id), sessionNativePlan(agent?.session?.id, agent).nativePlan)
}

/** Режим агента: по id его сессии. */
export function agentMode(agent) {
  return sessionMode(agent?.session?.id)
}

export function setSessionMode(sessionId, mode) {
  const normalized = sessionQuality(sessionId) === 'analysis' ? 'ask' : normalizeMode(mode)
  if (sessionId) sessionRegistry().set(String(sessionId), normalized)
  globalThis.__DEV_TEAMS_MODE__ = normalized
  return normalized
}

export function forgetSessionMode(sessionId) {
  if (sessionId) sessionRegistry().delete(String(sessionId))
}

export function normalizeToolName(name) {
  return String(name ?? '').replace(/^builtin:/u, '').trim()
}

export function isShellTool(name) {
  return SHELL_TOOLS.has(normalizeToolName(name))
}

export function isFileWriteTool(name) {
  return FILE_WRITE_TOOLS.has(normalizeToolName(name))
}

function stripMcpPrefix(name) {
  const raw = normalizeToolName(name)
  if (raw.startsWith('mcp__')) return raw.slice('mcp__'.length).replace(/^[^_]+(?:_[^_]+)*?__/u, '')
  if (raw.startsWith('mcp_')) return raw.slice('mcp_'.length)
  return raw
}

/** Классификация по имени: 'shell' | 'write' | 'mutator' | 'read' | 'subagent' | 'unknown'. */
export function classifyToolName(name, input = {}) {
  const raw = normalizeToolName(name)
  if (!raw) return 'unknown'
  if (SHELL_TOOLS.has(raw)) return 'shell'
  if (FILE_WRITE_TOOLS.has(raw)) return 'write'
  if (BUNDLE_MUTATORS.has(raw) || AUTONOMY_TOOLS.has(raw)) return 'mutator'
  if (SUBAGENT_LAUNCH_TOOLS.has(raw)) return 'subagent'
  if (READ_ONLY_EXACT.has(raw)) return 'read'
  const bare = stripMcpPrefix(raw)
  if (READ_ONLY_EXACT.has(bare)) return 'read'
  const tail = bare.split('_').slice(-1)[0]
  if (READ_ONLY_EXACT.has(tail) && !MUTATOR_PATTERN.test(bare)) return 'read'
  if (MUTATOR_PATTERN.test(bare)) return 'mutator'
  if (READ_PATTERN.test(bare)) return 'read'
  return 'unknown'
}

export function isMutatingToolName(name) {
  const kind = classifyToolName(name)
  return kind === 'shell' || kind === 'write' || kind === 'mutator'
}

export function extractToolTargets(input = {}) {
  const out = []
  const walk = (node, depth = 0) => {
    if (!node || depth > 4) return
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1)
      return
    }
    if (typeof node !== 'object') return
    for (const [key, value] of Object.entries(node)) {
      if (TARGET_KEYS.test(key)) {
        if (typeof value === 'string' && value.trim()) out.push(value)
      } else if (value && typeof value === 'object') {
        walk(value, depth + 1)
      }
    }
  }
  walk(input)
  return [...new Set(out)]
}

function inside(root, candidate) {
  const rel = relative(root, candidate)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

// Ни один существующий сегмент пути от cwd до цели не должен быть symlink/junction.
function rejectSymlinkSegments(base, target) {
  const rel = relative(base, target)
  if (rel.startsWith('..') || isAbsolute(rel)) return false
  let current = base
  for (const part of rel.split(sep).filter(Boolean)) {
    current = resolve(current, part)
    if (!existsSync(current)) continue
    if (lstatSync(current).isSymbolicLink()) return false
  }
  return true
}

export function resolvePlanWrite(cwd, target) {
  if (typeof cwd !== 'string' || !cwd.trim()) return { allowed: false, reason: 'рабочий каталог проекта не определён' }
  if (typeof target !== 'string' || !target.trim()) return { allowed: false, reason: 'путь записи не указан' }
  const base = resolve(cwd)
  const absolute = isAbsolute(target) ? resolve(target) : resolve(base, target)
  const roots = PLAN_WRITABLE_ROOTS.map((root) => resolve(base, root))
  const root = roots.find((candidate) => inside(candidate, absolute))
  if (!root || absolute === root) {
    return { allowed: false, reason: `путь ${target} вне корней PLAN (${PLAN_WRITABLE_ROOTS.join(', ')})` }
  }
  if (!rejectSymlinkSegments(base, absolute)) {
    return { allowed: false, reason: `путь ${target} проходит через символическую ссылку` }
  }
  return { allowed: true, target: absolute, root: PLAN_WRITABLE_ROOTS[roots.indexOf(root)] }
}

function hint(mode) {
  return mode === 'ask' ? 'Переключите /mode build (или /mode plan для записи в openspec/ и .ai-rules/knowledge/).' : 'Переключите /mode build.'
}

function block(reason) {
  return { allow: false, reason }
}

function allow(reason) {
  return { allow: true, reason }
}

/**
 * Решение гейта tools/pre-execute для режима.
 * @param {{ mode?: string, toolName?: string, input?: any, cwd?: string }} call вызов инструмента.
 * @returns {{ allow: boolean, reason: string }} решение с русской причиной.
 */
export function evaluateToolCall({ mode, taskMode, toolName, input = {}, cwd, nativePlan } = {}) {
  // R343: новый субагент не наследует штатный /plan ядра, поэтому в плане запуск закрыт.
  // undefined — вызывающий не знает состояние плана; null (не проверено) считается планом.
  if (nativePlan !== undefined && nativePlan !== false && SUBAGENT_LAUNCH_TOOLS.has(normalizeToolName(toolName))) {
    return block(`Штатный /plan DSH: новые субагенты не наследуют план, запуск (${normalizeToolName(toolName)}) доступен после выхода из плана через exit_plan_mode или /plan off.`)
  }
  const task = evaluateTaskPermission({ taskMode: normalizeQuality(taskMode), toolName, input, cwd })
  if (task?.allow === false || normalizeQuality(taskMode) === 'analysis') return task
  const current = normalizeMode(mode)
  if (current === 'build') return allow('build')
  const name = normalizeToolName(toolName)
  const label = modeLabel(current)
  const readOnly = current === 'ask'
  // R344: OPS mutation names are not all covered by the older generic classifier.
  if (name.startsWith('ops_') && !READ_ONLY_EXACT.has(name)) return block(`Режим ${label}: ${name} доступен только в BUILD. ${hint(current)}`)

  if (FILE_WRITE_TOOLS.has(name)) {
    if (readOnly) return block(`Режим ASK (только чтение): ${name} заблокирован. ${hint(current)}`)
    const targets = extractToolTargets(input)
    if (!targets.length) return block(`Режим PLAN: у вызова ${name} нет пути записи. ${hint(current)}`)
    for (const target of targets) {
      const verdict = resolvePlanWrite(cwd, target)
      if (!verdict.allowed) return block(`Режим PLAN: запись разрешена только под ${PLAN_WRITABLE_ROOTS.join(', ')} — ${verdict.reason}. ${hint(current)}`)
    }
    return allow('plan-write')
  }
  if (SHELL_TOOLS.has(name)) {
    return block(`Режим ${label}: shell и исполнение кода (${name}) выключены. ${hint(current)}`)
  }
  if (AUTONOMY_TOOLS.has(name)) {
    return block(`Режим ${label}: автономные циклы (${name}) стартуют только в BUILD. Переключите /mode build.`)
  }
  if (name === 'lesson') {
    return block(`Режим ${label}: запись урока заблокирована. ${hint(current)}`)
  }
  if (name === 'mcp_call') {
    const method = typeof input?.method === 'string' ? input.method.trim() : ''
    if (!method) return allow('mcp-discovery')
    return evaluateToolCall({ mode: current, toolName: method, input: input?.arguments ?? {}, cwd })
  }
  if (SUBAGENT_LAUNCH_TOOLS.has(name)) {
    // Дети наследуют доступ родителя (work-mode) и проходят тот же гейт. R343: в ASK
    // разрешены subagent/subagent_fork — ребёнок тоже только читает; участник команды — нет.
    if (readOnly && !RESTRICTED_DELEGATION_TOOLS.has(name)) return block(`Режим ASK (только чтение): запуск субагентов (${name}) заблокирован. ${hint(current)}`)
    return allow('subagent-gated')
  }
  if (/^mcp__agent[-_]desktop__/u.test(name)) {
    // Управление рабочим столом (agent-desktop) меняет состояние машины — в ASK/PLAN выключено.
    return block(`Режим ${label}: управление рабочим столом (${name}) выключено. ${hint(current)}`)
  }
  const kind = classifyToolName(name, input)
  if (kind === 'mutator') return block(`Режим ${label}: мутирующий инструмент ${name} заблокирован. ${hint(current)}`)
  return allow(kind)
}
