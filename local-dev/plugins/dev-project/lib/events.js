/** Translate live Session events into summaries without reading tool output or file bodies. */
import { options } from '../../dev-workspace/lib/project-presets.js'

const FILE_TOOLS = new Set(['write', 'edit', 'str_replace_editor', 'apply_patch'])
const COMMAND_TOOLS = new Set(['bash', 'pwsh', 'powershell'])
const TYPES = new Set(['tool/call', 'tool/result', 'user/message', 'turn/end', 'workspace/changes'])

function pathsFor(tool, args) {
  if (tool === 'str_replace_editor' && args.command === 'view') return []
  if (tool === 'apply_patch') {
    const patch = String(args.patch ?? args.input ?? args.diff ?? '')
    return [...patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gmu)].slice(0, 100).map(row => row[1].trim())
  }
  const path = args.path ?? args.file_path ?? args.filePath
  return typeof path === 'string' && path ? [path] : []
}

/** Match only registered Session members, including subagents through their parent.
 * @param ctx - Host services.
 * @param journal - The current profile's journal.
 * @returns A synchronous observer for the global session/event hook.
 */
export function journalObserver(ctx, journal) {
  const pending = new WeakMap()
  function observe(session, event) {
    const { type, data, time, seq } = event
    if (!TYPES.has(type)) return
    const child = session.header.origin === 'subagent'
    const sessionId = child ? session.header.parentSession : session.id
    const project = ctx.workspaceRegistry.list().find(w => w.sessionIds.includes(sessionId))
    if (!project || options(project.path).projectJournal !== true) {
      pending.delete(session)
      return
    }
    const add = (kind, text, tool) => journal.add(project.path, { at: time, sessionId, kind, text, tool, turn: data.turn })
    if (type === 'user/message') {
      if (child || !['user', 'retry'].includes(data.source?.kind)) return
      const text = data.content.filter(block => block.type === 'text').map(block => block.text).join(' ')
      add('prompt', text || 'Запрос без текста')
    } else if (type === 'tool/call') {
      const tool = data.name
      const command = COMMAND_TOOLS.has(tool)
      if (!command && !FILE_TOOLS.has(tool)) return
      let args
      try { args = JSON.parse(data.arguments) }
      catch (_invalidArguments) { return }
      if (!args || typeof args !== 'object') return
      if (command && typeof args.command === 'string') add('command', args.command, tool)
      const files = !command && !ctx.get('workspaceChanges') ? pathsFor(tool, args) : []
      if (!pending.has(session)) pending.set(session, new Map())
      pending.get(session).set(data.callId, { tool, files })
    } else if (type === 'tool/result') {
      const { toolCallId, isError } = data.message
      const calls = pending.get(session)
      const call = calls?.get(toolCallId)
      calls?.delete(toolCallId)
      if (isError) add('error', data.error?.reason || data.error?.code || 'Ошибка инструмента', call?.tool ?? data.message.toolName)
      else if (call) for (const path of call.files) add('file', path, call.tool)
    } else if (type === 'workspace/changes') {
      // The recorder publishes the summary just after session.append returns.
      queueMicrotask(() => {
        try {
          const summary = ctx.get('workspaceChanges')?.summary(session.id, seq)
          for (const file of summary?.files ?? []) add('file', file.display || file.path)
        } catch (error) {
          ctx.logger?.warn?.('Не удалось записать список изменённых файлов (%s)', error.code ?? error.name)
        }
      })
    } else if (type === 'turn/end') {
      pending.delete(session)
      if (data.reason.kind === 'error') {
        add('error', data.reason.error?.message || data.reason.error?.code || 'Ошибка хода')
      } else if (!child && data.reason.kind !== 'forked') {
        add('turn', data.reason.kind)
      }
    }
  }
  return (session, event) => {
    try { observe(session, event) }
    catch (error) { ctx.logger?.warn?.('Не удалось записать событие проекта (%s)', error.code ?? error.name) }
  }
}
