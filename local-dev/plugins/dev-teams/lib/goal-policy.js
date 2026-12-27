import { featuresFor } from './project-presets.js'
import { createScope } from '@deepseek-ai/dsh-scope'
import { agentEffectiveMode } from './mode-core.js'
import { ToolLoopGuard, TOOL_LOOP_LIMIT } from './tool-loop-guard.js'

export const name = 'dev-teams-goal-policy'
export const inject = ['agents', 'commands', 'goals', 'sessions', 'subagents', 'tools']

const DEFAULT_MAX_REQUEST_FAILURES = 2
const DEFAULT_MAX_GOAL_DURATION_MS = 120 * 60 * 1_000
const DEFAULT_MAX_TOOL_CALLS = 300
const DEFAULT_SETTLE_TIMEOUT_MS = 30_000
const DEFAULT_UI_SETTLE_DELAY_MS = 75
const QUESTION_TOOL = /^(?:ask_user(?:_question)?|request_user_input|user_question)$/iu

export const GOAL_TERMINALS = Object.freeze([
  'completed', 'completed-with-blockers', 'failed', 'cancelled', 'budget-exhausted',
])

/** Native child/subagent bounds: no questions, typed terminal, partial ≠ completed. */
export function buildChildPolicy(options = {}) {
  return Object.freeze({
    role: String(options.role ?? 'child').slice(0, 64),
    model: options.model ?? null,
    toolPolicy: options.toolPolicy ?? 'inherit',
    timeoutMs: positiveInteger(options.timeoutMs, 120_000, 10 * 60_000),
    cancellation: true,
    provenance: true,
    allowQuestions: false,
    partialIsCompleted: false,
  })
}

/** Unique trusted DSH workspace or WORKSPACE_REQUIRED — never pick an arbitrary directory. */
export function resolveTrustedWorkspace(candidates = []) {
  const trusted = (Array.isArray(candidates) ? candidates : []).filter((item) => (
    item?.trusted === true && typeof item.path === 'string' && item.path.trim() !== ''
  ))
  if (trusted.length !== 1) return Object.freeze({ ok: false, code: 'WORKSPACE_REQUIRED', path: null })
  return Object.freeze({ ok: true, code: null, path: trusted[0].path })
}

/** First compatible safe default by documented array order; store the assumption, do not ask. */
export function selectFirstSafeDefault(options = []) {
  const chosen = (Array.isArray(options) ? options : []).find((item) => item?.safe === true) ?? null
  return chosen === null ? null : Object.freeze({ ...chosen, questionEvent: false })
}

export function startAutonomousGoal(input = {}) {
  const workspace = resolveTrustedWorkspace(input.workspaces)
  if (!workspace.ok) {
    return Object.freeze({ ok: false, code: 'WORKSPACE_REQUIRED', allowQuestions: false, childPolicy: buildChildPolicy(input.child) })
  }
  const selected = selectFirstSafeDefault(input.options)
  return Object.freeze({
    ok: true,
    code: null,
    workspace: workspace.path,
    selected,
    assumption: selected?.assumption ?? null,
    allowQuestions: false,
    childPolicy: buildChildPolicy(input.child),
    budget: Object.freeze({ toolCalls: DEFAULT_MAX_TOOL_CALLS, durationMs: DEFAULT_MAX_GOAL_DURATION_MS }),
  })
}

/** Safety/credential/authority blocker stops that task; independent siblings continue; children do not ask. */
export function applyGoalBlocker(tasks, blocker) {
  const taskId = blocker?.taskId
  const next = (Array.isArray(tasks) ? tasks : []).map((task) => (
    task.id === taskId
      ? Object.freeze({ ...task, status: 'blocked', blocker: Object.freeze({ ...blocker }) })
      : task
  ))
  return Object.freeze({
    tasks: Object.freeze(next),
    blocked: taskId,
    continued: Object.freeze(next.filter((task) => task.id !== taskId && task.status !== 'blocked' && task.independent !== false).map((task) => task.id)),
    childAsks: false,
    allowQuestions: false,
  })
}

export function cancelAutonomousGoal(children = []) {
  return Object.freeze({
    terminal: 'cancelled',
    children: Object.freeze((Array.isArray(children) ? children : []).map((child) => Object.freeze({
      id: child.id,
      status: 'cancelled',
      completed: false,
    }))),
  })
}

