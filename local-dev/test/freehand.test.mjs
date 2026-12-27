import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parse } from 'yaml'
import Loader from '../../vendor/loader/lib/index.js'
import AgentPresets from '../../packages/preset/agent-preset-registry/lib/index.js'
import { Context } from '../../vendor/cordis/lib/index.js'
import AgentRegistry from '../../packages/core/agent/lib/index.js'
import AgentLoop from '../../packages/core/agent-loop/lib/index.js'
import SessionStore from '../../packages/core/session-store/lib/index.js'
import SystemPrompt from '../../packages/core/system-prompt/lib/index.js'
import Tools from '../../packages/core/tools/lib/index.js'
import * as NativeTools from '../../packages/core/tool-registry-native/lib/index.js'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync, symlinkSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineContentToolFixture } from '../../packages/test-support/tool-testkit/lib/index.js'
import * as Freehand from '../waves/dev/dsh-freehand/index.js'
import Commands from '../../packages/interaction/commands/lib/index.js'
import Llm, { LlmAdapter, createUserMessage } from '../../packages/llm/llm/lib/index.js'
import PersistedSessionData from '../../packages/session/session-data-persisted/lib/index.js'
import SessionProjections from '../../packages/session/session-projection/lib/index.js'

class CatalogAdapter extends LlmAdapter {
  async listModels(provider) { return [{ provider, id: 'target', name: 'Target' }] }
  async resolveModel(provider, model) { return { provider, id: model, name: model } }
}

test('Freehand on Harness 0.4 isolates sessions, restricts tools and adopts a context edit', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-freehand-тест-'))
  t.after(() => rmSync(cwd, { force: true, recursive: true }))
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  ctx.baseUrl = new URL('./', import.meta.url).href
  for (const plugin of [Loader, Llm, SessionStore, PersistedSessionData, SessionProjections, SystemPrompt, Tools, AgentRegistry, AgentLoop, Commands, NativeTools]) {
    await ctx.plugin(plugin, {})
  }
  ctx.provide('workingDirectory', { get: () => cwd })
  ctx.provide('shellEnv', { collect: () => ({}) })
  ctx.provide('shell', { execute: () => { throw new Error('test model cannot run commands') } })
  await ctx.plugin(AgentPresets, { default: 'standard' })
  const presetFile = new URL('../waves/dev/dsh-freehand/cordis.patch.yml', import.meta.url)
  const preset = parse(readFileSync(presetFile, 'utf8'), { logLevel: 'silent' })[0].insert[0].config
  const windowsModules = {
    persona: '../../packages/preset/persona/lib/index.js',
    'tool-pwsh': '../../packages/shell/tool-pwsh/lib/index.js',
    'freehand-context': '../waves/dev/dsh-freehand/index.js',
  }
  const plugins = preset.plugins.filter(p => p.id !== 'tool-bash').map(({ id, config }) => ({
    id, config, name: new URL(windowsModules[id], import.meta.url).href,
  }))
  await ctx.agentPresets.register({ ...preset, plugins })
  assert.equal((await ctx.agentPresets.resolve('freehand')).broken, undefined)
  const requests = []
  class TestModel extends CatalogAdapter {
    async *stream(request) {
      requests.push(request)
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: 'ok' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  ctx.llm.registerAdapter(['mock'], new TestModel())
  ctx.tools.register(defineContentToolFixture({
    name: 'extra_tool', description: 'extra', parameters: {}, execute: async () => [{ type: 'text', text: 'ok' }],
  }))
  async function create(sessionId, mount = true) {
    const { agent } = await ctx.agents.create({
      sessionId, agentOptions: { provider: 'mock', model: 'test' },
      setup: mount ? async agentCtx => { await ctx.agentPresets.mount(agentCtx, 'freehand') } : undefined,
    })
    return async text => {
      agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
      await agent.whenIdle()
      const last = (await agent.session.readEvents()).at(-1)
      assert.notEqual(last.data.reason?.kind, 'error', JSON.stringify(last.data.reason))
    }
  }
  const send = await create('first')
  const other = await create('second')
  const file = join(cwd, '.freehand/first/context.json')
  assert.equal(existsSync(file), false)
  await send('original text')
  assert.equal(readFileSync(join(cwd, '.freehand/.gitignore'), 'utf8').trim(), '*')
  assert.deepEqual(requests[0].tools.map(tool => tool.name), ['pwsh'])
  assert.match(JSON.stringify(requests[0].messages), /freehand-meter/)
  await send('second question')
  const doc = JSON.parse(readFileSync(file, 'utf8'))
  doc.items.find(item => item.text === 'original text').text = 'edited text'
  writeFileSync(file, JSON.stringify(doc))
  await send('after edit')
  const sent = JSON.stringify(requests[2].messages)
  assert.match(sent, /edited text/)
  assert.doesNotMatch(sent, /original text/)
  assert.equal(requests[2].messages.filter(message => message.source.kind === 'freehand-edit').length, 1)
  await other('another session')
  assert.ok(existsSync(join(cwd, '.freehand/second/context.json')))
  assert.doesNotMatch(JSON.stringify(requests[3].messages), /edited text/)
  writeFileSync(file, '{broken')
  await send('after invalid edit')
  assert.equal(readFileSync(file, 'utf8'), '{broken')
  assert.match(JSON.stringify(requests[4].messages), /not valid JSON/)
  const standard = await create('no-preset', false)
  await standard('ordinary task')
  assert.equal(existsSync(join(cwd, '.freehand/no-preset')), false)
  assert.deepEqual(requests[5].tools.map(tool => tool.name), ['extra_tool'])
  assert.doesNotMatch(JSON.stringify(requests[5].messages), /freehand-meter/)
})

test('Freehand refuses a redirected context directory, external images and an unrestricted tool set', async t => {
  const { FakeSession, makeContext } = await import('../waves/dev/dsh-freehand/test/harness.mjs')
  const root = mkdtempSync(join(tmpdir(), 'dsh-freehand-scope-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const workdir = join(root, 'work')
  const outside = join(root, 'outside')
  for (const dir of [workdir, outside]) mkdirSync(dir)
  const session = new FakeSession()
  const run = (ctx) => ctx.step({ agent: { session, ctx }, turn: 1, step: 1, messages: [] })
  const ctx = makeContext({ session, workdir })
  Freehand.apply(ctx, { gitExclude: 'local', requireShell: true })
  ctx.running()
  await run(ctx)
  const file = join(workdir, '.freehand/session-1/context.json')
  const doc = JSON.parse(readFileSync(file, 'utf8'))
  writeFileSync(join(outside, 'image.png'), 'outside')
  doc.items.push({ role: 'user', text: 'do not admit', images: ['../outside/image.png'] })
  writeFileSync(file, JSON.stringify(doc))
  await run(ctx)
  assert.match(session.last().content[0].text, /outside the workspace/)
  const linked = join(root, 'linked')
  mkdirSync(linked)
  symlinkSync(outside, join(linked, '.freehand'), process.platform === 'win32' ? 'junction' : 'dir')
  const other = makeContext({ session, workdir: linked })
  Freehand.apply(other, { gitExclude: 'local' })
  other.running()
  await assert.rejects(run(other), /linked context/)
  assert.equal(existsSync(join(outside, 'session-1')), false)
  const blocked = makeContext({ session, workdir, restrictImpl: () => false })
  Freehand.apply(blocked, { requireShell: true })
  blocked.running()
  await assert.rejects(run(blocked), /shell tool/)
})
