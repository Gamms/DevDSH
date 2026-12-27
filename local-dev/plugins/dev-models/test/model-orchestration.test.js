import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply, canonicalRole, createModelOrchestration, parseRoute } from '../lib/model-orchestration.js'

test('roles, route parsing and defensive copies', () => {
  assert.equal(canonicalRole('Reviewer'), 'review')
  assert.deepEqual(parseRoute('provider/model/version'), { provider: 'provider', model: 'model/version' })
  assert.equal(parseRoute('missing'), null)
  const service = createModelOrchestration({ roles: { work: 'provider/model', review: 'other/reviewer' } })
  service.routeFor('work').model = 'changed'
  assert.equal(service.routeFor('development').model, 'model')
  assert.equal(service.routeFor('reviewer').model, 'reviewer')
  assert.throws(() => createModelOrchestration({ roles: { review: 'bad' } }))
})

test('model-role validates availability and selects the model only for a live root session', async () => {
  let command
  const selected = []
  const controller = new AbortController()
  const signal = controller.signal
  let available = true
  let cancelDuringResolution = false
  apply({
    provide(name, service) {
      assert.equal(name, 'devModelOrchestration')
      assert.equal(service.routeFor('work').model, 'work')
    },
    inject(dependencies, setup) {
      assert.deepEqual(dependencies, ['commands', 'llm'])
      setup({
        commands: { register(definition) { command = definition } },
        llm: {
          async isModelInCatalog(provider, model) {
            assert.deepEqual({ provider, model }, { provider: 'provider', model: 'work' })
            return available
          },
          async resolveCallConfig(route, receivedSignal) {
            assert.deepEqual(route, { provider: 'provider', model: 'work' })
            assert.equal(receivedSignal, signal)
            if (cancelDuringResolution) controller.abort()
          },
        },
      })
    },
  }, { roles: { work: 'provider/work' } })

  assert.equal(command.name, 'model-role')
  const agent = { session: { header: {} }, model: { select(route) { selected.push(route) } } }
  const run = (rawInput, subject = agent) => command.handler({ agent: subject, rawInput, signal })
  assert.match((await run('')).text, /development .* provider\/work/)
  assert.equal((await run('review')).kind, 'error')
  assert.equal((await run('work', { ...agent, session: { header: { origin: 'subagent' } } })).kind, 'error')
  available = false
  assert.equal((await run('work')).kind, 'error')
  assert.deepEqual(selected, [])
  available = true
  assert.equal((await run(' work ')).kind, 'success')
  cancelDuringResolution = true
  await assert.rejects(run('work'), { name: 'AbortError' })
  assert.deepEqual(selected, [{ provider: 'provider', model: 'work' }])
})
