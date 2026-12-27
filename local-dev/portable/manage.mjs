import { existsSync, lstatSync, readFileSync, renameSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { copyVerified, verify, validId, snapshot, redirect } from './release.mjs'

const root = import.meta.dirname
const marker = join(root, 'current.txt')
const data = resolve(process.env.DEVDSH_DATA_ROOT || join(root,'data'))
const inside = (parent, child) => child.toLowerCase().startsWith(parent.toLowerCase() + '\\')
const locations = [data, process.env.DSH_HOME, process.env.DEVDSH_DESKTOP_ROOT].filter(Boolean)
  .map(dir => resolve(dir)).filter((dir, index, list) => list.findIndex(x => x.toLowerCase() === dir.toLowerCase()) === index)
  .filter((dir, index, list) => !list.some(parent => inside(parent, dir)))
for (const dir of locations) {
  if (dir === dirname(dir) || dir.toLowerCase() === root.toLowerCase() || inside(dir, root)
    || (existsSync(dir) && (!lstatSync(dir).isDirectory() || lstatSync(dir).isSymbolicLink()))) {
    throw Error('Expected a separate profile directory: ' + dir)
  }
}
const history = join(root, 'backups')
const version = directory => validId(readFileSync(join(directory, 'current.txt'), 'utf8').trim())
const current = version(root)
const where = id => join(root, 'versions', validId(id))
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const list = dir => read(join(dir, 'RELEASE-MANIFEST.json'))
const verifyRelease = dir => {
  const manifest = list(dir)
  if (dir !== join(dirname(dir),validId(manifest.id))) throw Error('Wrong release folder')
  verify(dir, manifest.files)
  console.log(manifest.id, manifest.files.length, 'files verified')
}
const [action, source] = process.argv.slice(2)
if (action === 'verify') {
  verifyRelease(where(current))
} else if (action === 'update' && source) {
  const next = version(resolve(source))
  const src = join(resolve(source),'versions', next)
  if (current === next || existsSync(where(next))) throw Error('Release already installed')
  const manifest = list(src)
  if (manifest.id !== next) throw Error('Unexpected release')
  copyVerified(src, where(next), manifest.files)
  copyFileSync(join(src, 'RELEASE-MANIFEST.json'),join(where(next),'RELEASE-MANIFEST.json'))
  const backup = join(history, next)
  mkdirSync(backup, { recursive: true })
  const profiles = locations.map((dir,i) => {
    const hadData = existsSync(dir)
    if (hadData) console.log(snapshot(dir, join(backup,'before-' + i)))
    return { dir, hadData }
  })
  writeFileSync(join(backup,'restore.json'), JSON.stringify({ current, profiles }), { flag:'wx' })
  redirect(marker, next)
  console.log('Active', next)
} else if (action === 'rollback') {
  const folder = join(history, current)
  const prior = read(join(folder, 'restore.json'))
  verifyRelease(where(prior.current))
  if (prior.profiles.length !== locations.length || locations.some((dir, i) => dir !== prior.profiles[i].dir)) {
    throw Error('Use the same profile paths as during installation')
  }
  const timestamp = Date.now()
  const restored = []
  try {
    for (const [i, {dir, hadData}] of prior.profiles.entries()) {
      const previous = join(folder, 'before-' + i)
      const retained = dirname(dir).slice(0, 3).toLowerCase() === folder.slice(0, 3).toLowerCase()
        ? join(folder, 'after-' + timestamp + '-' + i) : dir + '.after-' + timestamp
      const staging = dir + '.restore-' + timestamp
      if (hadData) snapshot(previous, staging)
      const keep = existsSync(dir)
      if (keep) renameSync(dir, retained)
      restored.push({ dir, retained, keep, staging })
      if (hadData) renameSync(staging, dir)
    }
    redirect(marker, prior.current)
  } catch (error) {
    for (const {dir, retained, keep, staging} of restored.reverse()) {
      if (existsSync(dir)) renameSync(dir, staging)
      if (keep) renameSync(retained, dir)
    }
    throw error
  }
  console.log('Restored', prior.current, restored.filter(x => x.keep).map(x => x.retained))
} else {
  throw Error('manage.cmd verify | update <extracted DevDSH folder> | rollback')
}
