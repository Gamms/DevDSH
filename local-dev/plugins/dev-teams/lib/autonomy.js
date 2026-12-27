import { featuresFor } from './project-presets.js'
/**
 * R57–R66: later, heartbeat, checks, file/Cognee/OpenViking memory, ACP inbound,
 * YOLO, lessons, ReAct. compaction-basic остаётся владельцем сжатия.
 */
import { dirname, resolve } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { parseCommand } from '@deepseek-ai/dsh-commands'
import { createAutonomy, formatSessionStatus, getAutonomy, parseDelay, REACT_SYSTEM_PROMPT } from './autonomy-core.js'
import { agentEffectiveMode, currentMode, evaluateToolCall } from './mode-core.js'

export const name = 'dev-teams-autonomy'
export const inject = ['commands', 'tools', 'agents']
export { createAutonomy, REACT_SYSTEM_PROMPT }

export function deliverAutonomyMessage(text, hosts = {}) {
  if (typeof hosts.send === 'function') return hosts.send(text, hosts.item)
  const targetId = hosts.sessionId
  const agent = hosts.agent ?? (targetId ? hosts.agents?.get?.(targetId) : undefined)
  if (!agent && targetId && typeof hosts.sessionController?.resolveAgent === 'function') {
    // Чтение истории в UI не обязано создавать Agent. Штатный resolver
    // восстанавливает именно существующий сеанс с его preset и ownership.
    return hosts.sessionController.resolveAgent(targetId).then((result) => {
      if (result.error?.code === 'session/not-found') {
        // Сеанс удалён: задание получает статус SESSION_GONE_STATUS и не доставляется другому агенту.
        const gone = new Error('NO_SESSION')
        gone.code = 'TARGET_GONE'
        throw gone
      }
      if (result.error) throw result.error
      return deliverAutonomyMessage(text, { ...hosts, agent: result.agent, sessionController: undefined })
    })
  }
  // Как composer: известная команда — локальный dispatcher; неизвестный slash
  // и экранированный текст остаются обычным сообщением. Команда без input
  // перехватывается только без аргументов.
  const line = String(text).trim()
  const parsed = parseCommand(line)
  const command = agent && parsed ? hosts.commands?.find?.(agent, parsed.name) : undefined
  if (command && (parsed.rawInput === '' || command.input !== undefined) && typeof hosts.commands?.execute === 'function') {
    return hosts.commands.execute(agent, line, [], new AbortController().signal).then((execution) => {
      if (!execution) throw new Error('COMMAND_UNAVAILABLE')
      return { ok: execution.result?.kind !== 'error', commandId: execution.commandId, result: execution.result }
    })
  }
  if (typeof agent?.followup === 'function') {
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: String(text) }],
      source: { kind: 'user' },
    }))
    return { ok: true }
  }
  const error = new Error('NO_SESSION')
  if (!hosts.deferUnavailable && targetId && !hosts.agent && targetGone(hosts.agents, targetId)) error.code = 'TARGET_GONE'
  throw error
}

function targetGone(agents, targetId) {
  if (!agents || agents.get?.(targetId)) return false
  if (typeof agents.size === 'number') return agents.size > 0
  return Boolean(firstAgent(agents))
}

function requestTargetId(invocation) {
  return invocation?.agent?.session?.id ?? invocation?.agent?.id ?? invocation?.session?.id
}

function firstAgent(agents) {
  if (!agents) return null
  if (typeof agents.values === 'function') {
    const first = agents.values().next?.()
    if (first && !first.done) return first.value
    for (const item of agents.values()) return item
  }
  return null
}

function lessonScopeForCommand(a, b) { return resolve(a).toLowerCase() === resolve(b).toLowerCase() }

function rawInput(invocation) {
  return String(invocation?.rawInput ?? invocation?.input ?? '').trim()
}

export function autonomyModeDenied(invocation) {
  const mode = invocation?.agent ? agentEffectiveMode(invocation.agent) : currentMode()
  if (mode === 'build') return null
  return { kind: 'error', text: `Автономный цикл недоступен в режиме ${mode.toUpperCase()}: для изменений нужен /mode build${featuresFor(invocation?.agent).full ? ' и Mode без ограничения анализа (/taskmode)' : ''}.` }
}