export function resolveGoalTerminal(state = {}) {
  if (state.cancelled === true) return 'cancelled'
  if (state.budgetExhausted === true) return 'budget-exhausted'
  if (state.failed === true) return 'failed'
  if ((state.tasks ?? []).some((task) => task.status === 'blocked')) return 'completed-with-blockers'
  return 'completed'
}

export function restartAfterCheckpoint(checkpoint = {}) {
  if (checkpoint.effectState === 'unknown') {
    return Object.freeze({ mode: 'read-only-reconciliation', replay: false, resume: Object.freeze([]) })
  }
  return Object.freeze({
    mode: 'pending-idempotent',
    replay: false,
    resume: Object.freeze((checkpoint.tasks ?? []).filter((task) => task.status === 'pending' && task.idempotent === true).map((task) => task.id)),
  })
}

function positiveInteger(value, fallback, maximum = Number.MAX_SAFE_INTEGER) {
  return Number.isSafeInteger(value) && value > 0 ? Math.min(value, maximum) : fallback
}

function nonNegativeInteger(value, fallback, maximum = Number.MAX_SAFE_INTEGER) {
  return Number.isSafeInteger(value) && value >= 0 ? Math.min(value, maximum) : fallback
}

function goalRef(goal) {
  return { id: goal.id, revision: goal.revision }
}

function isAutonomous(goal) {
  return goal?.phase === 'active' && goal?.activation === 'armed'
}

function abortableDelay(ms, signal) {
  if (ms <= 0) return Promise.resolve()
  if (signal?.aborted) return Promise.reject(signal.reason ?? new Error('ABORTED'))
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, ms)
    function done() {
      signal?.removeEventListener('abort', aborted)
      resolve()
    }
    function aborted() {
      clearTimeout(timer)
      signal?.removeEventListener('abort', aborted)
      reject(signal.reason ?? new Error('ABORTED'))
    }
    signal?.addEventListener('abort', aborted, { once: true })
  })
}

/**
 * Normalize the documented Windows-friendly spelling only at the beginning of
 * an input line. The browser uses this through the public InputActions face;
 * arbitrary prompt text is never rewritten.
 */
export function normalizeGoalInput(value) {
  return String(value ?? '').replace(/^(\s*)\\goal(?=$|\s)/iu, '$1/goal')
}

const PHASE_RU = {
  active: 'активна',
  paused: 'приостановлена',
  blocked: 'заблокирована',
  complete: 'завершена',
}

/** Render a bounded, value-only Russian goal status for command/Web surfaces. */
export function formatGoalStatusRu(goal) {
  if (!goal) return 'Цель не задана. Запуск: /goal <описание>.'
  const phase = PHASE_RU[goal.phase] ?? 'неизвестно'
  const activation = goal.phase !== 'active'
    ? 'выключено'
    : goal.activation === 'armed' ? 'автоматически' : 'требуется восстановление'
  const blocker = goal.phase === 'blocked' && goal.blockedReason
    ? `\nПричина остановки: ${String(goal.blockedReason.code).slice(0, 64)} — ${String(goal.blockedReason.message).replace(/[\r\n\0]/gu, ' ').slice(0, 512)}.`
    : ''
  return [
    `Цель: ${String(goal.objective).replace(/[\r\n\0]/gu, ' ').slice(0, 1_024)}`,
    `Состояние: ${phase}; продолжение: ${activation}; раунды: ${goal.roundsStarted}/${goal.maxGoalRounds}.`,
    `Управление: /goal pause, /goal resume, /goal clear.${blocker}`,
  ].join('\n')
}

/** Deny interactive-question tools only for an actively armed autonomous goal. */
export function goalQuestionGuard(execution, goals) {
  if (!QUESTION_TOOL.test(String(execution?.name ?? '')) || !execution?.agent) return undefined
  let goal
  try {
    goal = goals.get(execution.agent)
  } catch {
    return 'Состояние автономной цели недоступно: интерактивный вопрос запрещён до безопасного восстановления состояния.'
  }
  if (!isAutonomous(goal)) return undefined
  return 'В автономном режиме нельзя ждать ответа пользователя: выберите безопасный обратимый путь; если не хватает обязательных данных или подтверждения для необратимого действия, заблокируйте цель с причиной.'
}

function safeBlock(goals, agent, reason) {
  const current = goals.get(agent)
  if (!isAutonomous(current)) return false
  goals.block(agent, goalRef(current), reason)
  return true
}

