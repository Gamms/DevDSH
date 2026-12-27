/** Local, per-workspace JSONL records. Every persisted text field passes through the same redaction. */
import { createHash, randomUUID } from 'node:crypto'
import { appendFile, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { assertNoFollowAncestors } from '../../dev-workspace/lib/import-path-guard.js'

const DAY = 86_400_000
const MAX_BYTES = 5 * 1024 * 1024
const KINDS = new Set(['prompt', 'command', 'file', 'error', 'turn'])
const TOKEN = /\b(?:(?:sk|pk|rk|glpat)-[\w-]{12,}|gh[pousr]_\w{15,}|github_pat_\w{15,}|xox[abposr]-[\w-]{10,}|AKIA[A-Z0-9]{16}|eyJ[\w-]+\.[\w-]+\.[\w-]+|\d{8,10}:[\w-]{30,})/gu
const SETTING = /(?<![\p{L}\d_.-])(["']?)([\p{L}\d_.-]{0,80}(?:password|passwd|passphrase|pwd|token|secret|api[-_]?key|access[-_]?key|private[-_]?key|session[-_]?key|credentials?|authorization|cookie|пароль|токен|секрет)[\p{L}\d_.-]{0,80})\1(\s*[:=]\s*|\s+)("(?:[^"\\]|\\.)*(?:"|$)|'[^']*(?:'|$)|[^\s"',;&}]+)/giu

/** Redact before clipping to keep token and quoted-value matches intact.
 * @param value - Event text.
 * @returns A single line of at most 500 characters.
 */
export function maskSecrets(value) {
  const text = String(value ?? '')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gu, '***')
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/giu, '$1***@')
    .replace(/\b(Bearer|Basic|Digest|Token)\s+[a-z0-9._~+/=-]+/giu, '$1 ***')
    .replace(/\b((?:Set-)?Cookie|Authorization)\s*:\s*(?:"(?:[^"\\]|\\.)*"|'[^']*'|[^"'\r\n]+)/giu, '$1: ***')
    .replace(/\b(ConvertTo-SecureString\s+(?:-String\s+)?)(?:"[^"]*"|'[^']*'|\S+)/giu, '$1***')
    .replace(SETTING, '$1$2$1$3***')
    .replace(TOKEN, '***')
    .replace(/\s+/gu, ' ').trim()
  return text.length > 500 ? text.slice(0, 499) + '…' : text
}

function parseLine(line) {
  let row
  try { row = JSON.parse(line) }
  catch (_invalidLine) { return }
  if (!Number.isSafeInteger(row?.at) || row.at > 8.64e15 || !KINDS.has(row.kind) || typeof row.id !== 'string'
    || typeof row.sessionId !== 'string' || typeof row.text !== 'string'
    || (row.tool !== undefined && typeof row.tool !== 'string')) return
  return row
}

function page(rows, { cursor, since, before, kind, q, chat, limit = 50 }) {
  const entries = []
  const needle = String(q ?? '').trim().toLowerCase()
  const count = Math.min(200, Math.max(1, Math.trunc(limit) || 50))
  const start = cursor ? rows.findLastIndex(row => row.id === cursor) : rows.length
  for (let i = start - 1; i >= 0; i--) {
    const row = rows[i]
    if (row.at < since || row.at >= before || (kind && row.kind !== kind) || (chat && row.sessionId !== chat)) continue
    if (needle && !(row.text + ' ' + (row.tool ?? '')).toLowerCase().includes(needle)) continue
    if (entries.length === count) return { entries, next: entries.at(-1).id }
    entries.push(row)
  }
  return { entries, next: null }
}

/** Batch records per event-loop tick. Reads and disposal drain pending writes in order.
 * @param options - Profile home, clock and optional logger.
 * @returns Isolated journal operations under the supplied home directory.
 */