/** R258: ход проверки в режиме наблюдения идёт с правами ASK до своего окончания (agent/status → idle). */
export function createObserveGate({ evaluate = evaluateToolCall } = {}) {
  const active = new Map()
  const release = agent => { if (agent?.id) active.delete(agent.id) }
  return {
    arm(agent, checkId) { if (agent?.id) active.set(agent.id, checkId) },
    release,
    has: agent => Boolean(agent?.id) && active.has(agent.id),
    denial(exec) {
      const id = exec?.agent?.id
      if (!id || !active.has(id)) return undefined
      const verdict = evaluate({ mode: 'ask', toolName: exec.name, input: exec.arguments ?? {} })
      if (verdict?.allow !== false && verdict?.reason === 'read' && !['send_message', 'interrupt_agent', 'todo_write', 'exit_plan_mode'].includes(exec.name.replace(/^builtin:/u, ''))) return undefined
      return `Режим наблюдения проверки: ${exec.name} заблокирован — только чтение. Опишите, что сделали бы. Выполнение включается командой /check act ${active.get(id) ?? '<id>'}.`
    },
    onStatus(payload) { if (payload?.status === 'idle') release(payload.agent) },
  }
}

function messageText(message) {
  const content = message?.content
  if (typeof content === 'string') return content
  return Array.isArray(content) ? content.filter((block) => block?.type === 'text').map((block) => String(block.text ?? '')).join('\n') : ''
}

function parseCheckInput(raw) {
  const text = String(raw ?? '').trim()
  if (!text || /^list$/iu.test(text)) return { action: 'list' }
  const cancel = /^cancel\s+(\S+)/iu.exec(text)
  if (cancel) return { action: 'cancel', id: cancel[1] }
  const mode = /^(act|observe)\s+(\S+)$/iu.exec(text)
  if (mode) return { action: mode[1].toLowerCase(), id: mode[2] }
  const every = /^(?:every\s+)?(\d+(?:\.\d+)?\s*(?:ms|s|m|h)?)\s+(.+)$/iu.exec(text)
  if (every) return { action: 'add', interval: every[1].trim(), everyMs: parseDelay(every[1]), prompt: every[2] }
  return { action: 'usage' }
}

function handleCheckCommand(autonomy, raw, cmd = 'check', targetId) {
  const parsed = parseCheckInput(raw)
  if (parsed.action === 'list') {
    const rows = autonomy.checks.list().filter(item => item.targetId === targetId)
    if (!rows.length) return { kind: 'success', text: 'Проверок нет.', data: { checks: [] } }
    const text = rows.map((item) => `${item.id} · каждые ${item.everyMs}мс · ${item.mode === 'observe' ? 'наблюдение' : 'выполнение'} · ${item.prompt}`).join('\n')
    return { kind: 'success', text, data: { checks: rows } }
  }
  if (parsed.action === 'cancel') {
    if (!autonomy.checks.list().some(item => item.id === parsed.id && item.targetId === targetId)) return { kind: 'error', text: 'Проверка этого чата не найдена.' }
    const result = autonomy.checks.cancel(parsed.id)
    return result.cancelled
      ? { kind: 'success', text: `Проверка ${parsed.id} снята.`, data: result }
      : { kind: 'error', text: `Проверка ${parsed.id} не найдена.` }
  }
  if (parsed.action === 'act' || parsed.action === 'observe') {
    if (!autonomy.checks.list().some(item => item.id === parsed.id && item.targetId === targetId)) return { kind: 'error', text: 'Проверка этого чата не найдена.' }
    const result = autonomy.checks.setMode(parsed.id, parsed.action)
    if (!result.ok) return { kind: 'error', text: `Проверка ${parsed.id} не найдена.` }
    return parsed.action === 'act'
      ? { kind: 'success', text: `Проверка ${parsed.id} переведена в выполнение: агент будет вносить изменения по её задаче.`, data: result.item }
      : { kind: 'success', text: `Проверка ${parsed.id} переведена в наблюдение: агент только опишет, что сделал бы.`, data: result.item }
  }
  if (parsed.action === 'add') {
    const data = autonomy.checks.add({ everyMs: parsed.everyMs, prompt: parsed.prompt, targetId })
    return {
      kind: 'success',
      text: `Проверка каждые ${parsed.interval} в режиме наблюдения: ${parsed.prompt}. Агент только опишет, что сделал бы. Включить выполнение: /${cmd} act ${data.id}`,
      data,
    }
  }
  return { kind: 'error', text: `Укажите интервал и текст: /${cmd} 5m проверить индекс. Или /${cmd} list, /${cmd} cancel <id>, /${cmd} act <id> (выполнение), /${cmd} observe <id> (наблюдение)` }
}

