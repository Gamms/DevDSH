import assert from 'node:assert/strict'
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { PassThrough, Readable } from 'node:stream'
import { test } from 'node:test'

const telegram = () => import('../plugins/dsh-telegram/lib/index.js')

function isolated(t, values = {}) {
  const home = mkdtempSync(join(tmpdir(), 'devdsh-connect-'))
  const old = process.env
  process.env = { ...old, DSH_HOME: home }
  for (const name of Object.keys(process.env)) {
    if (/^(DSH_TELEGRAM_|TELEGRAM_|DEVDSH_(TELEGRAM_|ACP_|WEBHOOK))/.test(name)) delete process.env[name]
  }
  Object.assign(process.env, values)
  t.after(() => {
    process.env = old
    rmSync(home, { recursive: true, force: true })
  })
  return home
}

function context(t) {
  const cleanup = []
  t.after(async () => { for (const stop of cleanup.reverse()) await stop() })
  return {
    effect(start) { cleanup.push(start()) },
    on() { return () => {} },
    provide(key, value) { this[key] = value },
    systemPrompt: { context: () => () => {} },
    workspaceRegistry: { list: () => [], archivedSessionIds: [] },
    logger: { warn() {} },
  }
}

test('Telegram 0.5.0 uses the local transport dependency', () => {
  const pkg = JSON.parse(readFileSync(new URL('../plugins/dsh-telegram/package.json', import.meta.url)))
  assert.equal(pkg.version, '0.5.0')
  assert.match(pkg.dependencies.undici, /7\.30\.2/)
})

test('Telegram without both DSH settings creates no bot or delivery service', async t => {
  isolated(t, { TELEGRAM_BOT_TOKEN: 'unrelated', TELEGRAM_ALLOWED_USER_IDS: '41', DSH_TELEGRAM_ALLOW_ALL_USERS: 'true' })
  const { apply } = await telegram()
  const ctx = { effect: assert.fail, provide: assert.fail }
  apply(ctx, {})
  process.env.DSH_TELEGRAM_TOKEN = 'fixture'
  apply(ctx, { allowAllUsers: true })
  delete process.env.DSH_TELEGRAM_TOKEN
  process.env.DSH_TELEGRAM_ALLOWED_USER_IDS = '41'
  apply(ctx, {})
})

test('Telegram rejects malformed or unsafe IDs before polling', async t => {
  isolated(t, { DSH_TELEGRAM_TOKEN: 'fixture' })
  const { apply } = await telegram()
  for (const list of ['1,', '0', '21.7', '-5', '9007199254740992']) {
    process.env.DSH_TELEGRAM_ALLOWED_USER_IDS = list
    assert.throws(() => apply({ effect: assert.fail }, {}), /DSH_TELEGRAM_ALLOWED_USER_IDS/)
  }
})

test('Telegram only accepts private messages from an allowed sender in their own chat', async t => {
  isolated(t)
  const { TelegramBridge } = await telegram()
  const sent = []
  const client = { async sendRichMessage(target, text) { sent.push({ target, text }); return { message_id: 1 } } }
  const bot = new TelegramBridge(context(t), { client, token: 'fixture', allowedUserIds: [41, 52], allowAllUsers: true })
  t.after(() => bot.stop())
  const message = (id, chat = id, type = 'private') =>
    bot.handleUpdate({ message: { from: { id }, chat: { id: chat, type }, text: '/status' } })
  await message(60)
  await message(41, 60)
  await message(52, 52, 'group')
  await bot.stop()
  await message(41)
  assert.equal(sent.length, 0)
  const allowed = new TelegramBridge(context(t), { client, token: 'fixture', allowedUserIds: [41, 52] })
  t.after(() => allowed.stop())
  for (const id of [41, 52]) {
    await allowed.handleUpdate({ message: { from: { id }, chat: { id, type: 'private' }, text: '/status' } })
  }
  assert.deepEqual(sent.map(row => row.target), [41, 52])
  assert.ok(sent.every(row => /привязана/.test(row.text)))
})

