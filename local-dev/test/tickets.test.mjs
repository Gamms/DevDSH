import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { bitrixReadMethod, readBitrixTickets } from '../plugins/dsh-openspec-workflow/lib/openspec-bitrix.js'
import { listOpenSpecTickets, prepareTicketCreation, readOpenSpecTicket } from '../plugins/dsh-openspec-workflow/lib/openspec-ticket-source.js'
import { accessStatus, saveAccess, ticketConnections } from '../plugins/dsh-openspec-workflow/lib/ticket-connections.js'
import { importOpenSpecTickets } from '../plugins/dsh-openspec-workflow/lib/openspec-workspace.js'
import { readTicketLinks, saveTicketLink, saveTicketSourceConfig } from '../plugins/dsh-openspec-workflow/lib/openspec-tickets.js'
import { SqliteTaskboardProvider } from '../plugins/dsh-taskboard/lib/sqlite/provider.js'
import { createTaskboardDesktop } from '../plugins/dsh-taskboard/lib/taskboard-desktop.js'

function workspace(t) {
  const path = mkdtempSync(join(tmpdir(), 'devdsh-ticket-'))
  const provider = new SqliteTaskboardProvider(join(path, 'tasks.sqlite'), { root: join(path, 'attachments') })
  t.after(() => {
    provider.close()
    rmSync(path, { recursive: true, force: true })
  })
  const session = { id: 'chat', seq: 5, header: { cwd: path }, ownEvents: () => [] }
  const ctx = {
    taskboard: { provider }, workspaceRegistry: { list: () => [{ id: 'project', path }] },
    sessionController: { resolveAgent: () => ({ agent: { session, status: 'idle' } }), state: () => ({ running: false }) },
    openSpecWorkspace: { forRequest: () => ({ activeChange: id => assert.equal(id, 'fix-search') }) },
  }
  return { ctx, path, provider }
}

test('Bitrix24 reimport preserves the card, local status, chat and OpenSpec by portal and task ID', async t => {
  const { ctx, path, provider } = workspace(t)
  const desktop = createTaskboardDesktop(ctx)
  const methods = []
  const tools = ['list', 'get', 'update', 'delete', 'complete'].map(method => ({
    name: 'mcp__office__tasks.task.' + method, parameters: { properties: { filter: {}, taskId: {}, select: {} } },
  }))
  const api = { tools: { getAll: () => tools } }
  const read = async (url, responsibleId) => {
    const input = { url, server: 'office' }
    const task = { id: '42', responsibleId, status: 2, title: 'Search', description: 'Find matches' }
    const call = (name, args) => {
      methods.push(name)
      if (name.endsWith('.list')) return { result: { tasks: [task] } }
      assert.equal(args.taskId, 42)
      return { result: { task } }
    }
    const list = await readBitrixTickets(api, {}, input, call)
    return readBitrixTickets(api, {}, input, call, list.issues[0].ticket)
  }
  const importOne = issue => desktop.importTickets({ workspaceId: 'project', issues: [issue] })
  const initial = await read('https://first.example', '7')
  const [task] = (await importOne(initial)).imported
  const active = provider.approve(task.id, task.version, { kind: 'human', actorId: 'desktop' })
  const saved = await desktop.dispatch('desktop.configure', {
    taskId: task.id, expectedVersion: active.version, sessionId: 'chat', specTarget: 'fix-search',
  })
  assert.equal(saved.task.status, 'todo')
  assert.equal(saved.task.source.dsh.sessionId, 'chat')
  assert.equal(saved.task.source.dsh.spec.target, 'fix-search')
  const root = join(path, 'openspec')
  mkdirSync(join(root, 'changes', 'fix-search'), { recursive: true })
  const link = saveTicketLink(root, { target: 'changes/fix-search', ticket: initial.ticket, expectedRevision: null })

  const moved = await read('https://first.example', '55')
  assert.notEqual(moved.ticket, initial.ticket)
  const repeated = await importOne(moved)
  assert.deepEqual(repeated.skipped, [task.id])
  assert.deepEqual(repeated.imported, [])
  assert.deepEqual(provider.getTaskDetail(task.id).task, saved.task)
  const other = await read('https://other.example', '55')
  const separate = await importOne(other)
  assert.equal(separate.imported.length, 1)
  assert.notEqual(separate.imported[0].id, task.id)
  assert.deepEqual(prepareTicketCreation(root, [moved.ticket, other.ticket]), {
    tickets: [other.ticket], skipped: [{ ticket: moved.ticket, targets: ['changes/fix-search'], reason: 'linked' }],
  })
  assert.equal(readTicketLinks(root).revision, link.revision)
  assert.deepEqual(methods, Array(3).fill(['mcp__office__tasks.task.list', 'mcp__office__tasks.task.get']).flat())
  for (const tool of tools.slice(2)) assert.equal(bitrixReadMethod(tool.name), null)
})

