import { featuresFor } from './project-presets.js'
/** R179: one budget across native spawn/fork/background/workflow service entries. */
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { randomUUID } from 'node:crypto'
import { symbols } from '@deepseek-ai/cordis'
import { delegationDepthOf, SubagentError } from '@deepseek-ai/dsh-subagent'

export const name = 'dev-teams-delegation-limits'
export const inject = ['agents', 'subagents', 'systemPrompt']
export const MAX_STARTS_PER_REQUEST = 8
const RECEIPT = 'dev-teams/delegation-start'
const RECEIPT_SOURCE = 'plugin:dev-teams-delegation'
const LIMIT_NOTE = 'Не повторяйте отклонённый запуск и не обходите лимит через fork, workflow или новый дочерний чат. Дождитесь уже работающих агентов; оставшуюся работу выполните текущими агентами.'
// Правило имени ядра (dsh-subagent NAME_PATTERN): проверяем до резерва, чтобы ошибка имени не тратила лимит.
const AGENT_NAME = /^[a-z][a-z0-9-]{0,31}$/u

/** Имя агента проверяется до резервирования запуска. */
export function apply(ctx) {
  // Cordis traces service methods per caller. Patch the shared instance, then call
  // originals with the caller's receiver, retaining its scope and lifecycle filter.
  const service = ctx.subagents[symbols.original] ?? ctx.subagents
  const originalStart = service.start
  const originalContinuable = service.startContinuable
  const originalActivation = service.startActivation
  const originalSendMessage = service.sendMessage
  const states = new WeakMap()
  const background = new Map()
  const accepted = new Set()
  const deny = (code, text) => { throw new SubagentError(`${text} ${LIMIT_NOTE}`, code) }

  function rootOf(parent) {
    const seen = new Set()
    let root = parent
    while (root?.session?.header?.origin === 'subagent' || delegationDepthOf(root) > 0) {
      if (seen.has(root.id)) deny('DEV_TEAMS_DELEGATION_LINEAGE', 'Не удалось определить корневой чат для общего лимита субагентов.')
      seen.add(root.id)
      root = ctx.agents.get(root.session.header.parentSession)
      if (!root) deny('DEV_TEAMS_DELEGATION_LINEAGE', 'Корневой агент недоступен; новый субагент не запущен.')
    }
    return root
  }

  function stateOf(root) {
    const session = root.session
    let state = states.get(session)
    if (!state) {
      state = { scanned: session.inheritedEventCount ?? 0, userSeq: -1, starts: 0, active: 0 }
      states.set(session, state)
    }
    // Read only newly appended native events. Human input resets the budget;
    // agent notifications, goal rounds and context compaction do not.
    for (; state.scanned < session.seq; state.scanned++) {
      const event = session.eventAt(state.scanned)
      if (event?.type === 'user/message' && event.surfaceOp === 'append' && event.data.source?.kind === 'user') {
        state.userSeq = event.seq
        state.starts = 0
      } else if ((event?.type === RECEIPT && event.data.userSeq === state.userSeq)
        || (event?.type === 'user/message' && event.data.source?.kind === RECEIPT_SOURCE && event.data.source.form === 'receipt' && event.data.source.userSeq === state.userSeq)) state.starts++
    }
    return state
  }

  function reserve(receiver, provider, request) {
    if (!request?.parent?.session) deny('DEV_TEAMS_DELEGATION_PARENT', 'Для запуска субагента нужен текущий родительский чат.')
    const parent = request.parent
    const root = rootOf(parent)
    const state = stateOf(root)
    const maxDepth = request.maxDepth ?? receiver.resolveMaxDepth()
    if (delegationDepthOf(parent) + 1 > maxDepth) deny('DEV_TEAMS_DELEGATION_DEPTH', `Достигнут выбранный предел вложенности субагентов (${maxDepth}).`)
    const capacity = receiver.config.maxActiveSubagents.get()
    if (state.active >= capacity) deny('DEV_TEAMS_DELEGATION_ACTIVE', `Достигнут выбранный предел одновременно работающих субагентов (${capacity}).`)
    if (state.starts >= MAX_STARTS_PER_REQUEST) deny('DEV_TEAMS_DELEGATION_TOTAL', `На этот запрос пользователя уже выделено ${MAX_STARTS_PER_REQUEST} запусков субагентов.`)
    // Reserve synchronously before provider work or any await. Failed starts also
    // consume a try, preventing a failing provider from producing an endless loop.
    root.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: `Субагенты: зарезервирован запуск ${state.starts + 1}/${MAX_STARTS_PER_REQUEST} для текущего запроса.` }], source: { kind: RECEIPT_SOURCE, form: 'receipt', userSeq: state.userSeq } }), { surfaceOp: 'append' })
    state.starts++
    state.scanned = root.session.seq
    state.active++
    let released = false
    const release = () => { if (!released) { released = true; state.active-- } }
    // Workflow omits maxDepth. Enforce it here before the provider is called.
    // External provider-managed tools retain their unsupported-capability contract.
    const bounded = request.maxDepth === undefined && receiver.getProvider(provider)?.capabilities?.depthLimit
      ? { ...request, maxDepth } : request
    return { request: bounded, release }
  }

  async function start(provider, request) {
    if (!featuresFor(request?.parent).development) return originalStart.call(this, provider, request)
    const slot = reserve(this, provider, request)
    try {
      const run = await originalStart.call(this, provider, slot.request)
      Promise.resolve(run.result).then(slot.release, slot.release)
      return run
    } catch (error) { slot.release(); throw error }
  }

  async function startContinuable(spec) {
    if (!featuresFor(spec.request?.parent).development) return originalContinuable.call(this, spec)
    const slot = reserve(this, spec.provider, spec.request)
    const childId = spec.childId ?? randomUUID()
    background.set(childId, slot.release)
    try {
      return await originalContinuable.call(this, { ...spec, childId, request: slot.request })
    } catch (error) { background.delete(childId); slot.release(); throw error }
  }

  // 0.2.1 unified foreground and continuable creation at startActivation.
  // Track its real result/end, never the accepted-message receipt.
  async function startActivation(spec) {
    // RC2 flattened the request; local integrations and older stored workflows may still pass the earlier envelope.
    const { request, ...options } = spec
    const input = request ? { ...options, ...request } : spec
    if (!featuresFor(input.parent).development) return originalActivation.call(this, input)
    const existing = input.childId && background.get(input.childId)
    const slot = existing ? null : reserve(this, input.provider, input)
    if (slot && input.childId) background.set(input.childId, slot.release)
    try {
      const run = await originalActivation.call(this, slot ? slot.request : input)
      if (slot) {
        const childId = run.childId ?? spec.childId
        if (childId) background.set(childId, slot.release)
        const release = () => { slot.release(); if (background.get(childId) === slot.release) background.delete(childId) }
        Promise.resolve(run.result).then(release, release)
      }
      return run
    } catch (error) {
      if (slot) { if (background.get(spec.childId) === slot.release) background.delete(spec.childId); slot.release() }
      throw error
    }
  }

  function continuation(parent, targetId) {
    if (!featuresFor(parent).development) return { reserved: false, failed() {} }
    if (background.has(targetId) || ctx.agents.get(targetId)?.status === 'running') return { reserved: false, failed() {} }
    const slot = reserve(service, undefined, { parent })
    background.set(targetId, slot.release)
    return { reserved: true, failed() {
      // A failed receipt may follow accepted work. Native end owns the slot
      // while the child is still live; cancellation is not terminal by itself.
      if (accepted.has(targetId) || ctx.agents.get(targetId)?.status === 'running') return
      if (background.get(targetId) === slot.release) { background.delete(targetId); slot.release() }
    } }
  }

  async function sendMessage(sender, targetId, content, options) {
    // A cold send_message wakes another model run. Live deliveries and messages
    // to a live parent use the native inbox without spending a new start.
    if (sender.session?.header?.parentSession === targetId) return originalSendMessage.call(this, sender, targetId, content, options)
    const lease = continuation(sender, targetId)
    try { return await originalSendMessage.call(this, sender, targetId, content, options) }
    catch (error) { lease.failed(); throw error }
  }

  if (typeof originalStart === 'function') service.start = start
  if (typeof originalContinuable === 'function') service.startContinuable = startContinuable
  if (typeof originalActivation === 'function') service.startActivation = startActivation
  service.sendMessage = sendMessage
  ctx.provide('devTeamsDelegationBudget', {
    isActive: childId => background.has(childId) || ctx.agents.get(childId)?.status === 'running',
    continuation,
  })
  ctx.on('subagent/start', info => { if (background.has(info.id)) accepted.add(info.id) })
  ctx.on('subagent/end', info => {
    background.get(info.id)?.()
    background.delete(info.id)
    accepted.delete(info.id)
  })
  ctx.systemPrompt.section({
    name: 'dev-teams:delegation-limits', order: 7,
    text: ({ agent }) => featuresFor(agent).development ? `Делегирование ограничено: на один запрос пользователя не больше ${MAX_STARTS_PER_REQUEST} попыток запуска по всему дереву, включая subagent, subagent_fork, spawn_teammate, холодное продолжение и agent() внутри workflow. Параллелизм и глубина — выбранные в настройках агента. High reasoning меняет глубину рассуждений, а не число агентов. Работай сам только при ORCHESTRATION=standard и только для одной правки без роли в плане; для независимых частей начни с 1–2 субагентов. При эффективном ORCHESTRATION=economy до выбора исполнителя открой the project delegation policy: для нетривиальных изменений родитель не пишет тела файлов и не читает объёмно, готовый план исполняют субагенты по ролям из tasks.md. Полный цикл не становится простым из-за короткого пункта; лимит ${MAX_STARTS_PER_REQUEST} запусков сохраняется. Не создавай нового агента для каждого шага, повторной проверки или получения статуса: это запрет запуска на каждый пункт, а не одного запуска на группу задач роли. ${LIMIT_NOTE}` : '',
  })
  ctx.effect(() => () => {
    if (service.start === start) service.start = originalStart
    if (service.startContinuable === startContinuable) service.startContinuable = originalContinuable
    if (service.startActivation === startActivation) service.startActivation = originalActivation
    if (service.sendMessage === sendMessage) service.sendMessage = originalSendMessage
  })
}

export default { name, inject, apply }