test('Telegram uses the host model catalog even without a saved selection', async t => {
  isolated(t)
  const { TelegramBridge } = await telegram()
  const ctx = context(t)
  ctx.sessionController = { projections: async () => ({ values: {} }) }
  ctx.modelController = { catalog: async () => ({ default: { provider: 'local', model: 'test' } }) }
  const bot = new TelegramBridge(ctx, { token: 'fixture', client: {}, allowedUserIds: [41] })
  t.after(() => bot.stop())
  assert.deepEqual((await bot.sessionStatus('demo')).selection, { provider: 'local', model: 'test' })
})

test('Telegram exposes no digest sender when only the bot is enabled', async t => {
  isolated(t, { DSH_TELEGRAM_TOKEN: 'fixture', DSH_TELEGRAM_ALLOWED_USER_IDS: '41' })
  const { TelegramBridge, apply } = await telegram()
  const ctx = context(t)
  t.mock.method(TelegramBridge.prototype, 'start', () => {})
  apply(ctx, {})
  assert.equal(ctx.devTelegram, undefined)
})

test('Telegram suppresses unsolicited notifications and refuses delivery after shutdown', async t => {
  isolated(t, { DSH_TELEGRAM_TOKEN: 'fixture', DSH_TELEGRAM_ALLOWED_USER_IDS: '41, 41, 52',
    DSH_TELEGRAM_ALLOW_ALL_USERS: 'true', DEVDSH_TELEGRAM_DIGEST: 'on', DEVDSH_TELEGRAM_DIGEST_USER_ID: '41' })
  const { TelegramBridge, TelegramClient, apply } = await telegram()
  const ctx = context(t)
  const ready = Promise.withResolvers()
  const sent = []
  t.mock.method(TelegramClient.prototype, 'setMyCommands', async () => {})
  t.mock.method(TelegramClient.prototype, 'getUpdates', async () => {
    setImmediate(ready.resolve)
    return []
  })
  t.mock.method(TelegramClient.prototype, 'sendRichMessage', async (id, text) => { sent.push({ id, text }); return { message_id: 1 } })
  const start = t.mock.method(TelegramBridge.prototype, 'start')
  apply(ctx, { allowAllUsers: false })
  await assert.rejects(ctx.devTelegram.sendDigest(41, 'early'))
  await ready.promise
  const bridge = start.mock.calls[0].this
  assert.equal(bridge.notifyEnabled, false)
  assert.deepEqual(sent, [])
  assert.equal(ctx.devTelegram.allows(60), false)
  assert.equal(ctx.devTelegram.allows(41), true)
  await assert.rejects(ctx.devTelegram.sendDigest(52, 'wrong recipient'), /ID/)
  await assert.rejects(ctx.devTelegram.sendDigest(60, 'private'), /ID/)
  await ctx.devTelegram.sendDigest(41, 'daily')
  await bridge.stop()
  await assert.rejects(ctx.devTelegram.sendDigest(41, 'late'))
  assert.deepEqual(sent, [{ id: 41, text: 'daily' }])
})

test('Telegram Bot API failures redact the token and proxy credentials', async t => {
  isolated(t)
  const { TelegramClient } = await telegram()
  const client = new TelegramClient('mock-token', {
    fetch: async url => { throw Error(url + ' via http://user:fixture-password@example.test') },
  })
  await assert.rejects(client.getMe(), error => {
    assert.doesNotMatch(error.message, /mock-token|fixture-password/)
    return true
  })
})

