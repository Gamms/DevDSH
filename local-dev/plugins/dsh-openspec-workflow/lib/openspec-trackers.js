/** Explicit read-only requests for the active project's saved tracker. */
import { join } from 'node:path'
import { readTicketSourceConfig } from './openspec-tickets.js'
import { optionalService } from './runtime.js'
import { organization, redmineIssue, redmineSource, yandexKey, yandexQueue, yandexSite } from './tracker-address.js'

const fail = code => { throw new Error('OPENSPEC_TRACKER_' + code) }
const pageSize = 50
const text = (value, limit) => String(value ?? '').slice(0, limit)

async function request(url, headers, search) {
  let response
  try {
    const options = { method: 'GET', headers: { ...headers, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(25_000) }
    if (search) {
      options.method = 'POST'
      options.headers['Content-Type'] = 'application/json'
      options.body = JSON.stringify(search)
    }
    response = await fetch(url.href, options)
  } catch { fail('REQUEST_FAILED') }
  if ([401, 403].includes(response.status)) fail('ACCESS_DENIED')
  if (!response.ok) fail('REQUEST_FAILED')
  const chunks = []
  let bytes = 0
  try {
    for await (const chunk of response.body) {
      bytes += chunk.byteLength
      if (bytes > 2 * 1024 * 1024) fail('RESPONSE_INVALID')
      chunks.push(chunk)
    }
    return { data: JSON.parse(Buffer.concat(chunks).toString('utf8')), headers: response.headers }
  } catch { fail('RESPONSE_INVALID') }
}

function redmineRow(issue, base, expectedId) {
  if (!Number.isSafeInteger(issue?.id) || issue.id < 1 || expectedId && String(issue.id) !== expectedId) fail('RESPONSE_INVALID')
  return {
    key: String(issue.id), ticket: base + '/issues/' + issue.id, summary: text(issue.subject, 400),
    status: text(issue.status?.name, 80), ...(expectedId ? { description: text(issue.description, 100_000) } : {}),
    source: { provider: 'redmine' },
  }
}

async function redmine(connections, agent, saved, { ticket, comments, start }) {
  const { base, params } = redmineSource(saved.url)
  const issue = ticket && redmineIssue(ticket)
  if (issue && issue.base !== base) fail('SITE_MISMATCH')
  const key = connections?.redmineTokenFor?.(agent, base)
  if (!key) fail('CONNECTION_REQUIRED')
  const headers = { 'X-Redmine-API-Key': key }
  if (issue) {
    const url = new URL(base + '/issues/' + issue.id + '.json')
    if (comments) url.searchParams.set('include', 'journals')
    const { data } = await request(url, headers)
    const row = redmineRow(data?.issue, base, issue.id)
    if (!comments) return row
    if (!Array.isArray(data.issue.journals)) fail('RESPONSE_INVALID')
    return data.issue.journals.filter(entry => entry.notes).map(entry => ({
      id: entry.id, author: entry.user?.name, date: entry.created_on, text: entry.notes,
    }))
  }
  const url = new URL(base + '/issues.json')
  for (const [name, value] of Object.entries({ ...params, limit: pageSize, offset: start })) url.searchParams.set(name, value)
  const { data } = await request(url, headers)
  if (!Array.isArray(data?.issues)) fail('RESPONSE_INVALID')
  const issues = data.issues.slice(0, pageSize).map(item => redmineRow(item, base))
  const more = Number.isSafeInteger(data.total_count) ? start + issues.length < data.total_count : issues.length === pageSize
  return { issues, more }
}

function yandexRow(issue, identity, queue, expectedKey) {
  const key = yandexKey(yandexSite + '/' + issue?.key)
  if (expectedKey && key !== expectedKey || !key.startsWith(queue + '-') || typeof issue.summary !== 'string') fail('RESPONSE_INVALID')
  return {
    key, ticket: yandexSite + '/' + key, summary: text(issue.summary, 400), status: text(issue.status?.display, 80),
    ...(expectedKey ? { description: text(issue.description, 100_000) } : {}), source: { provider: 'yandex', ...identity },
  }
}

async function yandex(connections, agent, saved, { ticket, comments, start, source }) {
  const queue = yandexQueue(saved.url)
  const connection = connections?.yandexFor?.(agent)
  if (!connection?.token) fail('CONNECTION_REQUIRED')
  const identity = organization(connection)
  const { organizationType, organizationId } = identity
  if (comments || source.organizationId) {
    if (organizationType !== source.organizationType || organizationId !== source.organizationId) fail('SITE_MISMATCH')
  }
  const headers = {
    Authorization: (connection.authType === 'iam' ? 'Bearer ' : 'OAuth ') + connection.token,
    [organizationType === 'cloud' ? 'X-Cloud-Org-ID' : 'X-Org-ID']: organizationId,
  }
  const endpoint = 'https://api.tracker.yandex.net/v3/issues/'
  if (ticket) {
    const key = yandexKey(ticket)
    if (!key.startsWith(queue + '-')) fail('SITE_MISMATCH')
    const url = new URL(endpoint + key + (comments ? '/comments' : ''))
    const { data } = await request(url, headers)
    if (!comments) return yandexRow(data, identity, queue, key)
    if (!Array.isArray(data)) fail('RESPONSE_INVALID')
    return data.filter(item => !item.deleted).map(item => ({
      id: item.id, author: item.createdBy?.display || item.createdBy?.login, date: item.createdAt, text: item.text,
    }))
  }
  if (start % pageSize !== 0) fail('QUERY_INVALID')
  const page = start / pageSize + 1
  const url = new URL(endpoint + '_search')
  url.searchParams.set('page', page)
  url.searchParams.set('perPage', pageSize)
  const response = await request(url, headers, { filter: { queue } })
  if (!Array.isArray(response.data)) fail('RESPONSE_INVALID')
  const pages = Number(response.headers.get('X-Total-Pages'))
  const issues = response.data.slice(0, pageSize).map(issue => yandexRow(issue, identity, queue))
  return { issues, more: pages > 0 ? page < pages : issues.length === pageSize, identity }
}

/** Inputs from UI, model and board never override the Host's saved site or queue. */
export async function readProjectTracker(ctx, agent, source, ticket, comments = false) {
  const saved = readTicketSourceConfig(join(agent.session.header.cwd, 'openspec'))
  const { provider, url } = saved
  if (provider !== source.provider || !url || source.url && new URL(source.url).href !== url) fail('SITE_MISMATCH')
  const start = source.start ?? 0
  if (!Number.isSafeInteger(start) || start < 0 || start > 1_000_000) fail('QUERY_INVALID')
  const connections = optionalService(ctx, 'ticketConnections')
  const handler = { redmine, yandex }[provider]
  if (!handler || comments && !ticket) fail('QUERY_INVALID')
  const result = await handler(connections, agent, saved, { ticket, comments, start, source })
  if (ticket) return result
  const { issues, more, identity } = result
  return {
    provider, source: { provider, url, ...identity }, sourceUrl: url, providers: [], transport: 'token', available: true,
    start, limit: pageSize, batchLimit: 10, pageSize, issues, truncated: more,
    nextStart: more && issues.length ? start + issues.length : null, statusRu: 'Получено тикетов ' + issues.length + '.',
  }
}
