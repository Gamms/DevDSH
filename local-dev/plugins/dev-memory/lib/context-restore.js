import { CHECKPOINT_GUIDANCE } from './context-compaction.js'
import { featuresFor } from './project-presets.js'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { sessionProjectRoot } from './project-root.js'
import { RESTORE_KIND, rememberRead, restoreRecentFiles, retainedRestorePaths } from './recent-file-context.js'
import { readdirSync } from 'node:fs'
import { CONTINUITY_KIND, newContinuity, rememberInstruction, rememberSkillResult, rememberArtifacts, continuitySnapshot, retainedInstructionNames } from './skill-continuity.js'

export const name = 'dev-context-restore'

function surface(session) {
  const callIds = new Set(), receipts = []
  for (const seq of session.surface?.nodes ?? []) {
    const event = session.eventAt(seq)
    if (event?.type === 'tool/result') callIds.add(event.data?.message?.source?.callId)
    if (event?.type === 'user/message' && event.data?.source?.kind === RESTORE_KIND) receipts.push(event.data.source)
  }
  return { callIds, paths: retainedRestorePaths(receipts) }
}

export function apply(ctx, config = {}) {
  const states = new WeakMap()
  let promptNames = new Set()
  try { promptNames = new Set(readdirSync(new URL('../prompts/', import.meta.url)).filter(name => name.endsWith('.md')).map(name => name.slice(0, -3))) } catch { /* A missing optional prompts directory cannot break compaction. */ }
  const enabled = target => config.enabled !== false && process.env.DEVDSH_CONTEXT_RESTORE !== 'off' && featuresFor(target).enhancements
  const stateFor = agent => {
    const session = agent?.session
    const root = sessionProjectRoot(agent)
    if (!session || !root) return undefined
    let state = states.get(session)
    if (!state || state.root !== root) { state = { root, reads: [], continuity: newContinuity(), commands: new Map() }; states.set(session, state) }
    return state
  }
  ctx.on('tools/result', (exec, result) => {
    if (!enabled(exec.agent) || result?.isError) return
    const state = stateFor(exec.agent)
    if (!state) return
    rememberSkillResult(state.continuity, { toolName: exec.name, input: exec.arguments, content: result.content })
    rememberArtifacts(state.continuity, result)
    if (exec.name === 'read') rememberRead(state.reads, { root: state.root, cwd: exec.agent.session.header.cwd, path: exec.arguments?.file_path ?? exec.arguments?.path, callId: exec.rootCallId ?? exec.callId })
  })
  ctx.on('session/event', (session, event) => {
    if (event?.type === 'user/message' && event.data?.source?.kind === 'compact-checkpoint' && event.data.source.handoff) {
      const previous = states.get(session)
      if (previous) {
        previous.reads = []
        previous.continuity = newContinuity()
        previous.commands.clear()
        previous.pending = undefined
        previous.compacting = undefined
      }
      return
    }
    if (!enabled(session)) return
    const state = states.get(session) ?? stateFor({ session })
    if (!state) return
    if (event?.type === 'user/message' && event.data?.source?.kind === 'skill-invocation') rememberSkillResult(state.continuity, { content: event.data.content })
    if (event?.type === 'command/run' && promptNames.has(event.data?.name)) state.commands.set(event.data.commandId, event.data.name)
    if (event?.type === 'command/done') {
      const name = state.commands.get(event.data?.commandId)
      state.commands.delete(event.data?.commandId)
      if (name && event.data?.kind === 'success') rememberInstruction(state.continuity, { kind: 'prompt', name, text: event.data.text })
    }
    if (event?.type === 'compaction/start') {
      const active = surface(session)
      state.compacting = state.reads.filter(read => active.callIds.has(read.callId) || active.paths.has(process.platform === 'win32' ? read.path.toLowerCase() : read.path))
      state.pending = undefined
    }
    if (event?.type === 'compaction/end') {
      if (!event.data?.error) {
        const pending = new Map((state.pending ?? []).map(read => [read.path, read]))
        for (const read of state.compacting ?? []) pending.set(read.path, read)
        state.pending = [...pending.values()].slice(-5)
      }
      state.compacting = undefined
    }
  })
  const instruction = config.compactionInstruction ?? CHECKPOINT_GUIDANCE
  ctx.on('llm/stream', (options, next) => {
    if (options.purpose === 'compaction' && instruction && enabled(options)) {
      const last = options.messages.at(-1)
      if (last?.role === 'user') {
        options.messages = [...options.messages.slice(0, -1), {
          ...last,
          content: [...last.content, { type: 'text', text: instruction }],
        }]
      }
    }
    return next()
  }, { global: true })
  // Prepend wraps the compaction waterfall: restore only after its await next().
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (!enabled(payload.agent) || !decision || decision.kind === 'reject' || payload.signal?.aborted) return decision
    const state = stateFor(payload.agent)
    if (!state?.pending) return decision
    const reads = state.pending
    state.pending = undefined
    try {
      const retained = surface(payload.agent.session)
      const result = restoreRecentFiles(state.root, reads, { retainedCallIds: retained.callIds, retainedPaths: retained.paths })
      const messages = [...decision.messages]
      if (result.text) messages.push(createUserMessage({ content: [{ type: 'text', text: result.text }], source: { kind: RESTORE_KIND, form: 'recall', paths: result.entries.map(entry => entry.path) } }))
      const jobs = ctx.get?.('jobs')?.list(payload.agent.session.id)
      const retainedMessages = (payload.agent.session.surface?.nodes ?? []).map(seq => payload.agent.session.eventAt(seq)).filter(event => event?.type === 'user/message').map(event => event.data)
      const snapshot = continuitySnapshot(state.continuity, jobs, retainedInstructionNames([...retainedMessages, ...messages]))
      for (const row of snapshot.instructions) messages.push(createUserMessage({ content: [{ type: 'text', text: row.kind === 'skill' && !row.text.includes('<skill_content') ? `<skill_content name="${row.name}">\n${row.text}\n</skill_content>` : row.text }],
        source: { kind: row.kind === 'skill' ? 'skill-invocation' : CONTINUITY_KIND, name: row.name, form: row.kind === 'skill' ? 'instructions' : 'prompt', restored: true } }))
      if (snapshot.notes) messages.push(createUserMessage({ content: [{ type: 'text', text: snapshot.notes }], source: { kind: CONTINUITY_KIND, form: 'recall' } }))
      return { ...decision, messages }
    } catch { return decision }
  }, { prepend: true })
}
