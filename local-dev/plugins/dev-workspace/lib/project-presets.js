import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export const resolveDshHome = () => resolve(process.env.DSH_HOME || join(homedir(), '.dsh'))
export function sessionProjectRoot(target) {
  const cwd = target?.session?.header?.cwd ?? target?.header?.cwd ?? target?.cwd
  return cwd ? resolve(cwd) : undefined
}
const settings = new Map()
const defaults = Object.freeze({ preset: 'development', completionGate: false, verifyCommand: '' })
function file(root) {
  const path = resolve(root)
  const id = createHash('sha256').update(process.platform === 'win32' ? path.toLowerCase() : path).digest('hex')
  return join(resolveDshHome(), 'project-options', id + '.json')
}
export function options(root) {
  if (!root) return defaults
  const key = file(root)
  if (!settings.has(key)) {
    try { settings.set(key, Object.freeze({ ...defaults, ...JSON.parse(readFileSync(key, 'utf8')) })) }
    catch (error) { if (error.code !== 'ENOENT') throw error; settings.set(key, defaults) }
  }
  return settings.get(key)
}
export function update(root, change) {
  if (!root) throw Error('Выберите рабочую область')
  const value = Object.freeze({ ...options(root), ...change })
  if (!['general', 'development'].includes(value.preset)) throw Error('Используйте general или development')
  const path = file(root)
  mkdirSync(join(resolveDshHome(), 'project-options'), { recursive: true })
  const tmp = path + '.' + randomUUID()
  writeFileSync(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600 })
  renameSync(tmp, path)
  settings.set(path, value)
  return value
}
export function featuresFor(target) {
  const development = options(sessionProjectRoot(target)).preset === 'development'
  return { development, full: development, enhancements: true, memory: true, openspec: true }
}