function projectTracker(t) {
  const { ctx, path, provider } = workspace(t)
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = join(path, 'profile')
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  })
  const agent = { session: { id: 'chat', header: { cwd: path } } }
  ctx.agents = new Map([['chat', agent]])
  ctx.ticketConnections = ticketConnections
  ctx.get = name => ctx[name]
  ctx.sessionController.list = () => ({ items: [] })
  ctx.taskboardDesktop = createTaskboardDesktop(ctx)
  const openSpecRoot = join(path, 'openspec')
  const workspaceData = { workspaceRoot: path, openSpecRoot }
  const connect = (provider, url, fields = {}) => {
    const source = saveTicketSourceConfig(openSpecRoot, { provider, url, expectedRevision: null })
    workspaceData.ticketSource = () => source
    const grant = (input = {}) => saveAccess(workspaceData, {
      provider, revision: accessStatus(workspaceData).revision, sourceRevision: source.revision,
      value: 'test-only-fake', ...fields, ...input,
    })
    return { source, grant }
  }
  async function importList(list) {
    workspaceData.ticketList = { ...list, mode: 'mcp', status: 'ready', sessionId: 'chat', sourceRevision: workspaceData.ticketSource().revision }
    return importOpenSpecTickets(ctx, workspaceData, { sessionId: 'chat', tickets: list.issues.map(issue => issue.ticket) })
  }
  const discussion = task => ctx.taskboardDesktop.dispatch('desktop.discussion', { taskId: task.id, expectedVersion: task.version })
  return { ctx, agent, provider, connect, importList, discussion, workspaceData }
}

test('Redmine only reads the configured project on demand and keeps discussion out of the card', async t => {
  const { ctx, agent, provider, connect, importList, discussion, workspaceData } = projectTracker(t)
  const requests = []
  const issue = { id: 21, subject: 'Test', description: 'Details', status: { name: 'Open' } }
  t.mock.method(globalThis, 'fetch', async (value, options) => {
    const url = new URL(value)
    requests.push([url.pathname, url.searchParams.get('include')])
    assert.equal(url.origin, 'https://red.example')
    assert.equal(options.method, 'GET')
    assert.equal(options.redirect, 'error')
    assert.equal(new Headers(options.headers).get('X-Redmine-API-Key'), 'test-only-fake')
    if (url.pathname === '/site/issues.json') {
      assert.equal(url.searchParams.get('project_id'), 'demo')
      return Response.json({ issues: [issue], total_count: 1 })
    }
    const note = { id: 1, user: { name: 'Аня' }, notes: 'Discussion only', created_on: '2026-03-01T10:00:00Z' }
    return Response.json({ issue: { ...issue, journals: [note, note, { id: 2, notes: '' }] } })
  })
  const { source, grant } = connect('redmine', 'https://red.example/site/projects/demo/issues')
  await assert.rejects(listOpenSpecTickets(ctx, agent, source), /CONNECTION_REQUIRED/)
  grant()
  assert.equal(accessStatus(workspaceData).configured, true)
  assert.equal(requests.length, 0)
  const list = await listOpenSpecTickets(ctx, agent, source)
  const ticket = 'https://red.example/site/issues/21'
  assert.equal(list.issues[0].ticket, ticket)
  const row = await readOpenSpecTicket(ctx, agent, { ticket, source: list.source })
  assert.equal(row.description, 'Details')
  await assert.rejects(readOpenSpecTicket(ctx, agent, { ticket: 'https://other.example/site/issues/21', source }), /MISMATCH/)
  await assert.rejects(readOpenSpecTicket(ctx, agent, { ticket: 'https://red.example/another/issues/21', source }), /MISMATCH/)
  const [task] = (await importList(list)).imported
  assert.equal(task.source.tracker.provider, 'redmine')
  await ctx.taskboardDesktop.dispatch('desktop.options', { taskId: task.id, projectId: task.projectId })
  assert.equal(requests.length, 2)
  const result = await discussion(task)
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].text, 'Discussion only')
  assert.deepEqual(provider.getTask(task.id), task)
  assert.doesNotMatch(JSON.stringify([task, list, row, accessStatus(workspaceData)]), /test-only-fake|Discussion only/)
  assert.deepEqual(requests, [['/site/issues.json', null], ['/site/issues/21.json', null], ['/site/issues/21.json', 'journals']])
})

