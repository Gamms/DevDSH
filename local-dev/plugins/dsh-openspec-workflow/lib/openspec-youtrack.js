import { normalizeTicket } from './openspec-tickets.js'
import { optionalService } from './runtime.js'

// R362: JetBrains YouTrack ("UTrack") — built-in MCP (<site>/mcp: search_issues/get_issue)
// or a permanent token kept only in Host project settings and sent to REST /api/issues.
const fail = code => { throw new Error(code) }
const PAGE = 50, MCP_PAGE = 20
const KEY = /^[A-Z][A-Z0-9_]*-\d+$/u
const ISSUE_PATH = /^(.*?)\/issue\/([A-Za-z][A-Za-z0-9_]*-\d+)(?:\/[^/]*)?\/?$/u
// Other servers (GitHub, GitLab) reuse the generic names; these tools exist only in YouTrack MCP.
const MARKERS = ['get_issue_fields_schema', 'get_saved_issue_searches', 'create_draft_issue', 'change_issue_assignee', 'manage_issue_tags']
const LIST_FIELDS = 'idReadable,summary,resolved,customFields(name,value(name))'
const DETAIL_FIELDS = 'idReadable,summary,description,resolved,customFields(name,value(name))'
const STATE = /^(?:state|status|состояние|статус)$/iu
const clean = (value, length) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/gu, ' ').slice(0, length)

export function youtrackReadMethod(name) {
  const match = /^mcp__([A-Za-z0-9_.-]+)__(search_issues|get_issue)$/u.exec(String(name))
  return match ? { server: match[1], kind: match[2] === 'search_issues' ? 'list' : 'get' } : null
}

/** Site base (origin plus context path) from a list, board, issue or plain site link. */
export function youtrackBaseOf(value) {
  let url
  try { url = new URL(normalizeTicket(value)) } catch { fail('OPENSPEC_YOUTRACK_SITE_REQUIRED') }
  const root = /^(.*?)\/(?:issues?|agiles|projects|dashboard|articles|reports|admin|newIssue|api|mcp)(?:\/|$)/u.exec(url.pathname)?.[1]
  return url.origin + (root ?? url.pathname).replace(/\/+$/u, '')
}

export function youtrackIssueKey(ticket) {
  const match = ISSUE_PATH.exec(new URL(normalizeTicket(ticket)).pathname)
  if (!match) fail('OPENSPEC_YOUTRACK_TICKET_INVALID')
  return match[2].toUpperCase()
}

/** `?q=` of the YouTrack list, the project of /issues/<project>, or all unresolved issues. */
export function youtrackQueryOf(value) {
  const url = new URL(normalizeTicket(value))
  let project = /\/issues\/([^/]+)\/?$/u.exec(url.pathname)?.[1]
  try { project &&= decodeURIComponent(project) } catch { fail('OPENSPEC_TICKET_QUERY_INVALID') }
  const query = (url.searchParams.get('q') ?? url.searchParams.get('query') ?? '').trim()
  const result = [project ? 'project: {' + project + '}' : '', query || '#Unresolved'].filter(Boolean).join(' ')
  if (result.length > 2048 || /[\u0000-\u001f\u007f]/u.test(result)) fail('OPENSPEC_TICKET_QUERY_INVALID')
  return result
}

function stateOf(item) {
  const fields = item?.customFields
  const name = value => Array.isArray(value) ? value.map(name).filter(Boolean).join(', ') : value && typeof value === 'object' ? value.name ?? value.presentation ?? '' : value ?? ''
  if (Array.isArray(fields)) {
    const state = fields.find(field => STATE.test(String(field?.name ?? field?.projectCustomField?.field?.name ?? '')))
    if (state && name(state.value)) return clean(name(state.value), 80)
  } else if (fields && typeof fields === 'object') {
    const state = Object.entries(fields).find(([key]) => STATE.test(key))
    if (state && name(state[1])) return clean(name(state[1]), 80)
  }
  return item?.resolved ? 'Решена' : ''
}

function issueRow(item, base, details = false) {
  // REST `id` is the database id (2-7); MCP answers may carry the readable id in `id`.
  const key = [item?.idReadable, item?.id, item?.key].map(value => String(value ?? '').toUpperCase()).find(value => KEY.test(value))
  if (!key) return null
  return { key, ticket: normalizeTicket(base + '/issue/' + key), summary: clean(item.summary || '(без названия)', 400), status: stateOf(item),
    ...(details ? { description: String(item.description ?? '').slice(0, 100_000) } : {}) }
}

