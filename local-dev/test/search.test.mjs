import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '../../vendor/cordis/lib/index.js'
import { ConnectionAuthentication, HostConnectionService } from '../../packages/client/connection/lib/index.js'
import * as history from '../waves/ui/dsh-keyword-searcher/index.js'
import * as search from '../waves/dev/dsh-free-search/lib/index.js'
import { dedupeNearDuplicates } from '../waves/dev/dsh-free-search/lib/dedupe.js'
import { FREE_ENGINES, EXPLICIT_ONLY_ENGINES, DEFAULT_FALLBACK_ORDER } from '../waves/dev/dsh-free-search/lib/engine_meta.js'
import { parsePreferences, comparisonPlan } from '../plugins/dsh-agent-compare/lib/host/preferences.js'

test('comparison accepts six distinct routes and rejects seven', () => {
  const models = Array.from({ length: 6 }, (_, id) => ({ provider: 'fake', model: 'm' + id }))
  const prefs = parsePreferences({ enabled: true, mode: 'cross-model', models, versions: 6, generationMinutes: 30 })
  assert.deepEqual(comparisonPlan(prefs, {}).routes, models)
  assert.throws(() => comparisonPlan(prefs, {}, { versions: 7 }))
})

test('free search handles empty responses and excludes explicit engines from fallback', () => {
  assert.ok(FREE_ENGINES.includes('bing'))
  assert.ok(EXPLICIT_ONLY_ENGINES.every(engine => !DEFAULT_FALLBACK_ORDER.includes(engine)))
  assert.deepEqual(dedupeNearDuplicates([]), [])
  assert.equal(dedupeNearDuplicates([{url:'x'}, {url:'x'}]).length, 1)
})

test('session search and settings are owner-only Connection endpoints', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.plugin(scope => {
    new ConnectionAuthentication(scope)
    new HostConnectionService(scope, [])
  })
  await ctx.plugin(history)
  const connection = ctx.get('connection')
  const shared = connection.createSharedFetchHandler('/api')
  const guest = connection.createPeer({ principal: { kind: 'guest' } })
  const call = (path, peer, body) => shared.fetch(new Request('http://host/api/' + path,
    body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body }), peer)
  assert.equal((await call('ssv-search/events?q=x', guest)).status, 403)
  const routes = search.makeBridgeRoutes({ describe: () => [] })
  for (const route of routes) connection.fetch.register(route)
  for (const route of routes) assert.equal((await call(route.path.slice(5), guest, '{}')).status, 403)
  const owner = connection.browserPeer
  const post = (name, body) => call('dsh-free-search-settings/' + name, owner, body)
  assert.equal((await post('describe', '{}')).status, 200)
  assert.equal((await post('mutate', '{')).status, 400)
  assert.equal((await post('mutate', ' '.repeat(65537))).status, 413)
  assert.equal((await (await post('update', '{}')).json()).code, 'bundle-managed')
})

test('GitHub search sends only an explicit public query and returns attribution', async () => {
  const { repositories } = await import('../skills/github-solution-search/scripts/gh-search.mjs')
  const result = await repositories('http client', async (url, opts) => {
    assert.equal(url.origin, 'https://api.github.com')
    assert.equal(url.searchParams.get('q'), 'http client')
    assert.equal(opts.headers.authorization, undefined)
    return Response.json({ items: [{ full_name: 'example/demo', html_url: 'https://github.com/example/demo',
      stargazers_count: 7, pushed_at: '2026-01-02T00:00:00Z', license: { spdx_id: 'MIT' } }] })
  })
  assert.equal(result[0].license, 'MIT')
  assert.equal(result[0].stars, 7)
  await assert.rejects(repositories('  '), /query/)
})
