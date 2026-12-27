import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readlinkSync,
  realpathSync,
} from 'node:fs'
import { isAbsolute, join, parse, relative, resolve, sep } from 'node:path'

export const ANCESTOR_GUARD = 'handle-nofollow-v1'

function fail(code, details = '') {
  const error = new Error(details ? `${code}: ${details}` : code)
  error.code = code
  throw error
}

export function sameResolvedPath(left, right) {
  const a = resolve(left)
  const b = resolve(right)
  return process.platform === 'win32'
    ? a.toLocaleLowerCase('en-US') === b.toLocaleLowerCase('en-US')
    : a === b
}

export function nodeIdentity(stat) {
  return Object.freeze({ dev: String(stat.dev), ino: String(stat.ino) })
}

export function sameNodeIdentity(left, right) {
  return Boolean(left && right) && left.dev === String(right.dev) && left.ino === String(right.ino)
}

export function sameAncestorChain(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
  return left.every((node, index) => sameNodeIdentity(node, right[index]))
}

export function isReparseEntry(path, item) {
  if (item?.isSymbolicLink?.()) return true
  try {
    readlinkSync(path)
    return true
  } catch (error) {
    if (['EINVAL', 'ENOENT', 'ENOTDIR', 'UNKNOWN', 'EACCES'].includes(error?.code)) return false
    throw error
  }
}

function rejectWindowsPathShape(value) {
  const text = String(value)
  if (/^(?:\\\\|\/\/|\\\\[?.]\\)/u.test(text)) fail('IMPORT_PATH_REJECTED')
  if (/^[A-Za-z]:[^\\/]/u.test(text)) fail('IMPORT_PATH_REJECTED')
}

export function assertNoFollowAncestors(root, candidate, { allowMissing = false } = {}) {
  rejectWindowsPathShape(root)
  rejectWindowsPathShape(candidate)
  const absoluteRoot = resolve(root)
  const absolutePath = resolve(candidate)
  const rel = relative(absoluteRoot, absolutePath)
  if (rel.startsWith(`..${sep}`) || rel === '..' || isAbsolute(rel)) fail('IMPORT_PATH_ESCAPE')

  const volumeRoot = parse(absolutePath).root
  const allParts = relative(volumeRoot, absolutePath).split(/[\\/]/u).filter(Boolean)
  const ancestors = []
  let cursor = volumeRoot
  for (const component of allParts) {
    cursor = join(cursor, component)
    if (!existsSync(cursor)) {
      if (allowMissing) return { ancestors, missing: true }
      fail('IMPORT_SOURCE_CHANGED')
    }
    const item = lstatSync(cursor)
    if (isReparseEntry(cursor, item)) fail('IMPORT_REPARSE_REJECTED')
    if (item.isFile() && Number(item.nlink) > 1) fail('IMPORT_FILE_IDENTITY_REJECTED')
    let descriptor
    try {
      // ponytail: Node 24.18 win32 has no O_NOFOLLOW; open + fstat + readlink + realpath===lexical closes the follow race.
      descriptor = openSync(cursor, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0))
      const held = fstatSync(descriptor)
      if (
        String(held.dev) !== String(item.dev)
        || String(held.ino) !== String(item.ino)
        || held.isDirectory() !== item.isDirectory()
        || held.isFile() !== item.isFile()
        || held.isSymbolicLink()
        || isReparseEntry(cursor, held)
      ) fail('IMPORT_SOURCE_CHANGED')
    } catch (error) {
      if (['ELOOP', 'EMLINK'].includes(error?.code)) fail('IMPORT_REPARSE_REJECTED')
      throw error
    } finally {
      if (descriptor !== undefined) closeSync(descriptor)
    }
    let canonicalNode
    try {
      canonicalNode = realpathSync.native(cursor)
    } catch (error) {
      if (['ELOOP', 'EMLINK'].includes(error?.code)) fail('IMPORT_REPARSE_REJECTED')
      throw error
    }
    if (!sameResolvedPath(canonicalNode, cursor)) fail('IMPORT_REPARSE_REJECTED')
    ancestors.push(nodeIdentity(item))
  }

  if (existsSync(absolutePath)) {
    const canonicalRoot = realpathSync.native(absoluteRoot)
    const canonicalCandidate = realpathSync.native(absolutePath)
    const canonicalRel = relative(canonicalRoot, canonicalCandidate)
    if (canonicalRel.startsWith(`..${sep}`) || canonicalRel === '..' || isAbsolute(canonicalRel)) fail('IMPORT_REPARSE_REJECTED')
  }
  return { ancestors, missing: false }
}