/** R119: /goal и автономные циклы стартуют только в BUILD (DESIGN.md раздел 4). */
export function goalModeBlocker(agent) {
  const mode = agentEffectiveMode(agent)
  if (mode === 'build') return null
  return Object.freeze({
    code: 'mode-required',
    message: `Автономная цель недоступна в режиме ${mode.toUpperCase()}: для изменений нужны /mode build${featuresFor(agent).full ? ', Mode без ограничения анализа (/taskmode)' : ''} и завершённый штатный /plan; затем продолжите /goal resume.`,
  })
}

function enforceBuildMode(goals, agent) {
  const blocker = goalModeBlocker(agent)
  if (!blocker) return false
  return safeBlock(goals, agent, blocker)
}

export class GoalPolicyController {
  constructor(options = {}) {
    this.maxRequestFailures = positiveInteger(options.maxRequestFailures, DEFAULT_MAX_REQUEST_FAILURES, 20)
    this.maxGoalDurationMs = positiveInteger(options.maxGoalDurationMs, DEFAULT_MAX_GOAL_DURATION_MS, 24 * 60 * 60 * 1_000)
    this.maxToolCalls = positiveInteger(options.maxToolCalls, DEFAULT_MAX_TOOL_CALLS, 10_000)
    this.settleTimeoutMs = positiveInteger(options.settleTimeoutMs, DEFAULT_SETTLE_TIMEOUT_MS, 5 * 60_000)
    this.uiSettleDelayMs = nonNegativeInteger(options.uiSettleDelayMs, DEFAULT_UI_SETTLE_DELAY_MS, 2_000)
    this.now = options.now ?? Date.now
    this.sleep = options.sleep ?? abortableDelay
    this.failures = new WeakMap()
    this.toolCalls = new WeakMap()
    this.toolLoops = new WeakMap()
    this.activeSince = new WeakMap()
  }

  resetRequestFailures(agent) {
    this.failures.delete(agent)
  }

  activeDeadlineStart(agent, goal) {
    if (!isAutonomous(goal)) {
      this.activeSince.delete(agent)
      return undefined
    }
    const previous = this.activeSince.get(agent)
    const startedAt = previous?.id === goal.id ? previous.startedAt : this.now()
    this.activeSince.set(agent, { id: goal.id, startedAt })
    return startedAt
  }

  noteToolResult(execution, result, goals) {
    const agent = execution?.agent
    if (!agent) return false
    const current = goals.get(agent)
    if (!isAutonomous(current)) {
      this.toolLoops.delete(agent)
      return false
    }
    let loop = this.toolLoops.get(agent)
    if (loop?.id !== current.id || loop?.revision !== current.revision) {
      loop = { id: current.id, revision: current.revision, guard: new ToolLoopGuard() }
      this.toolLoops.set(agent, loop)
    }
    if (!loop.guard.observe(execution.callId, execution.name, execution.arguments, { content: result.content, isError: result.isError, error: result.error, value: result.value })) return false
    const blocked = safeBlock(goals, agent, {
      code: 'tool-loop-detected',
      message: `Автономная цель остановлена: ${TOOL_LOOP_LIMIT} одинаковых вызовов инструмента подряд с неизменным результатом. Проверьте причину; продолжить — /goal resume.`,
    })
    if (blocked) agent.cancel?.({ kind: 'hook', reason: 'tool-loop-detected' }, { keepInbox: true })
    return blocked
  }

  noteToolCall(agent, goals) {
    const current = goals.get(agent)
    if (!isAutonomous(current)) return false
    const previous = this.toolCalls.get(agent)
    const sameRevision = previous?.id === current.id && previous?.revision === current.revision
    const count = (sameRevision ? previous.count : 0) + 1
    this.toolCalls.set(agent, { id: current.id, revision: current.revision, count })
    if (count < this.maxToolCalls) return false
    return safeBlock(goals, agent, {
      code: 'budget-exhausted',
      message: `Автономная цель остановлена: исчерпан бюджет ${this.maxToolCalls} вызовов инструментов.`,
    })
  }

  noteRequestFailure(agent, goals) {
    const current = goals.get(agent)
    if (!isAutonomous(current)) {
      this.resetRequestFailures(agent)
      return false
    }
    const previous = this.failures.get(agent)
    const sameRevision = previous?.id === current.id && previous?.revision === current.revision
    const count = (sameRevision ? previous.count : 0) + 1
    this.failures.set(agent, { id: current.id, revision: current.revision, count })
    if (count < this.maxRequestFailures) return false
    const blocked = safeBlock(goals, agent, {
      code: 'request-retry-limit',
      message: `Автономная цель остановлена после ${count} ошибок запроса модели подряд.`,
    })
    if (blocked) this.resetRequestFailures(agent)
    return blocked
  }

