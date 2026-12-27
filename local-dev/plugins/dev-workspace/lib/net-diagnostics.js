/**
 * R319: /netcheck — диагностика связи DSH с моделью на стороне пользователя.
 * Сбои запросов за N дней берутся из журналов сессий, сеть проверяется тем же
 * маршрутом (глобальный dispatcher хоста с прокси DSH). В отчёт попадают только
 * время, коды, модели, адреса сервера модели и сведения о сети: без ключей,
 * текста переписки и путей проекта.
 */
import { execFile } from 'node:child_process'
import { promises as dnsPromises } from 'node:dns'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { homedir, release } from 'node:os'
import { join } from 'node:path'
import tls from 'node:tls'
import { pathToFileURL } from 'node:url'
import zlib from 'node:zlib'
const supportVersions = () => ({ bundle: 'DevDSH', host: '0.3.0-rc.2' })

export const name = 'dev-net-diagnostics'
export const inject = ['commands']

const DAY_MS = 24 * 60 * 60 * 1000
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const DEFAULT_BASE_URL = 'https://api.deepseek.com/anthropic'
const MAX_FILES = 400
const MAX_FILE_BYTES = 256 * 1024 * 1024
const NEAR_BEFORE_MS = 3 * 60 * 1000
const NEAR_AFTER_MS = 60 * 1000
const RESET_CODES = /^(ECONNRESET|EPIPE|ECONNABORTED|UND_ERR_SOCKET|UND_ERR_CLOSED|ERR_STREAM_PREMATURE_CLOSE)$/
const TIMEOUT_CODES = /^(ETIMEDOUT|ESOCKETTIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT)$/
const DNS_CODES = /^(ENOTFOUND|EAI_AGAIN|EAI_FAIL|EAI_NONAME|EAI_NODATA|ENETUNREACH|ENETDOWN|EHOSTUNREACH|EHOSTDOWN)$/
const CERT_CODES = /CERT|SELF_SIGNED|UNABLE_TO_GET_ISSUER|UNABLE_TO_VERIFY|ALTNAME|HOSTNAME_MISMATCH|^ERR_SSL_|^ERR_TLS_|^EPROTO$/
const INTERCEPTORS = /kaspersky|eset|avast|\bavg\b|bitdefender|dr\.?\s?web|norton|mcafee|sophos|fortinet|fortigate|zscaler|check ?point|palo alto|umbrella|netskope|blue ?coat|forcepoint|websense|ideco|usergate|traffic inspector|kerio|squid|mitmproxy|fiddler|charles|adguard|nod32|positive technologies|континент|касперск/i
const VPN_ADAPTERS = /\b(tap|tun|wintun|wireguard|openvpn|vpn|anyconnect|fortinet|forticlient|outline|clash|sing-?box|v2ray|xray|hiddify|amnezia|radmin|zerotier|tailscale|nekoray|happ|softether|checkpoint|pangp|globalprotect)\b/i
const DEFENDER = /defender|защитник/i

