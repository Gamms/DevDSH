/**
 * Host half of the session full-text search panel.
 *
 * The panel's first pass goes through the official `sessions.search` gateway:
 * that keeps the index reconciled and returns one best match per session. What
 * it cannot do is show *every* matching message of a session — the gateway
 * collapses results per session and never exposes event rows. This module fills
 * that gap with one same-origin route that reads the very same FTS index
 * (`persisted_docs`) read-only, which costs a few milliseconds per query instead
 * of a reconcile pass per session.
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const ROUTE = '/api/ssv-search'
const VERSION = 1

/** Message rows are what a reader recognises; tool rows are opt-in (path/command hunting). */
const MESSAGE_TYPES = ['user/message', 'assistant/message']
const TOOL_TYPES = ['tool/call', 'tool/result']

/** `highlight()`/`snippet()` markers; `query.ts` FTS_HIGHLIGHT_START/_END use the same pair. */
const MARK_START = '\uFDD0'
const MARK_END = '\uFDD1'

// DSH R490: hits — общий предел совпадений в одном ответе (поиск в чате берёт до 1000, панель — 40 × 12).
const LIMITS = { ids: 40, perSession: 1000, query: 200, tokenCount: 8, sessions: 200, hits: 2000 }

/** DSH R490: shortest token searched as a word prefix. */
const MIN_PREFIX = 3

/**
 * DSH R490: тот же порядок, что у dshHomePath ядра (dsh-home-paths): $DSH_HOME без пробелов по краям,
 * иначе ~/.dsh. Строка session-query-sqlite в cordis.patch.yml DevDSH кладёт индекс туда же.
 * @returns {string}
 */
function dshHome() {
  const configured = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : ''
  return configured.length > 0 ? configured : join(homedir(), '.dsh')
}

/** @returns {string} absolute path of the session-query index this deployment uses. */
export function indexPath() {
  const configured = process.env.DSH_SESSION_QUERY_DB
  if (typeof configured === 'string' && configured.length > 0) return configured
  const home = dshHome()
  return join(home, 'session-query.sqlite')
}

/**
 * Neutralise the reserved markers and NUL so caller text stays inert inside
 * both the MATCH expression and the stored document text.
 * @param {string} text
 * @returns {string}
 */
function sanitize(text) {
  return String(text)
    .replaceAll('\0', '\uFFFD')
    .replaceAll(MARK_START, '\uFFFD')
    .replaceAll(MARK_END, '\uFFFD')
}

/**
 * One quoted phrase per whitespace-separated token, ANDed together. The gateway
 * quotes the whole query as a single phrase, so "演示 文稿" only matches when the
 * two words are adjacent; splitting the tokens is what a reader expects from a
 * search box.
 * @param {string} query
 * @returns {string | null} FTS5 expression, or null when nothing tokenizable remains.
 */
function matchExpression(query, prefix = false) {
  const tokens = sanitize(query)
    .trim()
    .split(/\s+/u)
    .filter((token) => token.length > 0)
    .slice(0, LIMITS.tokenCount)
  if (tokens.length === 0) return null
  // prefix=true 时每个词编成 '"symbo"*' —— FTS5 的前缀查询，能命中 symbol / symbolic。
  // DSH R490: в русском слово меняет окончание («справочник» → «справочника»), поэтому слова
  // от MIN_PREFIX символов сразу ищутся по началу; короткие — целиком, чтобы «на*» не тянуло весь индекс.
  const wrap = (token) => `"${token.replaceAll('"', '""')}"${prefix && [...token].length >= MIN_PREFIX ? '*' : ''}`
  return tokens.map(wrap).join(' AND ')
}

const WORD = /[\p{L}\p{N}\p{Co}]+/gu
const SNIPPET_WORDS = 24

/**
 * DSH R490: слова запроса для подсветки — так же, как их делит unicode61 и как их ищет
 * matchExpression (от MIN_PREFIX символов — по началу слова, короче — целиком).
 * @param {string} query
 * @returns {Array<{ value: string, prefix: boolean }>}
 */
