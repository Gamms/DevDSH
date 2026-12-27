import { normalizeTicket } from './openspec-tickets.js'
import { optionalService } from './runtime.js'

const fail = code => { throw new Error(code) }
const LIST = /^(?:tasks[._]task[._]list|bitrix24_tasks_task_list)$/u
const GET = /^(?:tasks[._]task[._]get|bitrix24_tasks_task_get)$/u
const statuses = { 1: 'Новая', 2: 'Ждёт выполнения', 3: 'В работе', 4: 'Ждёт контроля', 5: 'Завершена', 6: 'Отложена', 7: 'Отклонена' }
const fields = ['ID', 'TITLE', 'DESCRIPTION', 'STATUS', 'RESPONSIBLE_ID', 'GROUP_ID', 'DEADLINE']
const clean = (value, length) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/gu, ' ').slice(0, length)

export function bitrixReadMethod(name) {
  const match = /^mcp__([A-Za-z0-9_.-]+)__(.+)$/u.exec(String(name))
  return match && (LIST.test(match[2]) || GET.test(match[2])) ? { server: match[1], kind: LIST.test(match[2]) ? 'list' : 'get' } : null
}

export function bitrixTaskId(ticket) {
  const url = new URL(normalizeTicket(ticket))
  const match = /\/tasks\/task\/view\/(\d+)\/?$/u.exec(url.pathname)
  if (!match || !Number.isSafeInteger(Number(match[1])) || Number(match[1]) < 1) fail('OPENSPEC_BITRIX_TICKET_INVALID')
  return Number(match[1])
}

function portalOrigin(input) {
  if (!input.url) fail('OPENSPEC_BITRIX_PORTAL_REQUIRED')
  return new URL(normalizeTicket(input.url)).origin
}

function taskRow(item, origin, details = false) {
  const id = item?.id ?? item?.ID, responsible = item?.responsibleId ?? item?.RESPONSIBLE_ID
  if (!/^\d+$/u.test(String(id)) || !Number.isSafeInteger(Number(id)) || Number(id) < 1 || !/^\d+$/u.test(String(responsible)) || Number(responsible) < 1) fail('OPENSPEC_TICKET_RESPONSE_INVALID')
  const status = item.status ?? item.STATUS
  return { key: String(id), ticket: normalizeTicket(`${origin}/company/personal/user/${responsible}/tasks/task/view/${id}/`),
    summary: clean(item.title ?? item.TITLE ?? '(без названия)', 400), status: statuses[status] || clean(status, 80),
    ...(details ? { description: String(item.description ?? item.DESCRIPTION ?? '').slice(0, 100_000) } : {}) }
}

function webhookTransport(input, fetcher, secret) {
  // Read only in Host. The secret is never returned, saved as project metadata or sent to a model.
  if (!secret) fail('OPENSPEC_BITRIX_CONNECTION_REQUIRED')
  let endpoint
  try { endpoint = new URL(secret) } catch { fail('OPENSPEC_BITRIX_CONNECTION_INVALID') }
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      !/^\/rest\/(?:api\/)?\d+\/[A-Za-z0-9_-]+\/?$/u.test(endpoint.pathname)) fail('OPENSPEC_BITRIX_CONNECTION_INVALID')
  if (endpoint.origin !== portalOrigin(input)) fail('OPENSPEC_BITRIX_PORTAL_MISMATCH')
  // Classic and REST 3.0 use different fields and pagination; never silently send classic arguments to v3.
  if (endpoint.pathname.startsWith('/rest/api/')) fail('OPENSPEC_BITRIX_V3_UNSUPPORTED')
  const base = endpoint.href.replace(/\/?$/u, '/')
  return async (method, args) => {
    let response, body
    try {
      response = await fetcher(base + method, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(args), redirect: 'error', signal: AbortSignal.timeout(25_000) })
      if (response.status === 429) fail('OPENSPEC_BITRIX_RATE_LIMIT')
      if ([401, 403].includes(response.status)) fail('OPENSPEC_BITRIX_ACCESS_DENIED')
      if (!response.ok) fail('OPENSPEC_BITRIX_REQUEST_FAILED')
      const chunks = []; let size = 0
      for await (const chunk of response.body) {
        size += chunk.byteLength
        if (size > 2 * 1024 * 1024) fail('OPENSPEC_TICKET_RESPONSE_INVALID')
        chunks.push(Buffer.from(chunk))
      }
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch (error) {
      if (/^OPENSPEC_(?:BITRIX|TICKET)_/u.test(error?.message || '')) throw error
      fail('OPENSPEC_BITRIX_REQUEST_FAILED')
    }
    const code = String(body?.error?.code ?? body?.error ?? '')
    if (code) {
      if (/LIMIT|OVERLOAD/u.test(code)) fail('OPENSPEC_BITRIX_RATE_LIMIT')
      if (/ACCESS|CREDENTIAL|AUTH|scope|token/u.test(code)) fail('OPENSPEC_BITRIX_ACCESS_DENIED')
      fail('OPENSPEC_BITRIX_REQUEST_FAILED')
    }
    return body
  }
}

