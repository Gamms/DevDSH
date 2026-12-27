import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'yaml'
import { evaluateToolCall } from '../lib/mode-core.js'
import { createAutonomy, getAutonomy } from '../lib/autonomy-core.js'
import { observeToolEvidence, evidenceSnapshot } from '../lib/evidence-ledger.js'

test('the Cordis patch loads all twelve package modules', async () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const [{ insert }] = parse(readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8'))
  const names = Object.keys(pkg.exports).filter(key => key !== './package.json').map(key => pkg.name + key.slice(1))
  assert.deepEqual(insert.map(row => row.name).sort(), names.sort())
  for (const { name } of insert) {
    const plugin = await import(name)
    assert.equal(typeof plugin.apply, 'function')
    assert.equal(plugin.default.apply, plugin.apply)
    assert.equal(plugin.default.inject, plugin.inject)
  }
})

test('mode gates apply to source files, plan documents and shell', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'dev-teams-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const check = (mode, taskMode, toolName, path) => evaluateToolCall({
    mode, taskMode, toolName, input: { file_path: path }, cwd,
  }).allow
  assert.equal(check('ask', 'auto', 'bash'), false)
  assert.equal(check('plan', 'auto', 'write', 'openspec/plan.md'), true)
  assert.equal(check('plan', 'auto', 'write', 'src.js'), false)
  assert.equal(check('build', 'doc', 'write', 'README.md'), true)
  assert.equal(check('build', 'doc', 'write', 'src.js'), false)
})

test('scheduled messages keep their target across a restart and lessons stay local', async t => {
  const persistDir = mkdtempSync(join(tmpdir(), 'dev-teams-'))
  t.after(() => rmSync(persistDir, { recursive: true, force: true }))
  const sent = []
  let now = 1000
  const options = { persistDir, now: () => now, send: (text, item) => sent.push([text, item.targetId]) }
  let autonomy = createAutonomy(options)
  autonomy.schedule.later({ delay: '1s', text: 'reminder', targetId: 'original' })
  autonomy.dispose()
  autonomy = createAutonomy(options)
  t.after(() => autonomy.dispose())
  now += 1000
  await autonomy.schedule.tick()
  assert.deepEqual(sent, [['reminder', 'original']])
  assert.equal((await autonomy.lessons.record('Keep tests isolated')).ok, true)
  assert.equal(autonomy.lessons.relevant('tests').length, 1)
  const cached = getAutonomy(process.cwd(), { stateRoot: persistDir })
  cached.dispose()
  const replacement = getAutonomy(process.cwd(), { stateRoot: persistDir })
  assert.notEqual(replacement, cached)
  replacement.dispose()
})

test('evidence distinguishes explicit check outcomes from transport success', () => {
  const cwd = process.cwd()
  observeToolEvidence(cwd, 'write', { file_path: 'new.js' }, { isError: false })
  observeToolEvidence(cwd, 'test_run', {}, { structuredContent: { passed: true } })
  observeToolEvidence(cwd, 'lint_run', {}, { isError: false })
  assert.deepEqual(evidenceSnapshot(cwd).changedFiles, ['new.js'])
  assert.deepEqual(evidenceSnapshot(cwd).checks.map(check => check.state), ['pass', 'unverified'])
})

test('fresh opted-in teams register scoped tools and address named members', async () => {
  const { apply } = await import('../lib/agent-teams.js')
  const handlers = new Map(), services = new Map(), agents = new Map(), tools = new Map()
  const makeAgent = (id, parent) => {
    const events = []
    const agent = {
      id,
      session: {
        id, header: { cwd: process.cwd(), ...(parent ? { origin: 'subagent', parentSession: parent.id } : {}) },
        snapshotEvents: () => events,
        append: (type, data) => events.push({ type, data }),
      },
      ctx: {
        tools: { register: tool => { tools.set(id + '/' + tool.name, tool); return () => tools.delete(id + '/' + tool.name) } },
        systemPrompt: { getSectionOrder: () => 1, section: () => () => {} },
      },
    }
    agents.set(id, agent)
    return agent
  }
  services.set('devTeamsAgentTeamsPolicy', { instructions: 'Team workflow', beforeSpawn: () => ({ failed() {} }), beforeWake: () => ({ failed() {} }) })
  services.set('devTeamsAgentTeamsRoles', { beforeSpawn: () => ({ settled() {} }) })
  const messages = []
  const ctx = {
    agents: { get: id => agents.get(id), list: () => agents.values() },
    sessions: { flush: async () => {} },
    tools: { view: () => ({ restrictableNames: new Set() }) },
    subagents: {
      async startActivation({ childId, name, parent }) {
        await handlers.get('agent/created')({ agent: makeAgent(childId, parent) })
        return { name }
      },
      async sendMessage(sender, targetId, content) { messages.push({ sender: sender.id, targetId, content }); return 'msg' },
    },
    get: key => services.get(key),
    on: (event, handler) => handlers.set(event, handler),
    provide: (key, service) => services.set(key, service),
    effect() {},
  }
  apply(ctx, { execution: 'teams' }, (session, type, data) => session.append(type, data))
  const lead = makeAgent('lead')
  await handlers.get('agent/created')({ agent: lead, source: 'new' })
  const signal = new AbortController().signal
  await tools.get('lead/spawn_teammate').execute({ name: 'review', description: 'Review', prompt: 'Check the patch' }, { agent: lead, signal })
  const service = services.get('devTeamsAgentTeams')
  const [member] = service.members(lead)
  assert.equal(service.tryMembership(agents.get(member.id)).name, 'review')
  await tools.get('lead/send_message').execute({ target: 'review', message: 'Continue' }, { agent: lead, signal })
  assert.equal(messages[0].targetId, member.id)
  assert.equal(messages[0].content[0].text, 'Continue')
  const resumed = makeAgent('resumed')
  await handlers.get('agent/created')({ agent: resumed, source: 'resume' })
  assert.equal(tools.has('resumed/spawn_teammate'), false)
})

test('handoff treats both role spellings consistently', async () => {
  const { classifyLaunch } = await import('../lib/handoff-contract.js')
  assert.equal(classifyLaunch({ role: 'writer' }).writer, true)
  assert.equal(classifyLaunch({ role: 'development' }).writer, true)
  assert.equal(classifyLaunch({ role: 'reviewer' }).writer, false)
  assert.equal(classifyLaunch({ role: 'review' }).writer, false)
})