/** Убрать из строки учётные данные URL, параметры запроса и похожие на ключи значения. */
export function cleanText(value, max = 200) {
  return String(value ?? '')
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^/@\s]*@/gi, '$1')
    .replace(/(https?:\/\/[^\s?#]+)[?#]\S*/gi, '$1')
    .replace(/Bearer\s+\S+/gi, 'Bearer [скрыто]')
    .replace(/\b(sk|pk|key|tok)[-_][A-Za-z0-9_-]{12,}\b/g, '[скрыто]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

/** Адрес прокси без логина и пароля: `http://host:port`. */
export function proxyLabel(value) {
  if (!value) return ''
  try {
    const url = new URL(String(value).includes('://') ? String(value) : `http://${value}`)
    return `${url.protocol}//${url.hostname}${url.port ? `:${url.port}` : ''}`
  } catch {
    return 'задан (адрес не разобран)'
  }
}

/** Коды из текста ошибки транспорта: «… failed (ECONNRESET, UND_ERR_SOCKET) HTTP 502. Совет». */
export function messageCodes(message) {
  const text = String(message ?? '')
  const codes = /\(([A-Z][A-Z0-9_]{1,40}(?:,\s*[A-Z][A-Z0-9_]{1,40})*)\)/.exec(text)?.[1].split(/,\s*/) ?? []
  const status = /HTTP (\d{3})/.exec(text)?.[1]
  return { codes, status: status === undefined ? undefined : Number(status) }
}

/** Сбои связи и сервера; ключ, баланс, модель и прочее идут в «другие ошибки». */
const NETWORK_FAILURES = new Set(['TRANSPORT', 'TIMEOUT', 'STREAM_CLOSED', 'SERVER', 'RATE_LIMIT', 'EMPTY_RESPONSE', 'MALFORMED_RESPONSE'])
export const isNetworkFailure = code => NETWORK_FAILURES.has(code) || /^HTTP_5\d\d$/.test(code)

/** Время записи потока: `time` у куска, у сжатой серии — `time0` плюс сумма приращений `dt`. */
function timesOf(entry) {
  const times = [entry?.time].filter(Number.isFinite)
  if (Number.isFinite(entry?.time0)) {
    times.push(entry.time0)
    if (Array.isArray(entry.dt)) times.push(entry.time0 + entry.dt.reduce((sum, value) => sum + (Number(value) || 0), 0))
  }
  return times
}

function failureOfAttempt(stream) {
  for (const entry of stream ?? []) {
    const reason = entry?.chunk?.reason
    if (entry?.chunk?.type === 'finish' && reason?.kind === 'error' && reason.failure) return { entry, failure: reason.failure }
  }
  return undefined
}

function modelOf(data) {
  const config = data?.header?.config
  if (typeof config?.model === 'string') return config.reasoningEffort ? `${config.model} (${config.reasoningEffort})` : config.model
  if (typeof data?.model === 'string') return data.model
  if (typeof data?.selection?.model === 'string') return data.selection.model
  if (typeof data?.request?.model === 'string') return data.request.model
  if (typeof data?.message?.source?.model === 'string') return data.message.source.model
  return undefined
}

/**
 * Эпизоды сбоев одной сессии по её событиям в порядке записи. Эпизод — подряд
 * неудачные попытки одного шага; исход: recovered (повтор помог), turn-failed
 * (ход упал с ошибкой), stopped (остановлен), unknown (журнал оборвался).
 */
export function analyzeSessionEvents(events, sessionTag = '') {
  const attemptStart = new Map()
  const attemptRetry = new Map()
  const open = new Map()
  const episodes = []
  const turnErrors = []
  const reportedTurns = new Set()
  let model
  const close = (key, outcome, time) => {
    const episode = open.get(key)
    if (!episode) return
    episode.outcome = outcome
    episode.end = time
    episodes.push(episode)
    open.delete(key)
  }
  for (const event of events) {
    const type = event?.type
    const data = event?.data ?? {}
    const time = Number(event?.time)
    const key = `${data.turn}:${data.step}`
    const seen = modelOf(data)
    if (seen && type !== 'assistant/attempt') model = seen
    if (type === 'step/start' || type === 'llm/retry-started') {
      attemptStart.set(key, time)
      attemptRetry.set(key, type === 'step/start' ? 0 : Number.isInteger(data.retry) ? data.retry : undefined)
    }
    else if (type === 'assistant/attempt') {
      const found = failureOfAttempt(data.stream)
      if (!found) continue
      const failedAt = Number.isFinite(found.entry.time) ? found.entry.time : time
      const before = (data.stream ?? []).filter(entry => entry !== found.entry)
      const lastActivity = Math.max(...before.flatMap(timesOf), -Infinity)
      const started = attemptStart.get(key)
      const parsed = messageCodes(found.failure.message)
      const failureCode = cleanText(found.failure.code ?? 'UNKNOWN', 40)
      if (!isNetworkFailure(failureCode)) {
        turnErrors.push({ session: sessionTag, time: failedAt, model, code: failureCode, codes: parsed.codes, message: cleanText(found.failure.message, 300) })
        reportedTurns.add(data.turn)
        continue
      }
      const attempt = {
        time: failedAt,
        retry: attemptRetry.get(key),
        model,
        code: failureCode,
        codes: parsed.codes,
        status: Number.isInteger(found.failure.status) ? found.failure.status : parsed.status,
        message: cleanText(found.failure.message, 300),
        phase: before.length > 0 ? 'stream' : 'before-response',
        elapsedMs: Number.isFinite(started) ? failedAt - started : undefined,
        sinceActivityMs: Number.isFinite(lastActivity) ? failedAt - lastActivity : undefined,
      }
      let episode = open.get(key)
      if (!episode) {
        episode = { session: sessionTag, turn: data.turn, step: data.step, model, start: failedAt, attempts: [], maxRetry: 0, maxRetries: undefined, lastDelayMs: undefined, outcome: 'unknown', end: undefined }
        open.set(key, episode)
      }
      episode.attempts.push(attempt)
    } else if (type === 'llm/retry') {
      const episode = open.get(key)
      if (episode) {
        episode.maxRetry = Math.max(episode.maxRetry, Number(data.retry) || 0)
        if (Number.isInteger(data.maxRetries)) episode.maxRetries = data.maxRetries
        if (Number.isFinite(data.delayMs)) episode.lastDelayMs = data.delayMs
      }
    } else if (type === 'assistant/message') close(key, 'recovered', time)
    else if (type === 'turn/end') {
      const reason = data.reason ?? {}
      const outcome = reason.kind === 'error' ? 'turn-failed' : reason.kind === 'completed' ? 'recovered' : 'stopped'
      let matched = false
      for (const [openKey, episode] of [...open]) {
        if (episode.turn === data.turn) { matched = true; close(openKey, outcome, time) }
      }
      if (reason.kind === 'error' && !matched && !reportedTurns.has(data.turn)) {
        const parsed = messageCodes(reason.error?.message)
        turnErrors.push({ session: sessionTag, time, model, code: cleanText(reason.error?.code ?? 'UNKNOWN', 60), codes: parsed.codes, message: cleanText(reason.error?.message, 300) })
      }
    }
  }
  for (const key of [...open.keys()]) close(key, 'unknown', undefined)
  return { episodes, turnErrors }
}

async function* zstdFrames(buffer) {
  const decompress = typeof zlib.zstdDecompress === 'function'
    ? frame => new Promise((resolve, reject) => zlib.zstdDecompress(frame, (error, out) => (error ? reject(error) : resolve(out))))
    : async frame => zlib.zstdDecompressSync(frame)
  let at = buffer.indexOf(ZSTD_MAGIC)
  while (at !== -1) {
    const next = buffer.indexOf(ZSTD_MAGIC, at + 4)
    try { yield await decompress(buffer.subarray(at, next === -1 ? buffer.length : next)) } catch { /* повреждённый или неполный кадр пропускаем */ }
    at = next
  }
}

const WANTED = new Set(['step/start', 'llm/retry-started', 'assistant/attempt', 'llm/retry', 'assistant/message', 'turn/end', 'request/header', 'model/selection'])

/** События одного журнала сессии (zstd из нескольких кадров или обычный jsonl). */
export async function readSessionEvents(file) {
  const buffer = await readFile(file)
  const chunks = []
  if (file.endsWith('.zstd')) for await (const frame of zstdFrames(buffer)) chunks.push(frame.toString('utf8'))
  else chunks.push(buffer.toString('utf8'))
  const events = []
  let tail = ''
  for (const chunk of chunks) {
    const lines = (tail + chunk).split('\n')
    tail = lines.pop() ?? ''
    for (const line of lines) pushEvent(events, line)
  }
  pushEvent(events, tail)
  return events
}

function pushEvent(events, line) {
  if (!line || line.length < 10) return
  const type = /"type":"([^"]+)"/.exec(line.slice(0, 80))?.[1]
  if (!type || !WANTED.has(type)) return
  try {
    const event = JSON.parse(line)
    // Текст ответа и рассуждений в памяти не держим: нужны только время, номера и сбой.
    if (event.type === 'assistant/message') {
      events.push({ type: event.type, time: event.time, data: { turn: event.data?.turn, step: event.data?.step, model: event.data?.message?.source?.model } })
    } else if (event.type === 'assistant/attempt') {
      const stream = (event.data?.stream ?? []).map(entry => ({ type: entry?.type, time: entry?.time, time0: entry?.time0, dt: entry?.dt, chunk: entry?.chunk?.type === 'finish' ? entry.chunk : { type: entry?.chunk?.type } }))
      events.push({ type: event.type, time: event.time, data: { turn: event.data?.turn, step: event.data?.step, stream } })
    } else events.push(event)
  } catch { /* неполная строка */ }
}

async function sessionFiles(root, sinceMs) {
  const found = []
  async function walk(dir, depth) {
    if (depth > 4) return
    let entries = []
    try { entries = await readdir(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await walk(path, depth + 1)
      else if (/^session\.v\d+\.jsonl(?:\.zstd)?$/.test(entry.name)) {
        try {
          const info = await stat(path)
          if (info.mtimeMs >= sinceMs && info.size <= MAX_FILE_BYTES) found.push({ path, mtimeMs: info.mtimeMs, dir })
        } catch { /* файл удалён во время обхода */ }
      }
    }
  }
  await walk(root, 0)
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, MAX_FILES)
}

/** Сбои запросов к модели за `days` дней по журналам сессий DSH. */
export async function scanSessionFailures({ sessionsRoot, days = 7, now = Date.now(), signal } = {}) {
  const sinceMs = now - days * DAY_MS
  const files = await sessionFiles(sessionsRoot, sinceMs)
  const episodes = []
  const turnErrors = []
  let read = 0
  for (const file of files) {
    signal?.throwIfAborted()
    const tag = /session-([0-9a-f]{8})/i.exec(file.dir)?.[1] ?? `s${read + 1}`
    try {
      const result = analyzeSessionEvents(await readSessionEvents(file.path), tag)
      episodes.push(...result.episodes.filter(row => row.start >= sinceMs))
      turnErrors.push(...result.turnErrors.filter(row => row.time >= sinceMs))
      read++
    } catch { /* нечитаемый журнал не останавливает отчёт */ }
  }
  episodes.sort((a, b) => a.start - b.start)
  turnErrors.sort((a, b) => a.time - b.time)
  return { days, sinceMs, files: files.length, read, episodes, turnErrors }
}

function errorCodes(error) {
  const codes = []
  for (let node = error, depth = 0; node && typeof node === 'object' && depth < 5; node = node.cause, depth++) {
    const code = typeof node.code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(node.code) ? node.code : undefined
    if (code && !codes.includes(code)) codes.push(code)
    if (node.name === 'TimeoutError' && !codes.includes('TIMEOUT')) codes.push('TIMEOUT')
  }
  return codes
}

/** Маршрут DSH до сервера модели: прокси из окружения хоста (его выставляет политика прокси DSH). */
export function proxyRoute(targetUrl, env = process.env) {
  const url = new URL(targetUrl)
  const pick = (...names) => names.map(key => env[key]).find(value => typeof value === 'string' && value.trim() !== '')
  const proxy = url.protocol === 'https:' ? pick('https_proxy', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY') : pick('http_proxy', 'HTTP_PROXY', 'all_proxy', 'ALL_PROXY')
  const noProxy = String(pick('no_proxy', 'NO_PROXY') ?? '').split(/[,\s]+/).map(item => item.trim().toLowerCase().replace(/^\*?\./, '')).filter(Boolean)
  const host = url.hostname.toLowerCase()
  const bypass = noProxy.some(item => item === '*' || host === item || host.endsWith(`.${item}`))
  return { proxy: proxy && !bypass ? proxy : undefined, bypass, noProxyListed: noProxy.length > 0 }
}

function ipKind(ip) {
  if (/^198\.1[89]\./.test(ip)) return 'fake-ip'
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|0\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip) || /^(fc|fd|fe80|::1$)/i.test(ip)) return 'private'
  return 'public'
}

function certChain(socket) {
  const chain = []
  let cert = socket.getPeerCertificate?.(true)
  const seen = new Set()
  while (cert && cert.subject && chain.length < 6 && !seen.has(cert.fingerprint256)) {
    seen.add(cert.fingerprint256)
    chain.push({ subject: cleanText(cert.subject.CN ?? cert.subject.O ?? '', 80), issuer: cleanText([cert.issuer?.O, cert.issuer?.CN].filter(Boolean).join(' / '), 120), validTo: cert.valid_to })
    if (!cert.issuerCertificate || cert.issuerCertificate === cert) break
    cert = cert.issuerCertificate
  }
  return chain
}

/** TCP+TLS до сервера модели, напрямую или через HTTP-прокси (CONNECT). Сертификат не проверяется, а описывается. */
export function probeTls({ host, port = 443, proxy, timeoutMs = 10_000, tlsImpl = tls, httpImpl = http } = {}) {
  return new Promise(resolve => {
    const t0 = Date.now()
    let done = false
    let socket
    const finish = result => {
      if (done) return
      done = true
      clearTimeout(timer)
      try { socket?.destroy() } catch { /* уже закрыт */ }
      resolve({ via: proxy ? 'proxy' : 'direct', ...result })
    }
    const timer = setTimeout(() => finish({ ok: false, codes: ['TIMEOUT'], ms: Date.now() - t0 }), timeoutMs)
    const secure = (options, tcpMs) => {
      socket = tlsImpl.connect({ host, port, servername: host, rejectUnauthorized: false, ALPNProtocols: ['h2', 'http/1.1'], ...options })
      let tcp = tcpMs
      socket.once('connect', () => { tcp ??= Date.now() - t0 })
      socket.once('secureConnect', () => finish({
        ok: true,
        tcpMs: tcp,
        tlsMs: Date.now() - t0,
        protocol: socket.getProtocol?.() ?? undefined,
        alpn: socket.alpnProtocol || undefined,
        authorized: socket.authorized === true,
        authError: socket.authorizationError ? cleanText(String(socket.authorizationError), 80) : undefined,
        chain: certChain(socket),
      }))
      socket.once('error', error => finish({ ok: false, codes: errorCodes(error), ms: Date.now() - t0 }))
    }
    if (!proxy) return secure({})
    let target
    try { target = new URL(proxy.includes('://') ? proxy : `http://${proxy}`) } catch { return finish({ ok: false, codes: ['PROXY_URL'], ms: 0 }) }
    if (target.protocol !== 'http:') return finish({ ok: false, codes: ['PROXY_SCHEME'], ms: 0, note: `проверка TLS через прокси ${target.protocol} не поддерживается` })
    const headers = { host: `${host}:${port}` }
    if (target.username) headers['proxy-authorization'] = `Basic ${Buffer.from(`${decodeURIComponent(target.username)}:${decodeURIComponent(target.password)}`).toString('base64')}`
    const request = httpImpl.request({ host: target.hostname, port: Number(target.port) || 80, method: 'CONNECT', path: `${host}:${port}`, headers })
    request.once('connect', (response, tunnel) => {
      if (response.statusCode !== 200) { tunnel.destroy(); return finish({ ok: false, codes: ['PROXY_STATUS'], proxyStatus: response.statusCode, ms: Date.now() - t0 }) }
      secure({ socket: tunnel }, Date.now() - t0)
    })
    request.once('error', error => finish({ ok: false, codes: errorCodes(error), ms: Date.now() - t0 }))
    request.end()
  })
}

const pause = (ms, signal) => new Promise(resolve => { const timer = setTimeout(resolve, ms); signal?.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true }) })