function mcpArguments(schema, args) {
  const properties = schema.parameters?.properties ?? {}
  // Only native task methods with their documented classic parameter names are compatible.
  const result = Object.fromEntries(Object.entries(args).filter(([key]) => key in properties))
  if ('taskId' in args && !('taskId' in properties)) fail('OPENSPEC_TICKET_SCHEMA_UNSUPPORTED')
  if ('filter' in args && !('filter' in properties) || 'start' in args && args.start > 0 && !('start' in properties)) fail('OPENSPEC_TICKET_SCHEMA_UNSUPPORTED')
  if ((schema.parameters?.required ?? []).some(key => !(key in result))) fail('OPENSPEC_TICKET_SCHEMA_UNSUPPORTED')
  return result
}

export async function readBitrixTickets(ctx, agent, input, call, ticket = null) {
  const origin = portalOrigin(input)
  const schemas = ctx.tools.getAll(agent)
  const providers = schemas.filter(tool => bitrixReadMethod(tool.name)?.kind === 'list').map(tool => ({ name: tool.name, server: bitrixReadMethod(tool.name).server }))
  const base = { provider: 'bitrix24', providers, limit: 50, batchLimit: 10, issues: [], sourceUrl: normalizeTicket(input.url) }
  const provider = input.server ? providers.find(item => item.server === input.server) : providers.length === 1 ? providers[0] : null
  if (!provider && providers.length) return { ...base, available: true, needsServer: true, statusRu: 'Выберите MCP-сервер Bitrix24.' }
  if (input.server && !provider) fail('OPENSPEC_BITRIX_CONNECTION_REQUIRED')
  let request
  if (provider) request = async (method, args) => {
    const kind = method.endsWith('.get') ? 'get' : 'list'
    const schema = schemas.find(tool => { const found = bitrixReadMethod(tool.name); return found?.server === provider.server && found.kind === kind })
    if (!schema) fail('OPENSPEC_TICKET_SCHEMA_UNSUPPORTED')
    const result = await call(schema.name, mcpArguments(schema, args))
    if (result?.error) fail('OPENSPEC_TICKET_MCP_FAILED')
    return result
  }
  else request = webhookTransport(input, globalThis.fetch, optionalService(ctx, 'ticketConnections')?.bitrixWebhookFor(agent))
  const source = { provider: 'bitrix24', url: normalizeTicket(input.url), ...(provider ? { server: provider.server } : {}) }
  if (ticket) {
    if (new URL(normalizeTicket(ticket)).origin !== origin) fail('OPENSPEC_BITRIX_PORTAL_MISMATCH')
    const id = bitrixTaskId(ticket), body = await request('tasks.task.get', { taskId: id, select: fields })
    const row = taskRow(body?.result?.task ?? body?.task, origin, true)
    if (row.key !== String(id)) fail('OPENSPEC_TICKET_RESPONSE_INVALID')
    return { ...row, ticket: normalizeTicket(ticket), source }
  }
  const start = input.start ?? 0
  if (!Number.isSafeInteger(start) || start < 0 || start > 1_000_000) fail('OPENSPEC_TICKET_QUERY_INVALID')
  const body = await request('tasks.task.list', { order: { ID: 'DESC' }, filter: { STATUS: [1, 2, 3, 4, 6] }, select: fields.filter(field => field !== 'DESCRIPTION'), start })
  const raw = body?.result?.tasks ?? body?.tasks
  if (!Array.isArray(raw)) fail('OPENSPEC_TICKET_RESPONSE_INVALID')
  const issues = raw.slice(0, 50).map(item => taskRow(item, origin))
  const next = body?.next ?? body?.result?.next
  const nextStart = Number.isSafeInteger(Number(next)) && Number(next) > start ? Number(next) : null
  const total = Number(body?.total ?? body?.result?.total)
  const truncated = nextStart !== null || raw.length > 50 || Number.isFinite(total) && total > start + raw.length || !Number.isFinite(total) && raw.length === 50
  return { ...base, available: true, source, server: provider?.server, transport: provider ? 'mcp' : 'webhook', issues, start, nextStart, truncated,
    statusRu: `Получено ${issues.length} задач Bitrix24.` + (truncated ? ' Доступна только часть списка.' : '') }
}

