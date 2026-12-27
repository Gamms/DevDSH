import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { CopySnapshotProvider } from '../waves/dev/dsh-checkpoint-rewind/lib/providers/copy.mjs'
import * as messages from '../plugins/dsh-agent-message/lib/index.js'
import { parse } from 'yaml'

test('checkpoint restores only the selected file in a path with spaces', async t => {
  const temp = mkdtempSync(join(tmpdir(), 'контрольная точка '))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const cwd = join(temp, 'project')
  mkdirSync(cwd)
  const workspace = { cwd, key: 'example' }
  const provider = new CopySnapshotProvider({ snapshotDir: join(temp, 'snapshots'), verifyByHash: true })
  const files = ['модуль проекта.ts', 'other.js']
  for (const file of files) writeFileSync(join(cwd, file), 'first')
  const before = await provider.snapshot(workspace, { triggerTool: 'write' })
  for (const file of files) writeFileSync(join(cwd, file), 'second')
  await provider.restore(workspace, before.ref, undefined, [files[0]])
  assert.equal(readFileSync(join(cwd, files[0]), 'utf8'), 'first')
  assert.equal(readFileSync(join(cwd, files[1]), 'utf8'), 'second')
})

test('cross-chat receipts distinguish queued, claimed, and unrelated callers', async () => {
  const entries = []
  const tools = new Map()
  const target = { id: 'to', status: 'idle',
    session: { header: {}, inheritedEventCount: 0, get seq() { return entries.length }, readEvents: () => entries },
    followup(message) {
      entries.push({ type: 'agent/inbox/spliced', data: { target:'next-turn', start:0, inserted:[message] } })
    },
  }
  messages.apply({ agents: { get: id => id === 'to' ? target : undefined },
    get: () => undefined, tools: { register: tool => tools.set(tool.name,tool) } }, {})
  const from = id => ({ agent: { id, session: { id, header: {} } } })
  const caller = from('sender')
  const result = await tools.get('send_agent_message').execute({ to: 'to', content: 'Проверка' }, caller)
  const check = async user => (await tools.get('check_delivery').execute({ to: 'to', messageId: result.messageId }, user)).entries[0].state
  assert.equal(result.state, 'accepted')
  assert.equal(await check(caller), 'pending')
  entries.push({ type:'agent/inbox/spliced', data:{ target:'next-turn', start:0, removedCount:1, inserted:[] } })
  assert.equal(await check(caller), 'claimed')
  assert.equal(await check(from('other')), 'unknown')
})

test('MCP panel leaves core manager and system commands alone', () => {
  const read = file => readFileSync(join(import.meta.dirname, '..', file), 'utf8')
  const dir = 'waves/ui/dsh-skill-mcp-panel/lib/'
  assert.doesNotMatch(read(dir + 'index.js'), /ensureGlobalShim/)
  assert.match(read(dir + 'mcp/gateway.js'), /super\(ctx, "devPanelMcp"\)/)
  assert.match(read(dir + 'client.js'), /remote:devPanelMcp/)
  const entries = parse(read('waves/dev/cordis.patch.yml'), { logLevel: 'silent' }).flatMap(x => x.insert ?? [])
  assert.deepEqual(entries.find(x => x.name === 'dsh-lsp-actions').config.servers, {})
  const search = entries.find(x => x.name === 'dsh-free-search').config
  assert.deepEqual([search.provider, search.bingMarket], ['bing','ru-RU'])
})
