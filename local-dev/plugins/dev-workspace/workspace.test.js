import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { featuresFor, update } from './lib/project-presets.js'
import { addExternalDirectory, clearExternalDirectories, externalDirectories, protectedExternalPath } from './lib/external-directories-core.js'
import { createInhibitor } from './lib/keep-awake.js'
import { createDocumentLibrary } from './lib/docs-library.js'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'devdsh-workspace-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cwd = join(dir, 'project')
  const docs = join(dir, 'docs')
  mkdirSync(cwd)
  mkdirSync(docs)
  return { dir, cwd, docs }
}

test('project presets are isolated and reject unknown names', t => {
  const { dir, cwd, docs } = fixture(t)
  const previous = process.env.DSH_HOME
  t.after(() => { if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous })
  process.env.DSH_HOME = dir
  update(cwd, { preset: 'general' })
  assert.equal(featuresFor({ cwd }).development, false)
  assert.equal(featuresFor({ cwd: docs }).development, true)
  assert.throws(() => update(cwd, { preset: 'unknown' }))
})

test('directory grants are session scoped and can be revoked', t => {
  const { cwd, docs } = fixture(t)
  addExternalDirectory(cwd, 'granted', docs)
  assert.equal(externalDirectories(cwd, 'granted').length, 1)
  assert.equal(externalDirectories(cwd, 'other').length, 0)
  assert.throws(() => addExternalDirectory(cwd, 'granted', cwd))
  assert.ok(protectedExternalPath('.env'))
  clearExternalDirectories(cwd, 'granted')
  assert.equal(externalDirectories(cwd, 'granted').length, 0)
})

test('sleep inhibition releases the child on idle', () => {
  let closed = 0
  const inhibitor = createInhibitor({ platform: 'win32', spawnImpl: () => Object.assign(new EventEmitter(), {
    stdin: Object.assign(new EventEmitter(), { end: () => closed++ }),
  }) })
  inhibitor.set(true)
  assert.ok(inhibitor.active)
  inhibitor.set(false)
  assert.equal(closed, 1)
})

test('document library caches a conversion and finds the source', async t => {
  const { dir, cwd } = fixture(t)
  let calls = 0
  writeFileSync(join(cwd, 'example.pdf'), 'fixture')
  const library = createDocumentLibrary({ stateRoot: dir, converterId: 'fixture',
    converter: async () => { calls++; return { markdown: 'DevDSH test line' } } })
  await library.execute({ action: 'read', path: 'example.pdf' }, { cwd })
  const found = await library.execute({ action: 'search', query: 'DevDSH' }, { cwd })
  assert.equal(found.matches.length, 1)
  assert.equal(calls, 1)
})
