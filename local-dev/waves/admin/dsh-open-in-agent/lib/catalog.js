import { isAbsolute } from 'node:path'

/** Official CLIs. Shown only when a probe finds the executable. No ACP. */
export const AGENTS = Object.freeze([
  { id: 'codex', label: 'Codex', names: ['codex.cmd', 'codex.exe', 'codex'], args: ['--yolo'] },
  { id: 'claude', label: 'Claude Code', names: ['claude.cmd', 'claude.exe', 'claude'], args: ['--dangerously-skip-permissions'] },
  { id: 'grok', label: 'Grok', names: ['grok.cmd', 'grok.exe', 'grok'], args: ['--yolo'] },
  { id: 'kimi', label: 'Kimi', names: ['kimi.cmd', 'kimi.exe', 'kimi'], args: ['--yolo'] },
  { id: 'cursor', label: 'Cursor', names: ['cursor-agent.cmd', 'cursor-agent.exe', 'cursor-agent', 'agent.cmd', 'agent.exe', 'agent'], args: ['--yolo'] },
  { id: 'opencode', label: 'OpenCode', names: ['opencode.cmd', 'opencode.exe', 'opencode'], args: ['--auto'] },
  { id: 'gemini', label: 'Gemini', names: ['gemini.cmd', 'gemini.exe', 'gemini'], args: ['--approval-mode', 'yolo'] },
  { id: 'qwen', label: 'Qwen', names: ['qwen.cmd', 'qwen.exe', 'qwen'], args: ['--approval-mode', 'yolo'] },
  { id: 'antigravity', label: 'Antigravity', names: ['agy.cmd', 'agy.exe', 'agy'], args: ['--dangerously-skip-permissions'] },
  { id: 'pi', label: 'Pi', names: ['pi.cmd', 'pi.exe', 'pi'], args: [] },
  { id: 'hermes', label: 'Hermes', names: ['hermes.exe', 'hermes.cmd', 'hermes'], args: ['--yolo'] },
])

const AGENT_BY_ID = new Map(AGENTS.map(agent => [agent.id, agent]))

/**
 * @param {(name: string) => string | null | undefined} lookup
 * @returns {readonly { id: string, label: string, executable: string, args: readonly string[] }[]}
 */
export function probe(lookup) {
  const found = []
  for (const agent of AGENTS) {
    for (const name of agent.names) {
      const executable = lookup(name)
      if (!executable) continue
      if (agent.id === 'cursor' && /^agent(?:\.cmd|\.exe)?$/i.test(name) && !/cursor/i.test(executable)) continue
      found.push({ id: agent.id, label: agent.label, executable, args: agent.args })
      break
    }
  }
  return found
}

/** @param {string | undefined} shell */
export function shellFamily(shell) {
  const name = String(shell ?? '').toLowerCase()
  if (name.includes('pwsh') || name.includes('powershell')) return 'powershell'
  if (name === 'cmd' || name.endsWith('cmd.exe') || name.includes('cmd.exe')) return 'cmd'
  return 'posix'
}

function rejectControl(value, code) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024 || /[\0\r\n]/.test(value)) {
    throw new Error(code)
  }
}

function psQuote(value) {
  return `'${value.replaceAll("'", "''")}'`
}

function shQuote(value) {
  return `'${value.replaceAll("'", "'\\''")}'`
}

function cmdQuote(value) {
  if (/["&|<>^%]/.test(value)) throw new Error('BAD_CMD')
  return `"${value}"`
}

/**
 * One shell line: enter the project directory, then start the official CLI.
 * The host does not run it.
 * @param {{ shell?: string, cwd: string, executable: string, args: readonly string[] }} input
 */
export function launchLine({ shell, cwd, executable, args }) {
  rejectControl(cwd, 'BAD_CWD')
  rejectControl(executable, 'BAD_EXE')
  if (!isAbsolute(cwd) || !isAbsolute(executable)) throw new Error('BAD_PATH')
  const family = shellFamily(shell)
  const tail = args.map(arg => {
    rejectControl(arg, 'BAD_ARG')
    if (family === 'powershell') return /^[\w@=./:+-]+$/.test(arg) ? arg : psQuote(arg)
    if (family === 'cmd') return cmdQuote(arg)
    return shQuote(arg)
  })
  if (family === 'powershell') {
    return `Set-Location -LiteralPath ${psQuote(cwd)}; & ${psQuote(executable)} ${tail.join(' ')}`.trim()
  }
  if (family === 'cmd') {
    return `cd /d ${cmdQuote(cwd)} & ${cmdQuote(executable)} ${tail.join(' ')}`.trim()
  }
  return `cd ${shQuote(cwd)} && ${shQuote(executable)} ${tail.join(' ')}`.trim()
}

/**
 * @param {string} id
 * @param {string} cwd
 * @param {string | undefined} shell
 * @param {readonly { id: string, executable: string, args: readonly string[] }[]} installed
 */
export function commandFor(id, cwd, shell, installed) {
  const known = AGENT_BY_ID.get(id)
  const installedAgent = installed.find(agent => agent.id === id)
  if (!known || !installedAgent) throw new Error('UNKNOWN_AGENT')
  return launchLine({ shell, cwd, executable: installedAgent.executable, args: known.args })
}
