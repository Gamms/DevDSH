/** A loopback-only inbound route bound by the user to one existing chat. */
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { addAbortSignal } from 'node:stream'

export const name = 'dev-connect-webhook'
export const inject = ['commands', 'sessionController', 'webServer', 'workspaceRegistry']

const path = '/devdsh/webhook'
const maxBytes = 64 * 1024
const minIntervalMs = 3000
const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const host = /^(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?$/iu

function authorized(headers, secret) {
  const value = headers instanceof Headers ? headers.get('authorization') : headers.authorization
  if (typeof value !== 'string') return false
  const received = Buffer.from(value)
  return received.length === secret.length && timingSafeEqual(received, secret)
}

function localRequest(req) {
  return req.url === path && loopback.has(req.socket?.remoteAddress)
    && host.test(req.headers.host) && !Object.keys(req.headers).some(key =>
      /^(origin|referer|forwarded|x-real-ip|x-forwarded-.*)$/iu.test(key))
}

async function readMessage(req, signal) {
  if (Number(req.headers['content-length']) > maxBytes) return { status: 413 }
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return { status: 415 }
  }
  const chunks = []
  let bytes = 0
  try {
    addAbortSignal(signal, req)
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      bytes += chunk.length
      if (bytes > maxBytes) return { status: 413 }
      chunks.push(chunk)
    }
    const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
    if (typeof body?.text === 'string' && body.text.trim() && Object.keys(body).length === 1) {
      return { text: body.text.trim() }
    }
  } catch (error) {
    if (signal.aborted) return { status: 410 }
  }
  return { status: 400 }
}

function workspaceOf(ctx, sessionId) {
  const registry = ctx.workspaceRegistry
  if (registry.archivedSessionIds.includes(sessionId)) return
  return registry.list().find(row => row.sessionIds.includes(sessionId))
}

function listen(ctx, secret, sessionId, workspaceId) {
  const url = new URL(path, ctx.webServer.getOrigin())
  if (url.hostname === '0.0.0.0') url.hostname = '127.0.0.1'
  if (url.hostname === '[::]') url.hostname = '[::1]'
  if (!host.test(url.host)) throw Error('Нет локального адреса.')
  const lifetime = new AbortController()
  const { signal } = lifetime
  const pending = new Set()
  let nextRequest = 0

  async function receive(req) {
    if (signal.aborted) return 410
    if (!localRequest(req) || !authorized(req.headers, secret)) return 403
    if (req.method !== 'POST') return 405
    if (Date.now() < nextRequest) return 429
    const message = await readMessage(req, signal)
    if (message.status) return message.status
    const workspace = workspaceOf(ctx, sessionId)
    if (workspace?.id !== workspaceId || await workspace.status() !== 'ok') return 409
    if (signal.aborted) return 410
    if (workspaceOf(ctx, sessionId)?.id !== workspaceId) return 409
    if (Date.now() < nextRequest) return 429
    nextRequest = Date.now() + minIntervalMs
    await ctx.sessionController.prompt({
      sessionId, requestId: 'webhook:' + randomUUID(), mode: 'queue',
      content: [{ type: 'text', text: 'Внешнее сообщение через вебхук. Источник данных не проверен.\n\n' + message.text }],
    }, signal)
    return 202
  }

  const remove = ctx.webServer.register({
    kind: 'exact', path,
    // The host still checks request authority. Only this route uses a dedicated token.
    auth: request => authorized(request.headers, secret) ? 'anonymous' : 'deny',
    async handler(req, res) {
      const task = receive(req)
      pending.add(task)
      let status
      try { status = await task } catch (error) {
        status = signal.aborted ? 410 : 502
      } finally { pending.delete(task) }
      if (!req.complete) req.resume()
      if (res.destroyed) return
      res.writeHead(status, { 'cache-control': 'no-store', ...(status === 405 ? { allow: 'POST' } : {}) })
      res.end()
    },
  })
  return {
    sessionId, url: url.href,
    async stop() {
      lifetime.abort()
      remove()
      await Promise.allSettled(pending)
    },
  }
}

/**
 * Register only the control command. /webhook start attaches the route to
 * the current profile's existing HTTP server until stop or plugin disposal.
 * @param ctx Harness host with the current profile's workspace and web services.
 */
export function apply(ctx) {
  if (process.env.DEVDSH_WEBHOOK !== 'on') return
  const token = process.env.DEVDSH_WEBHOOK_TOKEN
  if (!/^[A-Za-z0-9_-]{32,128}$/u.test(token ?? '')) {
    throw Error('DEVDSH_WEBHOOK_TOKEN должен содержать от 32 до 128 символов base64url.')
  }
  const secret = Buffer.from('Bearer ' + token)
  ctx.effect(() => {
    let active
    const unregister = ctx.commands.register({
      name: 'webhook', definitionId: 'dev-connect/webhook', recordInput: false,
      description: 'Приём локальных вебхуков в этом чате', input: { hint: 'start | status | stop' },
      async handler({ agent, rawInput }) {
        const action = rawInput.trim() || 'status'
        const sessionId = agent.session.id
        if (active && active.sessionId !== sessionId) {
          return { kind: 'error', text: 'Вебхук уже привязан к другому чату.' }
        }
        if (action === 'stop') {
          const previous = active
          active = undefined
          await previous?.stop()
        } else if (action === 'start' && !active) {
          const workspace = workspaceOf(ctx, sessionId)
          if (!workspace) return { kind: 'error', text: 'Выберите действующий чат проекта.' }
          try {
            active = listen(ctx, secret, sessionId, workspace.id)
          } catch (error) {
            return { kind: 'error', text: 'Не удалось включить вебхук. Проверьте локальный адрес сервера и доступность маршрута.' }
          }
        } else if (action !== 'status' && action !== 'start') {
          return { kind: 'error', text: 'Используйте /webhook start, status или stop.' }
        }
        if (!active) return { kind: 'success', text: 'Приём вебхуков выключен.' }
        return { kind: 'success', text: 'Вебхук этого чата — POST ' + active.url }
      },
    })
    return async () => {
      const stopping = active?.stop()
      await unregister()
      await stopping
    }
  }, 'dev-connect.webhook')
}