function snippetTerms(query) {
  const tokens = sanitize(query).trim().split(/\s+/u).filter((token) => token.length > 0).slice(0, LIMITS.tokenCount)
  return tokens.flatMap((token) => {
    const prefix = [...token].length >= MIN_PREFIX
    return [...token.matchAll(WORD)].map((match) => ({ value: match[0].toLowerCase(), prefix }))
  })
}

/**
 * DSH R490: сниппет вокруг первого совпадения с теми же метками, что у FTS5 snippet()
 * (до SNIPPET_WORDS слов, «…» по краям). snippet() FTS5 заново разбирает документ под
 * каждое совпадение и на частом слове занимал ~0,4 мс на строку (480 строк панели — 240 мс).
 * @param {string} text
 * @param {Array<{ value: string, prefix: boolean }>} terms
 * @returns {string}
 */
function buildSnippet(text, terms) {
  const words = [...text.matchAll(WORD)]
  if (words.length === 0) return text.slice(0, 200)
  const isHit = (word) => {
    const lower = word.toLowerCase()
    return terms.some((term) => (term.prefix ? lower.startsWith(term.value) : lower === term.value))
  }
  let first = words.findIndex((match) => isHit(match[0]))
  if (first < 0) first = 0
  let start = Math.max(0, first - Math.floor(SNIPPET_WORDS / 2))
  const end = Math.min(words.length, start + SNIPPET_WORDS)
  start = Math.max(0, end - SNIPPET_WORDS)
  let out = start > 0 ? '…' : ''
  let cursor = words[start].index
  for (let index = start; index < end; index += 1) {
    const match = words[index]
    out += text.slice(cursor, match.index)
    out += isHit(match[0]) ? `${MARK_START}${match[0]}${MARK_END}` : match[0]
    cursor = match.index + match[0].length
  }
  return end < words.length ? `${out}…` : out
}

/**
 * @param {boolean} includeTools
 * @returns {{ sql: string, params: string[] }} type/surface predicate.
 */
function scopePredicate(includeTools) {
  const types = includeTools ? [...MESSAGE_TYPES, ...TOOL_TYPES] : MESSAGE_TYPES
  return {
    sql: ` AND type IN (${types.map(() => '?').join(', ')}) AND surface IN ('current', 'log-only')`,
    params: types,
  }
}

/** @type {{ db: unknown } | { failure: string } | null} */
let connection = null

/**
 * Open the index once and keep the read-only handle. The host owns the writer,
 * so a second read-only connection is safe (WAL) and stays cheap.
 * @returns {Promise<{ db: any } | { failure: string }>}
 */
async function connect() {
  if (connection !== null && 'db' in connection) return connection
  // DSH R490: индекс создаётся при первом поиске ядра. Пока файла нет, ответ 503 и повтор
  // при следующем запросе, а не запомненная навсегда ошибка (иначе Ctrl+F до первого поиска
  // в панели отключал переход по истории до перезапуска).
  if (!existsSync(indexPath())) return { failure: 'index-not-built' }
  try {
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(indexPath(), { readOnly: true })
    connection = { db }
  } catch (error) {
    return { failure: error instanceof Error ? error.message : String(error) }
  }
  return connection
}

/** DSH R490: close the read-only handle when the plugin is switched off. */
function disconnect() {
  const current = connection
  connection = null
  if (current !== null && 'db' in current) {
    try { current.db.close() } catch (_) { /* already closed */ }
  }
}

/** @param {number} value @returns {boolean} */
function isIndex(value) {
  return Number.isSafeInteger(value) && value >= 0
}

/**
 * @param {URL} url
 * @param {{ db: any }} handle
 */