test('Cordis mounts the Telegram bridge and withdraws digest access when stopped', { timeout: 5000 }, async t => {
  isolated(t, { DSH_TELEGRAM_TOKEN: 'fixture', DSH_TELEGRAM_ALLOWED_USER_IDS: '41',
    DEVDSH_TELEGRAM_DIGEST: 'on', DEVDSH_TELEGRAM_DIGEST_USER_ID: '41' })
  const { Context } = await import('@deepseek-ai/cordis')
  const plugin = await telegram()
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  for (const service of plugin.inject) ctx.provide(service, {})
  ctx.systemPrompt.context = () => () => {}
  ctx.workspaceRegistry.list = () => []
  ctx.workspaceRegistry.archivedSessionIds = []
  const ready = Promise.withResolvers()
  const calls = []
  t.mock.method(plugin.TelegramClient.prototype, 'call', async (method, body) => {
    calls.push({ method, body })
    if (method === 'getUpdates') {
      setImmediate(ready.resolve)
      return []
    }
    return true
  })
  const fiber = await ctx.plugin(plugin, { allowAllUsers: false })
  await ready.promise
  assert.equal(ctx.devTelegram.ready, true)
  await ctx.devTelegram.sendDigest(41, 'summary')
  assert.deepEqual(calls.filter(row => row.method === 'sendRichMessage').map(row => row.body), [
    { chat_id: 41, rich_message: { markdown: 'summary' } },
  ])
  await fiber.dispose()
  assert.equal(ctx.get('devTelegram'), undefined)
})

test('DevDSH connections require separate opt-ins before registering anything', async t => {
  isolated(t)
  for (const key of ['acp', 'webhook', 'digest']) {
    const plugin = await import('../plugins/dev-connect/lib/' + key + '.js')
    await plugin.apply({ plugin: assert.fail, effect: assert.fail, commands: { register: assert.fail } })
  }
})

// The real Harness ACP client talks to a local pair of streams. No child is launched.
function simulatedAcp(events) {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const exited = Promise.withResolvers()
  const reply = data => stdout.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n')
  let promptId
  const peer = createInterface({ input: stdin })
  // The host subprocess adapter accepts best-effort session/cancel after EOF.
  const lateCancel = error => assert.equal(error.code, 'ERR_STREAM_WRITE_AFTER_END')
  stdin.on('error', lateCancel)
  peer.on('error', lateCancel)
  peer.on('line', line => {
    const request = JSON.parse(line)
    const { id, method, params } = request
    events.push(request)
    if (method === 'initialize') reply({ id, result: { protocolVersion: params.protocolVersion, agentCapabilities: {} } })
    if (method === 'session/new') reply({ id, result: { sessionId: 'external' } })
    if (method === 'session/prompt') {
      promptId = id
      reply({ id: 'check', method: 'session/request_permission', params: {
        sessionId: 'external', toolCall: { toolCallId: 'op', kind: 'edit', title: 'edit' },
        options: [{ optionId: 'allow', name: 'allow', kind: 'allow_once' }],
      } })
    }
    if (id === 'check') {
      reply({ method: 'session/update', params: { sessionId: 'external', update: {
        sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'проверено' },
      } } })
      reply({ id: promptId, result: { stopReason: 'end_turn' } })
    }
  })
  stdin.on('finish', () => {
    stdout.end()
    exited.resolve({ exitCode: 0, signal: null })
  })
  return { stdin, stdout, done: exited.promise, waitForExit: async () => { await exited.promise; return true } }
}

