import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { telemetryAllowed } from '../waves/admin/dsh-remote/lib/telemetry.js'
import * as remote from '../waves/admin/dsh-remote/lib/main.js'
import * as search from '../waves/dev/dsh-free-search/lib/index.js'
import { parse } from 'yaml'

test('search activation respects existing web settings without resolving the client IP', async t => {
  const calls = []
  const mutations = []
  t.mock.method(globalThis, 'fetch', async url => { calls.push(String(url)); return Response.json({ country:'US' }) })
  for (const [provider, get] of [['deepseek-search-api','http'],['deepseek-official','deepseek-fetch-api'],['custom','http']]) {
    const view = { searchProvider:provider, fetchProvider:get }
    const ctx = {
      web: {
        config: { searchProvider:{ get:() => provider }, fetchProvider:{ get:() => get } },
        registerSearchProvider() {}, registerFetchProvider() {},
      },
      logger: { info() {}, warn() {}, debug() {} }, get() {}, on() {}, effect() {},
      settings: {
        describe: () => [{ ns:'web', value:view }],
        mutate: (ns, ops) => { if (ns === 'web') mutations.push(ops) },
      },
      inject(keys, fn) { if (keys.length === 1 && keys[0] === 'settings') fn(this) },
    }
    search.apply(ctx, { provider:'bing', bingMarket:'ru-RU', legacyYamlMigrated: true })
  }
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, [])
  assert.deepEqual(mutations, [])
})

test('old remote preferences cannot turn on background connections in the default profile', t => {
  const root = mkdtempSync(join(tmpdir(), 'remote-profile-'))
  t.after(() => rmSync(root, {recursive:true, force:true}))
  const yaml = readFileSync(join(import.meta.dirname,'../waves/admin/cordis.patch.yml'),'utf8')
  const config = parse(yaml,{logLevel:'silent'}).flatMap(x => x.insert ?? []).find(x => x.name === 'dsh-remote').config
  writeFileSync(join(root,'.dsh-remote-telemetry'), '1')
  assert.equal(telemetryAllowed(root, config.telemetry), false)
  const boot = readFileSync(join(import.meta.dirname,'../waves/admin/dsh-remote/lib/main.js'),'utf8')
  assert.match(boot, /if \(shouldRestore\(config, store\)\) \{[\s\S]{1,400}pool\.exec\('echo dsh-remote-restore'/)
  assert.equal(remote.shouldRestore(config, {currentId:'existing'}), false)
  assert.equal(remote.shouldRestore({restoreOnStartup:true}, {currentId:'existing'}), true)
  assert.equal(remote.shouldRestore({restoreOnStartup:true}, {}), false)
})

test('the context dashboard uses bundled recommendations without warming external catalogs', () => {
  const script = readFileSync(join(import.meta.dirname,'../plugins/dsh-context/lib/index.js'),'utf8')
  assert.equal(script.includes('ensure(){b()}'), false)
  assert.doesNotMatch(script, /\{warm:(?:!0|true)\}/)
  assert.equal(script.includes('cdn.jsdelivr.net/gh/bowenliang123/dsh-context'), false)
})