/** Несколько запросов к API без ключа (ожидается 401) тем же fetch, что у модели. */
export async function probeHttp({ url, fetchImpl = globalThis.fetch, count = 5, gapMs = 700, timeoutMs = 15_000, signal } = {}) {
  const rows = []
  let skewMs
  for (let index = 0; index < count; index++) {
    if (signal?.aborted) break
    const t0 = Date.now()
    try {
      const limit = AbortSignal.timeout(timeoutMs)
      const response = await fetchImpl(url, { method: 'GET', headers: { accept: 'application/json', 'user-agent': 'devdsh-netcheck' }, signal: signal ? AbortSignal.any([signal, limit]) : limit })
      const ms = Date.now() - t0
      const date = Date.parse(response.headers?.get?.('date') ?? '')
      if (Number.isFinite(date) && skewMs === undefined) skewMs = Date.now() - date
      try { await response.body?.cancel?.() } catch { /* тело не нужно */ }
      rows.push({ ok: true, status: response.status, ms })
    } catch (error) {
      rows.push({ ok: false, codes: errorCodes(error), ms: Date.now() - t0 })
    }
    if (index < count - 1) await pause(gapMs, signal)
  }
  return { url: cleanText(url, 120), rows, skewMs }
}

/** Проверка сети сейчас: DNS, TCP+TLS, ответы API и настройки прокси/сертификатов процесса. */
export async function probeNetwork({ baseURL, env = process.env, fetchImpl, dnsImpl = dnsPromises, tlsImpl, httpImpl, signal } = {}) {
  const base = new URL(baseURL || env.DEEPSEEK_BASE_URL || DEFAULT_BASE_URL)
  const route = proxyRoute(base.href, env)
  const result = {
    host: base.hostname,
    route: { proxy: proxyLabel(route.proxy), bypass: route.bypass },
    flags: {
      extraCa: Boolean(env.NODE_EXTRA_CA_CERTS),
      systemCa: env.NODE_USE_SYSTEM_CA === '1' || process.execArgv.includes('--use-system-ca'),
      tlsCheckOff: env.NODE_TLS_REJECT_UNAUTHORIZED === '0',
      envProxyNames: ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'NO_PROXY'].filter(key => env[key] || env[key.toLowerCase()]),
    },
  }
  const t0 = Date.now()
  try {
    const list = await dnsImpl.lookup(base.hostname, { all: true })
    result.dns = { ok: true, ms: Date.now() - t0, addresses: list.map(item => item.address).slice(0, 8) }
  } catch (error) {
    result.dns = { ok: false, ms: Date.now() - t0, codes: errorCodes(error) }
  }
  signal?.throwIfAborted()
  result.tls = await probeTls({ host: base.hostname, port: Number(base.port) || 443, proxy: route.proxy, tlsImpl, httpImpl })
  signal?.throwIfAborted()
  result.http = await probeHttp({ url: `${base.origin}/models`, fetchImpl, signal })
  return result
}