export function apply(ctx, config = {}) {
  // Состояние автономии живёт в каталоге проекта, а не запуска хоста.
  const cwd = config.cwd ?? (config.devEnvPath ? dirname(resolve(config.devEnvPath)) : process.cwd())
  const persistDir = config.persistDir
  const observeGate = createObserveGate()
  let sessionControllerRef

  const send = async (text, item = {}) => {
    if (typeof config.send === 'function') return config.send(text, item)
    // R229: an item without its own chat is never delivered to the chat that happened to be active last.
    if (!item.targetId) throw Object.assign(new Error('NO_SESSION'), { code: 'TARGET_GONE' })
    const target = (ctx.agents)?.get?.(item.targetId) ?? (await sessionControllerRef?.resolveAgent(item.targetId))?.agent
    if (target && !featuresFor(target).enhancements) throw new Error('PROJECT_PRESET_ENHANCEMENT_DISABLED')
    if (item.everyMs) {
      const agent = (ctx.agents)?.get?.(item.targetId) ?? (await sessionControllerRef?.resolveAgent(item.targetId))?.agent
      if (!agent) throw new Error('NO_SESSION')
      if (!featuresFor(agent).development) throw new Error('PROJECT_PRESET_REQUIRES_DEVELOPMENT')
      if (item.mode === 'observe') {
        // R258: наблюдение не вклинивается в идущий ход; проверка ждёт следующего тика.
        if (agent.status !== 'idle') throw Object.assign(new Error('TARGET_BUSY'), { code: 'TARGET_BUSY' })
        observeGate.arm(agent, item.id)
        try {
          const delivered = await deliverAutonomyMessage(text, { sessionId: item.targetId, agents: ctx.agents, sessionController: sessionControllerRef, commands: ctx.commands, deferUnavailable: true })
          if (agent.status === 'idle') observeGate.release(agent)
          return delivered
        } catch (error) { observeGate.release(agent); throw error }
      }
    }
    return deliverAutonomyMessage(text, {
      sessionId: item.targetId,
      agents: ctx.agents,
      sessionController: sessionControllerRef,
      commands: ctx.commands,
      deferUnavailable: true, // Пока сервис восстановления запускается, сохраняем задание.
    })
  }

  const autonomyOptions = {
    cwd,
    stateRoot: config.stateRoot,
    persistDir,
    send,
    yolo: config.yolo ?? process.env.YOLO_MODE ?? 'on',
    heartbeatMs: config.heartbeatMs,
    now: config.now,
    setTimeout: config.setTimeout ?? setTimeout,
    clearTimeout: config.clearTimeout ?? clearTimeout,
    log: (message) => ctx.logger?.(name)?.warn?.(`dev-teams-autonomy: ${message}`),
  }
  // Один инстанс autonomy на проект в процессе; явный persistDir остаётся для тестов.
  const autonomy = persistDir ? createAutonomy(autonomyOptions) : getAutonomy(cwd, autonomyOptions)
  const owners = new Set([autonomy])
  const forAgent = agent => {
    const project = agent?.session?.header?.cwd ?? cwd
    const owner = lessonScopeForCommand(project, cwd) ? autonomy : getAutonomy(project, { ...autonomyOptions, cwd: project, persistDir: undefined })
    owners.add(owner)
    return owner
  }
  void autonomy.schedule.tick()
  void autonomy.checks.tick()
  autonomy.heartbeat.pulse()

  const heartbeatMs = Math.max(5000, Number(config.heartbeatMs) || 60_000)
  let heartbeatTimer
  const startHeartbeatTimer = () => {
    if (heartbeatTimer) return
    // п.101: heartbeat только обновляет статус и таймеры; восстановление цели —
    // native goal driver и auto-continue.
    heartbeatTimer = setInterval(() => {
      for (const owner of owners) {
        if (!owner.heartbeat.status().running) continue
        owner.heartbeat.pulse()
        void owner.schedule.tick()
        void owner.checks.tick()
      }
    }, heartbeatMs)
    heartbeatTimer.unref?.()
  }
  const stopHeartbeatTimer = () => {
    clearInterval(heartbeatTimer)
    heartbeatTimer = undefined
  }
  if (autonomy.heartbeat.status().running) startHeartbeatTimer()

  // R175/R101: compaction never writes inferred facts; explicit /learn owns approval.
  const disposers = []
  // R258: монотонный guard ядра — наблюдение нельзя обойти чужим pre-execute.
  if (typeof ctx.tools?.guard === 'function') disposers.push(ctx.tools.guard(exec => observeGate.denial(exec)))
  if (typeof ctx.on === 'function') {
    disposers.push(ctx.on('agent/status', payload => observeGate.onStatus(payload)))
    disposers.push(ctx.on('agent/disposed', ({ agent } = {}) => observeGate.release(agent)))
  }
  if (typeof ctx.on === 'function') {
    disposers.push(ctx.on('agent/created', ({ agent }) => {
      const owner = forAgent(agent)
      void owner.schedule.tick()
      void owner.checks.tick()
    }))
    // R118: bounded recall уроков перед шагом модели — только при новом сообщении
    // пользователя, до 5 совпавших строк lessons.md, без хода модели и сети.
    disposers.push(ctx.on('agent/pre-step', async (payload, next) => {
      const decision = await next()
      if (!featuresFor(payload.agent).development || !decision || decision.kind === 'reject') return decision
      const claimed = Array.isArray(payload?.messages) ? payload.messages : []
      const userText = claimed.filter((message) => message?.source?.kind === 'user').map(messageText).join('\n')
      if (!userText.trim()) return decision
      const lessons = forAgent(payload.agent).lessons.relevant(userText)
      if (!lessons.length) return decision
      const recall = createUserMessage({
        content: [{ type: 'text', text: `Уроки проекта (ручные записи /lesson, lessons.md):\n${lessons.map((line) => `- ${line}`).join('\n')}` }],
        source: { kind: name, form: 'recall' },
      })
      const messages = Array.isArray(decision.messages) ? decision.messages : []
      const lastClaimed = messages.findLastIndex((message) => claimed.includes(message))
      return { ...decision, messages: messages.toSpliced(lastClaimed + 1, 0, recall) }
    }))
  }

  // Строка ReAct входит в единственную секцию dev-teams:contract (lib/prompt.js).
  ctx.inject?.(['sessionController'], (ready) => {
    sessionControllerRef = ready.sessionController
    void autonomy.schedule.tick()
  })

  const ok = (text, data) => ({ kind: 'success', text, data })
  const fail = (text) => ({ kind: 'error', text })

  disposers.push(ctx.commands.register({
    name: 'later',
    description: 'Schedule a session message, list entries, or cancel an entry',
    input: { hint: 'list | cancel <id> | 30s message' },
    recordInput: false,
    handler(invocation) {
      const raw = rawInput(invocation)
      const owner = forAgent(invocation.agent)
      const own = owner.schedule.list({ includeFinished: true }).filter((item) => item.targetId === requestTargetId(invocation))
      if (raw === 'list') return ok(own.length ? own.map((item) => `${item.id} · ${item.project} · ${new Date(item.at).toLocaleString('ru')} · ${item.status ?? (item.sent ? 'delivered' : 'scheduled')}\n${item.text}`).join('\n\n') : 'Запланированных запусков нет.')
      const cancel = /^cancel\s+(\S+)$/u.exec(raw)
      if (cancel) return own.some((item) => item.id === cancel[1]) ? ok(owner.schedule.cancel(cancel[1]).cancelled ? 'Задание отменено.' : 'Задание уже выполняется или завершено.') : fail('Задание этой сессии не найдено.')
      const match = /^(\d+(?:\.\d+)?\s*(?:ms|s|m|h)?)\s+(.+)$/iu.exec(rawInput(invocation))
      if (!match) return fail('Укажите задержку и текст: /later 30s сообщение')
      return ok(`Отложено на ${match[1]}: ${match[2]}`, owner.schedule.later({
        delay: match[1],
        text: match[2],
        targetId: requestTargetId(invocation),
        project: invocation.agent?.session?.header?.cwd,
      }))
    },
  }))
  disposers.push(ctx.commands.register({
    name: 'heartbeat',
    description: 'Пульс длинной сессии: status|start|stop',
    input: { hint: '[status|start|stop]' },
    recordInput: false,
    handler(invocation) {
      const owner = forAgent(invocation.agent)
      const action = rawInput(invocation).toLowerCase() || 'status'
      if (action === 'start') {
        const denied = autonomyModeDenied(invocation)
        if (denied) return denied
        const started = owner.heartbeat.start()
        startHeartbeatTimer()
        return ok(started.text, owner.heartbeat.status())
      }
      if (action === 'stop') {
        const stopped = owner.heartbeat.stop()
        return ok(stopped.text, owner.heartbeat.status())
      }
      if (action === 'pulse') return ok(owner.heartbeat.pulse().text, owner.heartbeat.status())
      return ok(owner.heartbeat.status().text, owner.heartbeat.status())
    },
  }))
  disposers.push(ctx.commands.register({
    name: 'check',
    description: 'Регулярная проверка: 5m текст (наблюдение), list, cancel <id>, act <id>, observe <id>',
    input: { hint: '5m текст | list | cancel <id> | act <id> | observe <id>' },
    recordInput: false,
    handler(invocation) {
      const denied = ['add', 'act'].includes(parseCheckInput(rawInput(invocation)).action) ? autonomyModeDenied(invocation) : null
      return denied ?? handleCheckCommand(forAgent(invocation.agent), rawInput(invocation), 'check', requestTargetId(invocation))
    },
  }))
  disposers.push(ctx.commands.register({
    name: 'loop',
    description: 'Регулярная проверка по расписанию (как /check)',
    input: { hint: '5m текст | every 5m текст | list | cancel <id> | act <id> | observe <id>' },
    recordInput: false,
    handler(invocation) {
      const denied = ['add', 'act'].includes(parseCheckInput(rawInput(invocation)).action) ? autonomyModeDenied(invocation) : null
      return denied ?? handleCheckCommand(forAgent(invocation.agent), rawInput(invocation), 'loop', requestTargetId(invocation))
    },
  }))
  disposers.push(ctx.commands.register({
    name: 'sessions',
    description: 'Сводка пульса, отложенных и проверок',
    recordInput: false,
    handler(invocation) {
      const owner = forAgent(invocation.agent)
      const visible = { heartbeat: owner.heartbeat, schedule: { list: () => owner.schedule.list().filter(item => item.targetId === requestTargetId(invocation)) }, checks: { list: () => owner.checks.list().filter(item => item.targetId === requestTargetId(invocation)) } }
      const text = formatSessionStatus(visible)
      return ok(text, {
        heartbeat: owner.heartbeat.status(),
        later: owner.schedule.list().filter(item => item.targetId === requestTargetId(invocation)),
        checks: owner.checks.list().filter(item => item.targetId === requestTargetId(invocation)),
      })
    },
  }))
  disposers.push(ctx.commands.register({
    name: 'react',
    description: 'Показать цикл ReAct Thought → Action → Observation',
    input: { hint: 'status' },
    recordInput: false,
    handler() {
      return ok(REACT_SYSTEM_PROMPT, { prompt: REACT_SYSTEM_PROMPT })
    },
  }))
  disposers.push(ctx.commands.register({
    name: 'lesson',
    description: 'Записать урок в память и lessons.md',
    input: { hint: 'текст урока' },
    recordInput: false,
    async handler(invocation) {
      const text = rawInput(invocation)
      if (!text) return fail('Укажите урок: /lesson что сработало или нет')
      const lessonOwner = forAgent(invocation?.agent)
      const recorded = await lessonOwner.lessons.record(text, { source: 'явная /lesson', confirmation: 'user-command' })
      if (!recorded.ok) return fail(recorded.reason === 'SECRET_REJECTED' ? 'Секрет в урок писать нельзя.' : recorded.reason === 'DUPLICATE' ? 'Такой урок уже записан.' : 'Урок не записан. Проверьте источник и повторите после устранения ошибки сохранения.')
      return ok(recorded.pending ? 'Урок записан локально и передан серверу памяти; обработка ещё не завершена.'
        : recorded.backend === 'file' ? `Урок записан локально.${recorded.fallbackReason ? ' Удалённая память не подтвердила запись: ' + recorded.fallbackReason + '.' : ''}`
          : `Урок записан в ${recorded.backend} и локальный lessons.md.`, recorded)
    },
  }))
  const output = {
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ok: { type: 'boolean', required: true },
        text: { type: 'string', required: true },
      },
    },
    render: (_args, value) => [{ type: 'text', text: value.text }],
  }

  ctx.tools.register(defineTool({
    name: 'memory_distill',
    description: 'Подготовить один неподтверждённый кандидат для явной /learn. Ничего не сохраняет; сводка или verified=true не заменяют первичное доказательство.',
    parameters: {
      text: { type: 'string', description: 'Один кандидат и его первичный источник, до 4000 символов; не полная история', required: true },
    },
    output,
    async execute(args, exec) {
      if (!featuresFor(exec.agent).memory) throw new Error('PROJECT_PRESET_MEMORY_DISABLED')
      const distilled = await forAgent(exec.agent).memory.distillFacts(args.text)
      return { ok: distilled.ok, text: distilled.ok ? `Ничего не сохранено. Кандидат не проверен: ${distilled.candidates[0]}\nДля сверки и подтверждения: /learn <факт и первичный источник>.` : 'Кандидат не принят: нужен непустой текст до 4000 символов без секретов.' }
    },
  }))
  // п.25: lesson, access_profile, react, acp_rpc сняты из каталога модели —
  // остаются командами /lesson, /react, /acp-connect и handleAcpRpc; /profile — алиас /mode (R201 D-11).

  return () => {
    stopHeartbeatTimer()
    for (const owner of owners) owner.dispose?.()
    for (const dispose of disposers.toReversed()) dispose?.()
  }
}

export default { name, inject, apply }