async function readBody(response, limit) {
  const chunks = []; let size = 0
  if (response.body) for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > limit) fail('OPENSPEC_TICKET_RESPONSE_INVALID')
    chunks.push(Buffer.from(chunk))
  }
  const text = Buffer.concat(chunks).toString('utf8')
  return text.trim() ? JSON.parse(text) : null
}

function tokenTransport(base, fetcher, token) {
  // Host only. The token is never returned, saved as project metadata or sent to a model.
  if (!token) fail('OPENSPEC_YOUTRACK_CONNECTION_REQUIRED')
  const value = token.trim().replace(/^Bearer\s+/iu, '')
  if (!value || value.length > 4096 || /[\s\u0000-\u001f\u007f]/u.test(value)) fail('OPENSPEC_YOUTRACK_CONNECTION_INVALID')
  if (!base.startsWith('https://')) fail('OPENSPEC_YOUTRACK_HTTPS_REQUIRED')
  return async (path, params = {}, init = {}) => {
    const url = new URL(base + '/api/' + path)
    for (const [key, item] of Object.entries(params)) url.searchParams.set(key, String(item))
    const method = init.method ?? 'GET', write = init.body !== undefined
    let response, body
    try {
      response = await fetcher(url.href, { method, headers: { accept: 'application/json', authorization: 'Bearer ' + value, ...(write ? { 'content-type': 'application/json' } : {}) },
        ...(write ? { body: JSON.stringify(init.body) } : {}), redirect: 'error', signal: AbortSignal.timeout(25_000) })
      if (response.status === 429) fail('OPENSPEC_YOUTRACK_RATE_LIMIT')
      if ([401, 403].includes(response.status)) fail('OPENSPEC_YOUTRACK_ACCESS_DENIED')
      if (response.status === 404) fail('OPENSPEC_YOUTRACK_NOT_FOUND')
      if (method !== 'GET' && [400, 409, 422].includes(response.status)) {
        // A workflow rule or field check refused the change; its text helps the user, the token never appears in it.
        let detail = ''
        try { const error = await readBody(response, 64 * 1024); detail = String(error?.error_description || error?.error || '') } catch { /* no details */ }
        throw Object.assign(new Error('OPENSPEC_YOUTRACK_REJECTED'), { detail: clean(detail.split(value).join('…'), 300).trim() })
      }
      if (!response.ok) fail('OPENSPEC_YOUTRACK_REQUEST_FAILED')
      body = await readBody(response, 2 * 1024 * 1024)
    } catch (error) {
      if (/^OPENSPEC_(?:YOUTRACK|TICKET)_/u.test(error?.message || '')) throw error
      fail('OPENSPEC_YOUTRACK_REQUEST_FAILED')
    }
    return body
  }
}

/** Host REST client of one YouTrack site: `(path, params, { method, body })`. */
export function youtrackRestClient(base, token, fetcher = globalThis.fetch) {
  return tokenTransport(base, fetcher, token)
}

/** The only site that receives the project token: the YouTrack source saved in the project's ticket system settings. */
export function youtrackTokenSite(saved) {
  if (saved?.provider !== 'youtrack' || !saved.url) return ''
  try { return youtrackBaseOf(saved.url) } catch { return '' }
}

// Exact names of the built-in tools first; common community servers use snake_case or short names.
const ALIASES = { issueId: ['issueId', 'issue_id', 'issueIdReadable', 'id'], query: ['query', 'q'], limit: ['limit', 'top', 'pageSize', 'maxResults'], offset: ['offset', 'skip', 'start'] }
function mcpArguments(schema, args) {
  const properties = schema.parameters?.properties ?? {}, result = {}
  for (const [key, value] of Object.entries(args)) {
    const target = ALIASES[key].find(name => name in properties)
    if (target) result[target] = value
    else if (key === 'issueId' || key === 'query' || key === 'offset' && value > 0) fail('OPENSPEC_TICKET_SCHEMA_UNSUPPORTED')
  }
  if ((schema.parameters?.required ?? []).some(key => !(key in result))) fail('OPENSPEC_TICKET_SCHEMA_UNSUPPORTED')
  return result
}

function mcpPageSize(schema) {
  const properties = schema.parameters?.properties ?? {}
  const limit = properties[ALIASES.limit.find(name => name in properties)]
  const maximum = Number(limit?.maximum)
  return Number.isSafeInteger(maximum) && maximum > 0 ? Math.min(PAGE, maximum) : MCP_PAGE
}

