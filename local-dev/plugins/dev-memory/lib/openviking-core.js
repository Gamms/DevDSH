import { randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'

/**
 * OpenViking HTTP client. Stdlib fetch only. Does not start a server.
 */
export const DEFAULT_OPENVIKING_URL = 'http://127.0.0.1:1933'

/**
 * Значение секретного поля в теле запроса: имя поля и сразу за ним значение.
 * Само слово «token» или «пароль» в тексте запроса или в пути секретом не является,
 * иначе поиск по документации и ingest каталога `tokens` отклонялись бы зря.
 */
const SECRET_RE = /\b(?:password|passwd|pwd|secret|token|api[_-]?key)\b\s*[:=]\s*\S/iu
const IGNORE_DIRS = 'node_modules,.git,dist,.pi,.dsh,.devdsh,.freehand'
// R232: служебные каталоги и файлы с секретами. Host их не принимает; обход папки и «Загрузить папку…» пропускают их со счётчиком.
const SERVICE_DIR_RE = /^(?:\.git|\.svn|\.hg|\.pi|\.dsh(?:-.*)?|\.devdsh|\.freehand|node_modules|\.venv|__pycache__)$/iu
const PROTECTED_FILE_RE = /^(?:\.dev\.env|\.env(?:\..*)?|id_rsa|id_ed25519)$/iu
const GITIGNORE_MAX_BYTES = 256 * 1024
// Пофайловая передача большой выгрузки — тысячи ресурсов и задач обработки; больше — по подкаталогам или через Studio.
export const OPENVIKING_INGEST_MAX_FILES = 20000

/**
 * R232 (уточнение 01.11.2026): режим обработки загрузок. vectors_only — только векторы, без AI-сводок (по умолчанию);
 * semantic_and_vectors — ещё и сводки каталогов моделью сервера. Поле processing_mode есть в OpenViking с 0.4.12.
 */
export function normalizeProcessingMode(value) {
  return value === 'semantic_and_vectors' ? 'semantic_and_vectors' : 'vectors_only'
}

/** R232: правила для подключённого OpenViking MCP; секция промпта появляется только при настроенном OpenViking. */
export function openVikingMcpRules(processingMode) {
  const privacy = 'Не вызывай `privacy_tree`, `privacy_resolve`, `privacy_upsert`: они выдают и меняют сохранённые секреты; DSH их блокирует.'
  if (normalizeProcessingMode(processingMode) === 'semantic_and_vectors') return [
    'OpenViking MCP (если подключён): по большим деревьям сначала `tree` с `include_abstract=true`, `glob` по известному имени и `grep` по точному тексту; сводки каталогов (L0 `.abstract.md`, L1 `.overview.md`) читай раньше файлов целиком.',
    '`find`/`search` — для смысловых запросов, всегда с `target_uri`: область памяти проекта или `viking://resources/` для загруженных папок и документов.',
    privacy,
  ].join('\n')
  return [
    'OpenViking MCP (если подключён): загрузки проекта индексируются только векторами, сводки каталогов (`.abstract.md`, `.overview.md`) для них не создаются — не ищи их.',
    'Смысловой поиск — `find`/`search`, всегда с `target_uri`: область памяти проекта или `viking://resources/` для загруженных папок и документов; по известному имени — `glob`, по точному тексту — `grep`, структура — `tree`/`list`; найденные файлы читай `read` (большие — частями через `offset`/`limit`).',
    privacy,
  ].join('\n')
}

export const OPENVIKING_PRIVACY_DENIED = 'Инструменты privacy_* OpenViking выдают и меняют сохранённые секреты, поэтому в DSH они недоступны модели. Секреты настраивайте в OpenViking Studio или конфигурации сервера.'

/** privacy_tree/resolve/upsert любого MCP-сервера и любые privacy_* сервера OpenViking, в том числе через mcp_call. */
export function openVikingPrivacyTool(exec) {
  const name = String((exec?.name === 'mcp_call' ? exec?.arguments?.method : exec?.name) ?? '')
  return /^mcp__.+__privacy_(?:tree|resolve|upsert)$/iu.test(name) || /^mcp__.*openviking.*__privacy_/iu.test(name)
}

/** Адрес, который сервер OpenViking загружает сам (HTTP API не принимает пути host). */
export function isRemoteOpenVikingSource(value) {
  return /^(?:https?:\/\/|git:\/\/|ssh:\/\/|git@[^\s:]+:)/iu.test(String(value ?? '').trim())
}

export function resolveOpenVikingUrl(env = process.env) {
  const raw = String(env?.OPENVIKING_URL ?? '').trim().replace(/\/+$/u, '')
  return raw || DEFAULT_OPENVIKING_URL
}

export function openVikingHeaders(apiKey) {
  const headers = { 'content-type': 'application/json' }
  const key = String(apiKey ?? '').trim()
  if (key) headers['X-API-Key'] = key
  return headers
}

export function looksSecret(value) {
  return SECRET_RE.test(String(value ?? ''))
}

function baseUrl(url) {
  return String(url ?? '').trim().replace(/\/+$/u, '') || DEFAULT_OPENVIKING_URL
}

const VIKING_KINDS = [['memories', 'память'], ['resources', 'ресурс'], ['skills', 'навык']]

// R232: ответ find/search OpenViking {status, result: {memories, resources, skills}} — строки «[вид] URI — abstract (score)».
function vikingHits(result) {
  if (!result || typeof result !== 'object' || !VIKING_KINDS.some(([kind]) => Array.isArray(result[kind]))) return null
  return VIKING_KINDS.flatMap(([kind, label]) => (Array.isArray(result[kind]) ? result[kind] : []).map((row) => {
    const uri = typeof row?.uri === 'string' ? row.uri : ''
    const abstract = String(row?.abstract ?? row?.overview ?? row?.content ?? '').replace(/\s+/gu, ' ').trim().slice(0, 600)
    const score = typeof row?.score === 'number' && Number.isFinite(row.score) ? ` (${row.score.toFixed(2)})` : ''
    return uri || abstract ? `[${label}] ${[uri, abstract].filter(Boolean).join(' — ')}${score}` : ''
  })).filter(Boolean).join('\n')
}

function searchText(payload) {
  if (payload == null) return ''
  if (typeof payload === 'string') return payload
  if (typeof payload.result === 'string') return payload.result
  const hits = vikingHits(payload.result ?? payload)
  if (hits !== null) return hits
  if (typeof payload.text === 'string') return payload.text
  const rows = payload.results ?? payload.hits ?? payload.data ?? payload.documents
  if (Array.isArray(rows)) {
    return rows.map((row) => {
      if (typeof row === 'string') return row
      return row?.text ?? row?.content ?? row?.snippet ?? row?.context ?? ''
    }).filter(Boolean).join('\n')
  }
  try {
    return JSON.stringify(payload)
  } catch {
    return ''
  }
}

async function readJson(response) {
  if (typeof response?.json !== 'function') return null
  try {
    return await response.json()
  } catch {
    return null
  }
}

export async function probeOpenViking({ url, fetchImpl, timeoutMs = 1500 } = {}) {
  const base = baseUrl(url)
  try {
    const response = await (fetchImpl ?? globalThis.fetch)(`${base}/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    })
    return { ok: response?.ok === true, url: base }
  } catch {
    return { ok: false, url: base }
  }
}

export async function searchOpenViking({
  url,
  query,
  apiKey,
  fetchImpl,
  topK = 8,
  targetUri,
  timeoutMs = 15000,
} = {}) {
  if (looksSecret(query)) return { ok: false, backend: 'openviking', text: '' }
  const base = baseUrl(url)
  const impl = fetchImpl ?? globalThis.fetch
  const headers = openVikingHeaders(apiKey)
  // R232: семантический find бывает дольше 4 с; один срок на find и запасной search, без удвоения ожидания.
  const deadline = AbortSignal.timeout(timeoutMs)
  const post = async (path, body) => {
    const response = await impl(`${base}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: deadline,
    })
    if (!response?.ok) return null
    const payload = await readJson(response)
    if (payload == null || payload?.ok === false || ['error', 'failed'].includes(payload?.status)) return null
    return { ok: true, backend: 'openviking', text: searchText(payload) }
  }
  try {
    const found = await post('/api/v1/search/find', { query, limit: topK, ...(targetUri ? { target_uri: targetUri } : {}) })
    if (found) return found
  } catch { /* fallback */ }
  try {
    const found = await post('/api/v1/search/search', { query, mode: 'context', limit: topK, ...(targetUri ? { target_uri: targetUri } : {}) })
    if (found) return found
  } catch { /* fail-closed */ }
  return { ok: false, backend: 'openviking', text: '' }
}

