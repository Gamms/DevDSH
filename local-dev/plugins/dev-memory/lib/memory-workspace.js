// R224: administration uses the saved project connection, never the selected
// memory backend or a URL supplied in an action request. No automatic writes.
import { createHmac, randomBytes } from 'node:crypto'
import { looksSecret, normalizeProcessingMode } from './openviking-core.js'
const LIMIT_BYTES = 4 * 1024 * 1024
const GRAPH_LIMIT_BYTES = 8 * 1024 * 1024
// Bounded graph preview; Cognee also includes global search-event metadata,
// which is discarded by graphPayload and never exposed to the workspace.
const NODE_LIMIT = 80
// R294: граф найденного читается в боковой панели, поэтому он меньше обзорного.
const SUBGRAPH_NODE_LIMIT = 40
const SUBGRAPH_SEED_LIMIT = 6
const SUBGRAPH_GROUP_LIMIT = 3
// Страница Cognee показывает больше: это его собственный просмотр с поиском и слоями.
const GRAPH_PAGE_NODE_LIMIT = 300
const SEARCH_RESULT_LIMIT = 24
const SEARCH_SCAN_LIMIT = 400
const DOCUMENT_INDEX_CONCURRENCY = 6
const FACT_MAX_CHARS = 20000
const PREVIEW_BYTES = 256 * 1024
export const COGNEE_UPLOAD_MAX_BYTES = 8 * 1024 * 1024
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const own = (value, key) => Object.hasOwn(value ?? {}, key)
const plain = value => value && typeof value === 'object' && !Array.isArray(value)
const text = (value, length = 200) => typeof value === 'string' ? value.replace(/[\u0000-\u001f]/gu, ' ').slice(0, length) : ''
const failure = (error, message) => ({ ok: false, error, message })
const CONNECTION_REVISION_KEY = randomBytes(32)

export function memoryWorkspaceUrl(value) {
  try {
    const parsed = new URL(String(value).trim())
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) return null
    return parsed.href.replace(/\/+$/u, '')
  } catch { return null }
}

function endpoint(base, path) { return `${base}/${path.replace(/^\//u, '')}` }
function safeAddress(value) {
  if (typeof value !== 'string' || !value.trim()) return ''
  // Database connection strings often contain passwords. Do not expose them.
  if (/[\r\n\u0000]/u.test(value) || /(?:password|passwd|pwd|token|secret|api[_-]?key|user(?:name)?)\s*=/iu.test(value)) return ''
  if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(value)) {
    try {
      const parsed = new URL(value)
      if (parsed.username || parsed.password || parsed.search || parsed.hash) return ''
    } catch { return '' }
  } else if (/[=;]/u.test(value) || !/^(?:[a-z]:[\\/]|[./\\~]|[a-z0-9_.-]+(?:[\\/]|$))/iu.test(value)) return ''
  return text(value, 1000)
}