test('Yandex Tracker search is read-only and the same issue key in two organizations stays separate', async t => {
  const { ctx, agent, connect, importList, discussion } = projectTracker(t)
  const calls = []
  const raw = { key: 'DEV-12', summary: 'Search', description: 'Details', status: { display: 'Open' } }
  t.mock.method(globalThis, 'fetch', (value, options) => {
    const url = new URL(value)
    assert.equal(url.origin, 'https://api.tracker.yandex.net')
    assert.equal(options.redirect, 'error')
    const org = new Headers(options.headers).get('X-Cloud-Org-ID')
    calls.push([options.method, url.pathname, org])
    if (url.pathname.endsWith('/_search')) {
      assert.deepEqual(JSON.parse(options.body), { filter: { queue: 'DEV' } })
      return Response.json([raw], { headers: { 'X-Total-Pages': '1' } })
    }
    if (url.pathname.endsWith('/comments')) {
      return Response.json([{ id: 3, text: 'Ready', createdBy: { display: 'Юля' } }, { id: 4, deleted: true, text: 'skip' }])
    }
    return Response.json(raw)
  })
  const { source, grant } = connect('yandex', 'https://tracker.yandex.ru/DEV', {
    organizationType: 'cloud', organizationId: 'org-a', authType: 'oauth',
  })
  grant()
  assert.equal(calls.length, 0)
  const load = () => listOpenSpecTickets(ctx, agent, source)
  const list = await load()
  const [first] = (await importList(list)).imported
  const ticket = 'https://tracker.yandex.ru/DEV-12'
  assert.equal(first.source.ticket, ticket)
  assert.equal(first.source.tracker.provider, 'yandex')
  assert.equal(first.source.tracker.organizationId, 'org-a')
  assert.deepEqual((await importList(list)).skipped, [first.id])
  assert.equal((await readOpenSpecTicket(ctx, agent, { ticket, source })).description, 'Details')
  const { items } = await discussion(first)
  assert.deepEqual(items.map(item => item.author), ['Юля'])
  grant({ organizationId: 'org-b' })
  await assert.rejects(discussion(first), { code: 'TASK_DISCUSSION_UNAVAILABLE' })
  const [second] = (await importList(await load())).imported
  assert.notEqual(first.id, second.id)
  assert.doesNotMatch(JSON.stringify([list, first, second]), /test-only-fake/)
  assert.deepEqual(calls, [
    ['POST', '/v3/issues/_search', 'org-a'], ['GET', '/v3/issues/DEV-12', 'org-a'],
    ['GET', '/v3/issues/DEV-12/comments', 'org-a'], ['POST', '/v3/issues/_search', 'org-b'],
  ])
})