export async function ingestOpenVikingPath({
  url,
  path,
  apiKey,
  fetchImpl,
  parent = 'viking://resources/',
  reason = '',
  processingMode = '',
  timeoutMs = 30000,
} = {}) {
  const target = String(path ?? '').trim()
  if (!target) return { ok: false, path: target, error: 'empty path' }
  if (looksSecret(target)) return { ok: false, path: target, error: 'SECRET_REJECTED' }
  const base = baseUrl(url)
  try {
    const post = extra => (fetchImpl ?? globalThis.fetch)(`${base}/api/v1/resources`, {
      method: 'POST',
      headers: openVikingHeaders(apiKey),
      body: JSON.stringify({
        path: target,
        parent,
        // R232: непустой reason запускает на сервере извлечение памяти моделью; по умолчанию не передаётся.
        ...(reason ? { reason } : {}),
        ignore_dirs: IGNORE_DIRS,
        ...extra,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const mode = processingMode ? normalizeProcessingMode(processingMode) : ''
    let response = await post(mode ? { processing_mode: mode } : {})
    const ignored = Boolean(mode) && await rejectsProcessingMode(response)
    if (ignored) response = await post({})
    if (!response?.ok) {
      return { ok: false, path: target, error: `HTTP ${response?.status ?? 'error'}` }
    }
    const payload = await readJson(response) ?? {}
    if (payload.ok === false || ['error', 'failed'].includes(payload.status)) return { ok: false, path: target, error: 'OpenViking не принял адрес' }
    // Ответ сервера: {status, result: {root_uri, task_id}}; плоский вид оставлен для совместимости.
    const result = payload.result && typeof payload.result === 'object' ? payload.result : payload
    return {
      ok: true,
      path: target,
      rootUri: result.rootUri ?? result.root_uri ?? result.uri ?? '',
      taskId: result.taskId ?? result.task_id ?? result.id ?? '',
      processingMode: ignored || !mode ? 'server-default' : mode,
      ...(ignored ? { processingModeIgnored: true } : {}),
    }
  } catch (error) {
    return { ok: false, path: target, error: error instanceof Error ? error.message : String(error) }
  }
}

// A browser-selected file is streamed through DSH; no host path is opened here.
export const OPENVIKING_UPLOAD_MAX_BYTES = 256 * 1024 * 1024
const UPLOAD_MESSAGES = {
  UPLOAD_PATH_INVALID: 'Не удалось определить относительный путь выбранного файла.',
  UPLOAD_FILE_PROTECTED: 'Файлы настроек с секретами и служебные каталоги не загружаются. Выберите папку с документацией.',
  UPLOAD_TOO_LARGE: 'Один файл не должен превышать 256 МиБ.',
  UPLOAD_SIZE_MISMATCH: 'Передача файла завершилась не полностью.',
  OPENVIKING_URL_INVALID: 'Сохраните корректный HTTP(S) URL OpenViking без логина, пароля и параметров запроса.',
  REVISION_CONFLICT: 'Настройки изменились. Обновите форму и сохраните подключение перед новой загрузкой.',
  PROJECT_SCOPE_MISMATCH: 'Рабочая область изменилась. Выберите нужный проект перед новой загрузкой.',
  OPENVIKING_UPLOAD_CANCELLED: 'Загрузка остановлена. Уже принятые файлы остаются на сервере.',
  OPENVIKING_UPLOAD_TIMEOUT: 'Сервер не завершил запрос за 5 минут. Автоматического повтора не будет.',
  OPENVIKING_UPLOAD_FAILED: 'Не удалось передать файл в OpenViking. Проверьте подключение; автоматического повтора не будет.',
  OPENVIKING_RESPONSE_INVALID: 'OpenViking вернул неподдерживаемый ответ. Приём файла не подтверждён.',
  INGEST_PATH_NOT_FOUND: 'Локальный путь не найден. Укажите существующую папку или файл либо адрес https/git.',
  INGEST_PATH_UNSUPPORTED: 'Укажите обычную папку или файл; ссылки и устройства не передаются.',
  INGEST_PATH_OUTSIDE_PROJECT: 'Этот маршрут передаёт только папки внутри проекта. Другие папки загрузите командой /openviking-ingest или кнопкой «Загрузить папку…».',
  INGEST_READ_FAILED: 'Не удалось прочитать папку на этом компьютере. Проверьте права доступа.',
  INGEST_TOO_MANY_FILES: `В папке больше ${OPENVIKING_INGEST_MAX_FILES} файлов для передачи. Укажите подкаталог (например, часть выгрузки) или загрузите репозиторий через OpenViking Studio.`,
}

function uploadFailure(code) {
  return Object.assign(new Error(code), { code })
}

// R232: OpenViking до 0.4.12 не знает processing_mode и отклоняет запрос проверкой полей (extra=forbid, HTTP 400/422)
// ещё до приёма ресурса. Тогда безопасен один повтор без поля: файл обрабатывается по умолчанию сервера, это видно в итоге.
async function rejectsProcessingMode(response) {
  if (![400, 422].includes(response?.status)) return false
  const text = await response.clone().text().catch(() => '')
  if (!/processing_mode/u.test(text)) return false
  await response.body?.cancel().catch(() => {})
  return true
}

export function validateOpenVikingUploadPath(value) {
  const path = String(value ?? '')
  const parts = path.split('/')
  if (!path || path.length > 4096 || /[\\\u0000-\u001f\u007f]/u.test(path)
    || parts.some(part => !part || part === '.' || part === '..' || /^[A-Za-z]:/u.test(part))) {
    throw uploadFailure('UPLOAD_PATH_INVALID')
  }
  if (parts.some(part => SERVICE_DIR_RE.test(part)) || PROTECTED_FILE_RE.test(parts.at(-1))) {
    throw uploadFailure('UPLOAD_FILE_PROTECTED')
  }
  return { relativePath: path, filename: parts.at(-1), parent: 'viking://resources/' + parts.slice(0, -1).join('/') }
}

/** Official API: multipart file -> result.temp_file_id -> resources; never retries. */
export async function uploadOpenVikingFile({ url, apiKey, body, relativePath, size, signal, assertCurrent = () => {}, fetchImpl = globalThis.fetch, timeoutMs = 300000, processingMode = '' } = {}) {
  let stage = 'validation'
  let ingestSent = false
  const timeout = AbortSignal.timeout(timeoutMs)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  try {
    const target = validateOpenVikingUploadPath(relativePath)
    let base
    try { base = new URL(baseUrl(url)) } catch { throw uploadFailure('OPENVIKING_URL_INVALID') }
    if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) throw uploadFailure('OPENVIKING_URL_INVALID')
    if (size !== undefined && (!Number.isSafeInteger(size) || size < 0 || size > OPENVIKING_UPLOAD_MAX_BYTES)) throw uploadFailure('UPLOAD_TOO_LARGE')
    const headers = openVikingHeaders(apiKey)
    const boundary = `dsh-openviking-${randomBytes(18).toString('hex')}`
    const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${target.filename.replaceAll('"', '%22')}"\r\nContent-Type: application/octet-stream\r\n\r\n`, 'utf8')
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8')
    let streamed = 0
    let nextCheck = 0
    const chunks = async function* () {
      yield head
      for await (const chunk of body) {
        combined.throwIfAborted()
        if (Date.now() >= nextCheck) { await assertCurrent(); nextCheck = Date.now() + 250 }
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        streamed += bytes.length
        if (streamed > OPENVIKING_UPLOAD_MAX_BYTES) throw uploadFailure('UPLOAD_TOO_LARGE')
        if (size !== undefined && streamed > size) throw uploadFailure('UPLOAD_SIZE_MISMATCH')
        yield bytes
      }
      if (size !== undefined && streamed !== size) throw uploadFailure('UPLOAD_SIZE_MISMATCH')
      await assertCurrent()
      combined.throwIfAborted()
      yield tail
    }
    const resultOf = async response => {
      if (!response.ok) {
        await response.body?.cancel().catch(() => {})
        throw Object.assign(uploadFailure('OPENVIKING_HTTP_ERROR'), { httpStatus: response.status })
      }
      const payload = await readJson(response)
      if (payload?.status !== 'ok' || !payload.result || typeof payload.result !== 'object' || ['error', 'failed'].includes(payload.result.status)) throw uploadFailure('OPENVIKING_RESPONSE_INVALID')
      return payload.result
    }
    await assertCurrent()
    combined.throwIfAborted()
    stage = 'upload'
    const uploaded = await resultOf(await fetchImpl(`${base.href.replace(/\/$/u, '')}/api/v1/resources/temp_upload`, {
      method: 'POST', redirect: 'error', signal: combined, duplex: 'half', body: chunks(),
      headers: { ...headers, 'content-type': `multipart/form-data; boundary=${boundary}`, ...(size === undefined ? {} : { 'content-length': String(head.length + size + tail.length) }) },
    }))
    if (typeof uploaded.temp_file_id !== 'string' || !uploaded.temp_file_id || uploaded.temp_file_id.length > 4096) throw uploadFailure('OPENVIKING_RESPONSE_INVALID')
    await assertCurrent()
    combined.throwIfAborted()
    stage = 'ingest'
    ingestSent = true
    const resource = { temp_file_id: uploaded.temp_file_id, parent: target.parent, create_parent: true, source_name: target.filename, wait: false }
    const post = extra => fetchImpl(`${base.href.replace(/\/$/u, '')}/api/v1/resources`, {
      method: 'POST', redirect: 'error', headers, signal: combined,
      body: JSON.stringify({ ...resource, ...extra }),
    })
    const mode = processingMode ? normalizeProcessingMode(processingMode) : ''
    let response = await post(mode ? { processing_mode: mode } : {})
    const ignored = Boolean(mode) && await rejectsProcessingMode(response)
    if (ignored) response = await post({})
    const accepted = await resultOf(response)
    if (!['success', 'accepted'].includes(accepted.status) && !accepted.root_uri && !accepted.task_id) throw uploadFailure('OPENVIKING_RESPONSE_INVALID')
    return { ok: true, accepted: true, relativePath: target.relativePath, rootUri: String(accepted.root_uri ?? ''), taskId: String(accepted.task_id ?? ''), indexingComplete: false, processingMode: ignored || !mode ? 'server-default' : mode, ...(ignored ? { processingModeIgnored: true } : {}) }
  } catch (error) {
    const cause = error?.cause?.code && UPLOAD_MESSAGES[error.cause.code] ? error.cause : error
    const code = UPLOAD_MESSAGES[cause?.code] || cause?.code === 'OPENVIKING_HTTP_ERROR' ? cause.code
      : signal?.aborted ? 'OPENVIKING_UPLOAD_CANCELLED' : timeout.aborted ? 'OPENVIKING_UPLOAD_TIMEOUT' : 'OPENVIKING_UPLOAD_FAILED'
    const httpStatus = code === 'OPENVIKING_HTTP_ERROR' ? cause.httpStatus : undefined
    return { ok: false, accepted: false, error: code, message: UPLOAD_MESSAGES[code] ?? `OpenViking отклонил запрос: HTTP ${httpStatus}. Проверьте адрес, ключ и доступность сервера.`, stage, outcomeUnknown: ingestSent, ...(httpStatus ? { upstreamStatus: httpStatus } : {}) }
  }
}

/**
 * R232: простой .gitignore без зависимостей — «#», «/» в начале (от каталога файла), «/» в конце (только каталоги), *, ?, **.
 * Строки-исключения «!» не поддерживаются и пропускаются: повторно включённые ими файлы тоже не передаются.
 */
export function gitignoreMatcher(text) {
  const rules = String(text ?? '').split(/\r?\n/u).map(line => line.replace(/\s+$/u, '')).filter(line => line && !line.startsWith('#') && !line.startsWith('!')).flatMap((line) => {
    const pattern = line.replace(/^\\(?=[#!])/u, '').replace(/\/+$/u, '')
    if (!pattern) return []
    const source = pattern.replace(/^\//u, '').split('/').map(part => part === '**' ? '\u0000' : part.replace(/[.+^${}()|[\]\\]/gu, '\\$&').replaceAll('*', '[^/]*').replaceAll('?', '[^/]')).join('/')
      .replaceAll('\u0000/', '(?:.*/)?').replaceAll('/\u0000', '(?:/.*)?').replaceAll('\u0000', '.*')
    return [{ dirOnly: line.endsWith('/'), re: new RegExp(pattern.includes('/') ? `^${source}$` : `(?:^|/)${source}$`, 'u') }]
  })
  return (path, isDir = false) => rules.some(rule => (!rule.dirOnly || isDir) && rule.re.test(path))
}

// Обход локальной папки на host: служебные и игнорируемые каталоги не открываются, ссылки не разыменовываются.
async function collectOpenVikingFiles(root, rootName, signal) {
  const files = []
  const skipped = { directories: 0, protected: 0, gitignore: 0, tooLarge: 0 }
  const rules = []
  const ignored = (path, isDir) => rules.some(({ base, match }) => (!base || path.startsWith(`${base}/`)) && match(base ? path.slice(base.length + 1) : path, isDir))
  const walk = async (dir, rel) => {
    signal?.throwIfAborted()
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))
    if (entries.some(entry => entry.isFile() && entry.name === '.gitignore')) {
      try {
        const bytes = await readFile(join(dir, '.gitignore'))
        if (bytes.length <= GITIGNORE_MAX_BYTES) rules.push({ base: rel, match: gitignoreMatcher(bytes.toString('utf8')) })
      } catch { /* нечитаемый .gitignore не применяется */ }
    }
    for (const entry of entries) {
      const path = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (SERVICE_DIR_RE.test(entry.name) || ignored(path, true)) skipped.directories++
        else await walk(join(dir, entry.name), path)
      } else if (!entry.isFile() || PROTECTED_FILE_RE.test(entry.name) || SERVICE_DIR_RE.test(entry.name)) skipped.protected++
      else if (ignored(path, false)) skipped.gitignore++
      else {
        const { size } = await lstat(join(dir, entry.name))
        if (size > OPENVIKING_UPLOAD_MAX_BYTES) { skipped.tooLarge++; continue }
        if (files.length >= OPENVIKING_INGEST_MAX_FILES) throw uploadFailure('INGEST_TOO_MANY_FILES')
        files.push({ path: join(dir, entry.name), relativePath: `${rootName}/${path}`, size })
      }
    }
  }
  await walk(root, '')
  return { files, skipped }
}

/**
 * R232: /openviking-ingest. Адрес https/git загружает сам сервер; локальную папку или файл DSH читает на своём host
 * и передаёт по одному файлу через temp_upload, как «Загрузить папку…». Без автоповтора: первая ошибка останавливает
 * передачу, уже принятые файлы остаются на сервере. Приём файла не означает завершения индексации.
 */
export async function ingestOpenVikingSource({ url, source, apiKey, baseDir = process.cwd(), withinBaseDir = false, fetchImpl, signal, processingMode = 'vectors_only' } = {}) {
  const target = String(source ?? '').trim()
  if (!target) return { ok: false, path: target, error: 'empty path' }
  if (looksSecret(target)) return { ok: false, path: target, error: 'SECRET_REJECTED' }
  if (isRemoteOpenVikingSource(target)) return { ...await ingestOpenVikingPath({ url, path: target, apiKey, fetchImpl, processingMode }), mode: 'remote' }
  const failed = code => ({ ok: false, path: target, mode: 'upload', error: code, message: UPLOAD_MESSAGES[code] ?? code })
  const full = resolve(baseDir, target)
  const inside = relative(resolve(baseDir), full)
  if (withinBaseDir && (isAbsolute(inside) || inside.split(/[\\/]/u)[0] === '..')) return failed('INGEST_PATH_OUTSIDE_PROJECT')
  let info
  try { info = await lstat(full) } catch { return failed('INGEST_PATH_NOT_FOUND') }
  let listed
  try {
    if (info.isDirectory()) {
      const rootName = basename(full) || 'folder'
      if (SERVICE_DIR_RE.test(rootName)) return failed('UPLOAD_FILE_PROTECTED')
      listed = await collectOpenVikingFiles(full, rootName, signal)
    } else if (info.isFile()) {
      if (PROTECTED_FILE_RE.test(basename(full))) return failed('UPLOAD_FILE_PROTECTED')
      if (info.size > OPENVIKING_UPLOAD_MAX_BYTES) return failed('UPLOAD_TOO_LARGE')
      listed = { files: [{ path: full, relativePath: basename(full), size: info.size }], skipped: { directories: 0, protected: 0, gitignore: 0, tooLarge: 0 } }
    } else return failed('INGEST_PATH_UNSUPPORTED')
  } catch (error) {
    return failed(signal?.aborted ? 'OPENVIKING_UPLOAD_CANCELLED' : error?.code === 'INGEST_TOO_MANY_FILES' ? 'INGEST_TOO_MANY_FILES' : 'INGEST_READ_FAILED')
  }
  const result = { ok: true, path: target, mode: 'upload', total: listed.files.length, accepted: 0, skipped: listed.skipped, taskIds: [], indexingComplete: false, processingMode: processingMode ? normalizeProcessingMode(processingMode) : 'server-default' }
  let mode = processingMode
  for (const file of listed.files) {
    if (signal?.aborted) return { ...result, ok: false, error: 'OPENVIKING_UPLOAD_CANCELLED', message: UPLOAD_MESSAGES.OPENVIKING_UPLOAD_CANCELLED }
    // Поток открывается только при чтении тела: файл, отклонённый до передачи, не держит дескриптор.
    const body = (async function* () { yield* createReadStream(file.path) })()
    const uploaded = await uploadOpenVikingFile({ url, apiKey, body, relativePath: file.relativePath, size: file.size, signal, fetchImpl, processingMode: mode })
    if (!uploaded.ok) return { ...result, ok: false, error: uploaded.error, message: uploaded.message, current: file.relativePath, outcomeUnknown: uploaded.outcomeUnknown === true }
    // Старый сервер выяснен на первом файле: остальные отправляются сразу без processing_mode.
    if (uploaded.processingModeIgnored) { Object.assign(result, { processingMode: 'server-default', processingModeIgnored: true }); mode = '' }
    result.accepted++
    if (uploaded.taskId && result.taskIds.length < 50) result.taskIds.push(uploaded.taskId)
  }
  return result
}

/** Итог /openviking-ingest для пользователя: принято, пропущено и что делать дальше. */
export function openVikingIngestSummary(item = {}) {
  if (item.error === 'SECRET_REJECTED') return 'Аргумент похож на секрет и не передан в OpenViking.'
  const processing = item.processingModeIgnored
    ? ' Сервер OpenViking не поддерживает режим «только векторы» (нужна версия 0.4.12 или новее): обработка по умолчанию сервера, с AI-сводками.'
    : item.processingMode === 'vectors_only' ? ' Обработка: только векторы, без AI-сводок.' : item.processingMode === 'semantic_and_vectors' ? ' Обработка: векторы и AI-сводки каталогов.' : ''
  if (item.mode === 'remote') {
    return item.ok
      ? `${item.path}: адрес принят OpenViking; сервер загружает и индексирует его сам${item.taskId ? ` (задача ${item.taskId})` : ''}.${processing}`
      : `${item.path}: OpenViking не принял адрес — ${item.error}.`
  }
  if (item.total === undefined) return `${item.path}: ${item.message || item.error}`
  const skipped = item.skipped ?? {}
  const files = (skipped.protected ?? 0) + (skipped.gitignore ?? 0) + (skipped.tooLarge ?? 0)
  return [
    `${item.path}: принято сервером ${item.accepted} из ${item.total} файлов.${item.accepted ? processing : ''}`,
    files || skipped.directories ? `Пропущено файлов: ${files} (служебные и с настройками доступа: ${skipped.protected ?? 0}, по .gitignore: ${skipped.gitignore ?? 0}, больше 256 МиБ: ${skipped.tooLarge ?? 0}); служебных и игнорируемых каталогов: ${skipped.directories ?? 0}.` : '',
    item.ok
      ? item.total ? 'Индексация продолжается на сервере; состояние показывает «Проверить обработку» в разделе «Память: Cognee и OpenViking».' : 'Файлов для передачи нет.'
      : `${item.message || item.error}${item.current ? ` Файл: ${item.current}.` : ''}${item.outcomeUnknown ? ' Исход последнего запроса неизвестен: файл мог быть принят.' : ''}${item.accepted ? ' Уже принятые файлы остаются на сервере; автоматического повтора нет.' : ''}`,
  ].filter(Boolean).join(' ')
}
