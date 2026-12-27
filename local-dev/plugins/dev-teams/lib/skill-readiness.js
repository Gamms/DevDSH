/** E27: dependency checks for bundled skills only; no user files or values in reports. */
import { accessSync, constants, existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { delimiter, isAbsolute, join, relative, resolve } from 'node:path'
import { parse } from 'yaml'

const metadataCache = new Map()
const within = (root, file) => { const rel = relative(root, file); return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel)) }
const values = value => value == null ? [] : Array.isArray(value) ? value : [value]
const toolMatches = (required, available) => available === required || available.endsWith(`__${required}`) || available.endsWith(`_${required}`)
const namesOf = tools => values(tools).map(tool => typeof tool === 'string' ? tool : tool?.name).filter(Boolean)

export function ownedSkillMetadata(skill, skillRoot) {
  const file = skill?.filePath ?? skill?.path ?? skill?.sourceInfo?.path
  if (!file || !skillRoot || !within(resolve(skillRoot), resolve(file))) return undefined
  try {
    if (!within(realpathSync(skillRoot), realpathSync(file))) return undefined
    const stat = statSync(file), key = `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`
    if (stat.size > 256 * 1024 || !stat.isFile()) return { error: 'метаданные навыка слишком велики или недоступны' }
    const cached = metadataCache.get(file)
    if (cached?.key === key) return cached.value
    const source = readFileSync(file, 'utf8').replace(/^\uFEFF/u, '')
    const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(source)
    const value = match ? parse(match[1], { maxAliasCount: 0 }) ?? {} : {}
    if (typeof value !== 'object' || Array.isArray(value)) throw new Error('frontmatter')
    metadataCache.set(file, { key, value })
    if (metadataCache.size > 512) metadataCache.delete(metadataCache.keys().next().value)
    return value
  } catch { return { error: 'не удалось прочитать метаданные навыка' } }
}

function binaryPresent(name, options) {
  if (typeof name !== 'string' || !/^[\w./\\:+-]+$/u.test(name) || name.includes('..')) return false
  const env = options.env ?? process.env
  const dirs = [join(options.bundleRoot, 'node_modules', '.bin'), ...(options.binDirs ?? []), ...String(env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)]
  const paths = name.includes('/') || name.includes('\\') || isAbsolute(name) ? [resolve(options.bundleRoot, name)] : dirs.map(dir => join(dir, name))
  const extensions = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat', '.com'] : ['']
  return paths.some(path => extensions.some(ext => {
    try { if (!statSync(path + ext).isFile()) return false; accessSync(path + ext, process.platform === 'win32' ? constants.F_OK : constants.X_OK); return true } catch { return false }
  }))
}

export function skillReadiness(skill, options = {}) {
  const metadata = ownedSkillMetadata(skill, options.skillRoot)
  if (metadata === undefined) return { name: skill.name, managed: false, status: 'available', visible: true, reasons: [] }
  const reasons = [], tools = namesOf(options.tools), env = options.env ?? process.env
  const add = (kind, dependency, status, reason) => reasons.push({ kind, dependency, status, reason })
  if (metadata.error) add('metadata', '', 'unavailable', metadata.error)
  const required = Array.isArray(metadata.requires) ? { bins: metadata.requires } : metadata.requires ?? {}
  for (const bin of values(required.bins)) if (!binaryPresent(bin, options)) add('bin', String(bin), 'unavailable', `не найдена программа ${bin}`)
  for (const key of values(required.env)) {
    if (typeof key !== 'string' || !/^[A-Z_][A-Z0-9_]*$/u.test(key)) { add('env', '', 'unavailable', 'некорректное имя обязательного параметра'); continue }
    if (!String(env[key] ?? '').trim()) add('env', key, 'unavailable', `не задан параметр ${key}`)
  }
  for (const tool of values(required.mcp)) {
    if (typeof tool !== 'string' || !/^[\w.-]+$/u.test(tool)) { add('mcp', '', 'unavailable', 'некорректное имя MCP-инструмента'); continue }
    if (values(options.disabledTools).some(name => toolMatches(tool, name))) add('mcp', tool, 'unavailable', `MCP ${tool} отключён настройкой`)
    else if (!tools.some(name => toolMatches(tool, name))) {
      const known = options.mcpVerified === true
      add('mcp', tool, known ? 'unavailable' : 'unverified', known ? `MCP ${tool} недоступен после проверки` : `MCP ${tool} ещё не проверен`)
    }
  }
  for (const tool of values(metadata.fallback_for_tools)) {
    if (typeof tool === 'string' && tools.some(name => toolMatches(tool, name))) add('fallback', tool, 'unavailable', `резервный навык скрыт: доступен инструмент ${tool}`)
  }
  const status = reasons.some(row => row.status === 'unavailable') ? 'unavailable' : reasons.length ? 'unverified' : 'available'
  return { name: skill.name ?? metadata.name, managed: true, status, visible: status !== 'unavailable', reasons }
}

export function filterReadySkills(skills, options) {
  const rows = skills.map(skill => skillReadiness(skill, options))
  return { skills: skills.filter((_skill, index) => rows[index].visible), rows }
}

export function inspectBundledSkills(options = {}) {
  try {
    return filterReadySkills(readdirSync(options.skillRoot, { withFileTypes: true }).filter(entry => entry.isDirectory() && existsSync(join(options.skillRoot, entry.name, 'SKILL.md'))).map(entry => ({ name: entry.name, filePath: join(options.skillRoot, entry.name, 'SKILL.md') })), options).rows
  } catch { return [{ name: 'каталог навыков', managed: true, status: 'unverified', visible: true, reasons: [{ reason: 'каталог не проверен' }] }] }
}

export function formatSkillReadiness(rows) {
  const attention = rows.filter(row => row.managed && row.status !== 'available')
  return attention.length ? ['Зависимости навыков:', ...attention.map(row => `  ${row.name}: ${row.status === 'unavailable' ? 'скрыт' : 'не проверен'} — ${row.reasons.map(reason => reason.reason).join('; ')}`)].join('\n') : 'Зависимости навыков: доступны'
}