export function createProjectJournal({ home, now = Date.now, logger }) {
  const dir = join(home, 'project-journal')
  const pending = new Map()
  const queues = new Map()
  const checked = new Map()
  let scheduled, disposed = false

  function fileFor(root) {
    const path = resolve(root)
    const key = process.platform === 'win32' ? path.toLowerCase() : path
    return join(dir, createHash('sha256').update(key).digest('hex') + '.jsonl')
  }

  function serial(file, task) {
    const result = (queues.get(file) ?? Promise.resolve()).then(task)
    const completed = result.catch(error => {
      logger?.warn?.('Не удалось обновить журнал проекта (%s)', error.code ?? error.name)
    }).finally(() => {
      if (queues.get(file) === completed) queues.delete(file)
    })
    queues.set(file, completed)
    return result
  }

  async function compact(file, extra = '') {
    const missing = assertNoFollowAncestors(home, file, { allowMissing: true }).missing
    const original = missing ? '' : await readFile(file, 'utf8')
    const floor = now() - 30 * DAY
    const combined = original + extra
    const limit = Buffer.byteLength(combined) > MAX_BYTES ? MAX_BYTES * 0.8 : MAX_BYTES
    const lines = combined.split('\n')
    const rows = [], keep = []
    let bytes = 0
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]
      if (!line) continue
      const row = parseLine(line)
      if (!row || row.at < floor) continue
      bytes += Buffer.byteLength(line) + 1
      if (bytes > limit) break
      keep.push(line)
      rows.push(row)
    }
    const next = keep.length ? keep.reverse().join('\n') + '\n' : ''
    if (!next && !missing) await unlink(file)
    else if (next !== original) {
      const tmp = file + '.' + randomUUID() + '.tmp'
      await writeFile(tmp, next, { flag: 'wx', mode: 0o600 })
      try { await rename(tmp, file) }
      catch (error) {
        await unlink(tmp).catch(cleanup => logger?.warn?.('Не удалось удалить временный журнал (%s)', cleanup.code))
        throw error
      }
    }
    checked.set(file, now())
    return rows.reverse()
  }

  function flush(file) {
    const batch = pending.get(file)
    if (!batch) return queues.get(file)
    pending.delete(file)
    return serial(file, async () => {
      const missing = assertNoFollowAncestors(home, file, { allowMissing: true }).missing
      if (missing) await mkdir(dir, { recursive: true, mode: 0o700 })
      const extra = batch.join('')
      if (missing || !checked.has(file) || now() - checked.get(file) > DAY
        || (await stat(file)).size + Buffer.byteLength(extra) > MAX_BYTES) {
        await compact(file, extra)
      } else {
        await appendFile(file, extra, { mode: 0o600 })
      }
    })
  }

  function add(root, { at, sessionId, kind, tool, text, turn }) {
    if (disposed || !KINDS.has(kind) || !sessionId) return
    const time = Number.isSafeInteger(at) ? at : now()
    if (time < now() - 30 * DAY) return
    const row = { id: randomUUID(), at: time, sessionId, kind, text: maskSecrets(text) }
    if (tool) row.tool = maskSecrets(tool)
    if (Number.isSafeInteger(turn)) row.turn = turn
    const file = fileFor(root)
    if (!pending.has(file)) pending.set(file, [])
    pending.get(file).push(JSON.stringify(row) + '\n')
    scheduled ??= setImmediate(() => {
      scheduled = undefined
      for (const path of pending.keys()) void flush(path)
    })
  }

  async function read(root, filters = {}) {
    const file = fileFor(root)
    await flush(file)
    return serial(file, async () => page(await compact(file), filters))
  }

  async function sweep() {
    if (disposed || assertNoFollowAncestors(home, dir, { allowMissing: true }).missing) return
    for (const name of await readdir(dir)) {
      if (disposed) return
      if (!/^[0-9a-f]{64}\.jsonl$/u.test(name)) continue
      const file = join(dir, name)
      await serial(file, () => compact(file))
    }
  }

  async function dispose() {
    disposed = true
    clearImmediate(scheduled)
    for (const file of pending.keys()) void flush(file)
    await Promise.all(queues.values())
  }

  return { add, read, sweep, dispose, fileFor }
}
