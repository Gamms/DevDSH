import { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
/** R210: project opt-in, immutable session choice and exact Team scopes. */
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { sessionProjectRoot } from './project-root.js'
import { loadRedactedDevEnv } from './devenv.js'
import { featuresFor } from './project-presets.js'

export const name = 'dev-teams-agent-teams'
export const inject = ['agents', 'sessions', 'tools', 'subagents', 'sessionProjections']
export const EXECUTION_EVENT = 'plugin:dev-teams/team-execution'
const executionSchema = z.object({ sessionId: z.string(), execution: z.enum(['ordinary', 'teams']) }).strict()
export const executionProjection = {
  key: 'devTeamsAgentTeams', stateVersion: 1, stateSchema: executionSchema,
  init: header => ({ sessionId: header.id, execution: 'ordinary' }),
  apply: (state, event) => event.type === EXECUTION_EVENT && event.data?.sessionId === state.sessionId ? executionSchema.parse(event.data) : state,
  wire: { viewSchema: executionSchema, view: state => state },
}

/** Only an exact session's own suffix selects execution; fork history never does. */
export function executionSnapshot(session) {
  return session.snapshotEvents().slice(session.inheritedEventCount ?? 0).findLast(event => event.type === EXECUTION_EVENT && event.data?.sessionId === session.id)?.data
}

const legacyControls = ['subagent_fork', 'workflow']
export function apply(ctx, config = {}, writeRecord = appendPluginRecord) {
  const snapshots = new WeakMap(), prepared = new Map(), pending = new Map(), sources = new WeakMap()
  ctx.effect(() => ctx.sessionProjections.register(executionProjection), 'dev-teams-team.execution-projection')
  const snapshot = agent => {
    if (snapshots.has(agent)) return snapshots.get(agent)
    if (!featuresFor(agent).development) {
      const value = { sessionId: agent.session.id, execution: 'ordinary' }
      snapshots.set(agent, value)
      return value
    }
    const session = agent.session, prior = executionSnapshot(session)
    if (prior) { snapshots.set(agent, prior); return prior }
    // Old/resumed sessions keep ordinary execution. A child is never opted in by project settings.
    const events = session.snapshotEvents().slice(session.inheritedEventCount ?? 0)
    const old = sources.get(agent) === 'resume' || session.firstLiveSeq > 0 || events.some(event => ['turn/start', 'user/message'].includes(event.type))
    const child = session.header.origin === 'subagent' || (session.header.delegationDepth ?? 0) > 0
    const root = sessionProjectRoot(agent)
    const values = !old && !child ? config.values?.(agent) ?? (root ? loadRedactedDevEnv(join(root, '.dev.env')).values : {}) : {}
    const value = { sessionId: session.id, execution: !old && !child && (config.execution ?? values.DEV_TEAMS_EXECUTION) === 'teams' ? 'teams' : 'ordinary' }
    writeRecord(session, EXECUTION_EVENT, value)
    snapshots.set(agent, value)
    return value
  }
  const enabled = agent => !!agent && snapshot(agent).execution === 'teams'
  // RC2 publishes only the task board. Named continuable children and messaging belong to subagents.
  const rootFor = agent => agent?.session.header.origin === 'subagent' ? ctx.agents.get(agent.session.header.parentSession) : agent
  function members(root, all = false) {
    const rows = new Map()
    for (const event of root.session.snapshotEvents().slice(root.session.inheritedEventCount ?? 0)) {
      const data = event.data
      const member = event.type === 'plugin:dev-teams/team-member' && data?.rootId === root.id ? data
        : event.type === 'team/member' && data?.teamId === root.id ? data.member : undefined
      if (member && (all || member.phase === 'active')) rows.set(member.id, member)
      else if (member) rows.delete(member.id)
    }
    return rows
  }
  const selected = agent => {
    if (!agent || !featuresFor(agent).development) return false
    const root = rootFor(agent)
    if (!root || root.session.header.origin === 'subagent') return false
    const choice = root.session.snapshotEvents().slice(root.session.inheritedEventCount ?? 0).findLast(e => e.type === 'team/mode')
    if (!(choice ? choice.data.enabled : enabled(root))) return false
    return root === agent || pending.get(agent.id)?.id === root.id || members(root).has(agent.id)
  }
  // ACP resolves authority against an exact live identity; a session id or parent pointer alone is insufficient.
  function tryMembership(agent) {
    if (!agent || ctx.agents.get(agent.id) !== agent || !selected(agent)) return undefined
    const root = rootFor(agent)
    if (!root || ctx.agents.get(root.id) !== root) return undefined
    if (agent === root) return { root, id: root.id, role: 'lead', name: 'lead' }
    const member = members(root, true).get(agent.id)
    if (!member || !(member.phase === 'active' || member.phase === 'provisioning' && pending.get(agent.id) === root)) return undefined
    return { root, id: root.id, role: 'teammate', name: member.name }
  }
  function listMembers(caller) {
    const membership = tryMembership(caller)
    if (!membership) throw Error('Командный состав недоступен вне активной команды.')
    const { root } = membership
    const status = agent => agent?.status === 'running' ? 'running' : 'inactive'
    const roster = [{ id: root.id, name: 'lead', role: 'lead', status: status(root), ...(root.options?.model ? { model: root.options.model } : {}), diagnostics: [] }]
    for (const member of members(root, true).values()) {
      const live = ctx.agents.get(member.id)
      const model = live?.options?.model ?? root.options?.model
      roster.push({ id: member.id, name: member.name, role: 'teammate', status: member.phase === 'active' ? status(live) : member.phase,
        description: member.description, provider: member.provider, context: member.context,
        ...(model ? { model } : {}), diagnostics: member.error ? [member.error] : [] })
    }
    return roster
  }
  const resultTool = (name, description, parameters, field, execute) => defineTool({
    name, description, parameters,
    output: { schema: { type: 'object', additionalProperties: false, properties: { [field]: { type: 'string', required: true } } }, render: (_args, value) => [{ type: 'text', text: value[field] }] },
    execute,
  })
  const required = { type: 'string', required: true }
  const prepare = agent => {
    if (!selected(agent)) {
      const disposers = prepared.get(agent)
      if (disposers) { prepared.delete(agent); for (const dispose of disposers.reverse()) dispose() }
      return
    }
    if (prepared.has(agent)) return
    const root = rootFor(agent)
    const disposers = []
    prepared.set(agent, disposers)
    const register = tool => disposers.push(agent.ctx.tools.register(tool))
    register(resultTool('spawn_teammate', 'Руководитель запускает именованного участника команды для указанной задачи и роли.', { name: required, description: required, prompt: required, context: { type: 'string', enum: ['fresh', 'fork'] }, role: { type: 'string', description: 'researcher, planner, writer, verifier или reviewer' } }, 'name', async (args, exec) => {
      if (!selected(exec.agent)) throw Error('Командный режим выключен.')
      if (exec.agent !== root) throw Error('Добавить участника может только руководитель команды.')
      if (!/^[a-z][a-z0-9-]{0,31}$/.test(args.name) || args.name === 'lead') throw Error('Требуется короткое уникальное имя участника латиницей.')
      const roster = members(root, true)
      if ([...roster.values()].some(member => member.name === args.name)) throw Error('Это имя участника команды уже использовано.')
      if (roster.size >= 8) throw Error('Для команды уже создано восемь участников.')
      const childId = randomUUID(), roles = ctx.get('devTeamsAgentTeamsRoles'), policy = ctx.get('devTeamsAgentTeamsPolicy')
      if (!roles || !policy) throw Error('Компоненты согласования команды недоступны.')
      const roleLease = roles.beforeSpawn({ parent: root, childId, role: args.role })
      const record = phase => writeRecord(root.session, 'plugin:dev-teams/team-member', { rootId: root.id, id: childId, name: args.name, phase,
        description: args.description, context: args.context ?? 'fresh', provider: args.context === 'fork' ? 'fork' : 'spawn' })
      let policyLease
      let starting = false
      try {
        policyLease = policy.beforeSpawn({ parent: root, childId, request: args })
        record('provisioning')
        starting = true
        pending.set(childId, root)
        const started = await ctx.subagents.startActivation({ provider: args.context === 'fork' ? 'fork' : 'spawn', name: args.name, label: args.description, childId, parent: root, prompt: [{ type: 'text', text: args.prompt }], delivery: 'parent', signal: exec.signal })
        starting = false
        record('active')
        await ctx.sessions.flush(root.session)
        return { name: started.name }
      } catch (error) {
        if (starting) record('failed')
        policyLease?.failed()
        throw error
      }
      finally { pending.delete(childId); roleLease.settled() }
    }))
    register(resultTool('send_message', 'Передать сообщение участнику этой команды по имени или прежнему идентификатору.', { target: required, message: required }, 'messageId', async (args, exec) => {
      const member = [...members(root).values()].find(row => row.id === args.target || row.name === args.target)
      const targetId = args.target === 'lead' || args.target === root.id ? root.id : member?.id
      if (!selected(exec.agent) || !targetId) throw Error('Участник не найден в этой команде.')
      const policy = ctx.get('devTeamsAgentTeamsPolicy')
      if (!policy) throw Error('Компоненты согласования команды недоступны.')
      let lease
      if (targetId !== root.id) lease = await policy.beforeWake({ parent: root, sender: exec.agent, targetId, request: { content: args.message } })
      else ctx.get('devTeamsWorkMode').assertMessage(exec.agent)
      try { return { messageId: await ctx.subagents.sendMessage(exec.agent, targetId, [{ type: 'text', text: args.message }], { signal: exec.signal }) } }
      catch (error) { lease?.failed(); throw error }
    }))
    const inherited = ctx.tools.view(agent).restrictableNames
    const deny = legacyControls.filter(tool => inherited.has(tool))
    if (deny.length) disposers.push(agent.ctx.tools.restrict({ deny }))
    // Native 0.2.1 subagent is always asynchronous. Keep the skill bridge's
    // foreground contract through the same native activation and tool guards.
    register(defineTool({
      name: 'subagent',
      description: 'Выполнить навык в отдельном контексте и дождаться результата. Для поручений команде используй spawn_teammate.',
      parameters: {
        description: { type: 'string', required: true },
        prompt: { type: 'string', required: true },
        run_in_background: { type: 'boolean', description: 'Только false: синхронное выполнение навыка.' },
      },
      output: { schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } }, render: (_args, result) => [{ type: 'text', text: result.text }] },
      async execute(args, exec) {
        if (args.run_in_background === true) throw new Error('TEAM_FOREGROUND_ONLY: для фоновой работы используйте spawn_teammate.')
        const activation = await ctx.subagents.startActivation({ provider: 'spawn', label: args.description, delivery: 'caller', parent: exec.agent, prompt: [{ type: 'text', text: args.prompt }], signal: exec.signal })
        let cancellation
        const stop = () => { cancellation ??= activation.dispose(); cancellation.catch(() => {}) }
        exec.signal.addEventListener('abort', stop, { once: true })
        if (exec.signal.aborted) stop()
        try {
          const result = await activation.result
          if (result.stopReason !== 'completed') throw new Error('TEAM_SKILL_FAILED: навык не завершён успешно; ' + (result.diagnostic ?? result.stopReason))
          return { text: result.output.filter(block => block.type === 'text').map(block => block.text).join('\n') }
        } finally { exec.signal.removeEventListener('abort', stop); if (cancellation) await cancellation }
      },
    }))
    const instructions = ctx.get('devTeamsAgentTeamsPolicy')?.instructions
    if (instructions) disposers.push(agent.ctx.systemPrompt.section({ name: 'dev-teams:team-workflow', order: (agent.ctx.systemPrompt.getSectionOrder('TEAM_POLICY') ?? 7) + 1, text: instructions }))
  }
  ctx.provide('devTeamsAgentTeams', { enabled, selected, prepare, snapshot, tryMembership, listMembers, members: root => [...members(root).values()] })
  ctx.on('agent/created', async ({ agent, source, signal }) => {
    sources.set(agent, source)
    const chosen = snapshot(agent)
    const nativeTeam = ctx.get('agentTeams')
    if (nativeTeam && chosen.execution === 'teams' && !agent.session.snapshotEvents().slice(agent.session.inheritedEventCount ?? 0).some(event => event.type === 'team/mode')) {
      await nativeTeam.setEnabled(agent, true, signal)
    }
    prepare(agent)
  }, { prepend: true })
  ctx.on('session/event', (session, event) => {
    if (event.type === 'team/mode') for (const agent of ctx.agents.list()) if (rootFor(agent)?.id === session.id) prepare(agent)
  })
  ctx.on('agent/disposed', ({ agent }) => {
    const disposers = prepared.get(agent) ?? []
    prepared.delete(agent)
    for (const dispose of disposers.reverse()) dispose()
  })
  ctx.effect(() => () => { for (const disposers of prepared.values()) for (const dispose of disposers.reverse()) dispose(); prepared.clear() })
  ctx.on('agent/pre-step', (payload, next) => {
    prepare(payload.agent)
    if (enabled(payload.agent) && (!ctx.get('devTeamsAgentTeamsRoles') || !ctx.get('devTeamsAgentTeamsPolicy'))) {
      throw new Error('The dev-teams role bindings or execution policy failed to load.')
    }
    return next()
  }, { prepend: true })
  // Reconcile agents already running when the integration was mounted.
  for (const agent of ctx.agents.list()) { sources.set(agent, 'resume'); snapshot(agent); prepare(agent) }
}
export default { name, inject, apply }