const WINDOWS_PROBE = String.raw`$ErrorActionPreference='SilentlyContinue'
try { [Console]::OutputEncoding=[Text.Encoding]::UTF8 } catch {}
$since=(Get-Date).AddDays(-__DAYS__)
$times={ param($e) @($e | ForEach-Object { $_.TimeCreated.ToUniversalTime().ToString('o') }) }
$is=Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
$av=@(Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntiVirusProduct | ForEach-Object { [string]$_.displayName })
$ad=@(Get-NetAdapter | Where-Object { $_.Status -eq 'Up' } | ForEach-Object { [ordered]@{ name=[string]$_.Name; description=[string]$_.InterfaceDescription; media=[string]$_.NdisPhysicalMedium; virtual=[bool]$_.Virtual } })
$pm=@(Get-NetAdapterPowerManagement | Where-Object { [string]$_.AllowComputerToTurnOffDevice -eq 'Enabled' } | ForEach-Object { [string]$_.Name })
$sleep=& $times (Get-WinEvent -FilterHashtable @{ LogName='System'; ProviderName='Microsoft-Windows-Kernel-Power'; Id=42,506; StartTime=$since } -MaxEvents 400)
$wake=& $times (Get-WinEvent -FilterHashtable @{ LogName='System'; ProviderName='Microsoft-Windows-Power-Troubleshooter'; Id=1; StartTime=$since } -MaxEvents 400)
$wake+=& $times (Get-WinEvent -FilterHashtable @{ LogName='System'; ProviderName='Microsoft-Windows-Kernel-Power'; Id=507; StartTime=$since } -MaxEvents 400)
$net=& $times (Get-WinEvent -FilterHashtable @{ LogName='Microsoft-Windows-NetworkProfile/Operational'; Id=10001; StartTime=$since } -MaxEvents 600)
$wlan=& $times (Get-WinEvent -FilterHashtable @{ LogName='Microsoft-Windows-WLAN-AutoConfig/Operational'; Id=8003; StartTime=$since } -MaxEvents 600)
[ordered]@{ proxyEnable=[int]$is.ProxyEnable; proxyServer=[string]$is.ProxyServer; autoConfig=[string]$is.AutoConfigURL; autoDetect=[int]$is.AutoDetect; antivirus=$av; adapters=$ad; powerSave=$pm; sleep=@($sleep); wake=@($wake); netDown=@($net); wlanDown=@($wlan) } | ConvertTo-Json -Compress -Depth 4`

const asArray = value => (Array.isArray(value) ? value : value === undefined || value === null || value === '' ? [] : [value])