test('Codex and Claude Code use only the selected ACP adapter, reject permissions and send just the task', { timeout: 5000 }, async t => {
  const home = isolated(t)
  const codex = join(home, 'кодекс адаптер.js')
  const claude = join(home, 'claude.exe')
  for (const entry of [codex, claude]) writeFileSync(entry, '')
  process.env.DEVDSH_ACP_CODEX = codex
  process.env.DEVDSH_ACP_CLAUDE = claude
  const { Context } = await import('@deepseek-ai/cordis')
  const plugin = await import('../plugins/dev-connect/lib/acp.js')
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const providers = new Map()
  const calls = []
  const events = []
  let command
  ctx.provide('commands', { register(def) { command = def; return () => {} } })
  ctx.provide('subprocess', { spawn(spec) { calls.push(spec); return simulatedAcp(events) } })
  ctx.provide('subagents', {
    registerProvider(provider) { providers.set(provider.name, provider) },
    async startActivation(spec) {
      assert.equal(spec.delivery, 'caller')
      const run = await providers.get(spec.provider).start({ ...spec, cwd: home })
      return { result: run.result.finally(() => run.dispose()), dispose: () => run.dispose() }
    },
  })
  await ctx.plugin(plugin)
  const invoke = rawInput => command.handler({ rawInput, agent: { session: { id: 'local' } }, signal: new AbortController().signal })
  assert.equal(command.name, 'acp')
  assert.equal((await invoke('codex')).kind, 'error')
  assert.equal((await invoke('unknown whoami')).kind, 'error')
  assert.equal(calls.length, 0)
  for (const adapter of ['codex', 'claude']) {
    const result = await invoke(adapter + ' Проверь отчёт')
    assert.deepEqual(result, { kind: 'success', text: 'проверено' })
  }
  assert.deepEqual(calls.map(call => call.argv), [[process.execPath, codex], [claude]])
  assert.ok(calls.every(call => call.cwd === home))
  assert.deepEqual(events.filter(row => row.method === 'session/prompt').map(row => row.params.prompt),
    [[{ type: 'text', text: 'Проверь отчёт' }], [{ type: 'text', text: 'Проверь отчёт' }]])
  assert.deepEqual(events.filter(row => row.id === 'check').map(row => row.result.outcome.outcome), ['cancelled', 'cancelled'])
})

test('ACP refuses relative commands and shell wrappers before registration', async t => {
  const home = isolated(t)
  const { apply } = await import('../plugins/dev-connect/lib/acp.js')
  for (const path of ['codex-acp', join(home, 'wrapper.cmd'), join(home, 'missing.js')]) {
    process.env.DEVDSH_ACP_CODEX = path
    await assert.rejects(apply({ plugin: assert.fail }), /DEVDSH_ACP_CODEX/)
  }
})

test('ACP cancellation stops the selected run and hides failures from child runtime', async t => {
  isolated(t, { DEVDSH_ACP_CODEX: process.execPath })
  const { apply } = await import('../plugins/dev-connect/lib/acp.js')
  const ctx = context(t)
  const controller = new AbortController()
  const published = Promise.withResolvers()
  const pending = Promise.withResolvers()
  let command, disposed = 0
  ctx.plugin = async () => {}
  ctx.commands = { register(def) { command = def; return () => {} } }
  ctx.subagents = { async startActivation() {
    setImmediate(published.resolve)
    return { result: pending.promise, async dispose() {
      disposed++
      pending.resolve({ stopReason: 'aborted', output: [] })
    } }
  } }
  await apply(ctx)
  const invoke = (rawInput, signal = new AbortController().signal) => command.handler({ rawInput, agent: {}, signal })
  assert.equal((await invoke('claude test')).kind, 'error')
  const running = invoke('codex test', controller.signal)
  await published.promise
  controller.abort()
  assert.equal((await running).kind, 'error')
  assert.equal(disposed, 1)
  ctx.subagents.startActivation = async () => { throw Error('private child details') }
  const failure = await invoke('codex test')
  assert.equal(failure.kind, 'error')
  assert.doesNotMatch(failure.text, /private child details/)
})

const webhookToken = 'test-' + 'w'.repeat(40)