test('Bitrix24 discussion uses only the linked task chat and never starts on card open', async t => {
  const { ctx, connect, discussion } = projectTracker(t)
  const methods = []
  t.mock.method(globalThis, 'fetch', (value, options) => {
    const method = new URL(value).pathname.split('/').at(-1)
    methods.push(method)
    const args = JSON.parse(options.body)
    if (method === 'tasks.task.get') {
      assert.equal(args.taskId, 42)
      return Response.json({ result: { task: { id: 42, chatId: 99 } } })
    }
    assert.equal(args.CHAT_ID, 99)
    const rows = [{ chat_id: 99, id: 123, author_id: 12, text: '<em>OK</em>' }, { chat_id: 99, id: 124, deleted: true, text: 'hidden' }]
    return Response.json({ result: { messages: methods.length === 2 ? rows : [] } })
  })
  connect('bitrix24', 'https://first.example').grant({ value: 'https://first.example/rest/1/test-only-fake/' })
  const [task] = (await ctx.taskboardDesktop.importTickets({ workspaceId: 'project', issues: [
    { ticket: 'https://first.example/company/personal/user/7/tasks/task/view/42/', summary: 'Review' },
  ] })).imported
  await ctx.taskboardDesktop.dispatch('desktop.options', { taskId: task.id, projectId: task.projectId })
  await assert.rejects(ctx.taskboardDesktop.dispatch('desktop.discussion', { taskId: task.id }, { kind: 'agent' }), { code: 'TASK_HUMAN_REQUIRED' })
  assert.equal(methods.length, 0)
  const { items } = await discussion(task)
  assert.deepEqual(items.map(item => item.text), ['<em>OK</em>'])
  assert.deepEqual(methods, ['tasks.task.get', 'im.dialog.messages.get', 'im.dialog.messages.get', 'im.dialog.messages.get'])
})

test('opening a card with background sync off never schedules Jira or YouTrack synchronization', async t => {
  const { ctx } = projectTracker(t)
  const { jira, youtrack, dispatch } = ctx.taskboardDesktop
  const jiraOpen = t.mock.method(jira, 'opened', () => {})
  const youtrackOpen = t.mock.method(youtrack, 'opened', () => {})
  const previous = process.env.DEVDSH_TRACKER_SYNC
  process.env.DEVDSH_TRACKER_SYNC = 'off'
  try {
    await dispatch('desktop.options', { taskId: 'card' })
    assert.equal(jiraOpen.mock.callCount(), 0)
    assert.equal(youtrackOpen.mock.callCount(), 0)
  } finally {
    if (previous === undefined) delete process.env.DEVDSH_TRACKER_SYNC
    else process.env.DEVDSH_TRACKER_SYNC = previous
  }
})

test('YouTrack comments are fetched only on explicit read using the project connection', async t => {
  const { ctx, connect, discussion } = projectTracker(t)
  const calls = []
  t.mock.method(globalThis, 'fetch', (value, options) => {
    const url = new URL(value)
    calls.push([options.method, url.origin + url.pathname])
    return Response.json([{ id: 'a', text: 'Looks good', author: { login: 'qa' } }, { id: 'b', deleted: true }])
  })
  connect('youtrack', 'https://issues.example/youtrack/issues').grant()
  const [task] = (await ctx.taskboardDesktop.importTickets({ workspaceId: 'project', issues: [
    { ticket: 'https://issues.example/youtrack/issue/QA-1', summary: 'Check' },
  ] })).imported
  assert.deepEqual((await discussion(task)).items.map(item => item.author), ['qa'])
  assert.deepEqual(calls, [['GET', 'https://issues.example/youtrack/api/issues/QA-1/comments']])
})

test('Jira discussion requires a linked chat and its matching read-only MCP method', async t => {
  const { ctx, connect, discussion } = projectTracker(t)
  connect('jira', 'https://site.example/issues')
  const calls = []
  ctx.tools = {
    getAll: () => [{ name: 'mcp__office__getJiraIssue' }, { name: 'mcp__office__addCommentToJiraIssue' }],
    execute: input => {
      const [call] = input.calls
      calls.push([call.name, JSON.parse(call.arguments).issueIdOrKey])
      const data = { key: 'QA-1', fields: { comment: { comments: [{ id: '1', author: { displayName: 'QA' }, body: 'OK' }] } } }
      return { results: [{ result: { content: [{ type: 'text', text: JSON.stringify(data) }] } }] }
    },
  }
  const [task] = (await ctx.taskboardDesktop.importTickets({ workspaceId: 'project', issues: [
    { ticket: 'https://site.example/browse/QA-1', summary: 'Test', source: { provider: 'jira', server: 'office', cloudId: 'site-id' } },
  ] })).imported
  await assert.rejects(discussion(task), { code: 'TASK_DISCUSSION_UNAVAILABLE' })
  const bound = await ctx.taskboardDesktop.dispatch('desktop.configure', { taskId: task.id, expectedVersion: task.version, sessionId: 'chat' })
  assert.deepEqual((await discussion(bound.task)).items.map(item => item.text), ['OK'])
  assert.deepEqual(calls, [['mcp__office__getJiraIssue', 'QA-1']])
})