function collect(url, handle) {
  const { db } = handle
  const query = (url.searchParams.get('q') ?? '').trim()
  if (query.length === 0) return { version: VERSION, query: '', mode: 'exact', counts: {}, hits: [] }
  if ([...query].length > LIMITS.query) return { error: 'query-too-long', max: LIMITS.query }
  const exact = matchExpression(query, false)
  if (exact === null) return { version: VERSION, query, mode: 'exact', counts: {}, hits: [] }
  const prefix = matchExpression(query, true)

  const ids = (url.searchParams.get('ids') ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id.length > 0)
    .slice(0, LIMITS.ids)
  const includeTools = url.searchParams.get('tools') === '1'
  const requested = Number(url.searchParams.get('perSession') ?? '3')
  const perSession = isIndex(requested) ? Math.min(Math.max(requested, 1), LIMITS.perSession) : 3
  const scope = scopePredicate(includeTools)
  const startedAt = Date.now()
  const terms = snippetTerms(query)

  /**
   * One pass over the index with one FTS expression. Without `ids` the pass also
   * discovers which sessions match, so the panel can fall back to a prefix search
   * when the exact-token gateway returned nothing.
   *
   * DSH R490: прежде на каждый чат шли два отдельных MATCH по всему индексу (подсчёт и
   * совпадения), и частое слово на 200 чатах занимало ~5 с. Теперь один MATCH без сниппетов
   * даёт все совпадения, отбор по чатам — в памяти, а сниппеты строятся только для
   * отобранных строк (второй MATCH с rowid IN). Порядок и поля ответа прежние.
   */
  const pass = (expression, mode) => {
    const idFilter = ids.length > 0 ? ` AND session_id IN (${ids.map(() => '?').join(', ')})` : ''
    let rows
    try {
      rows = db
        .prepare(`SELECT rowid AS id, session_id AS sid, seq FROM persisted_docs WHERE persisted_docs MATCH ?${scope.sql}${idFilter}`)
        .all(expression, ...scope.params, ...ids)
    } catch (error) {
      throw Object.assign(new Error(error instanceof Error ? error.message : String(error)), { stage: 'query' })
    }
    /** @type {Map<string, Array<{ id: number, seq: number }>>} */
    const bySession = new Map()
    for (const row of rows) {
      const sid = String(row.sid)
      let list = bySession.get(sid)
      if (list === undefined) bySession.set(sid, (list = []))
      list.push({ id: Number(row.id), seq: Number(row.seq) })
    }
    /** @type {Record<string, number>} */
    const counts = {}
    const targets = ids.length > 0
      ? ids
      : [...bySession.keys()]
        .sort((a, b) => bySession.get(b).length - bySession.get(a).length || (a < b ? -1 : a > b ? 1 : 0))
        .slice(0, LIMITS.sessions)
    /** @type {Array<{ sessionId: string, id: number, seq: number }>} */
    const kept = []
    for (const sessionId of targets) {
      const list = bySession.get(sessionId) ?? []
      counts[sessionId] = list.length
      list.sort((a, b) => b.seq - a.seq)
      for (const row of list.slice(0, perSession)) {
        if (kept.length >= LIMITS.hits) break
        kept.push({ sessionId, id: row.id, seq: row.seq })
      }
    }
    /** @type {Map<number, Record<string, unknown>>} */
    const details = new Map()
    try {
      // Текст берётся по rowid (без второго MATCH), сниппет строится сразу и текст отпускается.
      for (let start = 0; start < kept.length; start += 500) {
        const chunk = kept.slice(start, start + 500)
        const found = db
          .prepare(`SELECT rowid AS id, text, type, time, surface FROM persisted_docs WHERE rowid IN (${chunk.map(() => '?').join(', ')})`)
          .all(...chunk.map((row) => row.id))
        for (const row of found) {
          details.set(Number(row.id), { type: row.type, time: row.time, surface: row.surface, snippet: buildSnippet(String(row.text ?? ''), terms) })
        }
      }
    } catch (error) {
      throw Object.assign(new Error(error instanceof Error ? error.message : String(error)), { stage: 'query' })
    }
    /** @type {Array<Record<string, unknown>>} */
    const hits = []
    for (const row of kept) {
      const detail = details.get(row.id)
      if (detail === undefined) continue
      hits.push({
        sessionId: row.sessionId,
        seq: row.seq,
        type: String(detail.type),
        time: Number(detail.time ?? 0),
        surface: String(detail.surface ?? ''),
        snippet: String(detail.snippet ?? ''),
      })
    }
    return { mode, counts, hits }
  }

  let result
  try {
    // DSH R490: одна выборка по началу слов (см. matchExpression) вместо «целое слово, потом начало»:
    // иначе «справочник» не находил чат, где есть только «справочника».
    result = pass(prefix, prefix === exact ? 'exact' : 'prefix')
  } catch (error) {
    return { error: 'query-failed', message: error instanceof Error ? error.message : String(error) }
  }
  return {
    version: VERSION,
    query,
    mode: result.mode,
    tookMs: Date.now() - startedAt,
    counts: result.counts,
    hits: result.hits,
  }
}