async function webhookFixture(t) {
  isolated(t, { DEVDSH_WEBHOOK: 'on', DEVDSH_WEBHOOK_TOKEN: webhookToken })
  const { apply } = await import('../plugins/dev-connect/lib/webhook.js')
  const ctx = context(t)
  const prompts = []
  let command, route
  const workspace = { id: 'W', sessionIds: ['a', 'b'], status: async () => 'ok' }
  ctx.workspaceRegistry = { list: () => [workspace], archivedSessionIds: [] }
  ctx.commands = { register(def) { command = def; return () => {} } }
  ctx.webServer = {
    getOrigin: () => 'http://127.0.0.1:3080',
    register(def) {
      assert.equal(route, undefined)
      route = def
      return () => { route = undefined }
    },
  }
  ctx.sessionController = { async prompt(request) { prompts.push(request); return { accepted: true } } }
  apply(ctx)
  assert.equal(command.name, 'webhook')
  assert.equal(route, undefined)
  const invoke = (rawInput, id = 'a') => command.handler({ rawInput, agent: { session: { id } } })
  const result = await invoke('start')
  assert.equal(result.kind, 'success')
  assert.match(result.text, /127\.0\.0\.1:3080\/devdsh\/webhook/u)
  assert.ok(!result.text.includes(webhookToken))
  const current = route
  const post = async ({ body = '{"text":"событие"}', method = 'POST', url = current.path, headers = {}, remote = '127.0.0.1' } = {}) => {
    const request = Object.assign(Readable.from([Buffer.from(body)]), {
      headers: { 'content-type': 'application/json', host: '127.0.0.1:3080', authorization: 'Bearer ' + webhookToken, ...headers },
      socket: { remoteAddress: remote }, method, url,
    })
    const response = { setHeader() {}, end() {}, writeHead(code) { this.statusCode = code } }
    await current.handler(request, response)
    return response.statusCode
  }
  return { ctx, workspace, prompts, post, invoke, route: () => route }
}

test('Webhook rejects missing or short secrets without registering a route', async t => {
  isolated(t, { DEVDSH_WEBHOOK: 'on' })
  const { apply } = await import('../plugins/dev-connect/lib/webhook.js')
  const ctx = { effect: assert.fail }
  assert.throws(() => apply(ctx), /DEVDSH_WEBHOOK_TOKEN/)
  process.env.DEVDSH_WEBHOOK_TOKEN = 'short'
  assert.throws(() => apply(ctx), /DEVDSH_WEBHOOK_TOKEN/)
})

test('Webhook authorizes local bearer requests only, validates the body and never accepts a caller-selected chat', async t => {
  const { post, route, prompts } = await webhookFixture(t)
  assert.equal(route().auth({ headers: {} }), 'deny')
  assert.equal(route().auth({ headers: { authorization: 'Bearer ' + webhookToken } }), 'anonymous')
  assert.equal(await post({ headers: { authorization: undefined } }), 403)
  assert.equal(await post({ headers: { authorization: 'Bearer ' + 'x'.repeat(webhookToken.length) } }), 403)
  assert.equal(await post({ remote: '10.0.0.8' }), 403)
  assert.equal(await post({ headers: { origin: 'https://other.invalid' } }), 403)
  assert.equal(await post({ headers: { 'x-forwarded-for': '10.0.0.8' } }), 403)
  assert.equal(await post({ url: '/devdsh/webhook?token=' + webhookToken }), 403)
  assert.equal(await post({ method: 'GET' }), 405)
  assert.equal(await post({ headers: { 'content-type': 'text/plain' } }), 415)
  assert.equal(await post({ body: 'x'.repeat(65537) }), 413)
  assert.equal(await post({ body: '{invalid' }), 400)
  assert.equal(await post({ body: '{"text":" "}' }), 400)
  assert.equal(await post({ body: '{"text":"x","sessionId":"b"}' }), 400)
  assert.deepEqual(prompts, [])
})

test('Webhook queues one message in the selected session and rejects a burst or delivery after stop', async t => {
  const { post, route, prompts, invoke } = await webhookFixture(t)
  assert.equal((await invoke('start', 'b')).kind, 'error')
  assert.equal(await post(), 202)
  assert.equal(await post(), 429)
  assert.equal((await invoke('stop', 'b')).kind, 'error')
  assert.equal((await invoke('stop')).kind, 'success')
  assert.equal(route(), undefined)
  assert.equal(await post(), 410)
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].sessionId, 'a')
  assert.equal(prompts[0].mode, 'queue')
  assert.match(prompts[0].content[0].text, /вебхук[\s\S]*событие/iu)
  assert.ok(!JSON.stringify(prompts).includes(webhookToken))
})

