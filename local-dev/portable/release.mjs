import { createHash, randomUUID } from 'node:crypto'
import { join, resolve, dirname } from 'node:path'
import { constants, lstatSync, readFileSync, readdirSync, mkdirSync, copyFileSync, readlinkSync, symlinkSync, renameSync, writeFileSync } from 'node:fs'

export function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function checkedPath(root, path) {
  if (typeof path !== 'string' || path.split('/').some(part =>
    !part || part === '.' || part === '..' || /[:\\\0]/.test(part) || /[. ]$/.test(part))) {
    throw new Error('Invalid manifest path ' + path)
  }
  let file = root
  for (const part of path.split('/')) {
    file = join(file, part)
    if (lstatSync(file).isSymbolicLink()) throw new Error('Unexpected link in path ' + path)
  }
  return file
}

export function inventory(root) {
  const files = []
  function scan(dir, prefix) {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, item.name)
      const path = prefix + item.name
      if (item.isDirectory()) scan(file, path + '/')
      else if (item.isFile()) files.push({ path, bytes: lstatSync(file).size, sha256: sha256(file) })
      else throw new Error('Unexpected link ' + path)
    }
  }
  scan(root, '')
  return files
}

export function verify(root, files) {
  const seen = new Set()
  for (const { path, bytes, sha256: digest } of files) {
    const file = checkedPath(root, path)
    if (seen.has(path.toLowerCase()) || lstatSync(file).size !== bytes || sha256(file) !== digest) {
      throw new Error('Integrity check failed for ' + path)
    }
    seen.add(path.toLowerCase())
  }
  if (!seen.size) throw new Error('Empty release')
}

export function copyVerified(from, to, files) {
  verify(from, files)
  mkdirSync(to)
  for (const { path } of files) {
    const file = join(to, path)
    mkdirSync(dirname(file), { recursive: true })
    copyFileSync(join(from, path), file, constants.COPYFILE_EXCL)
  }
  verify(to, files)
}

// Preserve junctions as junctions. Following them would copy plugin installations into user backups.
export function snapshot(from, to) {
  if (lstatSync(from).isSymbolicLink() || resolve(to).toLowerCase().startsWith(resolve(from).toLowerCase() + '\\')) {
    throw new Error('Invalid profile backup location')
  }
  mkdirSync(to)
  const result = { files: 0, bytes: 0, links: 0 }
  function visit(src, dst) {
    for (const entry of readdirSync(src, { withFileTypes: true })) {
      const a = join(src, entry.name)
      const b = join(dst, entry.name)
      if (entry.isSymbolicLink()) {
        const target = readlinkSync(a)
        symlinkSync(target, b, 'junction')
        if (readlinkSync(b) !== target) throw new Error('Unexpected link target ' + a)
        result.links++
      } else if (entry.isDirectory()) {
        mkdirSync(b)
        visit(a, b)
      } else {
        copyFileSync(a, b, constants.COPYFILE_EXCL)
        if (sha256(a) !== sha256(b)) throw new Error('Backup mismatch ' + a)
        result.files++
        result.bytes += lstatSync(b).size
      }
    }
  }
  visit(from, to)
  return result
}

export function validId(id) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/.test(id) || id.endsWith('.')) throw new Error('Invalid version id')
  return id
}

export function redirect(file, id) {
  const tmp = file + '.' + randomUUID()
  writeFileSync(tmp, validId(id) + '\n', { flag: 'wx' })
  renameSync(tmp, file)
}

// Resolve the build-selected Windows helper. native/bin in an existing checkout can still contain an older release.
export function windowsHelpers(root) {
  const prepared = join(root, 'cua-windows/native/.build/prepared/x64')
  const { variant, generation } = JSON.parse(readFileSync(join(prepared, 'selection.json'), 'utf8'))
  if (!['dev', 'release'].includes(variant) || !/^[a-f0-9]{64}$/.test(generation)) throw Error('Invalid Windows helper selection')
  const source = join(prepared, generation)
  const cast = join(root, 'app-cast/native/bin/win32-x64/dsh-app-cast-helper.exe')
  if (!lstatSync(source).isDirectory() || !lstatSync(join(source, 'dsh-cua-windows.exe')).isFile()
    || !lstatSync(cast).isFile()) throw Error('Incomplete Windows helpers')
  const animator = join(root, 'cua-animations/native/bin/win32-x64/System.Text.Json.dll')
  if (sha256(animator) !== sha256(join(source, 'System.Text.Json.dll'))) throw Error('Windows JSON runtime mismatch')
  return { source, cast }
}