  enforceDeadline(agent, goals) {
    const current = goals.get(agent)
    const startedAt = this.activeDeadlineStart(agent, current)
    if (startedAt === undefined) return false
    if (this.now() - startedAt < this.maxGoalDurationMs) return false
    return safeBlock(goals, agent, {
      code: 'time-limit',
      message: `Автономная цель остановлена по лимиту времени ${this.maxGoalDurationMs} мс.`,
    })
  }

  /**
   * `agent/turn-stopping` is already after every submitted tool result in DSH.
   * This barrier additionally waits for live descendants, performs the public
   * session durability checkpoint, then yields one bounded browser-render tick.
   */
  async settleBeforeContinuation(agent, services, signal) {
    const liveChildren = []
    const work = (async () => {
      const descendants = await services.subagents.listDescendants(agent.id, signal)
      const waits = []
      for (const entry of descendants) {
        const child = services.agents.get(entry.id)
        if (child) {
          liveChildren.push(child)
          waits.push(child.whenIdle())
        }
      }
      await Promise.all(waits)
      await services.sessions.flush(agent.session)
      await this.sleep(this.uiSettleDelayMs, signal)
      return true
    })()
    // A late cooperative settlement is observed to avoid an unhandled rejection;
    // native DSH teardown remains the owner of child cancellation/quiescence.
    work.catch(() => {})
    let timer
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), this.settleTimeoutMs)
    })
    const abort = signal
      ? new Promise((_, reject) => {
          if (signal.aborted) reject(signal.reason ?? new Error('ABORTED'))
          else signal.addEventListener('abort', () => reject(signal.reason ?? new Error('ABORTED')), { once: true })
        })
      : new Promise(() => {})
    try {
      const settled = await Promise.race([work, timeout, abort])
      if (settled) return true
      for (const child of liveChildren) {
        try { child.cancel?.('settlement-timeout') } catch {}
      }
      safeBlock(services.goals, agent, {
        code: 'settlement-timeout',
        message: `Автономная цель остановлена: дочерние процессы или интерфейс не стабилизировались за ${this.settleTimeoutMs} мс.`,
      })
      return false
    } finally {
      clearTimeout(timer)
    }
  }
}

function commandResult(ctx, invocation) {
  const action = invocation.rawInput.trim().toLowerCase() || 'status'
  try {
    const current = ctx.goals.get(invocation.agent)
    if (action === 'status') return { kind: 'success', text: formatGoalStatusRu(current) }
    if (!current) return { kind: 'error', text: 'Цель не задана. Используйте /goal <описание>.' }
    if (action === 'recover' || action === 'resume') {
      return { kind: 'success', text: formatGoalStatusRu(ctx.goals.resume(invocation.agent, goalRef(current))) }
    }
    if (action === 'stop' || action === 'pause') {
      if (current.phase !== 'active') return { kind: 'success', text: formatGoalStatusRu(current) }
      return { kind: 'success', text: formatGoalStatusRu(ctx.goals.pause(invocation.agent, goalRef(current))) }
    }
    return { kind: 'error', text: 'Допустимо: /dev-goal status|recover|stop. Новая цель: /goal <описание>.' }
  } catch {
    return { kind: 'error', text: 'Операция с целью отклонена из-за изменившегося состояния. Повторите /dev-goal status.' }
  }
}

/** R174: preserve the native command and render the phase after synchronous policy. */
export function mountNativeGoalStatus(ctx, agent) {
  const native = ctx.commands.find(agent, 'goal')
  if (native?.definitionId !== '@deepseek-ai/dsh-command-goal') return null
  const scope = createScope(ctx, agent)
  try {
    scope.ctx.inject(['commands'], scoped => scoped.commands.register({
      ...native,
      async handler(invocation) {
        const result = await native.handler(invocation)
        const current = ctx.goals.get(invocation.agent)
        return result.kind === 'success' && current?.phase === 'blocked' && current.blockedReason?.code === 'mode-required'
          ? native.handler({ ...invocation, rawInput: '', attachments: [] })
          : result
      },
    }))
  } catch (error) { scope.rawDispose(); throw error }
  return scope.rawDispose
}

/** The native goal command is available in every preset. Development enables these limits. */
function goalLimits(target) {
  const features = featuresFor(target)
  return features.development || features.full
}