test('Webhook does not resume a moved, missing or archived session', async t => {
  const { post, ctx, workspace, prompts } = await webhookFixture(t)
  ctx.workspaceRegistry.archivedSessionIds.push('a')
  assert.equal(await post(), 409)
  ctx.workspaceRegistry.archivedSessionIds.length = 0
  workspace.id = 'other'
  assert.equal(await post(), 409)
  workspace.sessionIds = []
  assert.equal(await post(), 409)
  assert.deepEqual(prompts, [])
})

test('Stopping a webhook waits out pending checks and denies the old route after a restart', async t => {
  const { post, workspace, invoke, prompts } = await webhookFixture(t)
  const entered = Promise.withResolvers()
  const checked = Promise.withResolvers()
  workspace.status = () => { entered.resolve(); return checked.promise }
  const incoming = post()
  await entered.promise
  const stopping = invoke('stop')
  checked.resolve('ok')
  assert.equal(await incoming, 410)
  assert.equal((await stopping).kind, 'success')
  assert.equal((await invoke('start', 'b')).kind, 'success')
  assert.equal(await post(), 410)
  assert.deepEqual(prompts, [])
})

test('Webhook remains disabled if the host cannot supply a loopback URL', async t => {
  const { ctx, invoke, route } = await webhookFixture(t)
  await invoke('stop')
  ctx.webServer.getOrigin = () => { throw Error('internal server details') }
  const result = await invoke('start')
  assert.equal(result.kind, 'error')
  assert.doesNotMatch(result.text, /internal server details/)
  assert.equal(route(), undefined)
})

test('Telegram rejects a restored chat binding outside the current allowlist', async t => {
  const home = isolated(t)
  const { TelegramBridge } = await telegram()
  const calls = []
  const ctx = context(t)
  const workspace = { id: 'W', sessionIds: ['a'], title: 'work', status: async () => 'ok' }
  ctx.workspaceRegistry.list = () => [workspace]
  ctx.sessionController = { resolveAgent: async id => { calls.push(id); return { agent: {} } } }
  const bot = new TelegramBridge(ctx, { client: {}, token: 'fixture', allowedUserIds: [41], resultCacheDirectory: home })
  t.after(() => bot.stop())
  await assert.rejects(bot.connectCurrent(60, 'a'), /ID/)
  assert.deepEqual(calls, [])
  await bot.connectCurrent(41, 'a')
  assert.deepEqual(calls, ['a'])
})

test('Telegram digest requires an explicitly allowlisted recipient and valid morning time', async t => {
  isolated(t, { DEVDSH_TELEGRAM_DIGEST: 'on' })
  const { apply } = await import('../plugins/dev-connect/lib/digest.js')
  const ctx = { devTelegram: { allows: id => id === 41 }, effect: assert.fail }
  for (const id of ['', '41,52', '52', '-41']) {
    process.env.DEVDSH_TELEGRAM_DIGEST_USER_ID = id
    assert.throws(() => apply(ctx), /DEVDSH_TELEGRAM_DIGEST_USER_ID/)
  }
  process.env.DEVDSH_TELEGRAM_DIGEST_USER_ID = '41'
  process.env.DEVDSH_TELEGRAM_DIGEST_TIME = '24:00'
  assert.throws(() => apply(ctx), /DEVDSH_TELEGRAM_DIGEST_TIME/)
})

