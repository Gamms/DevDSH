import { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
// R210: a Team role is a trusted launch binding, never an agentPreset or prompt guess.
import { canonicalRole } from './model-orchestration.js'

export const name = 'dev-teams-agent-team-roles'
export const inject = ['agents']
export const TEAM_ROLE = Symbol.for('dev-teams.agentTeams.canonicalRole')
export const TEAM_ROLE_EVENT = 'plugin:dev-teams/team-role'
const ASSIGNED_EVENT = 'plugin:dev-teams/team-role-assigned'

const fail = message => { throw Object.assign(new Error(message), { code: 'DEV_TEAMS_TEAM_ROLE' }) }

function bindingFor(value, childId, parentId) {
  const role = canonicalRole(value?.role)
  if (!role || value?.version !== 1 || value.childId !== childId || value.parentId !== parentId || role !== value.role) {
    fail('Не удалось подтвердить сохранённую роль участника команды.')
  }
  return Object.freeze({ version: 1, childId, parentId, role })
}

export function readTeamRole(session) {
  const childId = session?.id, parentId = session?.header?.parentSession
  if (!childId || !parentId || session.header.origin !== 'subagent') return undefined
  const events = session.snapshotEvents?.() ?? []
  let binding
  for (let index = session.inheritedEventCount ?? 0; index < events.length; index++) {
    const event = events[index]
    if (event.type !== TEAM_ROLE_EVENT) continue
    const next = bindingFor(event.data, childId, parentId)
    if (binding && binding.role !== next.role) fail('Сохранённая роль участника команды изменилась без нового запуска.')
    binding = next
  }
  return binding
}

function assignedRole(session, childId) {
  if (!session) return undefined
  const events = session.snapshotEvents?.() ?? []
  for (let index = events.length - 1; index >= (session.inheritedEventCount ?? 0); index--) {
    const event = events[index]
    if (event.type === ASSIGNED_EVENT && event.data?.childId === childId) return bindingFor(event.data, childId, session.id)
  }
  return undefined
}

export function apply(ctx) {
  const pending = new Map()
  const attached = new Set()
  const bind = agent => {
    const session = agent.session
    const parent = ctx.agents.get(session.header.parentSession)
    const expected = pending.get(agent.id) ?? assignedRole(parent?.session, agent.id)
    let binding = readTeamRole(session)
    if (expected) {
      if (session.header.origin !== 'subagent' || session.header.parentSession !== expected.parentId) {
        fail('Участник команды создан вне ожидаемого родительского чата.')
      }
      if (binding && binding.role !== expected.role) fail('Роль запуска не совпадает с сохранённой ролью участника.')
      if (!binding) {
        binding = expected
        appendPluginRecord(session, TEAM_ROLE_EVENT, binding)
      }
      pending.delete(agent.id)
    }
    if (binding) {
      Object.defineProperty(agent, TEAM_ROLE, { configurable: true, value: binding })
      attached.add(agent)
    }
  }
  ctx.provide('devTeamsAgentTeamsRoles', {
    beforeSpawn({ parent, childId, role }) {
      if (role === undefined) return { settled() {} }
      const canonical = canonicalRole(role)
      if (!canonical) fail(`Неизвестная роль команды: ${String(role).slice(0, 80)}.`)
      const parentId = parent?.session?.id
      if (!parentId || parent.id !== parentId || typeof childId !== 'string' || !childId || pending.has(childId)) {
        fail('Не удалось привязать роль к новому участнику команды.')
      }
      const binding = Object.freeze({ version: 1, childId, parentId, role: canonical })
      appendPluginRecord(parent.session, ASSIGNED_EVENT, binding)
      pending.set(childId, binding)
      return { settled() { if (pending.get(childId) === binding) pending.delete(childId) } }
    },
    roleFor(parent, childId) {
      const session = parent?.session
      if (!session || parent.id !== session.id) return undefined
      return assignedRole(session, childId)?.role
    },
  })
  ctx.on('agent/created', ({ agent }) => bind(agent))
  ctx.on('agent/disposed', ({ agent }) => { attached.delete(agent); delete agent[TEAM_ROLE] })
  for (const agent of ctx.agents.list()) bind(agent)
  ctx.effect(() => () => {
    pending.clear()
    for (const agent of attached) delete agent[TEAM_ROLE]
    attached.clear()
  })
}

export default { name, inject, apply }
