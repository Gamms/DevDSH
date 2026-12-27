import { featuresFor } from './project-presets.js'
/**
 * Ограниченное возобновление цели после обычного обрыва модели/инструмента.
 * Same-session продолжение раунда остаётся у native goal-round-driver.
 */
export const name = 'dev-teams-auto-continue'
export const inject = ['goals', 'agents']

const DEFAULT_MAX_RESUMES = 8
const DEFAULT_IDLE_GRACE_MS = 1500
const ORDINARY = new Set([
  'ordinary',
  'model-timeout',
  'model-error',
  'tool-error',
  'tool-timeout',
  'connection-reset',
  'provider-5xx',
  'rate-limit',
  'truncated',
  'idle-interrupt',
])
const TERMINAL = new Set(['complete', 'completed', 'failed', 'cancelled', 'blocked'])

function clampInt(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(number)))
}

export function normalizeAutoContinueConfig(config = {}) {
  return Object.freeze({
    mode: config.mode === 'off' ? 'off' : 'on',
    maxResumes: clampInt(config.maxResumes, DEFAULT_MAX_RESUMES, 0, 50),
    idleGraceMs: clampInt(config.idleGraceMs, DEFAULT_IDLE_GRACE_MS, 0, 600_000),
  })
}

export function decideAutoContinue(input = {}) {
  const config = normalizeAutoContinueConfig(input)
  if (config.mode === 'off' || config.maxResumes === 0) {
    return Object.freeze({ action: 'skip', reason: 'OFF', resume: false })
  }
  if (input.kind === 'round' || input.nativeRound === true) {
    return Object.freeze({ action: 'skip', reason: 'NATIVE_ROUND_OWNER', resume: false })
  }
  const phase = String(input.goalPhase ?? '')
  if (TERMINAL.has(phase)) {
    return Object.freeze({ action: 'skip', reason: 'GOAL_TERMINAL', resume: false })
  }
  if (phase !== 'active' && phase !== 'paused') {
    return Object.freeze({ action: 'skip', reason: 'NO_ACTIVE_GOAL', resume: false })
  }
  const kind = String(input.kind ?? 'ordinary')
  if (!ORDINARY.has(kind)) {
    return Object.freeze({ action: 'skip', reason: 'NOT_ORDINARY', resume: false })
  }
  const used = Number.isFinite(Number(input.resumeCount)) ? Math.max(0, Number(input.resumeCount)) : 0
  if (used >= config.maxResumes) {
    return Object.freeze({ action: 'stop', reason: 'RESUME_BUDGET', resume: false, used, max: config.maxResumes })
  }
  return Object.freeze({
    action: 'resume',
    reason: 'ORDINARY_INTERRUPT',
    resume: true,
    used,
    max: config.maxResumes,
    idleGraceMs: config.idleGraceMs,
  })
}

export function formatAutoContinueStatusRu(state = {}) {
  const config = normalizeAutoContinueConfig(state)
  const used = Number.isFinite(Number(state.resumeCount)) ? Math.max(0, Number(state.resumeCount)) : 0
  const mode = config.mode === 'off' ? 'выкл' : 'вкл'
  return `Автопродолжение: ${mode}; возобновлений ${used}/${config.maxResumes}; пауза ${config.idleGraceMs} мс.`
}

function goalRef(goal) {
  return { id: goal.id, revision: goal.revision }
}

export class AutoContinueController {
  constructor(config = {}) {
    this.config = normalizeAutoContinueConfig(config)
    this.counts = new WeakMap()
    this.timers = new Map()
    this.scheduled = new WeakMap()
  }

  used(agent) {
    return this.counts.get(agent) ?? 0
  }

  snapshot(agent) {
    const resumeCount = this.used(agent)
    return Object.freeze({
      ...this.config,
      resumeCount,
      text: formatAutoContinueStatusRu({ ...this.config, resumeCount }),
    })
  }

  decide(input) {
    return decideAutoContinue({ ...this.config, ...input })
  }

  noteResume(agent) {
    const used = this.used(agent) + 1
    this.counts.set(agent, used)
    return used
  }
}

export function apply(ctx, config = {}) {
  const controller = new AutoContinueController(config)
  const disposers = []

  const dropTimer = (agent) => {
    clearTimeout(controller.timers.get(agent))
    controller.timers.delete(agent)
    controller.scheduled.delete(agent)
  }

  const schedule = (agent, kind) => {
    if (!featuresFor(agent).development) return
    const goals = ctx.goals
    if (!goals || !agent) return
    let goal
    try { goal = goals.get(agent) } catch { return }
    const decision = controller.decide({
      kind,
      goalPhase: goal?.phase,
      resumeCount: controller.used(agent),
    })
    if (!decision.resume || !goal) return
    const scheduled = goalRef(goal)
    dropTimer(agent)
    const timer = setTimeout(() => {
      controller.timers.delete(agent)
      const bound = controller.scheduled.get(agent)
      controller.scheduled.delete(agent)
      try {
        const current = goals.get(agent)
        if (!bound || !current || current.id !== bound.id || current.revision !== bound.revision) return
        const again = controller.decide({
          kind,
          goalPhase: current.phase,
          resumeCount: controller.used(agent),
        })
        if (!again.resume || typeof goals.resume !== 'function') return
        goals.resume(agent, bound)
        controller.noteResume(agent)
      } catch (error) {
        ctx.logger?.(name)?.warn?.(`dev-teams-auto-continue: ${error instanceof Error ? error.message : String(error)}`)
      }
    }, controller.config.idleGraceMs)
    timer.unref?.()
    controller.timers.set(agent, timer)
    controller.scheduled.set(agent, scheduled)
  }

  if (typeof ctx.on === 'function') {
    disposers.push(ctx.on('agent/request-finish', async (payload, next) => {
      if (payload.reason.kind !== 'error') return next()
      const action = typeof next === 'function' ? await next() : undefined
      // Тикет bf8debea: запрос, который ядро повторяет само, своим продолжением не дублируем.
      // Цель, уже стоявшую на паузе в момент ошибки (Стоп пользователя, /dev-goal stop),
      // не возобновляем: ошибку обычного хода нельзя считать согласием продолжить цель.
      if (action?.kind === 'retry') return action
      let goal
      try { goal = ctx.goals?.get(payload?.agent) } catch { goal = undefined }
      if (goal?.phase === 'active') schedule(payload?.agent, payload.reason.failure.code ?? 'model-error')
      return action
    }))
    disposers.push(ctx.on('goal/changed', ({ agent }) => {
      const bound = controller.scheduled.get(agent)
      if (!bound) return
      let current
      try { current = ctx.goals?.get(agent) } catch { current = null }
      if (!current || current.id !== bound.id || current.revision !== bound.revision || current.phase === 'paused' || TERMINAL.has(current.phase)) {
        dropTimer(agent)
      }
    }))
  }

  const injected = ctx.inject?.(['commands'], (ready) => ready.commands.register({
    name: 'auto-continue',
    description: 'Только статус автопродолжения цели после обрыва модели или инструмента; продолжить работу — обычным сообщением (в Pi /continue продолжает)',
    input: { hint: 'status' },
    recordInput: false,
    handler(invocation) {
      const snapshot = controller.snapshot(invocation?.agent)
      return { kind: 'success', text: snapshot.text, data: snapshot }
    },
  }))
  if (injected) disposers.push(injected)

  return () => {
    for (const timer of controller.timers.values()) clearTimeout(timer)
    controller.timers.clear()
    for (const dispose of disposers.toReversed()) dispose?.()
  }
}

export default { name, inject, apply }
