import { featuresFor } from './project-presets.js'
/** E32: execute marked bundle skills through the native subagent tool and its guards. */
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { ownedSkillMetadata } from './skill-readiness.js'

export const name = 'dev-teams-skill-subagent'
export const inject = ['tools', 'skills']
const textOf = value => (value?.content ?? []).filter(block => block.type === 'text').map(block => block.text).join('\n')
const bounded = (value, size = 6000) => String(value ?? '').slice(0, size)
const isChild = agent => !!agent?.session?.header?.parentSession || agent?.session?.header?.delegationDepth > 0

export function apply(ctx, config = {}) {
  const packageRoot = config.packageRoot ?? join(dirname(fileURLToPath(import.meta.url)), '..'), skillRoot = config.skillRoot ?? join(packageRoot, 'skills')
  const states = new WeakMap()
  const selected = async (name, agent, signal) => {
    if (!featuresFor(agent).development || isChild(agent)) return undefined // The child executes its own skill, never delegates the marker again.
    const skill = await ctx.skills.get(name, { cwd: agent.session.header.cwd, scope: agent, signal })
    const metadata = skill && ownedSkillMetadata(skill, skillRoot)
    return metadata?.run === 'subagent' ? skill : undefined
  }
  const latestRequest = agent => agent.session.deriveMessages?.().findLast(message => message.role === 'user' && message.source?.kind === 'user')
  const run = async (skill, agent, signal, { parent, request, requestId, prompt = '' } = {}) => {
    const latest = latestRequest(agent), key = requestId ?? latest?.id ?? 'initial'
    let state = states.get(agent.session)
    if (!state || state.key !== key) { state = { key, cache: new Map() }; states.set(agent.session, state) }
    if (state.cache.has(skill.name)) return state.cache.get(skill.name)
    const promise = (async () => {
      const task = `Выполни навык ${skill.name} в отдельном контексте. Проект: ${agent.session.header.cwd}.\nПрочитай ${skill.path ?? join(skillRoot, skill.name, 'SKILL.md')}. Выполняй его здесь и не делегируй повторно. Соблюдай текущие разрешения и границы задачи.\nЗапрос пользователя:\n${bounded(request ?? textOf(latest), 8192)}\n${prompt}\nВерни только итог до 6000 символов: результат, подтверждённые источники/пути, проверки и ограничения. Большие списки сохрани в артефакт и верни путь.`
      const result = await ctx.tools.execute({ name: 'subagent', callId: `skill-${randomUUID()}`, arguments: { description: `Навык ${skill.name}`, prompt: task, run_in_background: false }, agent, signal, ...(parent ? { parent } : {}) })
      return { isError: result.isError === true, text: `Навык ${skill.name}: ${result.isError ? 'ошибка отдельного выполнения' : 'результат отдельного выполнения'}\n${bounded(textOf(result) || 'Исполнитель не вернул текстового результата.')}` }
    })()
    state.cache.set(skill.name, promise)
    if (state.cache.size > 8) state.cache.delete(state.cache.keys().next().value)
    return promise
  }
  // Keep the stock skill definition identity and output schema intact.
  ctx.on('tools/execute', async (exec, next) => {
    if (exec.name !== 'skill' || !exec.agent || isChild(exec.agent)) return next()
    const original = await next()
    if (original.isError) return original
    const skill = await selected(exec.arguments.name, exec.agent, exec.signal)
    if (!skill) return original
    const result = await run(skill, exec.agent, exec.signal, { parent: exec })
    if (result.isError) return { isError: true, content: [{ type: 'text', text: result.text }], error: { message: result.text } }
    return { ...original, value: { ...original.value, content: result.text } }
  })
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (decision.kind !== 'enter' || isChild(payload.agent)) return decision
    const messages = []
    for (const message of decision.messages) {
      if (message.source?.kind !== 'skill-invocation' || message.source?.restored) { messages.push(message); continue }
      const skill = await selected(message.source.name, payload.agent, payload.signal)
      if (!skill) { messages.push(message); continue }
      const result = await run(skill, payload.agent, payload.signal, { request: textOf(payload.messages?.findLast(value => value.source?.kind === 'user')), requestId: payload.messages?.findLast(value => value.source?.kind === 'user')?.id })
      messages.push({ ...message, content: [{ type: 'text', text: result.text }], source: { kind: 'plugin:dev-teams-skill-subagent', form: 'summary', name: skill.name } })
    }
    return { ...decision, messages }
  }, { prepend: true })
  ctx.provide('devTeamsSkillSubagent', { async command(command, args, invocation, prompt) {
    const skillName = config.aliases?.[command] ?? command
    if (!skillName || !invocation.agent || isChild(invocation.agent)) return undefined
    const signal = invocation.signal ?? new AbortController().signal
    const skill = await selected(skillName, invocation.agent, signal)
    if (!skill) return undefined
    const result = await run(skill, invocation.agent, signal, { request: args, requestId: invocation.commandId ?? randomUUID(), prompt })
    invocation.agent.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: result.text }], source: { kind: 'plugin:dev-teams-skill-subagent', form: 'summary', name: skill.name } }), { surfaceOp: 'append' })
    return { kind: result.isError ? 'error' : 'success', text: result.text, data: { skill: skill.name, delegated: true } }
  } })
}

export default { name, inject, apply }
