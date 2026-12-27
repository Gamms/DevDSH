import { createHash } from 'node:crypto'
import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, parse, relative, resolve } from 'node:path'

// Состояние DevDSH живёт вне каталога проекта (п.84): <stateRoot>\devdsh-memory\<sha256(realpath(project))>.
// Логика проверок перенесена из resolveFreshnessLedgerPath (preflight.js), которая теперь её переиспользует.

function sha(value) {
  return createHash('sha256').update(value).digest('hex')
}

function assertNoReparseComponents(target, prefix) {
  const absolute = resolve(target)
  const root = parse(absolute).root
  let cursor = root
  for (const part of relative(root, absolute).split(/[\\/]/u).filter(Boolean)) {
    cursor = join(cursor, part)
    if (existsSync(cursor) && lstatSync(cursor).isSymbolicLink()) {
      throw new Error(`${prefix}_REPARSE_FORBIDDEN`)
    }
  }
}

function canonicalFuturePath(target) {
  let cursor = resolve(target)
  const suffix = []
  while (!existsSync(cursor)) {
    const parent = dirname(cursor)
    if (parent === cursor) break
    suffix.unshift(basename(cursor))
    cursor = parent
  }
  const real = existsSync(cursor) ? realpathSync.native(cursor) : cursor
  return resolve(real, ...suffix)
}

export function resolveStateRoot(stateRoot = process.env.LOCALAPPDATA) {
  return join(resolve(stateRoot || process.env.LOCALAPPDATA || join(homedir(), '.devdsh-state')), 'devdsh-memory')
}

export function assertStatePathOutsideProject(projectDir, path, prefix = 'PROJECT_STATE') {
  const project = realpathSync.native(resolve(projectDir))
  assertNoReparseComponents(path, prefix)
  const relation = relative(project, canonicalFuturePath(path))
  if (relation === '' || (!(relation === '..' || relation.startsWith('..' + (process.platform === 'win32' ? '\\' : '/'))) && !isAbsolute(relation))) {
    throw new Error(`${prefix}_MUST_BE_OUTSIDE_PROJECT`)
  }
  return path
}

export function resolveProjectStateDir(projectDir, stateRoot = process.env.LOCALAPPDATA) {
  const project = realpathSync.native(resolve(projectDir))
  return assertStatePathOutsideProject(project, join(resolveStateRoot(stateRoot), sha(project.toLowerCase())))
}