/** Compose policy around native dsh-goal, command-goal, and goal-round-driver. */
export function apply(ctx, config = {}) {
  const controller = new GoalPolicyController(config)
  const timers = new Map()
  const goalCommands = new Map()
  const mountGoal = agent => {
    if (!goalLimits(agent)) return
    if (!goalCommands.has(agent)) {
      const dispose = mountNativeGoalStatus(ctx, agent)
      if (dispose) goalCommands.set(agent, dispose)
    }
  }

  const scheduleDeadline = (agent) => {
    if (!goalLimits(agent)) return
    clearTimeout(timers.get(agent))
    timers.delete(agent)
    let goal
    try { goal = ctx.goals.get(agent) } catch { return }
    const startedAt = controller.activeDeadlineStart(agent, goal)
    if (startedAt === undefined) return
    const remaining = controller.maxGoalDurationMs - (controller.now() - startedAt)
    if (remaining <= 0) {
      controller.enforceDeadline(agent, ctx.goals)
      return
    }
    const timer = setTimeout(() => {
      timers.delete(agent)
      try { controller.enforceDeadline(agent, ctx.goals) } catch (error) {
        ctx.logger?.(name)?.warn?.(`dev-teams-goal-policy: deadline check failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }, remaining)
    timer.unref?.()
    timers.set(agent, timer)
  }

  const disposers = []
  disposers.push(ctx.commands.register({
    name: 'dev-goal',
    description: 'Автономная цель /goal: status — состояние, recover — восстановить, stop — остановить',
    input: { hint: '[status|recover|stop]' },
    recordInput: false,
    handler: (invocation) => commandResult(ctx, invocation),
  }))
  disposers.push(ctx.tools.guard((execution) => {
    if (!goalLimits(execution.agent)) return
    const denied = goalQuestionGuard(execution, ctx.goals)
    if (denied) return denied
    if (execution?.agent) controller.noteToolCall(execution.agent, ctx.goals)
    return undefined
  }))
  disposers.push(ctx.on('tools/result', (execution, result) => {
    if (!goalLimits(execution.agent)) return
    if (ctx.get?.('devTeamsModelFallback')?.managesToolLoops(execution.agent)) {
      controller.toolLoops.delete(execution.agent)
      return
    }
    controller.noteToolResult(execution, result, ctx.goals)
  }))
  disposers.push(ctx.on('goal/changed', ({ agent }) => {
    if (!goalLimits(agent)) return
    try { if (enforceBuildMode(ctx.goals, agent)) return } catch (error) {
      ctx.logger?.(name)?.warn?.(`dev-teams-goal-policy: mode check failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    scheduleDeadline(agent)
  }))
  disposers.push(ctx.on('agent/created', ({ agent }) => { mountGoal(agent); scheduleDeadline(agent) }))
  for (const agent of ctx.agents.list()) mountGoal(agent)
  disposers.push(ctx.on('agent/disposed', ({ agent }) => {
    goalCommands.get(agent)?.()
    goalCommands.delete(agent)
    clearTimeout(timers.get(agent))
    timers.delete(agent)
    controller.resetRequestFailures(agent)
    controller.toolCalls.delete(agent)
    controller.toolLoops.delete(agent)
    controller.activeSince.delete(agent)
  }))
  disposers.push(ctx.on('agent/request-finish', async (payload, next) => {
    if (payload.reason.kind !== 'error' || !goalLimits(payload.agent)) return next()
    const action = await next()
    if (controller.noteRequestFailure(payload.agent, ctx.goals)) return undefined
    return action
  }))
  disposers.push(ctx.on('session/event', (session, event) => {
    if (event.type !== 'assistant/message') return
    const agent = ctx.agents.get(session.id)
    if (agent?.session === session) controller.resetRequestFailures(agent)
  }))
  disposers.push(ctx.on('agent/turn-stopping', async ({ agent, signal }) => {
    if (!goalLimits(agent)) return
    if (enforceBuildMode(ctx.goals, agent)) return
    if (controller.enforceDeadline(agent, ctx.goals)) return
    const current = ctx.goals.get(agent)
    if (!isAutonomous(current)) return
    await controller.settleBeforeContinuation(agent, ctx, signal)
  }))

  return () => {
    for (const dispose of goalCommands.values()) dispose()
    goalCommands.clear()
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
    for (const dispose of disposers.toReversed()) dispose?.()
  }
}

export default { name, inject, apply }