/** Сведения Windows: прокси браузеров, антивирус, VPN-адаптеры, энергосбережение, сон и потери сети. */
export async function probeWindows({ platform = process.platform, days = 7, run = execFile } = {}) {
  if (platform !== 'win32') return { available: false }
  const script = WINDOWS_PROBE.replace('__DAYS__', String(Math.max(1, Math.min(30, days))))
  const stdout = await new Promise(resolve => {
    run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 45_000, maxBuffer: 4 * 1024 * 1024 }, (error, out) => resolve(error && !out ? '' : String(out ?? '')))
  })
  let raw
  try { raw = JSON.parse(stdout.replace(/^﻿/, '').trim()) } catch { return { available: false, failed: true } }
  const times = value => asArray(value).map(item => Date.parse(item)).filter(Number.isFinite).sort((a, b) => a - b)
  const adapters = asArray(raw.adapters).map(item => ({ name: cleanText(item?.name, 60), description: cleanText(item?.description, 100), media: cleanText(item?.media, 30), virtual: item?.virtual === true }))
  return {
    available: true,
    proxy: { enabled: Number(raw.proxyEnable) === 1, server: cleanText(raw.proxyServer, 160).replace(/[^;=\s]*@/g, ''), autoConfig: raw.autoConfig ? proxyLabel(raw.autoConfig) : '', autoDetect: Number(raw.autoDetect) === 1 },
    antivirus: asArray(raw.antivirus).map(item => cleanText(item, 80)).filter(Boolean),
    adapters,
    vpnAdapters: adapters.filter(item => VPN_ADAPTERS.test(`${item.name} ${item.description}`)),
    powerSave: asArray(raw.powerSave).map(item => cleanText(item, 60)).filter(Boolean),
    sleep: times(raw.sleep),
    wake: times(raw.wake),
    netDown: times(raw.netDown),
    wlanDown: times(raw.wlanDown),
  }
}

function median(values) {
  const list = values.filter(Number.isFinite).sort((a, b) => a - b)
  if (list.length === 0) return undefined
  const middle = Math.floor(list.length / 2)
  return list.length % 2 ? list[middle] : (list[middle - 1] + list[middle]) / 2
}