/** @returns {string} absolute path of the workspace registry that records archived sessions. */
function registryPath() {
  const home = dshHome()
  return join(home, 'storages', 'workspace.json')
}

/** @returns {string[]} ids the workspace registry marks archived (any nesting depth). */
async function archivedIds() {
  const ids = new Set()
  try {
    const { readFile } = await import('node:fs/promises')
    const raw = await readFile(registryPath(), 'utf8')
    JSON.parse(raw, (key, value) => {
      if (key === 'archivedSessionIds' && Array.isArray(value)) {
        for (const id of value) if (typeof id === 'string') ids.add(id)
      }
      return value
    })
  } catch (_) {
    /* no registry yet, or unreadable: report an empty set instead of failing the call */
  }
  return [...ids]
}

/**
 * Which ids the panel should treat as "child" and "archived". Both facts exist on
 * the host only: child sessions are `persisted_sessions` rows with a parent, and
 * archived ids live in the workspace registry rather than the index.
 * @param {{ db: any }} handle
 */
async function state(handle) {
  const { db } = handle
  let subagent = []
  try {
    subagent = db
      .prepare("SELECT id FROM persisted_sessions WHERE parent_session IS NOT NULL AND parent_session <> ''")
      .all()
      .map((row) => String(row.id))
  } catch (_) {
    /* older schema without the column: treat every session as top-level */
  }
  return { version: VERSION, subagent, archived: await archivedIds() }
}

/**
 * @param {URL} url
 * @param {{ db: any }} handle
 */
function health(url, handle) {
  const { db } = handle
  let documents = 0
  try {
    documents = Number(db.prepare('SELECT count(*) AS n FROM persisted_docs').get()?.n ?? 0)
  } catch (error) {
    return { ok: false, version: VERSION, db: indexPath(), message: error instanceof Error ? error.message : String(error) }
  }
  return { ok: true, version: VERSION, db: indexPath(), documents }
}

export function apply(ctx) {
  ctx.effect(() => disconnect, 'session-search-view: index handle')
  ctx.inject(['connection'], scope => {
    for (const endpoint of ['health', 'state', 'events']) {
      scope.connection.fetch.register({
        path: ROUTE + '/' + endpoint, methods: ['GET'], requestBody: 'buffered',
        async fetch(request) {
          const respond = (status, data) => Response.json(data, { status, headers: { 'cache-control': 'no-store' } })
          try {
            const url = new URL(request.url)
            const handle = await connect()
            if (endpoint === 'state' && handle.failure === 'index-not-built') {
              return respond(200, { version: VERSION, subagent: [], archived: await archivedIds() })
            }
            if (endpoint === 'events' && handle.failure === 'index-not-built') {
              return respond(200, { version: VERSION, query: url.searchParams.get('q') ?? '', mode: 'exact', counts: {}, hits: [] })
            }
            if ('failure' in handle) return respond(503, { error: 'index-unavailable', message: handle.failure })
            if (endpoint === 'health') return respond(200, health(url, handle))
            if (endpoint === 'state') return respond(200, await state(handle))
            const payload = collect(url, handle)
            return respond('error' in payload ? 400 : 200, payload)
          } catch (error) {
            return respond(500, { error: 'search-failed', message: error.message })
          }
        },
      })
    }
  })
}
