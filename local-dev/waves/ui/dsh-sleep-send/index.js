import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { createLocalHttpGuard, readLimitedBody } from './local-http-security.js'

export const name = 'dsh-sleep-send'
export const inject = ['sessionController', 'storageDomain', 'webServer']
const route = '/plugins/dsh-sleep-send/schedules'
const identifier = z.string().regex(/^[\w-]{1,100}$/u)
const row = z.object({
  id: identifier,
  sessionId: z.string().min(1).max(200),
  text: z.string().trim().min(1).max(100000),
  at: z.number().int().nonnegative(),
  status: z.enum(['pending', 'sent', 'cancelled', 'failed']),
})
const spec = defineDomain({
  name: 'dsh_sleep_send',
  version: 1,
  global: { schema: z.object({}), initial: {} },
  tables: { schedules: domainTable(row) },
})

export async function apply(ctx) {
  const domain = await ctx.storageDomain.open(spec)
  const schedules = domain.table('schedules')
  const guard = createLocalHttpGuard()
  const abort = new AbortController()
  let pending = Promise.resolve()
  const serialize = (task) => {
    const current = pending.then(() => {
      abort.signal.throwIfAborted()
      return task()
    })
    pending = current.catch(() => {})
    return current
  }
  let ticking = false

  async function sendDue() {
    if (ticking) return
    ticking = true
    try {
      for (const [key, task] of schedules.entries()) {
        if (task.status !== 'pending' || task.at > Date.now()) continue
        await serialize(async () => {
          if (schedules.get(key)?.status !== 'pending') return
          try {
            await ctx.sessionController.prompt({
              sessionId: task.sessionId,
              requestId: 'sleep-send-' + task.id,
              mode: 'queue',
              content: [{ type: 'text', text: task.text }],
            }, abort.signal)
          } catch (error) {
            if (abort.signal.aborted) return
            ctx.logger.warn('Scheduled message could not be sent', error)
            await schedules.put(key, { ...task, status: 'failed' })
            return
          }
          await schedules.put(key, { ...task, status: 'sent' })
        })
      }
    } catch (error) {
      if (!abort.signal.aborted) ctx.logger.warn('Scheduled messages could not be updated', error)
    } finally {
      ticking = false
    }
  }

  ctx.effect(() => {
    const stopRoute = ctx.webServer.register({
      kind: 'exact',
      path: route,
      async handler(request, response, peer) {
        const reply = (status, data) => {
          response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify(data))
        }
        if (peer?.principal.kind !== 'owner' || !guard.authorize(request, { peer }).ok) {
          return reply(403, { ok: false, message: 'Доступ запрещён' })
        }
        try {
          const method = request.method
          if (method !== 'GET' && method !== 'POST') return reply(405, { ok: false })
          const query = new URL(request.url, 'http://localhost').searchParams
          const body = method === 'POST' ? JSON.parse(await readLimitedBody(request, 640 * 1024)) : undefined
          const sessionId = row.shape.sessionId.parse(body?.sessionId ?? query.get('sessionId'))
          if (method === 'POST') {
            const id = identifier.parse(body.id)
            const key = JSON.stringify([sessionId, id])
            await serialize(async () => {
              const existing = schedules.get(key)
              if (body.action === 'add') {
                const task = row.parse({ id, sessionId, text: body.text, at: body.target, status: 'pending' })
                if (!existing) await schedules.put(key, task)
              } else if (body.action === 'cancel') {
                if (existing?.status === 'pending') await schedules.put(key, { ...existing, status: 'cancelled' })
              } else throw new Error('Неизвестное действие')
            })
          }
          const results = [...schedules.entries()]
            .map(([, task]) => task)
            .filter(task => task.sessionId === sessionId)
            .map(({ status, ...task }) => ({ ...task, [status]: true }))
          reply(200, { ok: true, csrfToken: guard.token, schedules: results })
        } catch (error) {
          reply(error.code === 'REQUEST_TOO_LARGE' ? 413 : 400, { ok: false, message: 'Не удалось обработать отложенное сообщение' })
        }
      },
    })
    const timer = setInterval(() => void sendDue(), 1000)
    timer.unref()
    return () => {
      abort.abort()
      clearInterval(timer)
      stopRoute()
      void pending.finally(() => domain.close())
    }
  }, 'dsh-sleep-send')
}

export default { name, inject, apply }