async function request(url, { fetchImpl, headers, timeoutMs, method = 'GET', body, form, html = false, htmlBrand, discard = false, preview = false, maxBytes = LIMIT_BYTES, signal: externalSignal }) {
  const timeout = AbortSignal.timeout(timeoutMs)
  const signal = externalSignal ? AbortSignal.any([timeout, externalSignal]) : timeout
  try {
    const response = await fetchImpl(url, {
      method, headers: { accept: html ? 'text/html' : preview ? '*/*' : 'application/json', ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      redirect: 'manual', signal, ...(form ? { body: form } : body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    if ([401, 403].includes(response.status)) { await response.body?.cancel(); return { ok: false, state: 'auth_required' } }
    if (!response.ok) { await response.body?.cancel(); return { ok: false, state: 'unavailable', status: response.status } }
    if (discard) { await response.body?.cancel(); return { ok: true } }
    if (html && !/text\/html/iu.test(response.headers.get('content-type') || '')) { await response.body?.cancel(); return { ok: false, state: 'invalid_service' } }
    if (html && !htmlBrand) { await response.body?.cancel(); return { ok: true } }
    if (!preview && Number(response.headers.get('content-length')) > maxBytes) { await response.body?.cancel(); return { ok: false, state: 'response_too_large' } }
    const reader = response.body?.getReader()
    let size = 0, truncated = false
    const chunks = []
    const limit = preview ? PREVIEW_BYTES : maxBytes
    if (reader) {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (size + value.byteLength > limit) {
          if (!preview) { await reader.cancel(); return { ok: false, state: 'response_too_large' } }
          chunks.push(Buffer.from(value.subarray(0, limit - size)))
          truncated = true; await reader.cancel(); break
        }
        size += value.byteLength
        chunks.push(Buffer.from(value))
      }
    }
    const bytes = Buffer.concat(chunks)
    // R292: only a branded HTML document is eligible for an inferred panel URL.
    // Read at most maxBytes; never return its markup to the application.
    if (html) return { ok: /<title(?:\s[^>]*)?>\s*Cognee(?:\s*[-|:]\s*[^<]*)?\s*<\/title>/iu.test(bytes.toString('utf8')), state: 'invalid_service' }
    if (preview) {
      const type = response.headers.get('content-type') || ''
      // File content is returned as plain text, never as server-provided HTML or a URL.
      if (/^(?:image|audio|video)\/|^application\/(?:pdf|zip|x-|vnd\.)/iu.test(type)) return { ok: false, state: 'unsupported_file' }
      const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : /charset=windows-1251/iu.test(type) ? 'windows-1251' : 'utf-8'
      let value
      try { value = new TextDecoder(encoding, { fatal: true }).decode(bytes, { stream: truncated }) }
      catch { return { ok: false, state: 'unsupported_file' } }
      if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value)) return { ok: false, state: 'unsupported_file' }
      return { ok: true, data: value, truncated }
    }
    return { ok: true, data: JSON.parse(bytes.toString('utf8')) }
  } catch (error) { return { ok: false, state: externalSignal?.aborted ? 'cancelled' : timeout.aborted || error?.name === 'TimeoutError' ? 'timeout' : 'unavailable' } }
}

function enumValues(schema) {
  const values = schema?.enum ?? schema?.anyOf?.map(item => item.const).filter(value => typeof value === 'string') ?? []
  return values.filter(value => typeof value === 'string' && /^[a-z0-9_-]{1,64}$/iu.test(value)).slice(0, 30)
}

function settingsContract(api) {
  const schemas = api?.components?.schemas ?? {}
  const llm = schemas.LLMConfigInputDTO
  const vector = schemas.VectorDBConfigInputDTO
  const payload = schemas.SettingsPayloadDTO
  const supported = (schema, names) => plain(schema?.properties) && names.every(name => own(schema.properties, name)) && (schema.required ?? []).every(name => names.includes(name))
  return {
    llmProviders: supported(llm, ['provider', 'model', 'apiKey']) ? enumValues(llm.properties.provider) : [],
    vectorDbProviders: supported(vector, ['provider', 'url', 'apiKey']) ? enumValues(vector.properties.provider) : [],
    payload: supported(payload, ['llm', 'vectorDb']),
  }
}

function connection(settings, provider) {
  const isCognee = provider === 'cognee'
  const configured = isCognee ? settings.cogneeUrl : settings.openvikingUrl
  const apiUrl = memoryWorkspaceUrl(configured || (isCognee ? 'http://127.0.0.1:8010' : 'http://127.0.0.1:1933'))
  const mcp = isCognee ? settings.cogneeMcp : settings.openvikingMcp
  const mcpUrl = memoryWorkspaceUrl(mcp?.url)
  const headers = {}
  // An MCP gateway can be on a different port/host. Its credentials do not
  // authorize sharing them with an unrelated HTTP administration endpoint.
  if (apiUrl && mcpUrl && new URL(apiUrl).origin === new URL(mcpUrl).origin) Object.assign(headers, mcp.headers ?? {})
  if (!isCognee && settings.openvikingApiKey) headers['X-API-Key'] = settings.openvikingApiKey
  // Явный ключ HTTP API Cognee важнее заголовков MCP того же адреса.
  if (isCognee && settings.cogneeApiKey) headers['X-Api-Key'] = settings.cogneeApiKey
  const rawWeb = isCognee ? settings.cogneeWebUrl : settings.openvikingWebUrl
  const webUrl = rawWeb ? memoryWorkspaceUrl(rawWeb) : !isCognee && apiUrl ? endpoint(apiUrl, '/studio') : null
  return { apiUrl, mcpUrl, webUrl, webConfigured: Boolean(rawWeb), headers, invalid: !apiUrl || /\/mcp\/?$/iu.test(apiUrl), configured: Boolean(configured) }
}

/** Current Cognee /health is {status:healthy|degraded, version}. Older local images used {health:healthy, status:ready, version}. */
export function cogneeHttpReady(data) {
  const version = typeof data?.version === 'string' && data.version.trim()
  if (!version) return null
  const status = String(data.status ?? '').toLowerCase()
  const mark = String(data.health ?? '').toLowerCase()
  if (status === 'degraded') return 'degraded'
  if ((mark === 'healthy' && status === 'ready') || status === 'healthy' || (mark === 'healthy' && status === 'healthy')) return 'ready'
  return null
}

async function probeMemoryWorkspaceHttp(provider, settings, options = {}) {
  const io = { fetchImpl: options.fetchImpl ?? fetch, timeoutMs: options.timeoutMs ?? 3500, signal: options.signal }
  const selected = connection(settings, provider)
  const capabilities = { datasets: false, graph: false, settings: false, saveSettings: false, embedding: false, llmProviders: [], vectorDbProviders: [] }
  const result = {
    state: 'unavailable', reachable: false, serviceDetected: false, connected: false, apiUrl: selected.apiUrl ?? '', mcpUrl: selected.mcpUrl ?? '', webUrl: selected.webUrl ?? '',
    webAvailable: false, configured: selected.configured, capabilities,
    ...(provider === 'cognee' ? { dataset: text(settings.memoryDataset, 200) } : { targetUri: text(settings.memoryTargetUri, 1000) }),
  }
  if (selected.invalid) return { result: { ...result, state: 'invalid_service' }, selected, api: null, io }
  const [health, api] = await Promise.all([
    request(endpoint(selected.apiUrl, '/health'), { ...io, headers: selected.headers }),
    request(endpoint(selected.apiUrl, '/openapi.json'), { ...io, headers: selected.headers }),
  ])
  const validHealth = provider === 'cognee'
    ? cogneeHttpReady(health.data) === 'ready'
    : health.data?.healthy === true && health.data?.status === 'ok' && typeof health.data?.version === 'string'
  const titleMatches = new RegExp(provider, 'iu').test(String(api.data?.info?.title ?? ''))
  result.reachable = Boolean(health.ok || health.state === 'auth_required' || health.status)
  if (!health.ok) result.state = health.state
  else if (provider === 'cognee' && cogneeHttpReady(health.data) === 'degraded') {
    result.state = 'not_ready'; result.reachable = true; result.serviceDetected = true; result.version = text(health.data.version, 100)
  }
  else if (!validHealth || (provider !== 'cognee' && api.ok && !titleMatches)) result.state = 'invalid_service'
  else {
    result.state = 'connected'; result.connected = true; result.serviceDetected = true; result.version = text(health.data.version, 100)
    const paths = api.ok && (titleMatches || (provider === 'cognee' && validHealth)) ? api.data.paths ?? {} : {}
    if (provider === 'cognee') {
      if (!api.ok) result.capabilitiesState = api.state ?? 'unavailable'
      capabilities.datasets = Boolean(paths['/api/v1/datasets']?.get)
      capabilities.graph = Boolean(paths['/api/v1/visualize/json']?.get)
      capabilities.dataContent = Boolean(paths['/api/v1/datasets/{dataset_id}/data/{data_id}/raw']?.get && paths['/api/v1/datasets/{dataset_id}/data']?.get)
      capabilities.graphPage = Boolean(paths['/api/v1/visualize']?.get)
      capabilities.datasetStatus = Boolean(paths['/api/v1/datasets/status']?.get)
      capabilities.settings = Boolean(paths['/api/v1/settings']?.get)
      const contract = settingsContract(api.data)
      capabilities.llmProviders = contract.llmProviders
      capabilities.vectorDbProviders = contract.vectorDbProviders
      capabilities.saveSettings = Boolean(paths['/api/v1/settings']?.post && contract.payload && (contract.llmProviders.length || contract.vectorDbProviders.length))
    } else {
      // OpenViking v0.4.16 /ready calls embed_compat("ok"). Opening settings
      // must not generate model requests, even when the model provider is down.
      // HTTP connectivity and model readiness are deliberately separate facts.
      result.ready = null
      result.readinessState = 'not_checked'
      result.modelReadinessChecked = false
      result.readinessRequiresModelProbe = true
      result.readinessMessage = 'HTTP API отвечает. Готовность модели не проверялась: /ready этой версии OpenViking может вызывать embedding и автоматически не запускается.'
      result.initialized = null
      result.initializationState = 'not_checked'
      // R232: статус обработки без модели — Tasks API и observer/queue, если версия их объявляет.
      capabilities.tasks = Boolean(paths['/api/v1/tasks']?.get)
      capabilities.queue = Boolean(paths['/api/v1/observer/queue']?.get)
      // R294: поиск, чтение найденного и запись факта; графа знаний у OpenViking нет.
      capabilities.search = Boolean(paths['/api/v1/search/find']?.post)
      capabilities.resource = Boolean(paths['/api/v1/content/read']?.get)
      capabilities.addFact = Boolean(paths['/api/v1/content/write']?.post)
      if (!api.ok || !titleMatches) {
        result.connected = false
        result.state = 'not_ready'
        result.capabilitiesState = api.state ?? 'unavailable'
      } else if (paths['/api/v1/system/status']?.get) {
        // v0.4.16 implementation only reads service._initialized. It does not
        // call a model. Discard the returned user identifier and other fields.
        const system = await request(endpoint(selected.apiUrl, '/api/v1/system/status'), { ...io, headers: selected.headers })
        result.initialized = system.ok && system.data?.status === 'ok' && typeof system.data?.result?.initialized === 'boolean' ? system.data.result.initialized : null
        result.initializationState = system.ok ? result.initialized === true ? 'ready' : result.initialized === false ? 'not_initialized' : 'invalid_response' : system.state ?? 'unavailable'
        if (result.initialized !== true) { result.connected = false; result.state = system.state === 'auth_required' ? 'auth_required' : 'not_ready' }
      }
    }
  }
  return { result, selected, api: api.data, io }
}

// R292: known Cognee frontend locations only, after a verified HTTP/MCP service.
// Explicit operator URL wins even when unavailable; discovery never changes config.
async function probeMemoryWebPanel(provider, state) {
  const { result, selected, io } = state
  if (!result.serviceDetected) return
  if (selected.webUrl) {
    const web = await request(selected.webUrl, { ...io, headers: {}, html: true })
    result.webAvailable = web.ok
    result.webState = web.ok ? 'available' : web.state ?? 'unavailable'
    return
  }
  if (provider !== 'cognee' || selected.webConfigured) return
  const base = result.mcpConnected && !selected.configured ? selected.mcpUrl : result.httpConnected ? selected.apiUrl : selected.mcpUrl
  if (!base) return
  const frontend = new URL(base); frontend.port = '3000'; frontend.pathname = '/'
  const candidates = [...new Set([frontend.href.replace(/\/$/u, ''), new URL(base).origin])]
  const probes = await Promise.all(candidates.map(url => request(url, { ...io, headers: {}, html: true, htmlBrand: 'cognee', maxBytes: 128 * 1024 })))
  const found = probes.findIndex(probe => probe.ok)
  result.webState = found >= 0 ? 'available' : 'not_found'
  if (found >= 0) {
    result.webUrl = candidates[found]
    result.webAvailable = true
    result.webDetected = true
  }
}

const DATASET_METHODS = {
  datasets: { name: 'list_datasets_json', fields: [] },
  createDataset: { name: 'create_dataset_json', fields: ['name'] },
  datasetData: { name: 'list_dataset_data_json', fields: ['dataset_id'] },
  uploadFile: { name: 'cognify_file', fields: ['filename', 'content_base64', 'dataset_name'] },
  search: { name: 'recall', fields: ['query', 'datasets', 'search_type', 'top_k'] },
}

function supportsTool(tool, fields) {
  const schema = tool?.inputSchema
  return schema?.type === 'object' && fields.every(field => own(schema.properties, field)) && (schema.required ?? []).every(field => fields.includes(field))
}

async function cogneeMcp(settings, options, action, args) {
  const connection = settings.cogneeMcp
  if (!connection) return { connected: false, capabilities: {}, state: 'not_configured' }
  if (!memoryWorkspaceUrl(connection.url)) return { connected: false, capabilities: {}, state: 'invalid_service' }
  const inspect = options.inspectMcp ?? (await import('./mcp-probe.js')).inspectMcpConnection
  let attempted = false
  const result = await inspect({ ...connection, fetchImpl: options.fetchImpl, signal: options.signal, callTimeoutMs: action === 'search' ? options.actionTimeoutMs ?? options.timeoutMs ?? 60000 : 120000,
    inspectTools: async ({ tools, callTool }) => {
      const capabilities = Object.fromEntries(Object.entries(DATASET_METHODS).map(([name, method]) => [name, supportsTool(tools.find(tool => tool.name === method.name), method.fields)]))
      if (!action) return { connected: true, capabilities, state: 'connected' }
      if (!capabilities[action]) return { connected: true, capabilities, ok: false, error: 'MEMORY_CAPABILITY_UNAVAILABLE' }
      if (['createDataset', 'uploadFile'].includes(action)) await options.assertCurrent?.()
      try {
        attempted = true
        const payload = await callTool(DATASET_METHODS[action].name, args)
        if (JSON.stringify(payload).length > LIMIT_BYTES) return { connected: true, ok: false, error: 'MEMORY_RESPONSE_TOO_LARGE', attempted }
        let data = payload.structuredContent
        if (!plain(data)) for (const item of payload.content ?? []) {
          if (item.type === 'text') try { data = JSON.parse(item.text); break } catch { /* Some successful upload tools return a text receipt. */ }
        }
        if (action === 'search' && data === undefined) data = (payload.content ?? []).filter(item => item.type === 'text').map(item => item.text)
        if (payload.isError || data?.ok === false || data?.success === false || data?.accepted === false || data?.error) return { connected: true, ok: false, error: 'MEMORY_MCP_CALL_FAILED', attempted }
        return { connected: true, ok: true, payload: data, attempted }
      } catch { return { connected: true, ok: false, error: 'MEMORY_MCP_CALL_FAILED', attempted } }
    },
  })
  if (result.inspection && !action && !Object.values(result.inspection.capabilities).some(Boolean) && !/cognee/iu.test(result.serverInfo?.name ?? '')) return { connected: false, capabilities: {}, state: 'invalid_service' }
  return result.inspection ?? { connected: false, capabilities: {}, state: /401|403/u.test(result.reason ?? '') ? 'auth_required' : result.reason === 'PROBE_TIMEOUT' ? 'timeout' : 'unavailable', ok: false, error: 'MEMORY_MCP_UNAVAILABLE', attempted }
}

function apiSchema(api, ref) { return ref?.$ref ? api?.components?.schemas?.[ref.$ref.split('/').at(-1)] : ref }
function httpDatasetCapabilities(api) {
  const paths = api?.paths ?? {}
  const addSchema = apiSchema(api, paths['/api/v1/add']?.post?.requestBody?.content?.['multipart/form-data']?.schema)
  const cognifySchema = apiSchema(api, paths['/api/v1/cognify']?.post?.requestBody?.content?.['application/json']?.schema)
  const createSchema = apiSchema(api, paths['/api/v1/datasets']?.post?.requestBody?.content?.['application/json']?.schema)
  const searchSchema = apiSchema(api, paths['/api/v1/search']?.post?.requestBody?.content?.['application/json']?.schema)
  return {
    datasets: Boolean(paths['/api/v1/datasets']?.get),
    createDataset: Boolean(createSchema?.properties?.name),
    search: Boolean(searchSchema?.properties?.query && (searchSchema.properties.searchType || searchSchema.properties.search_type)),
    datasetData: Boolean(paths['/api/v1/datasets/{dataset_id}/data']?.get),
    uploadFile: Boolean(addSchema?.properties?.data && addSchema.properties.datasetId && cognifySchema?.properties?.datasetIds && cognifySchema.properties.runInBackground),
  }
}

export async function probeMemoryWorkspaceProvider(provider, settings, options = {}) {
  const [state, mcp] = await Promise.all([
    probeMemoryWorkspaceHttp(provider, settings, options),
    provider === 'cognee' && settings.cogneeMcp ? cogneeMcp(settings, options) : null,
  ])
  if (provider !== 'cognee') { await probeMemoryWebPanel(provider, state); return state }
  const { result } = state
  result.httpConnected = result.connected
  result.mcpConnected = mcp?.connected === true
  result.mcpState = mcp?.state ?? 'not_configured'
  const httpCapabilities = result.httpConnected ? httpDatasetCapabilities(state.api) : {}
  // Old Cognee MCPs expose recall/remember without the JSON management helpers.
  // A single explicit, healthy HTTP management source can be selected before
  // any operation. Never retry a failed MCP mutation against the HTTP server.
  const httpManagement = settings.cogneeMcp && mcp?.connected && !mcp.capabilities?.datasets && settings.cogneeUrl && httpCapabilities.datasets
  result.datasetTransport = settings.cogneeMcp && !httpManagement ? 'mcp' : 'http'
  const caps = result.datasetTransport === 'mcp' ? mcp?.capabilities ?? {} : httpCapabilities
  if (httpManagement) result.datasetMessage = 'В MCP нет метода списка датасетов. Для всех операций выбран явно настроенный HTTP API Cognee.'
  else if (settings.cogneeMcp && !mcp?.capabilities?.datasets) result.datasetMessage = 'Подключённый MCP не предоставляет список датасетов. Укажите и проверьте соответствующий HTTP API Cognee либо обновите MCP.'
  else result.datasetMessage = result.datasetTransport === 'mcp' ? 'Все операции с датасетами используют выбранный Cognee MCP.' : 'Все операции с датасетами используют HTTP API Cognee.'
  result.capabilityTransport = {}
  for (const name of Object.keys(DATASET_METHODS)) {
    result.capabilities[name] = caps[name] === true
    if (caps[name]) result.capabilityTransport[name] = result.datasetTransport
  }
  result.capabilities.search = result.capabilities.search && result.capabilities.datasets
  result.capabilities.uploadFile = result.capabilities.uploadFile && result.capabilities.datasets
  result.capabilities.uploadMaxBytes = COGNEE_UPLOAD_MAX_BYTES
  result.capabilities.dataContent = result.capabilities.dataContent && result.capabilities.datasetData
  result.capabilities.addFact = result.capabilities.uploadFile
  if (settings.cogneeMcp && !settings.cogneeUrl) {
    // A default localhost API may be a different server from the chosen MCP.
    for (const name of ['graph', 'graphPage', 'datasetStatus', 'settings', 'saveSettings', 'dataContent']) result.capabilities[name] = false
    result.httpScopeMessage = 'Для графа и настроек этого MCP укажите явный адрес соответствующего HTTP API Cognee.'
  }
  // Фрейм не передаёт заголовки авторизации: такой адрес открывается только в браузере.
  result.capabilities.graphFrame = result.capabilities.graphPage && !Object.keys(state.selected.headers).length
  if (mcp?.connected) { result.connected = true; result.serviceDetected = true; result.reachable = true; result.state = 'connected' }
  await probeMemoryWebPanel(provider, state)
  return state
}

function normalizeDataset(raw) {
  return plain(raw) && UUID.test(String(raw.id ?? '')) && typeof raw.name === 'string' && raw.name.trim()
    ? { id: raw.id, name: text(raw.name, 1000) } : null
}

function normalizeDatasets(raw) {
  const list = Array.isArray(raw) ? raw : raw?.datasets
  if (!Array.isArray(list) || raw?.nextCursor || raw?.next_cursor || raw?.truncated === true) return null
  const normalized = list.map(normalizeDataset)
  return normalized.every(Boolean) ? normalized : null
}

async function datasetCall(action, input, settings, state, options) {
  const transport = state.result.datasetTransport
  if (!state.result.capabilities[action]) return failure('MEMORY_CAPABILITY_UNAVAILABLE', 'Текущее подключение не предоставляет эту операцию с наборами данных.')
  let received
  if (transport === 'mcp') {
    const args = action === 'datasets' ? {} : action === 'createDataset' ? { name: input.name } : { dataset_id: input.datasetId }
    received = await cogneeMcp(settings, options, action, args)
    if (!received.ok) return { ...failure(received.error, 'Cognee MCP не подтвердил операцию. Обновите список перед повторной попыткой.'), outcomeUnknown: action === 'createDataset' && received.attempted === true, transport }
    received = { ok: true, data: received.payload }
  } else {
    const path = action === 'datasetData' ? `/api/v1/datasets/${encodeURIComponent(input.datasetId)}/data` : '/api/v1/datasets'
    if (action === 'createDataset') await options.assertCurrent?.()
    received = await request(endpoint(state.selected.apiUrl, path), { ...state.io, headers: state.selected.headers, ...(action === 'createDataset' ? { method: 'POST', body: { name: input.name } } : {}) })
    if (!received.ok) return { ...memoryReadFailure(received, 'Набор памяти'), outcomeUnknown: action === 'createDataset' && !received.status, transport }
  }
  if (action === 'datasets') {
    const datasets = normalizeDatasets(received.data)
    return datasets ? { ok: true, datasets, truncated: false, transport } : failure('MEMORY_RESPONSE_INVALID', 'Cognee не вернул полный поддерживаемый список наборов данных.')
  }
  if (action === 'createDataset') {
    const dataset = normalizeDataset(received.data?.dataset ?? received.data)
    return dataset && dataset.name === input.name ? { ok: true, dataset, transport, message: 'Набор данных создан или уже существовал. Обработка данных не запускалась.' } : { ...failure('MEMORY_CREATE_UNCONFIRMED', 'Создание не подтвердилось. Обновите список наборов данных перед повтором.'), outcomeUnknown: true, transport }
  }
  const source = Array.isArray(received.data) ? received.data : received.data?.data
  if (!Array.isArray(source) || source.some(row => !plain(row) || !UUID.test(String(row.id ?? '')) || typeof row.name !== 'string')) return failure('MEMORY_RESPONSE_INVALID', 'Cognee вернул неподдерживаемый список файлов.')
  return { ok: true, data: source.map(row => ({ id: row.id, name: text(row.name, 1000), ...(typeof (row.mimeType ?? row.mime_type) === 'string' ? { mimeType: text(row.mimeType ?? row.mime_type, 100) } : {}), ...(typeof row.extension === 'string' ? { extension: text(row.extension, 40) } : {}) })), truncated: false, transport }
}

function memoryReadFailure(received, subject, service = 'Cognee') {
  if (received.state === 'auth_required') return failure('MEMORY_AUTH_REQUIRED', `${service} требует авторизацию. Проверьте доступ в настройках подключения.`)
  if (received.state === 'timeout') return failure('MEMORY_REQUEST_TIMEOUT', `${subject}: ${service} не успел ответить. Повторите запрос; данные не изменились.`)
  if (received.state === 'response_too_large') return failure('MEMORY_RESPONSE_TOO_LARGE', `${subject}: ответ ${service} превышает допустимый размер. Откройте набор в веб-панели сервиса.`)
  if (received.state === 'unsupported_file') return failure('MEMORY_CONTENT_UNSUPPORTED', `Этот формат нельзя показать как текст. Откройте исходный файл в веб-панели ${service}.`)
  if (received.status === 404) return failure('MEMORY_DATA_UNAVAILABLE', `${subject} больше не доступен. Обновите список файлов и наборов памяти.`)
  if (received.status === 501) return failure('MEMORY_CONTENT_UNSUPPORTED', `${service} не поддерживает чтение файла из этого хранилища.`)
  if (received.status === 409 || received.status >= 500) return failure('MEMORY_SERVICE_ERROR', `${subject}: ошибка на стороне ${service}. Проверьте состояние обработки и повторите запрос.`)
  return failure('MEMORY_REQUEST_FAILED', `${subject}: не удалось получить ответ ${service}. Проверьте подключение и повторите запрос.`)
}

async function dataContent(input, settings, state, options, dataset) {
  if (typeof input.dataId !== 'string' || !UUID.test(input.dataId)) return failure('MEMORY_DATA_INVALID', 'Выберите файл из списка набора памяти.')
  // If the list comes from MCP, the explicitly configured HTTP API must confirm
  // the same dataset and item. Never use raw storage paths supplied by clients.
  if (state.result.datasetTransport === 'mcp') {
    const listed = await request(endpoint(state.selected.apiUrl, '/api/v1/datasets'), { ...state.io, headers: state.selected.headers })
    if (!listed.ok || !normalizeDatasets(listed.data)?.some(row => row.id === dataset.id)) return failure('MEMORY_CONTENT_SCOPE_MISMATCH', 'HTTP API не подтвердил набор выбранного Cognee MCP. Проверьте адрес того же сервиса.')
  }
  const listed = await request(endpoint(state.selected.apiUrl, `/api/v1/datasets/${encodeURIComponent(dataset.id)}/data`), { ...state.io, headers: state.selected.headers })
  if (!listed.ok) return memoryReadFailure(listed, 'Список файлов')
  const rows = Array.isArray(listed.data) ? listed.data : listed.data?.data
  if (!Array.isArray(rows)) return failure('MEMORY_RESPONSE_INVALID', 'Cognee вернул неподдерживаемый список файлов.')
  const item = rows.find(row => row?.id === input.dataId)
  if (!item || typeof item.name !== 'string') return failure('MEMORY_DATA_UNAVAILABLE', 'Выбранного файла больше нет в этом наборе. Обновите список.')
  const mimeType = text(item.mimeType ?? item.mime_type, 100)
  const received = await request(endpoint(state.selected.apiUrl, `/api/v1/datasets/${encodeURIComponent(dataset.id)}/data/${encodeURIComponent(input.dataId)}/raw`), { ...state.io, headers: state.selected.headers, preview: true })
  if (!received.ok) return memoryReadFailure(received, 'Файл')
  return { ok: true, content: { id: input.dataId, name: text(item.name, 1000), mimeType, text: received.data, truncated: received.truncated }, dataset }
}

function sanitizeSettings(raw) {
  const llm = raw?.llm ?? {}, vector = raw?.vectorDb ?? raw?.vector_db ?? {}
  return {
    llm: { provider: text(llm.provider, 100), model: text(llm.model), endpoint: safeAddress(llm.endpoint) },
    vectorDb: { provider: text(vector.provider, 100), url: safeAddress(vector.url) },
    embedding: { supported: false, message: 'Эта версия API Cognee не предоставляет настройки embedding. Измените их в конфигурации сервера Cognee.' },
  }
}

function graphPayload(raw, nodeLimit = NODE_LIMIT) {
  const sourceNodes = Array.isArray(raw?.nodes) ? raw.nodes : []
  const sourceEdges = Array.isArray(raw?.links) ? raw.links : Array.isArray(raw?.edges) ? raw.edges : []
  const nodes = sourceNodes.slice(0, nodeLimit).map(node => ({ id: text(String(node.id ?? ''), 200), label: text(node.label ?? node.name ?? node.id), type: text(node.type ?? node.node_type, 80), detail: text(node.description ?? node.text ?? node.summary, 600) })).filter(node => node.id)
  const ids = new Set(nodes.map(node => node.id))
  const edges = sourceEdges.map(edge => ({ source: text(String(edge.source?.id ?? edge.source ?? edge.from ?? ''), 200), target: text(String(edge.target?.id ?? edge.target ?? edge.to ?? ''), 200), label: text(edge.label ?? edge.relation ?? edge.relationship_type ?? edge.relationship ?? edge.type, 120) })).filter(edge => ids.has(edge.source) && ids.has(edge.target)).slice(0, 600)
  return { nodes, edges, truncated: sourceNodes.length >= nodeLimit || sourceEdges.length > 600, nodeLimit }
}

// The workspace searches every readable dataset; the write/agent dataset is not
// a search filter. CHUNKS retrieves evidence without asking Cognee for synthesis.
// R294: при ответе по наборам строки выбираются по очереди, иначе первые наборы вытесняют остальные.
function searchResults(raw) {
  const rows = []
  const collect = (value, scope = {}, depth = 0) => {
    if (depth > 6 || rows.length >= SEARCH_SCAN_LIMIT) return
    if (typeof value === 'string') {
      if (value.trim()) rows.push({ text: value.replace(/\u0000/gu, '').slice(0, 12000), ...scope })
    } else if (Array.isArray(value)) {
      for (const row of value) collect(row, scope, depth + 1)
    } else if (plain(value)) {
      const next = { ...scope, ...(UUID.test(String(value.dataset_id ?? '')) ? { datasetId: value.dataset_id } : {}), ...(typeof value.dataset_name === 'string' ? { datasetName: text(value.dataset_name, 1000) } : {}) }
      if (own(value, 'search_result')) collect(value.search_result, next, depth + 1)
      else if (own(value, 'results')) collect(value.results, next, depth + 1)
      else collect(value.text ?? value.page_content ?? value.content ?? value.chunk, { ...next, ...(UUID.test(String(value.id ?? '')) ? { id: value.id } : {}), ...(UUID.test(String(value.document_id ?? '')) ? { documentId: value.document_id } : {}) }, depth + 1)
    }
  }
  collect(raw)
  const seen = new Set(), groups = new Map()
  for (const row of rows) {
    const key = row.id ?? row.text
    if (seen.has(key)) continue
    seen.add(key)
    const group = row.datasetId ?? row.datasetName ?? ''
    if (groups.has(group)) groups.get(group).push(row)
    else groups.set(group, [row])
  }
  const queues = [...groups.values()], results = []
  for (let round = 0; results.length < SEARCH_RESULT_LIMIT && queues.some(queue => round < queue.length); round++) {
    for (const queue of queues) if (round < queue.length && results.length < SEARCH_RESULT_LIMIT) results.push(queue[round])
  }
  return results
}

// Без контроля доступа Cognee ищет в общей базе и не называет набор: он определяется по составу наборов.
async function documentDatasets(datasets, state) {
  const owners = new Map()
  const queue = [...datasets]
  const worker = async () => {
    for (let dataset = queue.shift(); dataset; dataset = queue.shift()) {
      const listed = await request(endpoint(state.selected.apiUrl, `/api/v1/datasets/${encodeURIComponent(dataset.id)}/data`), { ...state.io, headers: state.selected.headers, maxBytes: GRAPH_LIMIT_BYTES })
      const rows = Array.isArray(listed.data) ? listed.data : listed.data?.data
      if (listed.ok && Array.isArray(rows)) for (const row of rows) if (typeof row?.id === 'string' && !owners.has(row.id)) owners.set(row.id, dataset)
    }
  }
  await Promise.all(Array.from({ length: Math.min(DOCUMENT_INDEX_CONCURRENCY, queue.length) }, worker))
  return owners
}

function graphSeedGroups(results, datasets, perDataset) {
  const seeded = results.filter(row => row.id)
  if (!seeded.length) return []
  // Общая база: все найденные фрагменты находятся в одном графе, набор нужен только для адреса.
  if (!perDataset) return [{ datasetId: seeded.find(row => row.datasetId)?.datasetId ?? datasets[0].id, seedIds: seeded.slice(0, SUBGRAPH_SEED_LIMIT).map(row => row.id) }]
  const groups = new Map()
  for (const row of seeded) {
    if (groups.has(row.datasetId)) groups.get(row.datasetId).push(row.id)
    else groups.set(row.datasetId, [row.id])
  }
  return [...groups].sort((left, right) => right[1].length - left[1].length).slice(0, SUBGRAPH_GROUP_LIMIT).map(([datasetId, ids]) => ({ datasetId, seedIds: ids.slice(0, SUBGRAPH_SEED_LIMIT) }))
}

async function searchMemory(input, settings, state, options) {
  const query = input.query.trim(), transport = state.result.datasetTransport
  const listed = await datasetCall('datasets', input, settings, state, options)
  if (!listed.ok) return listed
  const datasetCount = listed.datasets.length
  if (!datasetCount) return { ok: true, results: [], scope: 'all', transport, datasetCount, graphSeeds: [] }
  // Только HTTP отдаёт фрагменты с идентификаторами: без них нет набора и графа найденного.
  let http = transport === 'http'
  if (!http && settings.cogneeUrl && state.result.httpConnected && httpDatasetCapabilities(state.api).search) {
    const known = await request(endpoint(state.selected.apiUrl, '/api/v1/datasets'), { ...state.io, headers: state.selected.headers })
    const ids = known.ok ? new Set((normalizeDatasets(known.data) ?? []).map(row => row.id)) : new Set()
    http = listed.datasets.every(row => ids.has(row.id))
  }
  let received
  if (http) {
    const owners = documentDatasets(listed.datasets, state).catch(() => new Map())
    const schema = apiSchema(state.api, state.api?.paths?.['/api/v1/search']?.post?.requestBody?.content?.['application/json']?.schema)
    const body = { query, [schema?.properties?.searchType ? 'searchType' : 'search_type']: 'CHUNKS', [schema?.properties?.topK ? 'topK' : 'top_k']: 8 }
    const response = await request(endpoint(state.selected.apiUrl, '/api/v1/search'), { ...state.io, headers: state.selected.headers, method: 'POST', body })
    if (!response.ok) return memoryReadFailure(response, 'Поиск по памяти')
    const results = searchResults(response.data)
    const perDataset = results.length > 0 && results.every(row => row.datasetId)
    if (!perDataset) {
      const index = await owners
      for (const row of results) {
        const dataset = index.get(row.documentId)
        if (dataset) Object.assign(row, { datasetId: dataset.id, datasetName: dataset.name })
      }
    }
    return { ok: true, results, scope: 'all', transport: 'http', datasetCount, graphSeeds: state.result.capabilities.graph ? graphSeedGroups(results, listed.datasets, perDataset) : [] }
  }
  // Missing `datasets` can select an agent-specific default in Cognee MCP.
  // Name-based MCP filtering cannot represent commas or duplicate names.
  const names = listed.datasets.map(row => row.name)
  if (names.some(name => name.includes(',')) || new Set(names).size !== names.length) return failure('MEMORY_DATASET_AMBIGUOUS', 'MCP не может однозначно выбрать все наборы по именам. Используйте HTTP API Cognee для общего поиска.')
  const response = await cogneeMcp(settings, options, 'search', { query, datasets: names.join(','), search_type: 'CHUNKS', top_k: 8 })
  if (!response.ok) return failure('MEMORY_SEARCH_FAILED', 'Cognee MCP не выполнил поиск. Повторите запрос или проверьте подключение.')
  received = response.payload
  // recall склеивает фрагменты в один текст и не передаёт ни набор, ни идентификатор.
  if (Array.isArray(received) && received.every(item => typeof item === 'string')) received = received.flatMap(item => item.split(/\n{2,}/u)).map(item => item.replace(/^\[[a-z_]+\]\s*/u, '')).filter(item => item.trim() !== 'No relevant results found.')
  return { ok: true, results: searchResults(received), scope: 'all', transport, datasetCount, graphSeeds: [] }
}

// R294: поиск OpenViking по всей доступной памяти; целевой адрес проекта не сужает его.
async function searchVikingMemory(input, state) {
  const received = await request(endpoint(state.selected.apiUrl, '/api/v1/search/find'), { ...state.io, headers: state.selected.headers, method: 'POST', body: { query: input.query.trim(), limit: SEARCH_RESULT_LIMIT } })
  if (!received.ok) return memoryReadFailure(received, 'Поиск по памяти', 'OpenViking')
  const found = received.data?.result
  if (!plain(found)) return failure('MEMORY_RESPONSE_INVALID', 'OpenViking вернул неподдерживаемый результат поиска.')
  const results = [['memories', 'memory'], ['resources', 'resource'], ['skills', 'skill']].flatMap(([key, kind]) => (Array.isArray(found[key]) ? found[key] : []).filter(plain).map(row => ({
    kind, uri: text(row.uri, 1000), text: String(row.abstract ?? row.overview ?? row.content ?? '').replace(/\u0000/gu, '').slice(0, 12000), ...(Number.isFinite(row.score) ? { score: row.score } : {}),
  }))).filter(row => row.uri || row.text.trim()).sort((left, right) => (right.score ?? 0) - (left.score ?? 0)).slice(0, SEARCH_RESULT_LIMIT)
  return { ok: true, results, scope: 'all', transport: 'http' }
}

async function readVikingResource(input, state) {
  if (typeof input.uri !== 'string' || input.uri.length > 1000 || !/^viking:\/\//u.test(input.uri) || /[\r\n\u0000]/u.test(input.uri)) return failure('MEMORY_RESOURCE_INVALID', 'Выберите ресурс из результатов поиска.')
  const received = await request(endpoint(state.selected.apiUrl, `/api/v1/content/read?uri=${encodeURIComponent(input.uri)}&limit=2000`), { ...state.io, headers: state.selected.headers })
  if (!received.ok) return memoryReadFailure(received, 'Ресурс', 'OpenViking')
  const value = received.data?.result
  if (typeof value !== 'string') return failure('MEMORY_RESPONSE_INVALID', 'OpenViking вернул содержимое в неподдерживаемом виде.')
  return { ok: true, content: { uri: input.uri, text: value.replace(/\u0000/gu, '').slice(0, PREVIEW_BYTES), truncated: value.length > PREVIEW_BYTES } }
}

function graphQuery({ datasetId, seedIds = [], nodes = NODE_LIMIT, depth = 1, seeds = 5 }) {
  const query = new URLSearchParams({ dataset_id: datasetId, max_nodes: String(nodes), full: 'false', neighborhood_depth: String(depth), neighborhood_seed_top_k: String(seeds) })
  for (const id of seedIds) query.append('seed_node_ids', id)
  return query.toString()
}

// Граф MCP-набора читается по HTTP, поэтому оба подключения должны подтвердить один и тот же id.
async function graphScopeFailure(datasetId, settings, state, options) {
  if (!settings.cogneeMcp || state.result.datasetTransport !== 'mcp') return null
  const listed = await datasetCall('datasets', {}, settings, state, options)
  if (!listed.ok || !listed.datasets.some(row => row.id === datasetId)) return failure('MEMORY_DATASET_UNAVAILABLE', 'Набор не подтверждён в выбранном Cognee MCP. Обновите список.')
  const apiList = await request(endpoint(state.selected.apiUrl, '/api/v1/datasets'), { ...state.io, headers: state.selected.headers })
  if (!apiList.ok || !normalizeDatasets(apiList.data)?.some(row => row.id === datasetId)) return failure('MEMORY_GRAPH_SCOPE_MISMATCH', 'HTTP API не подтвердил этот набор данных MCP. Укажите адрес того же Cognee или откройте его панель.')
  return null
}

function seedGroups(raw) {
  if (!Array.isArray(raw) || !raw.length || raw.length > SUBGRAPH_GROUP_LIMIT) return null
  const groups = raw.map(group => ({ datasetId: group?.datasetId, seedIds: group?.seedIds }))
  return groups.every(group => UUID.test(String(group.datasetId ?? '')) && Array.isArray(group.seedIds) && group.seedIds.length && group.seedIds.length <= SUBGRAPH_SEED_LIMIT && group.seedIds.every(id => UUID.test(String(id)))) ? groups : null
}

async function seededGraph(input, settings, state, options) {
  const groups = seedGroups(input.seedGroups)
  if (!groups) return failure('MEMORY_GRAPH_SEEDS_INVALID', 'Повторите поиск: список найденных фрагментов устарел.')
  for (const group of groups) {
    const blocked = await graphScopeFailure(group.datasetId, settings, state, options)
    if (blocked) return blocked
  }
  const nodes = new Map(), links = []
  const received = await Promise.all(groups.map(group => request(endpoint(state.selected.apiUrl, `/api/v1/visualize/json?${graphQuery({ ...group, nodes: SUBGRAPH_NODE_LIMIT, seeds: group.seedIds.length })}`), { ...state.io, headers: state.selected.headers, maxBytes: GRAPH_LIMIT_BYTES })))
  const failed = received.find(row => !row.ok)
  if (failed) return memoryReadFailure(failed, 'Граф найденного')
  if (received.some(row => !Array.isArray(row.data?.nodes))) return failure('MEMORY_RESPONSE_INVALID', 'Сервис вернул неподдерживаемый формат графа.')
  for (const { data } of received) {
    for (const node of data.nodes) if (!nodes.has(node.id)) nodes.set(node.id, node)
    links.push(...(Array.isArray(data.links) ? data.links : Array.isArray(data.edges) ? data.edges : []))
  }
  const seedIds = groups.flatMap(group => group.seedIds)
  const seedSet = new Set(seedIds)
  // Найденные фрагменты всегда остаются в подграфе, даже если три набора вместе дают больше узлов.
  const ordered = [...nodes.values()].sort((left, right) => Number(seedSet.has(right.id)) - Number(seedSet.has(left.id)))
  return { ok: true, graph: { ...graphPayload({ nodes: ordered, links }, SUBGRAPH_NODE_LIMIT), seedIds }, ...(state.result.capabilities.graphPage ? { graphUrl: endpoint(state.selected.apiUrl, `/api/v1/visualize?${graphQuery({ ...groups[0], nodes: GRAPH_PAGE_NODE_LIMIT, seeds: groups[0].seedIds.length })}`) } : {}) }
}

const FACT_STATES = { DATASET_PROCESSING_INITIATED: 'queued', DATASET_PROCESSING_STARTED: 'running', DATASET_PROCESSING_COMPLETED: 'completed', DATASET_PROCESSING_ERRORED: 'failed' }

const factName = extension => `fact-${new Date().toISOString().replace(/[-:]/gu, '').replace('T', '-').slice(0, 15)}-${randomBytes(2).toString('hex')}.${extension}`

// R294: факт уходит по тому же пути, что и файл: DSH не вводит вторую запись в память.
async function addFact(input, settings, options) {
  const fact = typeof input.text === 'string' ? input.text.trim() : ''
  if (input.confirm !== true || !fact || fact.length > FACT_MAX_CHARS || fact.includes('\0')) return failure('MEMORY_FACT_INVALID', `Введите текст факта (до ${FACT_MAX_CHARS} символов) и подтвердите запись.`)
  if (looksSecret(fact)) return failure('MEMORY_FACT_SECRET', 'Текст похож на пароль или ключ. Такие данные в память не записываются.')
  if (input.provider === 'cognee') return uploadCogneeFile({ provider: 'cognee', confirm: true, datasetId: input.datasetId, filename: factName('txt') }, Buffer.from(fact, 'utf8'), settings, options)
  if (input.provider !== 'openviking') return failure('MEMORY_PROVIDER_INVALID', 'Выберите сервис памяти.')
  const state = await probeMemoryWorkspaceProvider('openviking', settings, options)
  if (!state.result.connected || !state.result.capabilities.addFact) return failure('MEMORY_CAPABILITY_UNAVAILABLE', 'Подключённая версия OpenViking не предоставляет запись текста через API.')
  const target = text(settings.memoryTargetUri, 1000)
  if (!/^viking:\/\//u.test(target)) return failure('MEMORY_TARGET_INVALID', 'Укажите область памяти проекта в настройках OpenViking.')
  await options.assertCurrent?.()
  const uri = `${target.replace(/\/+$/u, '')}/${factName('md')}`
  const received = await request(endpoint(state.selected.apiUrl, '/api/v1/content/write'), { ...state.io, timeoutMs: 30000, headers: state.selected.headers, method: 'POST', body: { uri, content: fact, mode: 'create', wait: false, processing_mode: normalizeProcessingMode(settings.openvikingProcessingMode) } })
  if (!received.ok) return { ...failure('MEMORY_FACT_UNCONFIRMED', 'OpenViking не подтвердил запись. Проверьте область памяти и версию сервера перед повтором.'), accepted: false, outcomeUnknown: !received.status }
  return { ok: true, accepted: true, indexingState: 'queued', uri, message: 'Факт принят OpenViking. Индексация идёт на сервере.' }
}

function savePayload(input, capabilities) {
  if (input.confirm !== true || !plain(input.settings) || !Object.keys(input.settings).length || Object.keys(input.settings).some(key => !['llm', 'vectorDb'].includes(key))) return null
  const payload = {}
  for (const [kind, values] of Object.entries(input.settings)) {
    const field = kind === 'llm' ? 'model' : 'url'
    const choices = kind === 'llm' ? capabilities.llmProviders : capabilities.vectorDbProviders
    if (!plain(values) || Object.keys(values).some(key => !['provider', field].includes(key)) || !choices.includes(values.provider)) return null
    if (typeof values[field] !== 'string' || !values[field].trim() || values[field].length > 1000 || /[\r\n\u0000]/u.test(values[field])) return null
    if (field === 'url' && safeAddress(values[field]) !== values[field]) return null
    payload[kind] = { provider: values.provider, [field]: values[field].trim(), apiKey: '' }
  }
  return payload
}

// R232: «Проверить обработку» — очередь и последние задачи OpenViking; ни приём файла, ни этот ответ не вызывают модель.
async function openVikingProcessing(selected, io, capabilities) {
  const [queue, tasks] = await Promise.all([
    capabilities.queue ? request(endpoint(selected.apiUrl, '/api/v1/observer/queue?format=json'), { ...io, headers: selected.headers }) : null,
    capabilities.tasks ? request(endpoint(selected.apiUrl, '/api/v1/tasks?limit=50'), { ...io, headers: selected.headers }) : null,
  ])
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null
  const queued = queue?.ok && plain(queue.data?.result) ? queue.data.result : null
  const summary = plain(queued?.status) && plain(queued.status.summary) ? queued.status.summary : {}
  const queueState = queued ? { healthy: queued.is_healthy === true, hasErrors: queued.has_errors === true, pending: count(summary.pending), inProgress: count(summary.in_progress), processed: count(summary.processed), errors: count(summary.errors) } : null
  const rows = !tasks?.ok ? null : Array.isArray(tasks.data?.result) ? tasks.data.result : Array.isArray(tasks.data?.result?.items) ? tasks.data.result.items : null
  const taskState = rows ? rows.reduce((total, row) => {
    const status = ['pending', 'running', 'completed', 'failed', 'cancelled'].includes(row?.status) ? row.status : 'other'
    return { ...total, [status]: (total[status] ?? 0) + 1 }
  }, { total: rows.length }) : null
  if (!queueState && !taskState) return failure(queue?.state === 'auth_required' || tasks?.state === 'auth_required' ? 'MEMORY_AUTH_REQUIRED' : 'MEMORY_REQUEST_FAILED', 'OpenViking не вернул распознаваемый статус обработки. Откройте Task Center в OpenViking Studio.')
  const busy = (queueState?.pending ?? 0) + (queueState?.inProgress ?? 0) + (taskState?.pending ?? 0) + (taskState?.running ?? 0) > 0
  return { ok: true, processing: { queue: queueState, tasks: taskState, busy } }
}

export async function runMemoryWorkspaceAction(input, settings, options = {}) {
  const action = String(input.action ?? 'status')
  if (!['status', 'datasets', 'createDataset', 'datasetData', 'dataContent', 'settings', 'graph', 'graphPage', 'search', 'saveSettings', 'processing', 'addFact', 'datasetStatus', 'resource'].includes(action)) return failure('MEMORY_ACTION_INVALID', 'Неизвестное действие памяти.')
  if (action === 'search' && (typeof input.query !== 'string' || !input.query.trim() || input.query.length > 4000 || input.query.includes('\0'))) return failure('MEMORY_QUERY_INVALID', 'Введите запрос для поиска по всем наборам памяти (до 4000 символов).')
  if (action === 'createDataset' && (input.confirm !== true || typeof input.name !== 'string' || !input.name.trim() || input.name.length > 200 || /[\r\n\u0000/\\]/u.test(input.name))) return failure('MEMORY_DATASET_NAME_INVALID', 'Введите имя набора данных (до 200 символов, без разделителей пути) и подтвердите создание.')
  if (action === 'status' && !input.provider) {
    const entries = await Promise.all(['cognee', 'openviking'].map(async provider => [provider, (await probeMemoryWorkspaceProvider(provider, settings, options)).result]))
    return { ok: true, providers: Object.fromEntries(entries) }
  }
  if (!['cognee', 'openviking'].includes(input.provider)) return failure('MEMORY_PROVIDER_INVALID', 'Выберите сервис памяти.')
  // Действие запрошено явно: занятый сервер не должен выглядеть как версия без этой возможности.
  const actionOptions = { ...options, timeoutMs: options.timeoutMs ?? 8000 }
  if (action === 'addFact') return addFact(input, settings, actionOptions)
  const state = await probeMemoryWorkspaceProvider(input.provider, settings, action === 'status' ? options : actionOptions)
  const { result, selected, io } = state
  // Probes stay short; graph/files can take longer on an initialized service.
  io.timeoutMs = options.actionTimeoutMs ?? options.timeoutMs ?? (action === 'graph' ? 90000 : action === 'search' ? 60000 : 15000)
  if (action === 'status') return { ok: true, providers: { [input.provider]: result } }
  if (!result.connected) return failure(result.state === 'auth_required' ? 'MEMORY_AUTH_REQUIRED' : 'MEMORY_UNAVAILABLE', result.state === 'auth_required' ? 'API сервиса требует авторизацию. Настройте доступ на сервере или откройте его веб-панель.' : 'Подключение к сервису памяти не подтверждено. Повторите проверку.')
  if (action === 'processing') {
    return input.provider === 'openviking' && (result.capabilities.tasks || result.capabilities.queue)
      ? openVikingProcessing(selected, io, result.capabilities)
      : failure('MEMORY_CAPABILITY_UNAVAILABLE', 'Эта версия сервиса не предоставляет статус обработки через API. Откройте Task Center в OpenViking Studio.')
  }
  if (input.provider === 'openviking' && result.capabilities[action]) {
    if (action === 'search') return searchVikingMemory(input, state)
    if (action === 'resource') return readVikingResource(input, state)
  }
  if (input.provider === 'cognee' && !result.capabilities[action] && result.capabilitiesState) return failure('MEMORY_CAPABILITIES_UNCONFIRMED', 'Cognee отвечает, но не вернул описание API. Повторите действие.')
  if (input.provider !== 'cognee' || !result.capabilities[action]) return failure('MEMORY_CAPABILITY_UNAVAILABLE', 'Подключённая версия сервиса не предоставляет эту возможность через API.')
  if (action === 'search') return searchMemory(input, settings, state, options)
  if (action === 'graph' && Object.hasOwn(input, 'seedGroups')) return seededGraph(input, settings, state, options)
  if (action === 'graphPage' || action === 'datasetStatus') {
    if (typeof input.datasetId !== 'string' || !UUID.test(input.datasetId)) return failure('MEMORY_DATASET_INVALID', 'Выберите набор данных Cognee.')
    const blocked = await graphScopeFailure(input.datasetId, settings, state, options)
    if (blocked) return blocked
    if (action === 'graphPage') return { ok: true, url: endpoint(selected.apiUrl, `/api/v1/visualize?${graphQuery({ datasetId: input.datasetId, nodes: GRAPH_PAGE_NODE_LIMIT, depth: 2, seeds: 10 })}`) }
    const received = await request(endpoint(selected.apiUrl, `/api/v1/datasets/status?dataset=${encodeURIComponent(input.datasetId)}`), { ...io, headers: selected.headers })
    if (!received.ok) return memoryReadFailure(received, 'Статус обработки')
    return { ok: true, status: FACT_STATES[received.data?.[input.datasetId]] ?? 'unknown' }
  }
  if (action === 'datasets' || action === 'createDataset') return datasetCall(action, { ...input, ...(action === 'createDataset' ? { name: input.name.trim() } : {}) }, settings, state, options)
  if (action === 'datasetData' || action === 'dataContent') {
    if (typeof input.datasetId !== 'string' || !UUID.test(input.datasetId)) return failure('MEMORY_DATASET_INVALID', 'Выберите набор данных Cognee.')
    const listed = await datasetCall('datasets', input, settings, state, options)
    if (!listed.ok) return listed
    const dataset = listed.datasets.find(row => row.id === input.datasetId)
    if (!dataset) return failure('MEMORY_DATASET_UNAVAILABLE', 'Выбранный набор больше не доступен в этом подключении. Обновите список.')
    if (action === 'dataContent') return dataContent(input, settings, state, options, dataset)
    return { ...await datasetCall(action, input, settings, state, options), dataset }
  }
  let path, body
  if (action === 'settings' || action === 'saveSettings') path = '/api/v1/settings'
  else {
    if (typeof input.datasetId !== 'string' || !UUID.test(input.datasetId)) return failure('MEMORY_DATASET_INVALID', 'Выберите набор данных Cognee.')
    const blocked = await graphScopeFailure(input.datasetId, settings, state, options)
    if (blocked) return blocked
    path = `/api/v1/visualize/json?${graphQuery({ datasetId: input.datasetId })}`
  }
  if (action === 'saveSettings') {
    body = savePayload(input, result.capabilities)
    if (!body) return failure('MEMORY_SETTINGS_INVALID', 'Проверьте выбранные провайдеры, модель и адрес БД и подтвердите применение. Ключи через эту форму не меняются.')
    await options.assertCurrent?.()
  }
  const received = await request(endpoint(selected.apiUrl, path), { ...io, headers: selected.headers, ...(action === 'graph' ? { maxBytes: GRAPH_LIMIT_BYTES } : {}), ...(body ? { method: 'POST', body, discard: true } : {}) })
  if (!received.ok) return action === 'saveSettings' && received.state !== 'auth_required' ? failure('MEMORY_REQUEST_FAILED', 'Cognee не подтвердил сохранение. Настройте модель или хранилище на сервере; существующие ключи DSH не извлекает. Часть параметров могла примениться — перечитайте настройки.') : memoryReadFailure(received, action === 'graph' ? 'Граф знаний' : 'Настройки')
  if (action === 'saveSettings') {
    const verified = await request(endpoint(selected.apiUrl, '/api/v1/settings'), { ...io, headers: selected.headers })
    const actual = verified.ok ? sanitizeSettings(verified.data) : null
    const matches = actual && Object.entries(body).every(([kind, values]) => Object.entries(values).every(([key, value]) => key === 'apiKey' || actual[kind]?.[key] === value))
    if (!matches) return failure('MEMORY_SETTINGS_UNCONFIRMED', 'Cognee принял запрос, но текущие параметры не подтвердились. Перечитайте настройки на сервере: часть изменений могла примениться.')
    return { ok: true, settings: actual, transient: true, message: 'Настройки применены к процессу Cognee и проверены. Сохранность после перезапуска не подтверждена; постоянные настройки задаются на сервере.' }
  }
  if (action === 'settings') return { ok: true, settings: sanitizeSettings(received.data), capabilities: result.capabilities }
  const graph = received.data
  if (!Array.isArray(graph?.nodes)) return failure('MEMORY_RESPONSE_INVALID', 'Сервис вернул неподдерживаемый формат графа.')
  return { ok: true, graph: graphPayload(graph), ...(result.capabilities.graphPage ? { graphUrl: endpoint(selected.apiUrl, `/api/v1/visualize?${graphQuery({ datasetId: input.datasetId })}`) } : {}) }
}

export async function uploadCogneeFile(input, bytes, settings, options = {}) {
  if (input.provider !== 'cognee' || input.confirm !== true || !UUID.test(String(input.datasetId ?? ''))) return failure('MEMORY_UPLOAD_INVALID', 'Выберите набор данных Cognee и подтвердите загрузку и обработку.')
  if (typeof input.filename !== 'string' || !input.filename.trim() || input.filename.length > 240 || /[\u0000-\u001f/\\]/u.test(input.filename) || ['.', '..'].includes(input.filename)) return failure('MEMORY_FILENAME_INVALID', 'Передайте имя файла без пути.')
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > COGNEE_UPLOAD_MAX_BYTES) return failure('MEMORY_UPLOAD_TOO_LARGE', 'Выберите непустой файл размером до 8 МиБ.')
  const state = await probeMemoryWorkspaceProvider('cognee', settings, options)
  if (!state.result.connected || !state.result.capabilities.uploadFile) return failure('MEMORY_CAPABILITY_UNAVAILABLE', 'Это подключение Cognee не предоставляет подтверждённую загрузку файла в выбранный набор.')
  const listed = await datasetCall('datasets', input, settings, state, options)
  if (!listed.ok) return listed
  const dataset = listed.datasets.find(row => row.id === input.datasetId)
  if (!dataset) return failure('MEMORY_DATASET_UNAVAILABLE', 'Выбранный набор больше не доступен в этом подключении. Обновите список.')
  const transport = state.result.datasetTransport
  const base = { dataset, filename: input.filename, transport }
  await options.assertCurrent?.()
  if (transport === 'mcp') {
    if (listed.datasets.filter(row => row.name === dataset.name).length !== 1) return failure('MEMORY_DATASET_AMBIGUOUS', 'Этот MCP загружает по имени, а имя набора неоднозначно. Используйте панель Cognee или HTTP API с UUID набора.')
    const received = await cogneeMcp(settings, options, 'uploadFile', { filename: input.filename, content_base64: bytes.toString('base64'), dataset_name: dataset.name })
    if (!received.ok) return { ...failure('MEMORY_UPLOAD_UNCONFIRMED', 'Cognee MCP не подтвердил приём файла. Результат может быть частичным; проверьте состав набора перед повтором.'), ...base, accepted: false, indexingState: 'unknown', outcomeUnknown: received.attempted === true }
    return { ok: true, ...base, accepted: true, indexingState: 'queued', message: 'Файл принят Cognee MCP; обработка графа запущена в фоне. Её завершение ещё не подтверждено.' }
  }
  const form = new FormData()
  form.append('data', new Blob([bytes], { type: 'application/octet-stream' }), input.filename)
  form.append('datasetId', dataset.id)
  form.append('run_in_background', 'false')
  const io = { ...state.io, timeoutMs: 120000, headers: state.selected.headers }
  const added = await request(endpoint(state.selected.apiUrl, '/api/v1/add'), { ...io, method: 'POST', form })
  if (!added.ok || added.data?.error || added.data?.status === 'DATASET_PROCESSING_ERRORED') return { ...failure('MEMORY_UPLOAD_UNCONFIRMED', 'Cognee не подтвердил приём файла. Проверьте состав набора перед повтором.'), ...base, accepted: false, indexingState: 'not_started', outcomeUnknown: !added.status }
  try { await options.assertCurrent?.() } catch {
    return { ...failure('REVISION_CONFLICT', 'Файл принят, но настройки изменились. Обработка не запущена; проверьте набор в Cognee.'), ...base, accepted: true, indexingState: 'not_started', outcomeUnknown: false }
  }
  const indexed = await request(endpoint(state.selected.apiUrl, '/api/v1/cognify'), { ...io, method: 'POST', body: { datasetIds: [dataset.id], runInBackground: true } })
  if (!indexed.ok || indexed.data?.error) return { ...failure('MEMORY_INDEXING_UNCONFIRMED', 'Файл принят. Запуск обработки графа не подтверждён; не загружайте файл повторно, проверьте состояние в Cognee.'), ...base, accepted: true, indexingState: 'unknown', outcomeUnknown: true }
  return { ok: true, ...base, accepted: true, indexingState: 'queued', message: 'Файл принят, обработка графа запущена в фоне. Её завершение ещё не подтверждено.' }
}

export function registerMemoryWorkspaceRoute(webCtx, deps) {
  const scope = async (input, mutation = false) => {
    const scoped = own(input, 'sessionId')
    const root = scoped ? await deps.selectedRoot(input.sessionId) : deps.projectRoot()
    if (!scoped && deps.projectRootIsBundle()) throw new Error('PROJECT_NOT_SELECTED')
    const settings = deps.settings(root, input.sessionId)
    const connectionSnapshot = JSON.stringify(settings)
    const connectionRevision = createHmac('sha256', CONNECTION_REVISION_KEY).update(root).update('\0').update(connectionSnapshot).digest('hex')
    if (mutation && input.connectionRevision !== connectionRevision) throw new Error('MEMORY_CONNECTION_CHANGED')
    const assertCurrent = async () => {
      const current = scoped ? await deps.selectedRoot(input.sessionId) : deps.projectRoot()
      if (typeof input.projectDir !== 'string' || !deps.sameRoot(root, current) || !deps.sameRoot(input.projectDir, current)) throw new Error('PROJECT_SCOPE_MISMATCH')
      if (!input.revision || input.revision !== deps.revision(root)) throw new Error('REVISION_CONFLICT')
      if (!deps.features(root, input.sessionId).memory) throw new Error('MEMORY_FEATURE_UNAVAILABLE')
      if (JSON.stringify(deps.settings(root, input.sessionId)) !== connectionSnapshot) throw new Error('MEMORY_CONNECTION_CHANGED')
    }
    await assertCurrent()
    return { root, assertCurrent, settings, connectionRevision }
  }
  const sendError = (response, error) => {
    const messages = {
      PROJECT_NOT_SELECTED: 'Выберите проект перед работой с памятью.',
      PROJECT_SCOPE_MISMATCH: 'Рабочая область изменилась. Обновите форму.',
      REVISION_CONFLICT: 'Настройки изменились. Обновите форму и сохраните подключение.',
      MEMORY_FEATURE_UNAVAILABLE: 'Расширенная память отключена пресетом этого чата.',
      MEMORY_CONNECTION_CHANGED: 'Подключение памяти изменилось. Обновите форму перед повтором.',
      MEMORY_UPLOAD_TOO_LARGE: 'Выберите непустой файл размером до 8 МиБ.',
      MEMORY_UPLOAD_CONTENT_TYPE: 'Передайте файл как application/octet-stream.',
    }
    const code = own(messages, error?.message) ? error.message : 'MEMORY_REQUEST_FAILED'
    deps.sendJson(response, ['PROJECT_SCOPE_MISMATCH', 'REVISION_CONFLICT', 'MEMORY_CONNECTION_CHANGED'].includes(code) ? 409 : code === 'MEMORY_UPLOAD_TOO_LARGE' ? 413 : 400, failure(code, messages[code] ?? 'Не удалось выполнить запрос памяти. Проверьте сохранённое подключение.'))
  }
  webCtx.effect(() => webCtx.webServer.register({ kind: 'exact', path: '/devdsh/memory-workspace', handler: async (request, response) => {
    if (!deps.guard(request, response)) return
    if (request.method !== 'POST') { response.setHeader('allow', 'POST'); deps.sendJson(response, 405, failure('METHOD_NOT_ALLOWED', 'Используйте POST.')); return }
    try {
      const input = await deps.readJsonBody(request)
      const { root, assertCurrent, settings, connectionRevision } = await scope(input, ['createDataset', 'addFact'].includes(input.action))
      const result = await runMemoryWorkspaceAction(input, settings, { ...deps.options, assertCurrent })
      if (!['createDataset', 'saveSettings', 'addFact'].includes(input.action)) await assertCurrent()
      deps.sendJson(response, result.ok ? 200 : 400, { ...result, projectDir: root, revision: input.revision, connectionRevision })
    } catch (error) { sendError(response, error) }
  } }), 'devdsh-memory-workspace: HTTP route')
  webCtx.effect(() => webCtx.webServer.register({ kind: 'exact', path: '/devdsh/memory-workspace/upload', handler: async (request, response) => {
    if (!deps.guard(request, response)) return
    if (request.method !== 'POST') { response.setHeader('allow', 'POST'); deps.sendJson(response, 405, failure('METHOD_NOT_ALLOWED', 'Используйте POST.')); return }
    const controller = new AbortController()
    const abort = () => controller.abort()
    const closed = () => { if (!response.writableEnded) abort() }
    request.on?.('aborted', abort); response.on?.('close', closed)
    try {
      const input = Object.fromEntries(new URL(request.url, 'http://localhost').searchParams)
      input.confirm = input.confirm === 'true'
      const { root, assertCurrent, settings, connectionRevision } = await scope(input, true)
      if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/octet-stream') throw new Error('MEMORY_UPLOAD_CONTENT_TYPE')
      if (Number(request.headers['content-length']) > COGNEE_UPLOAD_MAX_BYTES) throw new Error('MEMORY_UPLOAD_TOO_LARGE')
      const chunks = []; let size = 0
      for await (const part of request) {
        const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part)
        size += chunk.length
        if (size > COGNEE_UPLOAD_MAX_BYTES) throw new Error('MEMORY_UPLOAD_TOO_LARGE')
        chunks.push(chunk)
      }
      await assertCurrent()
      const result = await uploadCogneeFile(input, Buffer.concat(chunks), settings, { ...deps.options, assertCurrent, signal: controller.signal })
      if (!response.destroyed) deps.sendJson(response, result.ok ? 200 : result.error === 'REVISION_CONFLICT' ? 409 : 400, { ...result, projectDir: root, revision: input.revision, connectionRevision })
    } catch (error) { if (!response.destroyed) sendError(response, error) }
    finally { request.off?.('aborted', abort); response.off?.('close', closed) }
  } }), 'devdsh-memory-workspace-upload: HTTP route')
}
