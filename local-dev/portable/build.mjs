import { createRequire } from 'node:module'
import { join, resolve, dirname, relative } from 'node:path'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, copyFileSync, writeFileSync, lstatSync } from 'node:fs'
import { inventory, validId, sha256, windowsHelpers } from './release.mjs'

const root = resolve(import.meta.dirname, '../..')
const desktop = join(root, 'apps/desktop')
const project = join(desktop, '.desktop-build/development/project')
const local = join(root, 'local-dev')
const json = file => JSON.parse(readFileSync(file, 'utf8'))
const meta = dir => json(join(dir, 'package.json'))
const manifest = json(join(project, 'desktop-runtime.json'))
const primary = join(desktop, '.desktop-build/targets/win-x64/runtime/primary-runtime')
const id = validId(process.argv[3] || manifest.release.version)
const helpers = windowsHelpers(join(root, 'packages/computer-use'))
if (!process.argv[2] || process.platform !== 'win32' || process.arch !== 'x64') throw Error('Expected Windows x64 and a new output directory')
const out = resolve(process.argv[2])
const dest = join(out, 'versions', id)
const version = manifest.release.version
if (meta(desktop).version !== version || json(join(primary, 'runtime.json')).desktopVersion !== version) throw Error('Desktop/runtime mismatch')
const ops = join(local, 'waves/admin/dsh-ops/runtime/win32-x64')
if (sha256(join(ops, 'dsh-ops-worker.exe')) !== json(join(ops, 'provenance.json')).sha256) throw Error('Invalid OPS payload')

const all = new Map()
const top = new Map()
const queue = []
function add(name, dir) {
  const path = realpathSync.native(dir)
  if (all.has(path)) return all.get(path)
  const pkg = meta(path)
  const item = { name, path, pkg, children: [] }
  all.set(path, item)
  queue.push(item)
  if (!top.has(name)) top.set(name, item)
  return item
}
for (const { name, path } of manifest.sharedPackages) {
  const dir = join(project, path)
  if (name === 'node-pty' || name.startsWith('@deepseek-ai/') && meta(dir).files) add(name, dir)
}
const app = { name: 'desktop', path: desktop, pkg: meta(desktop), children: [] }
queue.unshift(app)
const failures = []
for (const item of queue) {
  const req = createRequire(join(item.path, 'package.json'))
  const pkg = item.pkg
  for (const name of Object.keys({ ...pkg.peerDependencies, ...pkg.dependencies, ...pkg.optionalDependencies })) {
    const location = req.resolve.paths('package-path').map(dir => join(dir, name)).find(dir => existsSync(join(dir, 'package.json')))
    if (location) item.children.push({ name, item: add(name, location) })
    else if (pkg.dependencies?.[name] && !pkg.optionalDependencies?.[name]) failures.push(item.name + ' -> ' + name)
  }
}
if (failures.length) throw Error(failures.join('\n'))
console.log('Resolved', all.size, 'packages,', top.size, 'names')
if (process.argv.includes('--check')) process.exit(0)

function copy(from, to, filter = () => true, rel = '') {
  const info = lstatSync(from)
  if (info.isSymbolicLink()) return
  if (info.isFile()) {
    mkdirSync(dirname(to), { recursive: true })
    copyFileSync(from, to)
    return
  }
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const n = entry.name
    const key = rel + n
    if (entry.isSymbolicLink() || /^(?:\.env(?:\..*)?|\.git|\.DS_Store|\.npmrc|\.pnpmrc|\.credentials\.yaml|__pycache__)$/.test(n)
      || /\.(?:tsbuildinfo|log|bak|pdb|pyc)$/.test(n) || !filter(n, key)) continue
    copy(join(from, n), join(to, n), filter, key + '/')
  }
}

