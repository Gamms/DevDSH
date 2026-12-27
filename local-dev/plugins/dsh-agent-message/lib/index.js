import { defineTool } from '@deepseek-ai/dsh-tools'
import { createUserMessage, freezeMessage } from '@deepseek-ai/dsh-llm/message'
import z from '@deepseek-ai/schemastery'

export const name = 'dsh-agent-message'
export const inject = ['agents', 'tools', 'sessionQuery']

/** Host 配置由 Harness Settings 持有，`.volatile()` 字段可在运行中更新。 */
export const Config = z.object({
  showTechnicalDetails: z.boolean().default(true).volatile(),
})

export function apply(ctx, config) {
  const agents = ctx.agents
  /** messageId -> { from, to, at, mode }；发送成功即记账，供批量查询及补充本进程发送信息。 */
  const sent = new Map()
  /** 记账表 FIFO 上限：超过则淘汰最老记录，内存恒定。 */
  const SENT_MAX = 1000
  const PAIR_MESSAGE_LIMIT = 10
  const PAIR_WINDOW_MS = 60_000
  const receiptMeaning = 'Статус claimed означает, что целевой агент забрал сообщение из входящих. Он не подтверждает прочтение, ответ или завершение работы.'
  /** 无向 Session 对 -> 最近成功或正在进行的投递预留；只保护当前 Harness 进程。 */
  const pairSends = new Map()
  let lastPairPruneAt = 0

  function showTechnicalDetails() {
    const setting = config?.showTechnicalDetails
    return (setting?.get?.() ?? setting) !== false
  }

  function rememberSent(messageId, from, to, mode) {
    sent.set(messageId, { from, to, at: Date.now(), mode })
    if (sent.size > SENT_MAX) sent.delete(sent.keys().next().value)
  }

  function reservePairSend(from, to) {
    const now = Date.now()
    if (now < lastPairPruneAt || now - lastPairPruneAt >= PAIR_WINDOW_MS) {
      for (const [key, entries] of pairSends) {
        const active = entries.filter((entry) => now - entry.at < PAIR_WINDOW_MS)
        if (active.length === 0) pairSends.delete(key)
        else pairSends.set(key, active)
      }
      lastPairPruneAt = now
    }
    const key = JSON.stringify([String(from), String(to)].sort())
    const recent = (pairSends.get(key) ?? []).filter((entry) => now - entry.at < PAIR_WINDOW_MS)
    if (recent.length >= PAIR_MESSAGE_LIMIT) {
      pairSends.set(key, recent)
      const retryAfterSeconds = Math.max(1, Math.ceil((PAIR_WINDOW_MS - (now - recent[0].at)) / 1000))
      throw new Error('Между двумя чатами допускается до 10 сообщений за 60 секунд. Повторите примерно через ' + retryAfterSeconds + ' секунд.')
    }
    const reservation = { at: now }
    recent.push(reservation)
    pairSends.set(key, recent)
    return () => {
      const current = pairSends.get(key)
      if (current === undefined) return
      const index = current.indexOf(reservation)
      if (index !== -1) current.splice(index, 1)
      if (current.length === 0) pairSends.delete(key)
    }
  }

  /**
   * 等待共享恢复，但调用方取消后立即停止等待。
   *
   * Session Controller 的恢复没有调用方 signal：取消只结束本次工具调用，
   * 不撤回 Controller 已经开始的恢复，也不在取消后投递任何消息。
   */
  async function untilAborted(operation, signal) {
    if (signal === undefined) return operation
    signal.throwIfAborted()
    const aborted = Promise.withResolvers()
    const onAbort = () => { aborted.reject(signal.reason) }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      return await Promise.race([operation, aborted.promise])
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }

  /** 把 Session Controller 的稳定错误映射为插件对模型可读的拒绝。 */
  function targetResolutionError(id, error) {
    switch (error?.code) {
      case 'session/not-found':
        return new Error('Чат не найден. Идентификатор ' + id, { cause: error })
      case 'session/agent-busy':
        return new Error('Нельзя отправить сообщение субагенту через связь независимых чатов.', { cause: error })
      case 'session/writer-held':
        return new Error('Другой процесс занят записью в чат. Повторите отправку позже. Идентификатор ' + id, { cause: error })
      default:
        return error instanceof Error ? error : new Error(String(error))
    }
  }

  function titleOf(agent) {
    const service = ctx.get('sessionTitle')
    if (service !== undefined) {
      try {
        const snapshot = service.get(agent.session)
        if (snapshot && typeof snapshot.title === 'string') return snapshot.title
      } catch (_) {}
    }
    return ''
  }

  /** 按原始索引重放完整 Inbox，只归集当前发送方的回执。 */
  function foldInbox(events, from, to) {
    function ownsMessage(message) {
      const source = message?.source
      if (source?.form !== 'relay' || source.senderSessionId !== from) return false
      if (source.kind === name) return source.targetSessionId === to
      // 早期插件 relay 没有目标字段，目标由其所在的自有 Inbox 日志确认。
      return source.kind === 'plugin' && source.plugin === name && source.targetSessionId === undefined
    }

    const state = { 'next-turn': [], 'next-step': [], claimed: new Set(), discarded: new Set() }
    for (const ev of events) {
      if (ev.type !== 'agent/inbox/spliced') continue
      const s = ev.data
      const list = state[s.target] ?? []
      const removed = list.splice(s.start, s.removedCount ?? 0, ...s.inserted)
      const bucket = s.outcome === 'canceled' ? state.discarded : state.claimed
      for (const message of removed) {
        if (ownsMessage(message)) bucket.add(message.id)
      }
    }
    return {
      pending: new Set(state['next-turn'].concat(state['next-step']).filter(ownsMessage).map((message) => message.id)),
      claimed: state.claimed,
      discarded: state.discarded,
    }
  }

  function archivedIds() {
    const workspace = ctx.get('workspaceRegistry')
    return new Set((workspace?.archivedSessionIds ?? []).map((id) => String(id)))
  }

  function assertTargetNotArchived(id) {
    if (archivedIds().has(String(id))) throw new Error('Целевой чат в архиве. Для отправки сначала восстановите его.')
  }

  function isSubagentSession(header) {
    return header?.origin === 'subagent'
  }

  function assertPeerCaller(agent) {
    if (agent !== undefined && isSubagentSession(agent.session.header)) {
      throw new Error('Субагент использует сообщения своей команды, а не связь независимых чатов.')
    }
  }

  function sessionQuery() {
    const query = ctx.get('sessionQuery')
    if (query === undefined) throw new Error('Служба поиска чатов недоступна.')
    return query
  }

  /** 列出其他独立会话：目录与状态先过滤，标题再字面预过滤；排序后才截断。 */
  async function listPeers(args, { agent: me, signal }) {
    const titleNeedle = args.query?.trim().toLowerCase()
    if (titleNeedle === '') throw new Error('Введите непустую строку поиска.')
    if (args.cwd?.trim() === '') throw new Error('Укажите непустой путь к проекту.')
    const limit = args.limit ?? 20
    if (limit < 1 || limit > 100) throw new Error('Лимит должен быть от 1 до 100.')

    const query = sessionQuery()
    // 有 cwd 时用官方目录过滤，状态等条件在记录层继续收窄。
    const records = args.cwd !== undefined
      ? await query.filterSessions([{ kind: 'cwd', values: [args.cwd] }], signal)
      : await query.listSessions(signal)
    signal?.throwIfAborted()
    const archived = archivedIds()

    const candidates = []
    for (const record of records) {
      const header = record.header
      const id = String(header.id)
      if ((me !== undefined && String(me.id) === id) || archived.has(id) || isSubagentSession(header)) continue
      const status = agents.get(id)?.status ?? 'offline'
      if (args.status !== undefined && status !== args.status) continue
      candidates.push({ id, title: '', cwd: header.cwd ?? '', status, kind: 'peer', self: false })
    }

    let matched = candidates
    if (candidates.length > 0) {
      const snapshots = await query.readTitleSnapshots(candidates.map((row) => row.id), signal)
      const titleMap = new Map(snapshots
        .filter((t) => t.status === 'fulfilled' && typeof t.value?.title?.title === 'string')
        .map((t) => [String(t.sessionId), t.value.title.title]))
      for (const row of candidates) row.title = titleMap.get(row.id) ?? ''
      if (titleNeedle !== undefined) matched = candidates.filter((row) => row.title.toLowerCase().includes(titleNeedle))
    }

    const rank = { running: 0, idle: 1, offline: 2 }
    matched.sort((a, b) => {
      const ta = a.title || '~'
      const tb = b.title || '~'
      return rank[a.status] - rank[b.status]
        || (ta < tb ? -1 : ta > tb ? 1 : 0)
        || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    })

    return {
      items: matched.slice(0, limit).map((row) => (row.title === ''
        ? { ...row, title: '(Без названия · ' + row.id.replace(/^session-/, '').slice(0, 8) + ')' }
        : row)),
      total: matched.length,
      truncated: matched.length > limit,
    }
  }

  /**
   * 冷会话投递：由 Session Controller 统一恢复并发布 Agent，再排队 followup。
   *
   * 0.3 的 `resolveAgent()` 负责会话预置、模型选择、并发去重和恢复后的归属
   * 复检；恢复出的 Agent 由 Controller 保持常驻，插件不再持有或释放 handle。
   */
  async function resolveAndFollowup(id, message, signal) {
    const controller = ctx.get('sessionController')
    if (controller === undefined || typeof controller.resolveAgent !== 'function') {
      throw new Error('Чтобы возобновить чат, откройте его в DSH и повторите отправку.')
    }
    const found = await untilAborted(controller.resolveAgent(id), signal)
    if (found === null || typeof found !== 'object') {
      throw new Error('Не удалось восстановить чат ' + id)
    }
    if ('error' in found) throw targetResolutionError(id, found.error)
    signal?.throwIfAborted()
    const target = found.agent
    if (target === undefined || typeof target.followup !== 'function') {
      throw new Error('В восстановленном чате нет доступного агента. Идентификатор ' + id)
    }
    if (String(target.id) !== String(id)) {
      throw new Error('Восстановлен другой чат. Отправка отменена. Ожидался чат ' + id)
    }
    assertTargetNotArchived(id)
    if (isSubagentSession(target.session.header)) {
      throw new Error('Нельзя отправить сообщение субагенту через связь независимых чатов.')
    }
    target.followup(message)
    return target
  }

  /**
   * 只保留本会话自有的事件，用于回执归属。
   *
   * 0.3 的在线 `Session` 与离线 `readSession()` 快照都公开
   * `inheritedEventCount`；边界缺失或越界时抛受控错误。静默按「没有继承
   * 历史」处理会把父会话的投递与认领历史折叠进分叉会话的回执。
   */
  function ownEventsOf(events, inherited, label) {
    if (!Array.isArray(events)
      || !Number.isSafeInteger(inherited) || inherited < 0 || inherited > events.length) {
      throw undecidableBoundary(label)
    }
    return events.slice(inherited)
  }

  function undecidableBoundary(label) {
    return new Error(
      'Не удалось определить ' + label + ': граница унаследованной истории неизвестна, поэтому квитанция не может быть подтверждена.',
    )
  }

  /** 一次读取目标会话的自有事件，供同一批回执查询复用。 */
  async function deliverySnapshotOf(to, from) {
    const target = agents.get(to)
    if (target !== undefined) {
      const session = target.session
      const inherited = session.inheritedEventCount
      if (typeof session.readEvents !== 'function'
        || !Number.isSafeInteger(session.seq)
        || !Number.isSafeInteger(inherited) || inherited < 0 || inherited > session.seq) {
        throw undecidableBoundary('границу истории открытого чата')
      }
      return foldInbox(await session.readEvents(inherited), from, to)
    }
    const query = sessionQuery()
    let inspected
    try {
      inspected = await query.readSession(to)
    } catch (error) {
      if (error?.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
        return { pending: new Set(), claimed: new Set(), discarded: new Set() }
      }
      throw error
    }
    return foldInbox(ownEventsOf(inspected?.events, inspected?.inheritedEventCount, 'границу истории сохранённого чата'), from, to)
  }

  /** 回执状态：pending 排队中 / claimed 已认领 / discarded 被丢弃 / unknown 查无此消息。 */
  function deliveryStateOf(messageId, snapshot) {
    if (snapshot.pending.has(messageId)) return 'pending'
    if (snapshot.discarded.has(messageId)) return 'discarded'
    if (snapshot.claimed.has(messageId)) return 'claimed'
    return 'unknown'
  }

  ctx.tools.register(defineTool({
    name: 'list_peer_agents',
    host: 'independent',
    description:
      'Найти независимые чаты по заголовку во всех проектах и узнать их идентификаторы, рабочие каталоги и статусы. ' +
      'Для поиска чата или его ID передайте известную часть заголовка в query. ' +
      'Для поиска по тексту беседы используйте session_search. ' +
      'Если список обрезан, уточните фильтр. При совпадении имён уточните выбор у пользователя.',
    parameters: {
      query: { type: 'string', description: 'Часть заголовка без учёта регистра.' },
      cwd: { type: 'string', description: 'Точный путь к каталогу создания чата.' },
      status: { type: 'string', enum: ['running', 'idle', 'offline'], description: 'Статус offline означает, что чат ещё не загружен.' },
      limit: { type: 'integer', description: 'От 1 до 100 результатов, по умолчанию 20.' },
    },

    output: {
      schema: { type: 'json' },
      render(_args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      assertPeerCaller(exec.agent)
      return listPeers(args, exec)

    },
  }))

  ctx.tools.register(defineTool({
    name: 'send_agent_message',
    host: 'independent',
    description:
      'Отправить сообщение агенту другого независимого чата DSH, включая другой проект и модель. Использовать по поручению пользователя или для согласованной совместной работы. ' +
      'Для простого чтения ссылки @чат используйте её снимок. ' +
      'Для ответа на сообщение другого агента используйте senderSessionId в пределах порученной работы. ' +
      'messageId подтверждает постановку в очередь целевого чата, а не выполнение задачи.',

    parameters: {
      to: {
        type: 'string',
        required: true,
        description:
          'Полный идентификатор целевого чата: из поручения, ссылки на чат или list_peer_agents. ' +
          'Для ответа укажите senderSessionId входящего сообщения.',
      },
      content: { type: 'string', required: true, description: 'Задача, вопрос или результат и необходимый контекст для агента целевого чата.' },
      mode: {
        type: 'string',
        enum: ['followup', 'inject', 'steer'],
        description:
          'Выберите режим в соответствии с поручением пользователя. ' +
          'followup запускает следующий ход по умолчанию, steer меняет текущую задачу, inject добавляет контекст без прерывания. ' +
          'Плагин сам проверяет состояние при отправке. Последние два режима доступны только работающему чату.',

      },
    },
    output: {
      schema: { type: 'json' },
      render(_args, value) {
        return [{ type: 'text', text: 'Сообщение принято в очередь целевого чата.\nmessageId: ' + value.messageId }]
      },
      presentationMeta(_args, value) {
        return value
      },
    },
    presentResult(_args, result) {
      const meta = result.meta
      if (result.isError || meta === null || typeof meta !== 'object' || Array.isArray(meta)) return
      const messageId = typeof meta.messageId === 'string' ? meta.messageId : ''
      const detailed = showTechnicalDetails()
      const summary = detailed && typeof meta.text === 'string' ? meta.text : 'Сообщение принято целевым чатом.'
      const text = summary
        + (messageId ? '\nmessageId: ' + messageId : '')
      const details = detailed
        ? '\n' + JSON.stringify({ to: meta.to, mode: meta.mode, state: meta.state, targetRuntimeStatus: meta.targetRuntimeStatus })
        : ''
      return {
        card: 'generic',
        title: 'Сообщение доставлено',
        content: [{ type: 'text', text: text + details }],
      }
    },
    async execute(args, exec) {
      const me = exec.agent
      if (me === undefined) throw new Error('no calling agent')
      assertPeerCaller(me)
      const to = String(args.to)
      if (to === '' || to === String(me.id)) throw new Error('Нельзя отправить сообщение самому себе.')
      if (args.content.trim() === '') throw new Error('Текст сообщения не должен быть пустым.')
      if (args.content.includes('<dsh-agent-message>') || args.content.includes('</dsh-agent-message>')) {
        throw new Error('Текст сообщения не должен содержать служебный тег dsh-agent-message.')
      }

      const signal = exec.signal
      signal?.throwIfAborted()
      assertTargetNotArchived(to)
      const mode = args.mode ?? 'followup'
      const target = agents.get(to)
      if (target !== undefined) {
        if (isSubagentSession(target.session.header)) {
          throw new Error('Нельзя отправить сообщение субагенту через связь независимых чатов.')
        }
        if (mode !== 'followup' && target.status !== 'running') {
          throw new Error(mode + ' доступен только при работающем чате. Текущий статус — ' + target.status + '. Сообщение не доставлено. Не переключайтесь автоматически на followup.')

        }
      } else if (mode !== 'followup') {
        throw new Error('Чат не загружен. Режим ' + mode + ' требует работающего чата. Сообщение не доставлено. Не переключайтесь автоматически на followup.')

      }

      const myTitle = titleOf(me) || String(me.id)
      const source = {
        kind: name,
        form: 'relay',
        protocolVersion: 1,
        senderSessionId: String(me.id),
        targetSessionId: String(to),
        senderTitle: myTitle,
      }
      const identified = createUserMessage({ content: [{ type: 'text', text: args.content }], source })
      const relayHeader = JSON.stringify({ senderSessionId: source.senderSessionId })
      const message = freezeMessage({
        ...identified,
        content: [{ type: 'text', text: '<dsh-agent-message>' + relayHeader + '</dsh-agent-message>\n\n' + args.content }],
      })

      let usedMode = ''
      let targetRuntimeStatus = 'offline'

      const rollbackPairSend = reservePairSend(me.id, to)
      try {
        if (target !== undefined) {
          if (mode === 'followup') { target.followup(message); usedMode = mode }
          else if (mode === 'inject') { target.inject(message); usedMode = 'inject' }
          else { target.steer(message); usedMode = 'steer' }
          targetRuntimeStatus = target.status
        } else {
          const resumed = await resolveAndFollowup(to, message, signal)
          usedMode = 'followup'
          targetRuntimeStatus = resumed.status
        }
      } catch (error) {
        rollbackPairSend()
        throw error
      }

      rememberSent(message.id, source.senderSessionId, source.targetSessionId, usedMode)
      return {
        ok: true,
        to: String(to),
        mode: usedMode,
        messageId: message.id,
        state: 'accepted',
        targetRuntimeStatus,
        text: 'Чат ' + String(to) + ' принял сообщение (' + usedMode + '). Это не подтверждает ответ или выполнение задачи.',
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'check_delivery',
    host: 'independent',
    description:
      'Проверить доставку сообщения из текущего чата. С messageId проверяется конкретное сообщение, в том числе после перезапуска; без него — отправленные в текущем процессе. ' +
      'pending — в очереди, claimed — забрано ходом целевого чата, discarded — отброшено, unknown — квитанция не найдена. ' +
      'targetRuntimeStatus показывает только состояние выполнения чата.',

    parameters: {
      to: { type: 'string', required: true, description: 'Идентификатор целевого чата, указанный при отправке.' },
      messageId: { type: 'string', description: 'Необязательно: идентификатор конкретного сообщения из результата send_agent_message.' },
    },
    output: {
      schema: { type: 'json' },
      render(_args, value) {
        return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
      },
    },
    async execute(args, exec) {
      const me = exec?.agent
      if (me === undefined) throw new Error('no calling agent')
      assertPeerCaller(me)

      const from = String(me.id)
      const { to, messageId } = args
      const targetRuntimeStatus = agents.get(to)?.status ?? 'offline'
      const ownsEntry = (entry) => entry.from === from && entry.to === to
      const tracked = messageId === undefined ? undefined : sent.get(messageId)
      if (tracked !== undefined && !ownsEntry(tracked)) {
        return { to, receiptMeaning, entries: [{ messageId, state: 'unknown', targetRuntimeStatus }] }
      }

      const wanted = messageId === undefined
        ? [...sent.entries()].filter(([, entry]) => ownsEntry(entry))
        : [[messageId, tracked]]
      if (wanted.length === 0) return { to, receiptMeaning, entries: [] }

      const snapshot = await deliverySnapshotOf(to, from)
      const entries = wanted.map(([id, entry]) => ({
        messageId: id,
        ...(entry !== undefined ? { sentAt: entry.at, mode: entry.mode } : {}),
        state: deliveryStateOf(id, snapshot),
        targetRuntimeStatus,
      }))
      return { to, receiptMeaning, entries }
    },
  }))
}