const seconds = ms => (ms === undefined ? '—' : ms < 10_000 ? `${(ms / 1000).toFixed(1).replace('.', ',')} с` : ms < 120_000 ? `${Math.round(ms / 1000)} с` : `${Math.round(ms / 60_000)} мин`)
const clock = (ms, timeZone) => new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone }).format(ms).replace(',', '')
const plural = (n, one, few, many) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many}`

/**
 * Сколько длился сбой: от первой неудачной попытки до удачного повтора (последний
 * сбой плюс его пауза) или до ошибки хода; у оборванного журнала — до последнего сбоя.
 */
export function outageMs(episode) {
  const last = Math.max(...episode.attempts.map(item => item.time))
  if (episode.outcome === 'recovered') return last + (episode.lastDelayMs ?? 0) - episode.start
  if (episode.outcome === 'unknown' || episode.end === undefined) return last - episode.start
  return episode.end - episode.start
}

function episodeCodes(episode) {
  const set = new Set()
  for (const attempt of episode.attempts) for (const code of attempt.codes.length ? attempt.codes : [attempt.code]) set.add(code)
  return [...set]
}

/** Ближайшие события Windows к эпизоду. */
export function nearbyEvents(episode, win) {
  if (!win?.available) return []
  const from = episode.start - NEAR_BEFORE_MS
  const to = (episode.end ?? Math.max(...episode.attempts.map(item => item.time))) + NEAR_AFTER_MS
  const hit = list => list.some(time => time >= from && time <= to)
  const labels = []
  if (hit(win.sleep) || hit(win.wake)) labels.push('сон/пробуждение')
  if (hit(win.wlanDown)) labels.push('отключение Wi-Fi')
  else if (hit(win.netDown)) labels.push('потеря сети')
  return labels
}

/** Выводы и советы по собранным данным. */
export function buildHints(scan, net, win) {
  const hints = []
  const episodes = scan?.episodes ?? []
  const failed = episodes.filter(item => item.outcome === 'turn-failed')
  const codes = episodes.flatMap(episodeCodes)
  const share = pattern => (codes.length ? codes.filter(code => pattern.test(code)).length / codes.length : 0)
  if (episodes.length === 0 && (scan?.turnErrors ?? []).length === 0) hints.push(`За ${scan?.days ?? 7} дн. в журналах этого DSH нет сбоев связи с моделью. Если ошибка была, запустите /netcheck сразу после неё в том же DSH.`)
  const retried = failed.filter(item => item.maxRetry > 0)
  if (retried.length > 0) hints.push(`${plural(retried.length, 'сбой закончился', 'сбоя закончились', 'сбоев закончились')} ошибкой хода после ${retried.map(item => item.maxRetry).join('/')} повторов: связь не вернулась за окно штатных повторов (эти сбои длились ${seconds(median(retried.map(outageMs)))} по медиане). Окно задаётся в «Настройки → Провайдеры и модели → DeepSeek → Политика повторных попыток».`)
  const unretried = failed.filter(item => item.maxRetry === 0)
  if (unretried.length > 0) hints.push(`${plural(unretried.length, 'ход упал', 'хода упали', 'ходов упали')} без единого повтора (${[...new Set(unretried.flatMap(item => item.attempts.map(attempt => attempt.code)))].join(', ')}): проверьте, разрешён ли повтор этого кода в настройках провайдера. По журналу нельзя установить причину отсутствия повтора.`)
  const avs = (win?.antivirus ?? []).filter(item => !DEFENDER.test(item))
  if (share(RESET_CODES) >= 0.4) hints.push(`Чаще всего соединение рвётся (ECONNRESET/UND_ERR_SOCKET)${avs.length ? `. Установлен ${avs.join(', ')}: добавьте api.deepseek.com в исключения проверки защищённых соединений (HTTPS)` : ''}. Также рвать соединение могут VPN, прокси и межсетевой экран.`)
  if (share(TIMEOUT_CODES) >= 0.4) hints.push('Чаще всего истекает время ожидания: возможна перегрузка сервера DeepSeek или блокировка межсетевым экраном.')
  if (share(DNS_CODES) >= 0.3) hints.push('Есть сбои DNS или «нет сети»: обычно это переподключение Wi-Fi/VPN или выход из сна.')
  if (share(CERT_CODES) > 0) hints.push('Есть ошибки сертификата/TLS: HTTPS подменяет антивирус или корпоративный прокси, либо неверны часы компьютера.')
  const streamFails = episodes.flatMap(item => item.attempts).filter(item => item.phase === 'stream')
  const midStream = median(streamFails.map(item => item.elapsedMs))
  const silent = streamFails.filter(item => item.sinceActivityMs >= 25_000)
  if (silent.length > 0) hints.push(`${plural(silent.length, 'обрыв', 'обрыва', 'обрывов')} посреди ответа после паузы потока ${seconds(median(silent.map(item => item.sinceActivityMs)))}: сервер долго не присылал данные, и соединение закрыл посредник по тайм-ауту простоя (CDN сервера модели, прокси, VPN или межсетевой экран). Если пауза каждый раз одна и та же (30, 60, 120 с), это настройка посредника.`)
  if (streamFails.length >= 3 && midStream >= 60_000) hints.push(`Обрывы чаще посреди длинного ответа (медиана ${seconds(midStream)} после начала запроса): так ведут себя прокси, VPN и межсетевые экраны, которые рвут долгие соединения.`)
  const near = episodes.filter(item => nearbyEvents(item, win).length > 0)
  if (near.length > 0) hints.push(`${near.length} из ${episodes.length} эпизодов совпали по времени со сном компьютера или потерей сети${win?.powerSave?.length ? `. Для адаптеров ${win.powerSave.join(', ')} разрешено отключение ради экономии энергии: снимите галочку в «Диспетчер устройств → адаптер → Управление электропитанием»` : ''}.`)
  if (episodes.length >= 4) {
    const hours = new Array(24).fill(0)
    for (const item of episodes) hours[new Date(item.start).getHours()]++
    let best = 0, from = 0
    for (let h = 0; h < 24; h++) { const sum = [0, 1, 2, 3].reduce((acc, k) => acc + hours[(h + k) % 24], 0); if (sum > best) { best = sum; from = h } }
    if (best / episodes.length >= 0.6) hints.push(`${Math.round((best / episodes.length) * 100)}% эпизодов приходятся на ${String(from).padStart(2, '0')}:00–${String((from + 4) % 24).padStart(2, '0')}:00: возможно, в эти часы перегружен сервер DeepSeek или ваша сеть.`)
  }
  const fake = (net?.dns?.addresses ?? []).filter(ip => ipKind(ip) !== 'public')
  if (fake.some(ip => ipKind(ip) === 'fake-ip')) hints.push(`DNS вернул для ${net.host} адрес ${fake.join(', ')} из диапазона 198.18.0.0/15: так работают VPN-клиенты в режиме TUN/fake-ip (Clash, sing-box, v2rayN, Hiddify и др.). Трафик к DeepSeek идёт через VPN: исключите api.deepseek.com из VPN или отключите VPN.`)
  else if (fake.length) hints.push(`DNS вернул для ${net.host} внутренний адрес ${fake.join(', ')}: адрес подменяет VPN, прокси или фильтр DNS.`)
  if (win?.vpnAdapters?.length) hints.push(`Активен адаптер, похожий на VPN: ${win.vpnAdapters.map(item => `${item.name} (${item.description})`).join(', ')}. Попробуйте исключить api.deepseek.com из VPN или поработать без него.`)
  const chain = net?.tls?.chain ?? []
  const interceptor = chain.find(item => INTERCEPTORS.test(`${item.issuer} ${item.subject}`))
  if (interceptor) hints.push(`Сертификат сервера выдан «${interceptor.issuer}»: HTTPS к DeepSeek проверяет антивирус или прокси. Добавьте api.deepseek.com в исключения проверки HTTPS.`)
  else if (net?.tls?.ok && net.tls.authorized === false) hints.push(`Node не доверяет цепочке сертификата (${net.tls.authError ?? 'без кода'}): вероятна подмена HTTPS. Корневой сертификат организации укажите в NODE_EXTRA_CA_CERTS или уберите проверку HTTPS для api.deepseek.com.`)
  if (win?.available && (win.proxy.enabled || win.proxy.autoConfig) && !net?.route?.proxy) hints.push(`В Windows настроен прокси (${[win.proxy.server, win.proxy.autoConfig && `автонастройка ${win.proxy.autoConfig}`].filter(Boolean).join('; ')}): им пользуются браузеры, а DSH идёт напрямую. Если без прокси сеть не пускает, задайте его для DSH переменной HTTPS_PROXY.`)
  const rows = net?.http?.rows ?? []
  const bad = rows.filter(row => !row.ok || row.status >= 500)
  if (bad.length > 0) hints.push(`Сейчас API отвечает нестабильно: ${bad.length} из ${rows.length} проверок не прошли (${[...new Set(bad.flatMap(row => row.codes ?? [`HTTP ${row.status}`]))].join(', ') || 'без кода'}).`)
  if (Math.abs(net?.http?.skewMs ?? 0) > 120_000) hints.push(`Часы компьютера расходятся с сервером на ${seconds(Math.abs(net.http.skewMs))}: включите синхронизацию времени.`)
  if (net?.flags?.tlsCheckOff) hints.push('Задано NODE_TLS_REJECT_UNAUTHORIZED=0: проверка сертификатов отключена, это небезопасно.')
  return hints
}

function formatEpisode(episode, win, timeZone) {
  const attempts = episode.attempts
  const last = attempts[attempts.length - 1]
  const phase = last.phase === 'stream' ? `посреди ответа через ${seconds(last.elapsedMs)}${last.sinceActivityMs !== undefined ? `, поток молчал ${seconds(last.sinceActivityMs)}` : ''}` : `до ответа сервера через ${seconds(last.elapsedMs)}`
  const outcome = { recovered: 'повтор помог', 'turn-failed': 'ход упал с ошибкой', stopped: 'ход остановлен', unknown: 'журнал оборвался' }[episode.outcome]
  const codes = episodeCodes(episode).join(', ')
  const status = attempts.find(item => item.status)?.status
  const near = nearbyEvents(episode, win)
  return `  ${clock(episode.start, timeZone)} ${episode.model ?? 'модель ?'} · ${codes}${status ? ` HTTP ${status}` : ''} · ${plural(attempts.length, 'неудачная попытка', 'неудачные попытки', 'неудачных попыток')}, сбой ${seconds(outageMs(episode))} · ${phase} → ${outcome}${near.length ? ` · рядом: ${near.join(', ')}` : ''} [сессия ${episode.session}]`
}

/** Текст отчёта /netcheck. */
export function formatNetReport({ scan, net, win, meta = {}, hints = buildHints(scan, net, win), timeZone } = {}) {
  const now = meta.now ?? Date.now()
  const offset = -new Date(now).getTimezoneOffset() / 60
  const lines = [`Диагностика связи DSH с моделью · ${clock(now, timeZone)} (UTC${offset >= 0 ? '+' : ''}${offset})`]
  lines.push(`Версии: DSH ${meta.dsh ?? '?'}, DevDSH ${meta.bundle ?? '?'}, Node ${process.version}, ${process.platform} ${release()}`)
  lines.push('В отчёте нет ключей, текста переписки и файлов проекта.', '')
  const episodes = scan?.episodes ?? []
  lines.push(`1. Сбои запросов к модели за ${scan?.days ?? '?'} дн. (журналов сессий: ${scan?.read ?? 0} из ${scan?.files ?? 0})`)
  if (episodes.length === 0) lines.push('  Сбоев не найдено.')
  else {
    const attempts = episodes.flatMap(item => item.attempts)
    const count = outcome => episodes.filter(item => item.outcome === outcome).length
    lines.push(`  Неудачных попыток: ${attempts.length}; эпизодов: ${episodes.length}; повтор помог: ${count('recovered')}; ход упал: ${count('turn-failed')}; остановлено: ${count('stopped')}; журнал оборвался: ${count('unknown')}.`)
    const codeCount = new Map()
    for (const attempt of attempts) {
      const label = attempt.codes.length ? `${attempt.code} (${attempt.codes.join(', ')})` : attempt.code
      codeCount.set(label, (codeCount.get(label) ?? 0) + 1)
    }
    lines.push(`  Коды: ${[...codeCount].sort((a, b) => b[1] - a[1]).map(([code, n]) => `${code} — ${n}`).join('; ')}.`)
    const before = attempts.filter(item => item.phase === 'before-response')
    const stream = attempts.filter(item => item.phase === 'stream')
    lines.push(`  Когда рвётся: до ответа сервера — ${before.length} (медиана ${seconds(median(before.map(item => item.elapsedMs)))} от начала запроса); посреди ответа — ${stream.length} (медиана ${seconds(median(stream.map(item => item.elapsedMs)))} от начала, поток молчал перед обрывом ${seconds(median(stream.map(item => item.sinceActivityMs)))}).`)
    const failed = episodes.filter(item => item.outcome === 'turn-failed')
    lines.push(`  Длительность сбоя (от первой неудачи до удачного повтора или ошибки хода): медиана ${seconds(median(episodes.map(outageMs)))}, максимум ${seconds(Math.max(...episodes.map(outageMs)))}${failed.length ? `; у упавших ходов медиана ${seconds(median(failed.map(outageMs)))}` : ''}.`)
    const retries = episodes.map(item => item.maxRetries).filter(Number.isInteger)
    if (retries.length) lines.push(`  Политика повторов в журнале: до ${Math.max(...retries)} повторов.`)
    const hours = new Map()
    for (const item of episodes) { const h = new Date(item.start).getHours(); hours.set(h, (hours.get(h) ?? 0) + 1) }
    lines.push(`  По часам: ${[...hours].sort((a, b) => a[0] - b[0]).map(([h, n]) => `${String(h).padStart(2, '0')}ч — ${n}`).join(', ')}.`)
    const days = new Map()
    for (const item of episodes) { const d = clock(item.start, timeZone).slice(0, 5); days.set(d, (days.get(d) ?? 0) + 1) }
    lines.push(`  По дням: ${[...days].map(([d, n]) => `${d} — ${n}`).join(', ')}.`)
    lines.push('  Все найденные эпизоды:')
    for (const episode of episodes) {
      lines.push(formatEpisode(episode, win, timeZone))
      for (const attempt of episode.attempts) {
        const retry = attempt.retry === 0 ? 'первичный запрос' : Number.isInteger(attempt.retry) ? `повтор №${attempt.retry}` : 'номер повтора неизвестен'
        const phase = attempt.phase === 'stream' ? 'посреди ответа' : 'до первого ответа'
        lines.push(`    ${clock(attempt.time, timeZone)} ${attempt.model ?? episode.model ?? 'модель ?'} · ${retry} · ${attempt.code}${attempt.codes.length ? ` (${attempt.codes.join(', ')})` : ''}${attempt.status ? ` HTTP ${attempt.status}` : ''} · ${phase}, запрос ${seconds(attempt.elapsedMs)}${attempt.sinceActivityMs !== undefined ? `, поток молчал ${seconds(attempt.sinceActivityMs)}` : ''}`)
      }
    }
  }
  const turnErrors = scan?.turnErrors ?? []
  if (turnErrors.length) {
    lines.push('  Другие ошибки хода (не связь: ключ, модель, настройки):')
    for (const row of turnErrors) lines.push(`  ${clock(row.time, timeZone)} ${row.model ?? 'модель ?'} · ${row.code}${row.codes.length ? ` (${row.codes.join(', ')})` : ''} · ${row.message}`)
  }
  lines.push('', '2. Сеть сейчас')
  if (!net) lines.push('  Проверка сети не выполнялась.')
  else {
    lines.push(`  Сервер модели: ${net.host}; маршрут DSH: ${net.route.proxy ? `через прокси ${net.route.proxy}` : `напрямую${net.route.bypass ? ' (адрес в NO_PROXY)' : ''}`}.`)
    lines.push(`  Переменные: ${net.flags.envProxyNames.length ? net.flags.envProxyNames.join(', ') : 'прокси не заданы'}; NODE_EXTRA_CA_CERTS ${net.flags.extraCa ? 'задан' : 'нет'}; системные сертификаты Windows ${net.flags.systemCa ? 'включены' : 'не используются'}${net.flags.tlsCheckOff ? '; ПРОВЕРКА СЕРТИФИКАТОВ ОТКЛЮЧЕНА' : ''}.`)
    lines.push(net.dns.ok ? `  DNS: ${seconds(net.dns.ms)} → ${net.dns.addresses.map(ip => (ipKind(ip) === 'public' ? ip : `${ip} (${ipKind(ip) === 'fake-ip' ? 'подменный адрес VPN' : 'внутренний'})`)).join(', ')}` : `  DNS: ошибка ${net.dns.codes.join(', ') || 'без кода'} за ${seconds(net.dns.ms)}`)
    const t = net.tls
    if (t.ok) {
      lines.push(`  TCP+TLS (${t.via === 'proxy' ? 'через прокси' : 'напрямую'}): TCP ${seconds(t.tcpMs)}, TLS ${seconds(t.tlsMs)}, ${t.protocol ?? '?'}${t.alpn ? `, ${t.alpn}` : ''}; Node ${t.authorized ? 'доверяет сертификату' : `не доверяет сертификату (${t.authError ?? 'без кода'})`}.`)
      lines.push(`  Цепочка: ${t.chain.map(item => `${item.subject} ← ${item.issuer}`).join(' | ') || 'не получена'}`)
    } else lines.push(`  TCP+TLS (${t.via === 'proxy' ? 'через прокси' : 'напрямую'}): ошибка ${t.codes?.join(', ') || 'без кода'}${t.proxyStatus ? ` (прокси ответил ${t.proxyStatus})` : ''}${t.note ? `; ${t.note}` : ''} за ${seconds(t.ms)}.`)
    const rows = net.http.rows
    const ok = rows.filter(row => row.ok)
    lines.push(`  API (${net.http.url}, без ключа, ожидается 401): ${ok.length} из ${rows.length} ответили; ${rows.map(row => (row.ok ? `${row.status} за ${seconds(row.ms)}` : `ошибка ${row.codes.join(', ') || 'без кода'} за ${seconds(row.ms)}`)).join('; ')}.`)
    if (net.http.skewMs !== undefined) lines.push(`  Часы: расхождение с сервером ${seconds(Math.abs(net.http.skewMs))}.`)
  }
  lines.push('', '3. Windows')
  if (!win?.available) lines.push(win?.skipped ? '  Проверка не выполнялась.' : win?.failed ? '  Сведения Windows получить не удалось (PowerShell недоступен или ограничен).' : '  Не Windows: раздел пропущен.')
  else {
    lines.push(`  Прокси Windows (браузеры): ${win.proxy.enabled ? `включён ${win.proxy.server || '(адрес не задан)'}` : 'выключен'}${win.proxy.autoConfig ? `; автонастройка ${win.proxy.autoConfig}` : ''}${win.proxy.autoDetect ? '; автоопределение включено' : ''}. DSH системный прокси сам не использует.`)
    lines.push(`  Антивирус: ${win.antivirus.length ? win.antivirus.join(', ') : 'не определён'}.`)
    lines.push(`  Активные адаптеры: ${win.adapters.map(item => `${item.name} (${item.description}${item.virtual ? ', виртуальный' : ''})`).join('; ') || 'не определены'}.`)
    lines.push(`  Отключение адаптера ради экономии энергии разрешено: ${win.powerSave.length ? win.powerSave.join(', ') : 'нет'}.`)
    lines.push(`  За ${scan?.days ?? 7} дн.: сон ${win.sleep.length}, пробуждение ${win.wake.length}, потери сети ${win.netDown.length}, отключения Wi-Fi ${win.wlanDown.length}.`)
  }
  lines.push('', '4. Выводы')
  if (hints.length === 0) lines.push('  Явной причины не найдено. Пришлите отчёт в поддержку и укажите время, когда была ошибка.')
  for (const hint of hints) lines.push(`  • ${hint}`)
  return lines.join('\n')
}

function dshHome(env = process.env) {
  return env.DSH_HOME && env.DSH_HOME.trim() ? env.DSH_HOME.trim() : join(homedir(), '.dsh')
}

const stamp = ms => new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)

/** Полный прогон: журналы, сеть, Windows; отчёт пишется в `$DSH_HOME/logs/netcheck-*.txt`. */
export async function runNetCheck({ days = 7, env = process.env, home = dshHome(env), sessionsRoot = join(home, 'sessions'), now = Date.now(), skipNetwork = false, signal, meta = {}, probes = {} } = {}) {
  const [scan, net, win] = await Promise.all([
    (probes.scan ?? scanSessionFailures)({ sessionsRoot, days, now, signal }),
    skipNetwork ? undefined : (probes.network ?? probeNetwork)({ env, signal }).catch(error => ({ host: '?', route: {}, flags: { envProxyNames: [] }, dns: { ok: false, ms: 0, codes: errorCodes(error) }, tls: { ok: false, codes: ['PROBE'], ms: 0 }, http: { url: '', rows: [] } })),
    skipNetwork ? { available: false, skipped: true } : (probes.windows ?? probeWindows)({ days }),
  ])
  const text = formatNetReport({ scan, net, win, meta: { ...meta, now } })
  let file
  try {
    const dir = join(home, 'logs')
    await mkdir(dir, { recursive: true })
    file = join(dir, `netcheck-${stamp(now)}.txt`)
    await writeFile(file, `﻿${text}\n`, 'utf8')
  } catch { file = undefined }
  return { text, file, scan, net, win }
}

function textInput(invocation) {
  if (typeof invocation === 'string') return invocation
  if (typeof invocation?.rawInput === 'string') return invocation.rawInput
  if (typeof invocation?.input === 'string') return invocation.input
  return String(invocation?.input?.text ?? invocation?.text ?? '')
}

function versions() {
  try { return supportVersions() } catch { return { bundle: 'unknown', host: 'unknown' } }
}

export function apply(ctx) {
  const dispose = ctx.commands.register({
    name: 'netcheck',
    description: 'Диагностика связи с моделью: сбои за 7 дней из журналов сессий и проверка сети, отчёт в файл для поддержки',
    input: { hint: '[дней 1–30] [журнал — без проверки сети]' },
    recordInput: false,
    async handler(invocation) {
      const words = textInput(invocation).trim().toLowerCase().split(/\s+/).filter(Boolean)
      const days = Math.max(1, Math.min(30, Number(words.find(word => /^\d+$/.test(word))) || 7))
      const skipNetwork = words.some(word => ['журнал', 'log', 'logs', 'offline'].includes(word))
      try {
        const { bundle, host } = versions()
        const result = await runNetCheck({ days, skipNetwork, signal: invocation?.signal, meta: { dsh: host, bundle } })
        const tail = result.file ? `\n\nОтчёт сохранён: ${result.file}` : '\n\nСохранить отчёт в файл не удалось: скопируйте текст выше.'
        return { kind: 'success', text: `${result.text}${tail}` }
      } catch (error) {
        return { kind: 'error', text: `Диагностика не выполнена: ${cleanText(error?.message ?? error, 200)}` }
      }
    },
  })
  return () => { if (typeof dispose === 'function') dispose() }
}

export default { name, inject, apply }

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  const value = flag => { const index = args.indexOf(flag); return index >= 0 ? args[index + 1] : undefined }
  const { bundle, host } = versions()
  const home = value('--home') ?? dshHome()
  const result = await runNetCheck({ days: Number(value('--days')) || 7, home, sessionsRoot: value('--sessions') ?? join(home, 'sessions'), skipNetwork: args.includes('--offline'), meta: { dsh: host, bundle } })
  console.log(result.text)
  if (result.file) console.log(`\nОтчёт сохранён: ${result.file}`)
}
