import { constants, copyFileSync, existsSync, mkdirSync, realpathSync, symlinkSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { readdirSync, lstatSync, readlinkSync, unlinkSync } from 'node:fs'
import { parse, stringify } from 'yaml'
import { join, dirname, resolve, relative } from 'node:path'

const base = realpathSync.native(import.meta.dirname)
const root = resolve(base, '..')
const desktop = process.argv.includes('--desktop')
const profile = join(process.env.DSH_HOME, 'profiles', desktop ? 'desktop' : 'web')
const portable = existsSync(join(root, 'devdsh-portable.json'))
const marker = join(profile, '.devdsh-extensions')
const previous = existsSync(marker) ? readFileSync(marker, 'utf8').trim() : process.env.DEVDSH_PREVIOUS_EXTENSIONS
function link(directory, target) {
  const { name } = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8').trim())
  if (!/^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*$/i.test(name)) throw new Error('Invalid package name')
  const path = join(directory, 'node_modules', name)
  const current = lstatSync(path, { throwIfNoEntry: false })
  mkdirSync(dirname(path), { recursive: true })
  if (!current) return symlinkSync(target, path, 'junction')
  if (existsSync(path) && realpathSync.native(path) === realpathSync.native(target)) return
  const rel = relative(base, target)
  const old = current.isSymbolicLink() ? readlinkSync(path).replace(/^\\\\\?\\/, '') : ''
  // Only move junctions created for this same package in a previous DevDSH installation.
  if (!old || !/^(?:plugins|waves)[\\/]/.test(rel) ||
      !(directory === base && portable && old.toLowerCase().endsWith(join('local-dev', rel).toLowerCase()) ||
        previous && resolve(old).toLowerCase() === resolve(previous, rel).toLowerCase())) {
    throw new Error('Package conflict: ' + path)
  }
  unlinkSync(path)
  try {
    symlinkSync(target, path, 'junction')
  } catch (error) {
    symlinkSync(old, path, 'junction')
    throw error
  }
}

if (!portable) {
  for (const path of ['vendor/schemastery', 'packages/core/tools', 'packages/core/agent',
    'packages/core/session', 'packages/workspace/workspace', 'packages/llm/llm',
    'packages/typert/protocol', 'packages/client/connection', 'packages/skill/skill',
    'packages/subagent/subagent-acp', 'packages/skill/skill-filesystem', 'packages/llm/token-meter']) {
    link(base, join(root, path))
  }
  for (const name of ['cordis', 'dsh-storage-domain', 'dsh-commands', 'dsh-session-data', 'dsh-fs', 'dsh-session-store', 'dsh-scope', 'dsh-subagent', 'dsh-attachment',
    'dsh-home-paths', 'dsh-compaction-basic', 'dsh-api-session-controller', 'dsh-sandbox',
    'dsh-subprocess', 'dsh-win32-process', 'dsh-llm-retry', 'dsh-settings', 'dsh-typert-registry']) {
    link(base, join(root, 'node_modules/.pnpm/node_modules/@deepseek-ai', name))
  }
  link(base, join(root, 'node_modules/.pnpm/node_modules/node-pty'))
}
const waves = ['admin', 'dev', 'ui']
for (const wave of waves) {
  const dir = join(base, 'waves', wave)
  for (const folder of readdirSync(dir)) {
    const target = join(dir, folder)
    if (!existsSync(join(target, 'package.json'))) continue
    link(profile, target)
    if (['dsh-document', 'dsh-relay'].includes(folder)) link(base, target)
  }
}
for (const plugin of ['dsh-taskboard', 'dsh-agent-message', 'selection-ask', 'dsh-stream-rules',
  'dsh-openspec-workflow', 'dsh-plugin-atlassian', 'dsh-telegram',
  'dsh-llm-fallbacks', 'dsh-plugin-subscriptions', 'dsh-routing-suite', 'dsh-tokenledger',
  'dsh-quality-review', 'dsh-agent-compare', 'dsh-vision-router', 'dsh-context', 'dev-models', 'dev-memory', 'dev-teams', 'dev-project', 'dev-connect', 'dev-workspace']) {
  link(profile, join(base, 'plugins', plugin))
}
const fragments = ['plugins/dev-models/cordis.patch.yml', 'extra.patch.yml',
  'plugins/dev-teams/cordis.patch.yml', 'plugins/dev-memory/cordis.patch.yml',
  ...waves.map(wave => 'waves/' + wave + '/cordis.patch.yml'), 'waves/dev/dsh-freehand/cordis.patch.yml',
  'plugins/dev-project/cordis.patch.yml',
  'plugins/dev-connect/cordis.patch.yml', 'plugins/dev-workspace/cordis.patch.yml']
const patch = join(profile, desktop ? 'cordis.patch.yml' : 'devdsh.patch.yml')
const start = '# BEGIN DevDSH extensions'
const end = '# END DevDSH extensions'
const original = existsSync(patch) ? readFileSync(patch, 'utf8') : ''
const template = readFileSync(join(base, 'cordis.patch.yml'), 'utf8')
const initial = !original ? template : desktop || original.includes(start) || original.includes(end)
  ? original : template.trimEnd() + '\n' + original
const modelFile = join(process.env.DSH_HOME, 'devdsh-models.json')
const parts = fragments.map(file => readFileSync(join(base, file), 'utf8').trim())
const allowList = join(process.env.DSH_HOME, 'devdsh-extensions.json')
if (existsSync(allowList)) {
  const enabled = JSON.parse(readFileSync(allowList, 'utf8').trim())
  if (!Array.isArray(enabled) || enabled.some(id => typeof id !== 'string' || !/^dev-local-[a-z0-9-]+$/.test(id))) {
    throw Error('Expected a list of dev-local-* package names in ' + allowList)
  }
  const workspace = parse(parts.pop())
  const services = workspace[0].insert.find(entry => entry.id === 'dev-workspace-services')
  services.config = { extensions: [...new Set(enabled)] }
  parts.push(stringify(workspace).trim())
  const insert = []
  for (const id of new Set(enabled)) {
    const target = join(process.env.DSH_HOME, 'local-extensions', id)
    if (JSON.parse(readFileSync(join(target, 'package.json'), 'utf8').trim()).name !== id) throw Error('Unexpected package name: ' + id)
    link(profile, target)
    insert.push({ id, name: id })
  }
  if (insert.length) parts.push(stringify([{ insert }]).trim())
}
if (existsSync(modelFile)) {
  const { rootChain = [], roles = {} } = JSON.parse(readFileSync(modelFile, 'utf8').trim())
  const teamRoles = { development: 'writer', review: 'reviewer', research: 'researcher', planning: 'planner', testing: 'verifier' }
  const valid = value => typeof value === 'string' && /^[^\s/]+\/\S+$/.test(value)
  if (!Array.isArray(rootChain) || !rootChain.every(valid) || !roles || typeof roles !== 'object'
    || Array.isArray(roles) || Object.entries(roles).some(([key, route]) =>
      !(Object.hasOwn(teamRoles, key) || ['classification', 'search'].includes(key)) || !valid(route))) {
    throw new Error('Invalid role or provider/model in ' + modelFile)
  }
  const list = Object.entries(roles).filter(([key]) => Object.hasOwn(teamRoles, key))
    .map(([key, route]) => ({ id: teamRoles[key], chain: [route] }))
  parts[0] = stringify([{ insert: [
    { id: 'llm-fallbacks', name: 'dsh-llm-fallbacks', config: {
      enabled: true, rootChain, roles: { list, rules: [] }, presets: 'none', roleAutoMatch: false,
    } },
    { id: 'dev-model-orchestration', name: 'dev-models/model-orchestration', config: { roles } },
  ] }]).trim()
}
const generated = [start, ...parts, end].join('\n')
const first = initial.indexOf(start)
const last = initial.indexOf(end)
if ((first < 0) !== (last < 0) || first > last || first !== initial.lastIndexOf(start)
  || last !== initial.lastIndexOf(end)) throw new Error('Invalid DevDSH extension markers in ' + patch)
const updated = first < 0 ? generated + '\n' + initial : initial.slice(0, first) + generated + initial.slice(last + end.length)
if (original !== updated) {
  if (original) copyFileSync(patch, patch + '.' + Date.now() + '.bak', constants.COPYFILE_EXCL)
  const tmp = patch + '.' + randomUUID()
  writeFileSync(tmp, updated, { flag: 'wx', mode: 0o600 })
  renameSync(tmp, patch)
}
if (previous !== base || !existsSync(marker)) writeFileSync(marker, base, { mode: 0o600 })
