import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { SqliteTaskboardProvider } from '../plugins/dsh-taskboard/lib/sqlite/provider.js'
import { createTaskboardDesktop, turnRecord } from '../plugins/dsh-taskboard/lib/taskboard-desktop.js'

const rates = [{ model: 'priced', currency: 'USD', effectiveFrom: '2021-01-01',
  perMillion: { inputTokens: 2, outputTokens: 4, cacheReadTokens: 1, cacheWriteTokens: 3 } }]
const start = Date.now()
function events({ model = 'priced', result = 'Готово', at = start, usage = true, changes = [] } = {}) {
  const values = { inputTokens: 100, cacheReadTokens: 50, outputTokens: 20, totalTokens: 170 }
  const assistant = {
    step: 1, stream: [], message: { id: 'm', role: 'assistant', content: [{ type: 'text', text: result }],
      source: { kind: 'model', provider: 'fixture', model } },
    ...(usage ? { usage: values } : {}),
  }
  return [
    ['turn/start'], ['user/message', { source: { kind: 'user', rpcId: 'human-request' } }],
    ['step/start', { step: 1 }], ['assistant/message', assistant], ...changes,
    ['step/end', { step: 1 }], ['turn/end', { reason: { kind: 'completed' } }],
  ].map(([type, data], index) => ({ type, seq: index + 10, time: at + index, data: { turn: 1, ...data } }))
}