export async function readYouTrackTickets(ctx, agent, input, call, ticket = null) {
  if (!input.url && !ticket) fail('OPENSPEC_YOUTRACK_SITE_REQUIRED')
  const base = youtrackBaseOf(input.url || ticket)
  const schemas = ctx.tools.getAll(agent)
  const servers = new Map()
  for (const tool of schemas) {
    const match = /^mcp__([A-Za-z0-9_.-]+)__(.+)$/u.exec(String(tool.name))
    if (match) servers.set(match[1], (servers.get(match[1]) ?? new Map()).set(match[2], tool))
  }
  const providers = [...servers].filter(([server, tools]) => tools.has('search_issues') && tools.has('get_issue') && (/youtrack/iu.test(server) || MARKERS.some(name => tools.has(name))))
    .map(([server]) => ({ name: `mcp__${server}__search_issues`, server }))
  const sourceUrl = input.url ? normalizeTicket(input.url) : base
  const result = { provider: 'youtrack', providers, limit: PAGE, batchLimit: 10, issues: [], sourceUrl }
  const provider = input.server ? providers.find(item => item.server === input.server) : providers.length === 1 ? providers[0] : null
  if (!provider && providers.length) return { ...result, available: true, needsServer: true, statusRu: 'Выберите MCP-сервер YouTrack.' }
  let mcp, rest
  if (provider) mcp = async (kind, args) => {
    const schema = servers.get(provider.server).get(kind === 'list' ? 'search_issues' : 'get_issue')
    const body = await call(schema.name, mcpArguments(schema, args))
    if (body?.error) fail('OPENSPEC_TICKET_MCP_FAILED')
    return body
  }
  // A saved server that is not connected in this chat falls back to the project token.
  else {
    // A model-supplied source or ticket must not redirect the token: read-ticket passes the saved site.
    if (input.tokenSite !== undefined && input.tokenSite !== base) fail(input.tokenSite ? 'OPENSPEC_YOUTRACK_SITE_MISMATCH' : 'OPENSPEC_YOUTRACK_TOKEN_SITE_REQUIRED')
    rest = tokenTransport(base, globalThis.fetch, optionalService(ctx, 'ticketConnections')?.youtrackTokenFor?.(agent, base))
  }
  const source = { provider: 'youtrack', url: sourceUrl, ...(provider ? { server: provider.server } : {}) }
  if (ticket) {
    const value = normalizeTicket(ticket), key = youtrackIssueKey(value)
    if (youtrackBaseOf(value) !== base) fail('OPENSPEC_YOUTRACK_SITE_MISMATCH')
    const body = mcp ? await mcp('get', { issueId: key }) : await rest('issues/' + encodeURIComponent(key), { fields: DETAIL_FIELDS })
    const row = issueRow(body?.issue ?? body, base, true)
    if (!row || row.key !== key) fail('OPENSPEC_TICKET_RESPONSE_INVALID')
    return { ...row, ticket: value, source }
  }
  const start = input.start ?? 0
  if (!Number.isSafeInteger(start) || start < 0 || start > 1_000_000) fail('OPENSPEC_TICKET_QUERY_INVALID')
  const query = youtrackQueryOf(input.url)
  let raw, more, size = PAGE
  if (mcp) {
    const schema = servers.get(provider.server).get('search_issues')
    size = mcpPageSize(schema)
    const body = await mcp('list', { query, limit: size, offset: start })
    raw = Array.isArray(body) ? body : body?.issues ?? body?.items ?? body?.results
    if (!Array.isArray(raw)) fail('OPENSPEC_TICKET_RESPONSE_INVALID')
    more = typeof body?.hasMore === 'boolean' ? body.hasMore : raw.length >= size
    raw = raw.slice(0, size)
  } else {
    raw = await rest('issues', { query, fields: LIST_FIELDS, $top: PAGE + 1, $skip: start })
    if (!Array.isArray(raw)) fail('OPENSPEC_TICKET_RESPONSE_INVALID')
    more = raw.length > PAGE
    raw = raw.slice(0, PAGE)
  }
  const issues = raw.map(item => issueRow(item, base)).filter(Boolean)
  if (raw.length && !issues.length) fail('OPENSPEC_TICKET_RESPONSE_INVALID')
  return { ...result, available: true, source, server: provider?.server, transport: mcp ? 'mcp' : 'token', query, issues, start, pageSize: size,
    nextStart: more ? start + raw.length : null, truncated: more,
    statusRu: `Получено ${issues.length} тикетов YouTrack.` + (more ? ' Доступна только часть списка.' : '') }
}
