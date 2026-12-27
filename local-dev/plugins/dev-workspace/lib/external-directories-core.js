// Session-only read grants. Native filesystem owns bounded I/O; the existing
// no-follow guard owns lexical/canonical identity, including Windows junctions.
import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, matchesGlob, parse, relative, resolve, sep } from 'node:path'
import { assertNoFollowAncestors, sameAncestorChain, sameResolvedPath } from './import-path-guard.js'
import { classifyToolName, extractToolTargets } from '../../dev-teams/lib/mode-core.js'

const sessions = new Map()
const parents = new Map(), cleared = new Set()
const blockedDirectories = new Set(['.git', '.pi', '.dsh', '.devdsh', '.freehand', '.agents', '.claude', '.cursor', 'profiles', 'node_modules'])
const blockedNames = /^(?:\.dev\.env|\.env(?:\..*)?|auth\.json|credentials(?:\..*)?|secrets?(?:\..*)?|[^/]+\.1cd|[^/]+\.(?:pem|key|pfx|p12))$/iu
const key = (cwd, id) => id ? `${resolve(cwd)}\0${id}` : ''
function effectiveDirectories(sessionKey, visited = new Set()) {
  if (!sessionKey || visited.has(sessionKey) || visited.size >= 16) return []
  visited.add(sessionKey)
  const rows = (sessions.get(sessionKey) ?? []).map(row => ({ ...row }))
  if (!cleared.has(sessionKey)) for (const row of effectiveDirectories(parents.get(sessionKey), visited)) {
    if (rows.length >= 8) break
    if (!rows.some(local => sameResolvedPath(local.path, row.path))) rows.push({ ...row, id: 'p' + row.id })
  }
  return rows
}
export const externalDirectories = (cwd, id) => effectiveDirectories(key(cwd, id))
export function inheritExternalDirectories(cwd, id, parentCwd, parentId) {
  const current = key(cwd, id), parent = key(parentCwd, parentId)
  if (!current || !parent || current === parent || cleared.has(current)) return
  const visited = new Set([current]); let cursor = parent
  while (cursor) {
    if (visited.has(cursor) || visited.size >= 16) return
    visited.add(cursor); cursor = parents.get(cursor)
  }
  parents.set(current, parent)
}
export function clearExternalDirectories(cwd, id) {
  const current = key(cwd, id)
  sessions.delete(current); parents.delete(current); cleared.add(current)
}
export function forgetExternalDirectories(cwd, id) {
  const current = key(cwd, id)
  sessions.delete(current); parents.delete(current); cleared.delete(current)
}
export const inside = (root, file) => { const rel = relative(root, file); return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)) }
export function externalDirectoryStatus(cwd, id) {
  const roots = externalDirectories(cwd, id)
  return roots.length ? `Внешние папки, только чтение: ${roots.map(row => `[${row.id}] ${row.path}`).join('; ')}` : 'Внешние папки: не подключены.'
}
export function protectedExternalPath(file) {
  return String(file).replaceAll('\\', '/').split('/').filter(Boolean).some(part => part !== '.' && (part === '..' || blockedDirectories.has(part.toLowerCase()) || /^\.dsh-/iu.test(part) || blockedNames.test(part) || /[. ]$|:|\0/u.test(part)))
}
export function addExternalDirectory(cwd, id, input) {
  if (!id) throw new Error('Сначала выберите сессию.')
  let raw = String(input).trim().replace(/^(["'])([\s\S]*)\1$/u, '$2')
  if (raw === '~' || /^[~][\\/]/u.test(raw)) raw = join(homedir(), raw.slice(2))
  if (!raw || /^(?:\\\\|\/\/|[a-z]:[^\\/])/iu.test(raw) || raw.includes('\0')) throw new Error('Нужен обычный локальный путь папки.')
  const path = resolve(cwd, raw)
  if (protectedExternalPath(relative(parse(path).root, path))) throw new Error('Профили, служебные каталоги и секреты нельзя подключить.')
  assertNoFollowAncestors(parse(path).root, path)
  const project = realpathSync.native(cwd)
  if (inside(project, path) || inside(path, project)) throw new Error('Выберите отдельную папку вне проекта, не содержащую проект.')
  if (!lstatSync(path).isDirectory()) throw new Error('Нужна папка.')
  const rows = externalDirectories(cwd, id), existing = rows.find(row => sameResolvedPath(row.path, path))
  if (existing) return existing
  if (rows.length >= 8) throw new Error('Можно подключить до восьми внешних папок.')
  const current = key(cwd, id), own = sessions.get(current) ?? []
  const row = { id: String(own.length + 1), path }
  sessions.set(current, [...own, row]); return row
}
function pathFor(cwd, id, directory, file = '.') {
  const root = externalDirectories(cwd, id).find(row => row.id === String(directory))
  if (!root) throw new Error('Папка не подключена в этой сессии. Пользователь: /add-dir <путь>.')
  if (typeof file !== 'string' || isAbsolute(file) || protectedExternalPath(file)) throw new Error('Запрещённый путь внешнего источника.')
  const path = resolve(root.path, file)
  return { root, path, chain: assertNoFollowAncestors(root.path, path).ancestors }
}
async function targetFor(fs, cwd, id, directory, file, signal) {
  signal?.throwIfAborted()
  const info = pathFor(cwd, id, directory, file), target = await fs.resolve(info.path, { cwd, signal })
  if (!sameResolvedPath(fs.processPath(target), info.path)) throw new Error('Внешний источник изменился.')
  if (!sameAncestorChain(info.chain, assertNoFollowAncestors(info.root.path, info.path).ancestors)) throw new Error('Внешний источник изменился.')
  return { ...info, target }
}
function unchanged(info) {
  if (!sameAncestorChain(info.chain, assertNoFollowAncestors(info.root.path, info.path).ancestors)) throw new Error('Внешний источник изменился во время чтения.')
}
export async function readExternalFile(fs, cwd, id, directory, file, { offset = 1, limit = 200, signal } = {}) {
  if (!Number.isInteger(offset) || offset < 1 || !Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('offset — от 1; limit — от 1 до 1000 строк.')
  const info = await targetFor(fs, cwd, id, directory, file, signal)
  const raw = await fs.readBytes(info.target, signal, 2 * 1024 * 1024)
  unchanged(info)
  if (raw.includes(0)) throw new Error('Бинарный файл не читается как текст.')
  const lines = new TextDecoder('utf-8', { fatal: true }).decode(raw).split(/\r?\n/u), start = Math.max(0, offset - 1)
  const text = lines.slice(start, start + Math.min(limit, 1000)).map((line, index) => `${start + index + 1}: ${line}`).join('\n')
  return { path: info.path, offset: start + 1, totalLines: lines.length, text: text.slice(0, 50000), truncated: text.length > 50000 || start + limit < lines.length }
}
export async function findExternalFiles(fs, cwd, id, directory, pattern = '**/*', signal) {
  if (typeof pattern !== 'string' || pattern.length > 1000) throw new Error('Некорректная маска.')
  const pending = ['.'], files = []; let visited = 0, truncated = false
  while (pending.length && !truncated) {
    const parent = pending.pop(), info = await targetFor(fs, cwd, id, directory, parent, signal)
    const entries = await fs.listDir(info.target, signal); unchanged(info)
    for (const entry of entries) {
      if (++visited > 10000) { truncated = true; break }
      const file = parent === '.' ? entry.name : `${parent}/${entry.name}`
      if (protectedExternalPath(file)) continue
      try { pathFor(cwd, id, directory, file) } catch { continue }
      if (entry.type === 'directory') pending.push(file)
      else if (entry.type === 'file' && (matchesGlob(file, pattern) || !pattern.includes('/') && matchesGlob(entry.name, pattern))) files.push(file)
      if (files.length >= 1000) { truncated = true; break }
    }
  }
  return { files, truncated }
}
export async function grepExternalFiles(fs, cwd, id, directory, query, pattern, signal) {
  if (!query || query.length > 2000) throw new Error('Нужна строка поиска до 2000 символов.')
  const found = await findExternalFiles(fs, cwd, id, directory, pattern, signal), matches = []; let scannedBytes = 0, skipped = 0, truncated = found.truncated
  for (const file of found.files) {
    signal?.throwIfAborted()
    const info = await targetFor(fs, cwd, id, directory, file, signal), stat = await fs.stat(info.target, signal)
    if (!stat || stat.size > 2 * 1024 * 1024) { skipped++; continue }
    if ((scannedBytes += stat.size) > 16 * 1024 * 1024) { truncated = true; break }
    let raw; try { raw = await fs.readBytes(info.target, signal, 2 * 1024 * 1024); unchanged(info) } catch (error) { if (signal?.aborted) throw error; skipped++; continue }
    if (raw.includes(0)) { skipped++; continue }
    const lines = raw.toString('utf8').split(/\r?\n/u)
    for (let n = 0; n < lines.length; n++) if (lines[n].includes(query)) {
      matches.push({ path: file, line: n + 1, text: lines[n].slice(0, 500) })
      if (matches.length >= 100) { truncated = true; break }
    }
    if (matches.length >= 100) break
  }
  return { matches, truncated, skipped }
}
// This is the structured tool boundary, not an OS sandbox for arbitrary code.
export function externalToolDenial(exec) {
  const cwd = exec?.agent?.session?.header?.cwd, id = exec?.agent?.session?.id
  if (!cwd || !id || String(exec.name).startsWith('dev_external_')) return undefined
  const roots = externalDirectories(cwd, id)
  if (!roots.length) return undefined
  const kind = classifyToolName(exec.name, exec.arguments), targets = extractToolTargets(exec.arguments)
  const protectedTarget = file => {
    const absolute = resolve(cwd, file)
    let parent = absolute
    while (!existsSync(parent) && dirname(parent) !== parent) parent = dirname(parent)
    let canonical
    try { canonical = resolve(realpathSync.native(parent), relative(parent, absolute)) } catch { canonical = absolute }
    return roots.some(row => [absolute, canonical].some(path => inside(row.path, path) || inside(path, row.path)))
  }
  if (kind === 'write' || kind === 'mutator') for (const file of targets) {
    if (protectedTarget(file)) return 'Подключённая внешняя папка доступна только для чтения; запись запрещена, включая ссылки и подтверждённые вызовы.'
  }
  if (kind === 'shell') {
    const text = JSON.stringify(exec.arguments ?? {}).replaceAll('\\\\', '/').replaceAll('\\', '/').toLowerCase()
    // Check explicit paths, including a relative/junction alias; do not claim
    // that string inspection confines arbitrary programs to a filesystem root.
    const command = String(exec.arguments?.command ?? exec.arguments?.code ?? '')
    const tokens = [...command.matchAll(/"([^"]+)"|'([^']+)'|([^\s;|<>]+)/gu)].map(m => m[1] ?? m[2] ?? m[3]).filter(value => /[\\/]/u.test(value))
    if (roots.some(row => text.includes(row.path.replaceAll('\\', '/').toLowerCase())) || [...targets, ...tokens].some(protectedTarget)) return 'Для подключённых папок используйте dev_external_read/find/grep; shell не получает доступ через /add-dir.'
  }
  return undefined
}