function board(t, history = events()) {
  const directory = mkdtempSync(join(tmpdir(), 'devdsh-runs-'))
  const cwd = join(directory, 'project')
  mkdirSync(cwd)
  const databasePath = join(directory, 'tasks.sqlite')
  const provider = new SqliteTaskboardProvider(databasePath, { root: join(directory, 'attachments') })
  t.after(() => {
    provider.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const actor = { kind: 'human', actorId: 'desktop' }
  const project = provider.createProject({ key: 'DEV', name: 'Code', workspaceId: 'ws' }, actor)
  const { id } = provider.createTask({ projectId: project.id, title: 'Test', creator: 'desktop',
    source: { dsh: { sessionId: 'main', bindings: { main: { afterSeq: 10 } } } } }, actor)
  const opened = []
  const main = { id: 'main', seq: 20, header: { cwd }, ownEvents: () => history }
  const child = { id: 'child', header: { cwd, origin: 'subagent', parentSession: 'main' },
    ownEvents: () => events({ model: 'unknown', result: 'Подготовлено' }) }
  const services = { desktopFiles: { canOpen: () => true, open: request => opened.push(request) } }
  const ctx = {
    taskboard: { provider, config: { databasePath } },
    workspaceRegistry: { list: () => [{ id: 'ws', path: cwd }] },
    agents: new Map([['main', { session: main }]]), get: name => services[name],
    sessionController: { list: () => ({ items: [] }) },
  }
  const desktop = createTaskboardDesktop(ctx, { rates })
  const task = () => provider.getTaskDetail(id).task
  const send = (method, payload = {}) => desktop.dispatch('desktop.' + method, { taskId: id, expectedVersion: task().version, ...payload })
  return { ctx, services, main, child, cwd, task, send, desktop, opened, project }
}

test('repeated delivery and replay count each parent and child turn once and preserve the main result', async t => {
  const { desktop, main, child, task, send } = board(t)
  for (const session of [main, child]) desktop.observe(session, session.ownEvents().at(-1))
  const before = task()
  for (const session of [child, main]) {
    desktop.observe(session, session.ownEvents().at(-1))
    desktop.reconcile(session)
  }
  assert.deepEqual(task(), before)
  const { runs, tokens, result } = before.source.dsh
  assert.deepEqual(tokens, { input: 300, output: 40, total: 340, complete: true })
  assert.equal(result, 'Готово')
  assert.deepEqual(runs.map(run => run.key), ['main:10', 'child:10'])
  assert.equal(runs[0].trigger, 'user')
  assert.equal(runs[0].startedAt, start)
  assert.equal(runs[0].at, start + 5)
  assert.deepEqual(runs[0].models, ['priced'])
  assert.equal(runs[0].cost.usd, 0.00033)
  assert.equal(runs[1].subagent, true)
  assert.equal(runs[1].parentSessionId, 'main')
  assert.equal(runs[1].cost.usd, null)
  const { budget } = await send('status')
  assert.equal(budget.money.incomplete, true)
  assert.equal(budget.money.spent, 0.00033)
  assert.equal(budget.spent, 340)
})

test('missing usage and missing prices do not look like free turns', async t => {
  const { desktop, main, send, task } = board(t, events({ usage: false }))
  desktop.reconcile(main)
  assert.equal(task().source.dsh.tokens.total, null)
  const { budget } = await send('status')
  assert.equal(budget.incomplete, true)
  assert.equal(budget.money.incomplete, true)
  const record = turnRecord(main, events())
  assert.equal(record.cost.usd, null)
})

test('task and monthly project budgets warn, persist and stop the next dispatch before opening a chat', async t => {
  const { desktop, main, child, task, send, ctx } = board(t)
  desktop.reconcile(main)
  await send('budget', { scope: 'task', tokens: 200, usd: 1.5 })
  assert.equal((await send('status')).budget.state, 'warning')
  assert.deepEqual(task().source.dsh.budget, { tokens: 200, usd: 1.5 })
  await assert.rejects(send('budget', { scope: 'task', tokens: -1 }), { code: 'TASK_BUDGET_INVALID' })
  await assert.rejects(send('budget', { scope: 'project', usd: 0 }), { code: 'TASK_BUDGET_INVALID' })
  await send('budget', { scope: 'project', tokens: 330, projectRevision: null })
  desktop.observe(child, child.ownEvents().at(-1))
  await assert.rejects(send('continue'), { code: 'TASK_BUDGET_EXCEEDED' })
  await send('budget', { scope: 'task', tokens: null })
  const restarted = createTaskboardDesktop(ctx, { rates })
  const current = { taskId: task().id, expectedVersion: task().version }
  const { projectBudget, budget } = await restarted.dispatch('desktop.status', current)
  assert.equal(budget.limit, null)
  assert.equal(budget.money.limit, 1.5)
  assert.equal(projectBudget.limit, 330)
  assert.equal(projectBudget.spent, 340)
  assert.equal(projectBudget.state, 'exceeded')
  await assert.rejects(restarted.dispatch('desktop.review', current), { code: 'TASK_BUDGET_EXCEEDED' })
  await assert.rejects(send('budget', { scope: 'project', tokens: 500, projectRevision: null }), { code: 'TASK_STALE_VERSION' })
})

test('a previous month is absent from monthly spend, while the task keeps the turn', async t => {
  const { desktop, main, send } = board(t, events({ at: new Date(2022, 1, 15).getTime() }))
  desktop.reconcile(main)
  const { budget, projectBudget } = await send('status')
  assert.equal(projectBudget.spent, 0)
  assert.equal(budget.spent, 170)
})

test('only successful edits inside the project can be opened through the rc.4 desktop service', async t => {
  const changes = ['результат с пробелами.md', 'failed.md', '../outside.txt', 'folder/file.md'].flatMap((file, i) => [
    ['tool/call', { name: 'write', arguments: JSON.stringify({ file_path: file }), callId: String(i) }],
    ['tool/result', { message: { toolCallId: String(i), isError: i === 1 } }],
  ])
  const { desktop, main, cwd, task, send, opened } = board(t, events({ changes }))
  writeFileSync(join(cwd, 'результат с пробелами.md'), 'OK')
  writeFileSync(join(cwd, 'unrelated.md'), 'private')
  writeFileSync(join(cwd, '..', 'file.md'), 'private')
  symlinkSync(join(cwd, '..'), join(cwd, 'folder'), 'junction')
  desktop.reconcile(main)
  assert.deepEqual(task().source.dsh.runs[0].files, ['результат с пробелами.md', 'folder/file.md'])
  for (const path of ['unrelated.md', 'failed.md', '../outside.txt', 'folder/file.md']) {
    await assert.rejects(send('openFile', { path }), { code: 'TASK_FILE_UNKNOWN' })
  }
  await send('openFile', { path: 'результат с пробелами.md' })
  assert.deepEqual(opened, [{ path: join(cwd, 'результат с пробелами.md') }])
})

test('late native summaries replace tool guesses and survive replay without a live summary', t => {
  const { desktop, services, main, cwd, task } = board(t)
  desktop.reconcile(main)
  services.workspaceChanges = { summary: (id, seq) => id === 'main' && seq === 16
    ? { cwd, files: [{ path: 'result.txt' }, { path: 'result.txt' }], total: 1 } : undefined }
  desktop.observe(main, { type: 'workspace/changes', seq: 16, data: { turn: 1 } })
  const withFiles = task()
  assert.deepEqual(withFiles.source.dsh.runs[0].files, ['result.txt'])
  delete services.workspaceChanges
  desktop.reconcile(main)
  assert.deepEqual(task(), withFiles)
})

test('the bundled task card shows the run, cost, budget and linked file as text', t => {
  const changes = [['tool/call', { name: 'edit', arguments: { file_path: 'readme.md' }, callId: 'c' }],
    ['tool/result', { message: { toolCallId: 'c' } }]]
  const { main, task, project, desktop } = board(t, events({ changes }))
  desktop.reconcile(main)
  const web = createRequire(new URL('../../apps/web/package.json', import.meta.url))
  const { createElement } = web('react')
  const { renderToStaticMarkup } = web('react-dom/server')
  let plugin
  const window = { __ModuleLoader__: { load: ({ factory }) => { plugin = factory(web) } } }
  runInNewContext(readFileSync(new URL('../plugins/dsh-taskboard/lib/client.js', import.meta.url), 'utf8'), { window, URL })
  const html = renderToStaticMarkup(createElement(plugin.DesktopTaskControls, { task: task(), project }))
  for (const visible of ['История запусков', 'Бюджет', 'readme.md', '0,00033', 'priced']) assert.ok(html.includes(visible), visible)
})

async function clientFixture(t) {
  const web = createRequire(new URL('../../apps/web/package.json', import.meta.url))
  const { JSDOM } = web('jsdom')
  const dom = new JSDOM('<main></main>', { url: 'https://local.example' })
  const { window } = dom
  const { document } = window
  Object.assign(globalThis, { window, document, IS_REACT_ACT_ENVIRONMENT: true })
  const { createElement, act } = web('react')
  const root = web('react-dom/client').createRoot(document.querySelector('main'))
  t.after(async () => {
    await act(() => root.unmount())
    window.close()
    delete globalThis.window
    delete globalThis.document
    delete globalThis.IS_REACT_ACT_ENVIRONMENT
  })
  const client = (name, fetch) => {
    let plugin
    window.__ModuleLoader__ = { load: ({ factory }) => { plugin = factory(web) } }
    runInNewContext(readFileSync(new URL('../plugins/' + name + '/lib/client.js', import.meta.url), 'utf8'),
      { window, URL, document, fetch, setInterval, clearInterval })
    return plugin
  }
  const render = (component, props) => act(async () => { root.render(createElement(component, props)) })
  return { document, client, render, act }
}

test('the card fetches discussion on click and renders tracker markup as plain text', async t => {
  const { task, project } = board(t)
  const { document, client, render, act } = await clientFixture(t)
  const calls = []
  const mutate = async endpoint => {
    calls.push(endpoint)
    if (endpoint === 'desktop.options') return { chats: [], specs: [] }
    if (endpoint === 'desktop.discussion') return { items: [{ id: 'm', author: 'A', text: '<em>OK</em>' }] }
  }
  const imported = task()
  imported.source.tracker = { provider: 'redmine' }
  imported.source.ticket = 'https://red.example/issues/21'
  await render(client('dsh-taskboard').DesktopTaskControls, { task: imported, project, mutate })
  assert.equal(calls.includes('desktop.discussion'), false)
  const button = [...document.querySelectorAll('button')].find(item => /обсуждени/iu.test(item.textContent))
  assert.ok(button)
  await act(async () => button.click())
  assert.equal(calls.filter(item => item === 'desktop.discussion').length, 1)
  assert.match(document.body.textContent, /<em>OK<\/em>/u)
  assert.equal(document.querySelector('em'), null)
})

test('the OpenSpec project settings offer both optional trackers and organization fields', async t => {
  const { document, client, render } = await clientFixture(t)
  const plugin = client('dsh-openspec-workflow', () => Response.json({
    ok: true, ticketSource: { provider: 'yandex', url: 'https://tracker.yandex.ru/DEV', revision: 'r' },
    ticketAccess: { configured: false, revision: null },
  }))
  let settings
  plugin.apply({ effect() {}, inject() {}, slots: {
    inject: (name, install) => name === 'settings.section' && install(),
    register: (options, component) => { settings = component },
  } })
  await render(settings, { sessionId: 'chat' })
  for (const value of ['redmine', 'yandex']) assert.ok(document.querySelector('option[value="' + value + '"]'))
  assert.ok(document.querySelector('[data-ticket-access="yandex"] input[type="password"]'))
  assert.ok(document.querySelector('[data-ticket-access="yandex"] input[name="organizationId"]'))
})

test('built-in reference rates use their effective date and can be turned off', t => {
  const { ctx, task, main } = board(t, events({ model: 'deepseek-flash', at: Date.UTC(2026, 8, 1) }))
  const defaults = createTaskboardDesktop(ctx)
  defaults.reconcile(main)
  const [run] = task().source.dsh.runs
  // TokenLedger rounds each estimate to six decimals.
  assert.equal(run.cost.usd, 0.000027)
  assert.equal(run.cost.effectiveFrom, '2026-08-17')
  assert.equal(run.cost.reference, true)
  const before = board(t, events({ model: 'deepseek-flash', at: Date.UTC(2026, 5, 1) }))
  createTaskboardDesktop(before.ctx).reconcile(before.main)
  assert.equal(before.task().source.dsh.runs[0].cost.usd, null)
  const disabled = board(t, events({ model: 'deepseek-flash', at: Date.UTC(2026, 8, 1) }))
  createTaskboardDesktop(disabled.ctx, { rates: [] }).reconcile(disabled.main)
  assert.equal(disabled.task().source.dsh.runs[0].cost.usd, null)
})

test('an earlier workspace summary cannot replace the final files during replay', t => {
  const { desktop, services, main, task, cwd } = board(t, events({ changes: [['workspace/changes']] }))
  services.workspaceChanges = { summary: (_id, seq) => ({ cwd, files: [{ path: seq === 17 ? 'final.md' : 'draft.md' }], total: 1 }) }
  desktop.reconcile(main)
  desktop.observe(main, { type: 'workspace/changes', seq: 17, data: { turn: 1 } })
  const before = task()
  assert.deepEqual(before.source.dsh.runs[0].files, ['final.md'])
  desktop.reconcile(main)
  assert.deepEqual(task(), before)
})

test('a child working in another folder cannot link its files to same-name files in the main project', t => {
  const { desktop, child, cwd, task } = board(t)
  child.header.cwd = join(cwd, '..', 'different-project')
  child.ownEvents = () => events({ changes: [
    ['tool/call', { name: 'write', arguments: { file_path: 'file.txt' }, callId: 'w' }],
    ['tool/result', { message: { toolCallId: 'w' } }],
  ] })
  desktop.reconcile(child)
  const [run] = task().source.dsh.runs
  assert.equal(run.tokens.total, 170)
  assert.deepEqual(run.files ?? [], [])
})

test('the card submits a valid task budget and shows a warning at 80 percent', async t => {
  const { desktop, main, project, task } = board(t)
  desktop.reconcile(main)
  const { document, client, render, act } = await clientFixture(t)
  const mutate = (endpoint, payload) => desktop.dispatch(endpoint, payload)
  await render(client('dsh-taskboard').DesktopTaskControls, { task: task(), project, mutate })
  const form = document.querySelector('fieldset')
  const input = form.querySelector('input')
  const descriptor = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')
  await act(async () => {
    descriptor.set.call(input, '200')
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  const save = form.querySelector('button')
  assert.ok(!save.disabled)
  await act(async () => save.click())
  assert.equal(task().source.dsh.budget.tokens, 200)
  assert.match(document.body.textContent, /Осталось до 20%/u)
})

test('rebinding a chat skips work done while it was detached, including old subagent turns', async t => {
  const { desktop, ctx, main, child, send, task } = board(t)
  ctx.sessionController.resolveAgent = () => ({ agent: { session: main, status: 'idle' } })
  ctx.sessionController.state = () => ({ running: false })
  main.ownEvents = () => []
  main.seq = 10
  await send('configure', { sessionId: '' })
  main.ownEvents = () => events()
  main.seq = 16
  await send('configure', { sessionId: main.id })
  child.ownEvents = () => events({ at: Date.UTC(2022, 1, 2) })
  desktop.reconcile(main)
  desktop.reconcile(child)
  assert.deepEqual(task().source.dsh.runs ?? [], [])
})

test('an unreadable monthly budget blocks dispatch and preserves the original file', async t => {
  const { ctx, send } = board(t)
  const file = ctx.taskboard.config.databasePath + '.budgets.json'
  writeFileSync(file, '{broken')
  await assert.rejects(send('continue'), { code: 'TASK_BUDGET_READ' })
  await assert.rejects(send('budget', { scope: 'project', tokens: 10, projectRevision: null }), { code: 'TASK_BUDGET_READ' })
  assert.equal(readFileSync(file, 'utf8'), '{broken')
})

test('a budget in USD stops dispatch even without a token limit', async t => {
  const { ctx, main, send } = board(t)
  const premium = [{ ...rates[0], perMillion: { inputTokens: 200, cacheReadTokens: 100, outputTokens: 400 } }]
  createTaskboardDesktop(ctx, { rates: premium }).reconcile(main)
  await send('budget', { scope: 'task', usd: 0.02 })
  const { budget } = await send('status')
  assert.equal(budget.money.spent, 0.033)
  assert.equal(budget.money.state, 'exceeded')
  assert.equal(budget.limit, null)
  await assert.rejects(send('continue'), { code: 'TASK_BUDGET_EXCEEDED' })
})