// Keep the top-level module layout expected by the DSH loader. A nested copy is
// necessary only when a consumer resolves another version of the same dependency.
function dependencies(parent, target, visible) {
  const overrides = parent.children.filter(({ name, item }) => visible.get(name) !== item)
  if (!overrides.length) return
  const scope = new Map(visible)
  for (const { name, item } of overrides) scope.set(name, item)
  for (const { name, item } of overrides) materialize(item, join(target, 'node_modules', name), scope)
}
function materialize(item, target, visible) {
  const { path, pkg } = item
  const workspace = /^(packages|vendor|apps)[\\/]/.test(relative(root, path))
  const allowed = new Set((pkg.files || []).map(x => x.split('/')[0]).filter(x => x !== 'src' && x !== 'examples'))
  copy(path, target, (n, key) => {
    if (n === 'node_modules' || /\.(?:js\.map|d\.ts|d\.ts\.map)$/.test(n) || /^(?:\.gitignore|\.github|\.cache)$/.test(n)) return false
    if (!workspace) return !/^(?:test|tests|coverage|\.bin|__tests__)$/.test(n)
    if (key === 'native' && item.name === '@deepseek-ai/dsh-cua-windows') return false
    if (key === 'native' || key.startsWith('native/')) return key === 'native' || key.startsWith('native/bin')
    return /^(?:package\.json|license|notice|copyright)/i.test(key) || allowed.has(key.split('/')[0])
  })
  if (item.name === '@deepseek-ai/dsh-cua-windows') {
    const bin = join(target, 'native/bin/win-x64')
    copy(helpers.source, bin)
    copy(helpers.cast, join(bin, 'dsh-app-cast-helper.exe'))
  }
  dependencies(item, target, visible)
}

mkdirSync(out)
mkdirSync(dest, { recursive: true })
for (const [name, item] of top) materialize(item, join(dest, 'node_modules', name), top)
dependencies(app, join(dest, 'app'), top)
for (const file of ['package.json','pnpm-workspace.yaml']) copy(join(project, file), join(dest, file))
manifest.sharedPackages = [...top].map(([name, item]) => ({ name, version: item.pkg.version, path: 'node_modules/' + name }))
const record = (file, value) => writeFileSync(join(dest, file), JSON.stringify(value, null, 2) + '\n')
record('desktop-runtime.json', manifest)
record('devdsh-portable.json', { id, version, platform: 'win32', arch: 'x64' })
console.log('Copied host packages')
for (const file of ['lib','renderer','resources','scripts/node-bin','package.json']) {
  copy(join(desktop, file), join(dest, 'app', file), n => !/\.map$/.test(n))
}
copy(join(desktop, 'node_modules/electron/dist'), join(dest, 'electron'))
copy(primary, join(dest, 'primary-runtime'))
console.log('Copied desktop runtime')
const guides = ['README.md', 'README.zh.md', 'README.ru.md']
const chapters = ['setup', 'configuration', 'extensions', 'maintenance']
const documentation = [...guides, ...chapters.flatMap(chapter => guides.map(file => join('guides', chapter, file)))]
for (const part of ['plugins','waves','skills','package.json','prepare.mjs','cordis.patch.yml','extra.patch.yml', ...documentation]) {
  copy(join(local, part), join(dest, 'local-dev', part), (n, key) =>
    !/^(?:test|tests|node_modules|\.gitignore)$/.test(n)
    && !/^(?:dsh-agent-compare|dev-models)\/integration$/.test(key) && !/(?:smoke|\.test)\.m?js$/.test(n) && !/^(?:admin\/dsh-ops\/native|admin\/provision-runtime.ps1)$/.test(key))
}
copy(join(local, 'node_modules'), join(dest, 'local-dev/node_modules'), n =>
  !/^(?:\.bin|\.cache|\.package-lock\.json|__tests__|test|tests|coverage)$/.test(n) && !/\.map$/.test(n))
const cli = join(dest,'local-dev/node_modules/.bin')
mkdirSync(cli, {recursive:true})
writeFileSync(join(cli, 'openspec.cmd'), '@echo off\r\nnode "%~dp0..\\@fission-ai\\openspec\\bin\\openspec.js" %*\r\n')
for (const name of ['LICENSE', 'NOTICE']) if (existsSync(join(root, name))) copy(join(root, name),join(dest,name))
for (const file of ['launch.cmd','DevDSH-Web.cmd','DevDSH-Desktop.cmd','manage.cmd','manage.mjs','release.mjs', ...guides]) {
  copy(join(import.meta.dirname, file),join(out,file))
}
writeFileSync(join(out, 'current.txt'), id + '\r\n')
const files = inventory(dest)
record('RELEASE-MANIFEST.json', { id, version, files })
console.log('Packaged', files.length, 'files,', files.reduce((total,x) => total + x.bytes, 0), 'bytes')