/** Для новой карточки Bitrix24 источник обсуждения — чат именно этой задачи. */
export async function bitrixComments(ticket, webhook, fetcher = globalThis.fetch) {
  const taskId = bitrixTaskId(ticket)
  const read = webhookTransport({ url: ticket }, fetcher, webhook)
  let remainingPages = 20
  const request = (name, args) => {
    if (remainingPages-- <= 0) fail('OPENSPEC_TICKET_RESPONSE_INVALID')
    return read(name, args)
  }
  const { result } = await request('tasks.task.get', { taskId, select: ['ID', 'CHAT_ID'] })
  if (Number(result?.task?.id ?? result?.task?.ID) !== taskId) fail('OPENSPEC_BITRIX_TICKET_INVALID')
  const chatId = Number(result.task.chatId ?? result.task.CHAT_ID ?? 0)
  const rows = []
  if (!chatId) {
    let start = 0
    for (;;) {
      const page = await request('task.commentitem.getlist', { TASKID: taskId, ORDER: { POST_DATE: 'asc' }, start })
      if (!Array.isArray(page.result)) fail('OPENSPEC_TICKET_RESPONSE_INVALID')
      for (const item of page.result) {
        rows.push({ id: item.ID, author: item.AUTHOR_NAME || item.AUTHOR_ID, date: item.POST_DATE, text: item.POST_MESSAGE })
      }
      if (page.next == null) return rows
      if (!Number.isSafeInteger(page.next) || page.next <= start) fail('OPENSPEC_TICKET_RESPONSE_INVALID')
      start = page.next
    }
  }
  if (!Number.isSafeInteger(chatId) || chatId < 1) fail('OPENSPEC_TICKET_RESPONSE_INVALID')
  const users = new Map()
  async function page(cursor) {
    const { result } = await request('im.dialog.messages.get', { CHAT_ID: chatId, LIMIT: 50, ...cursor })
    if (!Array.isArray(result?.messages)) fail('OPENSPEC_TICKET_RESPONSE_INVALID')
    for (const user of result.users ?? []) users.set(String(user.id), user.name)
    const ids = []
    for (const item of result.messages) {
      if (Number(item.chat_id) !== chatId || !Number.isSafeInteger(Number(item.id))) fail('OPENSPEC_TICKET_RESPONSE_INVALID')
      ids.push(Number(item.id))
      if (item.params?.IS_DELETED === 'Y' || item.deleted || !item.text) continue
      rows.push({ id: item.id, author: users.get(String(item.author_id)) || item.author_id || 'Битрикс24',
        date: item.date, text: item.text })
    }
    return ids
  }
  // При непрочитанных сообщениях первая порция может оказаться в середине переписки.
  const first = await page({})
  if (first.length) {
    for (const [key, edge] of [['LAST_ID', Math.min], ['FIRST_ID', Math.max]]) {
      let cursor = edge(...first)
      for (;;) {
        const ids = await page({ [key]: cursor })
        if (!ids.length) break
        const next = edge(...ids)
        if (edge(cursor, next) === cursor) fail('OPENSPEC_TICKET_RESPONSE_INVALID')
        cursor = next
      }
    }
  }
  return rows
}
