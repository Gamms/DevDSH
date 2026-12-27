import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '../../../../vendor/cordis/lib/index.js'
import AgentRegistry from '../../../../packages/core/agent/lib/index.js'
import AgentLoop from '../../../../packages/core/agent-loop/lib/index.js'
import SessionStore from '../../../../packages/core/session-store/lib/index.js'
import SystemPrompt from '../../../../packages/core/system-prompt/lib/index.js'
import Tools from '../../../../packages/core/tools/lib/index.js'
import * as NativeTools from '../../../../packages/core/tool-registry-native/lib/index.js'
import Commands from '../../../../packages/interaction/commands/lib/index.js'
import Llm, { LlmAdapter, LlmError, createUserMessage } from '../../../../packages/llm/llm/lib/index.js'
import * as Fallbacks from '../../dsh-llm-fallbacks/dist/index.js'
import PersistedSessionData from '../../../../packages/session/session-data-persisted/lib/index.js'
import SessionProjections from '../../../../packages/session/session-projection/lib/index.js'
import * as ModelRoles from '../lib/model-orchestration.js'

class CatalogAdapter extends LlmAdapter {
  async listModels(provider) { return [{ provider, id: 'target', name: 'Target' }] }
  async resolveModel(provider, model) { return { provider, id: model, name: model } }
}

test('a rate limit triggers a single retry through the installed fallback chain', async (t) => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  for (const plugin of [Llm, SessionStore, PersistedSessionData, SessionProjections, SystemPrompt, Tools, AgentRegistry, AgentLoop, Commands]) {
    await ctx.plugin(plugin, {})
  }
  await ctx.plugin(NativeTools, {})
  const seen = []
  class RetryAdapter extends CatalogAdapter {
    async *stream(request) {
      seen.push(request.model)
      if (request.model === 'initial') throw LlmError.fromFailure({ code: 'RATE_LIMIT', message: 'test rate limit' })
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: 'ok' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  ctx.llm.registerAdapter(['mock'], new RetryAdapter())
  await ctx.plugin(Fallbacks, { enabled: true, rootChain: ['mock/initial', 'mock/target'], presets: 'none' })
  const { agent } = await ctx.agents.create({ sessionId: 'native-fallback', agentOptions: { provider: 'mock', model: 'initial' } })
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'test' }], source: { kind: 'user' } }))
  await agent.whenIdle()
  assert.deepEqual(seen, ['initial', 'target'], JSON.stringify(agent.session.snapshotEvents().at(-1)))
  assert.ok(agent.session.snapshotEvents().some(event => event.type === 'assistant/message'))
})

test('model-role records a native session model selection', async (t) => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  for (const plugin of [Llm, SessionStore, PersistedSessionData, SessionProjections, SystemPrompt, Tools, AgentRegistry, AgentLoop, Commands]) {
    await ctx.plugin(plugin, {})
  }
  ctx.llm.registerAdapter(['mock'], new CatalogAdapter())
  await ctx.plugin(ModelRoles, { roles: { work: 'mock/target' } })

  const initial = { provider: 'mock', model: 'initial' }
  const { agent } = await ctx.agents.create({ sessionId: 'native-model-role', agentOptions: initial })
  const signal = new AbortController().signal
  const listed = await ctx.commands.execute(agent, '/model-role', [], signal)
  assert.match(listed.result.text, /mock\/target/)
  assert.deepEqual(agent.model.current(), initial)

  const result = await ctx.commands.execute(agent, '/model-role work', [], signal)
  const selected = { provider: 'mock', model: 'target' }
  assert.equal(result.result.kind, 'success', JSON.stringify(result))
  assert.deepEqual(agent.model.current(), selected)
  const event = agent.session.snapshotEvents().find(event => event.type === 'model/selection')
  assert.deepEqual(event.data, selected)

  const { agent: child } = await ctx.agents.create({
    sessionId: 'native-model-role-child',
    meta: { origin: 'subagent', parentSession: agent.id, delegationDepth: 1 },
    agentOptions: initial,
  })
  const rejected = await ctx.commands.execute(child, '/model-role work', [], signal)
  assert.equal(rejected.result.kind, 'error')
  assert.deepEqual(child.model.current(), initial)
  assert.ok(child.session.snapshotEvents().every(event => event.type !== 'model/selection'))
})