test('Morning digest uses only the chosen project, runs once across restarts and skips disconnected or late delivery', async t => {
  isolated(t, {
    DEVDSH_TELEGRAM_DIGEST: 'on', DEVDSH_TELEGRAM_DIGEST_USER_ID: '41',
    DEVDSH_TELEGRAM_DIGEST_TIME: '08:30', DEVDSH_TELEGRAM_DIGEST_PROJECT: 'DEV',
  })
  const { apply } = await import('../plugins/dev-connect/lib/digest.js')
  const sent = []
  const yesterday = new Date(2026, 11, 25, 16).getTime()
  const tasks = [
    { projectId: 'dev', status: 'done', updatedAt: yesterday },
    { projectId: 'dev', status: 'done', updatedAt: new Date(2026, 11, 23).getTime() },
    { projectId: 'dev', status: 'in_progress', title: 'private-title', identifier: 'DEV-1', source: { dsh: { runs: [
      { at: yesterday, tokens: { total: 123, complete: true } },
      { at: yesterday, projectId: 'other', tokens: { total: 599, complete: true } },
      { at: new Date(2026, 11, 26, 6).getTime(), tokens: { total: 998, complete: true } },
    ] } } },
    { projectId: 'dev', status: 'in_review', identifier: 'DEV-2' },
    { projectId: 'dev', status: 'blocked', identifier: 'DEV-3' },
    { projectId: 'other', status: 'blocked', identifier: 'OTHER-4' },
  ]
  let reads = 0, tick, stop, now = new Date(2026, 11, 26, 8, 29).getTime()
  t.mock.method(Date, 'now', () => now)
  t.mock.method(globalThis, 'setInterval', callback => { tick = callback; return { unref() {} } })
  const ctx = {
    effect(start) { stop = start() },
    devTelegram: { ready: false, allows: id => id === 41, async sendDigest(id, text) { sent.push({ id, text }) } },
    taskboard: { provider: {
      listProjects: () => [{ id: 'dev', key: 'DEV' }, { id: 'other', key: 'OTHER' }],
      listTasks({ offset, limit }) { reads++; return tasks.slice(offset, offset + limit) },
    } },
    logger: { warn: assert.fail },
  }
  apply(ctx)
  ctx.devTelegram.ready = true
  await tick()
  ctx.devTelegram.ready = false
  now += 60_000
  await tick()
  assert.equal(reads, 0)
  ctx.devTelegram.ready = true
  await Promise.all([tick(), tick()])
  await stop()
  apply(ctx)
  await tick()
  now = new Date(2026, 11, 27, 12, 0).getTime()
  await tick()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].id, 41)
  const text = sent[0].text
  assert.match(text, /Завершено.*1/)
  assert.match(text, /В работе.*DEV-1/)
  assert.match(text, /На проверке.*DEV-2/)
  assert.match(text, /Заблокировано.*DEV-3/)
  assert.match(text, /Токены за вчера.*123/)
  assert.doesNotMatch(text, /OTHER|private-title|599|998/)
  now = new Date(2026, 11, 28, 8, 31).getTime()
  await tick()
  assert.equal(sent.length, 2)
  await stop()
  now += 86400_000
  await tick()
  assert.equal(sent.length, 2)
})

test('Telegram ignores generated local attachments unless enabled and confines enabled uploads to the project', async t => {
  const home = isolated(t)
  const { TelegramBridge } = await telegram()
  const project = join(home, 'work')
  mkdirSync(project)
  writeFileSync(join(project, 'ok.png'), 'image')
  writeFileSync(join(home, 'outside.txt'), 'private')
  linkSync(join(home, 'outside.txt'), join(project, 'link.txt'))
  const make = allowFiles => {
    const bridge = new TelegramBridge(context(t), { client: {}, token: 'fixture', allowedUserIds: [41], allowFiles })
    t.after(() => bridge.stop())
    return bridge
  }
  const markdown = '![ok](ok.png) ![no](../outside.txt) ![link](link.txt)'
  const off = make(undefined)
  assert.deepEqual((await off.inlineMedia(markdown, project, [])).media, [])
  const on = make(true)
  const result = await on.inlineMedia(markdown, project, [])
  assert.deepEqual(result.media.map(file => file.path), [join(project, 'ok.png')])
  const files = new Map([[join(home, 'outside.txt'), 'outside']])
  assert.deepEqual((await on.checkFiles(files, project)).ready, [])
})
