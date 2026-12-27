// R176: права выбранного типа задачи до исполнения инструментов агента.
import { lstatSync, realpathSync } from 'node:fs'
import { isAbsolute, parse, relative, resolve, sep } from 'node:path'

// Только проверенные контракты чтения. Имена вроде get_*/check_* сами по себе
// ничего не доказывают: сторонние инструменты по умолчанию не разрешены.
const READ_TOOLS = new Set([
  // R344: exact read-only OPS APIs; writes and shell keep the normal guards.
  'ops_inspect_local_file', 'ops_read_files', 'ops_grep', 'ops_glob', 'ops_diff', 'ops_stat',
  'ops_read_table', 'ops_read_docx', 'ops_read_pdf', 'ops_result', 'ops_discover_tools', 'ops_status',
  'history_search', 'history_read', 'present', 'review_comments',
  'read', 'read_image', 'grep', 'glob', 'find', 'ls', 'skill', 'web_search', 'web_fetch',
  'ask_user_question', 'exit_plan_mode', 'select_task_profile', 'capability_search', 'mcp_search', 'development_evidence',
  'job_list', 'job_output', 'list_subagent_models', 'list_agents', 'get_goal', 'todo_write', 'schedule_list',
  'cordis_inspect_list', 'cordis_inspect_query', 'cordis_inspect_self',
  // Тикет 6451045a: Office-инструменты ядра читают документ и пишут только во внутреннее хранилище DSH.
  'office_render', 'office_convert', 'office_recalculate',
])
const WRITE_TARGET = { write: 'file_path', edit: 'file_path', str_replace_editor: 'path' }
// R343: дочерний агент получает доступ и ограниченный тип задачи родителя
// (work-mode, task-tool-loading), поэтому запуск и переписка не расширяют права.
export const RESTRICTED_DELEGATION_TOOLS = new Set(['subagent', 'subagent_fork', 'send_message'])

export function taskPermission(taskMode) {
  return taskMode === 'analysis' ? 'read-only' : ['doc', 'spec'].includes(taskMode) ? 'markdown-only' : 'standard'
}

/** Reject aliases to non-MD files, Windows ADS/device paths and links. */
export function markdownWriteAllowed(cwd, target) {
  if (typeof cwd !== 'string' || !cwd.trim() || typeof target !== 'string' || !target) return false
  const lexical = target.replace(/\\/gu, '/')
  if (!/\.md$/iu.test(lexical) || /[\0-\x1f]/u.test(lexical) || lexical.startsWith('//')) return false
  const segments = lexical.replace(/^[a-z]:\//iu, '').split('/')
  if (segments.some(part => part !== '.' && (part === '..' || /[. ]$/u.test(part) || /[:*?"<>|]/u.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part)))) return false
  try {
    const base = realpathSync(cwd)
    const absolute = resolve(cwd, target)
    const rel = relative(base, absolute)
    if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) return false
    // Inspect every segment, including the project root, so a junction cannot
    // turn the accepted lexical .md into another file at dispatch time.
    let current = parse(absolute).root
    for (const part of absolute.slice(current.length).split(sep).filter(Boolean)) {
      current = resolve(current, part)
      let stat
      try { stat = lstatSync(current) } catch (error) { if (error.code === 'ENOENT') continue; throw error }
      if (stat.isSymbolicLink()) return false
      if (current === absolute && (!stat.isFile() || stat.nlink > 1 || !/\.md$/iu.test(realpathSync(current)))) return false
    }
    return true
  } catch { return false }
}

/** undefined means no task-specific restriction; all other results are final. */
export function evaluateTaskPermission({ taskMode, toolName, input = {}, cwd } = {}) {
  const policy = taskPermission(taskMode)
  if (policy === 'standard') return undefined
  const name = String(toolName ?? '').replace(/^builtin:/u, '').trim()
  const deny = () => ({ allow: false, reason: policy === 'read-only'
    ? 'Mode: анализ без правок — только чтение, доступ ASK. Для изменений пользователь должен выбрать другой тип задачи и затем доступ.'
    : 'Mode: документация/спецификация — разрешено только чтение и правка обычных .md внутри проекта. source code, метаданные, shell и неизвестные инструменты заблокированы; субагенты получают те же ограничения.' })
  const allow = () => ({ allow: true, reason: policy })
  // R202: exact Jira reads; a dedicated writer only owns OpenSpec ticket metadata.
  // R362: exact YouTrack MCP reads (search_issues/get_issue) are read-only like Jira/Bitrix24.
  // Task bookkeeping preserves the executor's access mode; delegation remains restricted.
  if (name === 'assistant_tasks') return ['list', 'projects', 'get', 'checkpoint', 'report'].includes(input.action) ? allow() : deny()
  // R392: мастер проекта — чтение настроек в любом типе задачи.
  // R290: дерево метаданных — чтение (поиск, страницы, раскрытие, загрузка индекса); выбор цели и выгрузки сохраняется — нет.
  if (name === 'str_replace_editor' && input.command === 'view') return allow()
  if (Object.hasOwn(WRITE_TARGET, name)) {
    if (policy === 'read-only') return deny()
    if (name === 'str_replace_editor' && !['create', 'str_replace', 'insert'].includes(input.command)) return deny()
    return markdownWriteAllowed(cwd, input[WRITE_TARGET[name]]) ? allow() : deny()
  }
  // Gateway accepts only a fully qualified method from its exact read catalog.
  // Nested dispatch is guarded again by the host; arbitrary method names fail closed.
  if (RESTRICTED_DELEGATION_TOOLS.has(name)) return allow()
  return READ_TOOLS.has(name) ? allow() : deny()
}
