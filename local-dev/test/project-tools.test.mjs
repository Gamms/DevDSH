import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { options, update } from '../plugins/dev-workspace/lib/project-presets.js'

const day = 86_400_000
const routeUrl = 'http://localhost/api/dev-project'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dev-project-'))
  const home = join(dir, 'home')
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const cleanup = []
  t.after(async () => {
    for (const dispose of cleanup.reverse()) await dispose?.()
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  const workspaces = [
    { id: 'one', path: join(dir, 'Проект А'), sessionIds: ['chat-a', 'chat-b'] },
    { id: 'two', path: join(dir, 'Проект А', 'nested'), sessionIds: ['chat-c'] },
  ]
  mkdirSync(workspaces[1].path, { recursive: true })
  return { dir, home, workspaces, cleanup }
}

async function mount(t, fixture, services = {}) {
  const entry = new URL('../plugins/dev-project/lib/index.js', import.meta.url)
  assert.ok(existsSync(entry), 'dev-project host entry is missing')
  const { apply } = await import(entry)
  const { workspaces } = fixture
  let route, onEvent
  const ctx = {
    effect(run) { fixture.cleanup.push(run()) },
    on(name, listener) {
      if (name === 'session/event') onEvent = listener
      return () => { onEvent = undefined }
    },
    connection: { fetch: { register(entry) { route = entry; return () => { route = undefined } } } },
    workspaceRegistry: { list: () => workspaces, archivedSessionIds: [] },
    get(key) { return this[key] },
    ...services,
  }
  apply(ctx)
  assert.equal(route.path, '/api/dev-project')
  const get = await route.fetch(new Request(routeUrl))
  assert.equal(get.headers.get('cache-control'), 'no-store')
  const { csrf } = await get.json()
  assert.ok(csrf)
  const post = (body, token = csrf) => route.fetch(new Request(routeUrl, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-dsh-csrf': token },
    body: JSON.stringify({ sessionId: 'chat-a', ...body }),
  }))
  const sessions = new Map()
  const emit = (sessionId, event) => {
    const root = workspaces.find(w => w.sessionIds.includes(sessionId))?.path
    if (!sessions.has(sessionId)) sessions.set(sessionId, { id: sessionId, header: { cwd: root } })
    onEvent(sessions.get(sessionId), { time: Date.now(), ...event })
  }
  return { post, emit, route }
}

function tool(name, args, callId = 'c1') {
  return { type: 'tool/call', data: { turn: 1, step: 1, callId, name, arguments: JSON.stringify(args) } }
}

test('project journal is opt-in by workspace, validates requests and leaves disabled projects untouched', async t => {
  const f = fixture(t)
  const { post, emit } = await mount(t, f)
  const config = { action: 'configure', enabled: true }
  assert.equal((await post(config, 'invalid')).status, 403)
  assert.equal((await post({ ...config, enabled: 'true' })).status, 400)
  assert.equal((await post({ ...config, sessionId: 'missing', path: f.dir })).status, 404)
  assert.equal((await post({ ...config, extra: 'x'.repeat(17000) })).status, 413)
  emit('chat-a', tool('bash', { command: 'echo disabled' }))
  const initial = await (await post({ action: 'read' })).json()
  assert.equal(initial.enabled, false)
  assert.deepEqual(initial.entries, [])
  assert.equal(existsSync(f.home), false)
  update(f.workspaces[0].path, { preset: 'general' })
  assert.equal((await post(config)).status, 200)
  assert.equal(options(f.workspaces[0].path).preset, 'general')
  emit('chat-c', tool('bash', { command: 'echo nested' }))
  emit('chat-b', tool('bash', { command: 'echo allowed' }))
  const result = await (await post({ action: 'read' })).json()
  assert.deepEqual(result.entries.map(row => [row.sessionId, row.text]), [['chat-b', 'echo allowed']])
  assert.equal((await post({ action: 'configure', enabled: false })).status, 200)
  emit('chat-a', tool('bash', { command: 'echo disabled-again' }))
  await post(config)
  assert.equal((await (await post({ action: 'read' })).json()).entries.length, 1)
  assert.deepEqual(readdirSync(f.workspaces[0].path), ['nested'])
})

test('journal filters by time, command, file, error and session without storing patches or credentials', async t => {
  const f = fixture(t)
  const { post, emit } = await mount(t, f)
  await post({ action: 'configure', enabled: true })
  const yesterday = Date.now() - day
  emit('chat-a', { ...tool('bash', { command: 'git status' }), time: yesterday })
  emit('chat-b', tool('pwsh', { command: 'curl https://login:leak1@localhost --token "leak2 hidden" -H "Authorization: Bearer leak3"' }))
  emit('chat-b', { type: 'tool/result', data: {
    turn: 1, step: 1, message: { isError: true, toolCallId: 'c1', content: [{ type: 'text', text: 'leak4' }] },
    error: { name: 'ToolError', code: 'FAILED', reason: 'Failed: api_key=leak5' },
  } })
  emit('chat-a', tool('write', { path: 'src/файл.ts', content: 'leak6' }, 'f1'))
  emit('chat-a', { type: 'tool/result', data: { turn: 1, step: 2, message: { toolCallId: 'f1', isError: false } } })
  emit('chat-a', { type: 'user/message', data: {
    source: { kind: 'user' }, content: [{ type: 'text', text: 'пароль: "leak7 secret" {"token":"leak8"} sk-leak91234567890123456' }],
  } })
  emit('chat-a', { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  const read = async filters => (await (await post({ action: 'read', ...filters })).json()).entries
  const records = await read()
  assert.deepEqual(records.map(x => x.kind), ['turn', 'prompt', 'file', 'error', 'command', 'command'])
  assert.deepEqual((await read({ since: yesterday + 1, kind: 'command' })).map(x => x.tool), ['pwsh'])
  assert.deepEqual((await read({ before: yesterday + 1 })).map(x => x.text), ['git status'])
  assert.deepEqual((await read({ kind: 'file', q: 'ФАЙЛ' })).map(x => x.text), ['src/файл.ts'])
  assert.deepEqual((await read({ kind: 'error' })).map(x => x.tool), ['pwsh'])
  assert.deepEqual((await read({ chat: 'chat-b' })).map(x => x.kind), ['error', 'command'])
  const journal = join(f.home, 'project-journal')
  const stored = readFileSync(join(journal, readdirSync(journal)[0]), 'utf8')
  assert.match(stored, /\*\*\*/)
  assert.doesNotMatch(stored + JSON.stringify(records), /leak|hidden/u)
})

test('secret values stay masked after an unrelated word, inside a URL, or at the clipping boundary', async () => {
  const { maskSecrets } = await import('../plugins/dev-project/lib/project-journal.js')
  for (const text of [
    'echo --password "leak one"', 'git password=leak', 'echo пароль: leak',
    'Authorization: "leak one"', 'Set-Cookie: "leak"',
    'Failed: api_key=leak', 'curl -H "Cookie: user=leak; token=leak"',
    'pwsh ConvertTo-SecureString -String "leak secret"', 'https://x:leak@host?access_token=leak',
    'x'.repeat(479) + ' token="leak' + 'x'.repeat(80) + '"',
    '-----BEGIN OPENSSH PRIVATE KEY-----\nleak\n-----END OPENSSH PRIVATE KEY-----',
  ]) {
    assert.doesNotMatch(maskSecrets(text), /leak/)
  }
})

test('workspace summaries report changed paths once, even when edit arguments contain content', async t => {
  const f = fixture(t)
  const { post, emit } = await mount(t, f, {
    workspaceChanges: { summary: () => ({ files: [{ display: 'app.js', added: 2, deleted: 1 }], total: 1 }) },
  })
  await post({ action: 'configure', enabled: true })
  emit('chat-a', tool('edit', { path: 'app.js', new_str: 'private' }))
  emit('chat-a', { type: 'workspace/changes', seq: 12, data: { turn: 1 } })
  await Promise.resolve()
  const result = await (await post({ action: 'read' })).json()
  assert.deepEqual(result.entries.map(row => row.text), ['app.js'])
})

test('30 days and 5 MiB bound each journal on disk, including multibyte rows flushed on disposal', async t => {
  const f = fixture(t)
  const entry = new URL('../plugins/dev-project/lib/project-journal.js', import.meta.url)
  assert.ok(existsSync(entry), 'project journal is missing')
  const { createProjectJournal } = await import(entry)
  let now = Date.now()
  const open = () => createProjectJournal({ home: f.home, now: () => now })
  const journal = open()
  const [a, b] = f.workspaces.map(w => w.path)
  const add = (path, text) => journal.add(path, { sessionId: 'chat-a', at: now, kind: 'command', text })
  add(a, 'obsolete')
  add(b, 'other')
  assert.equal((await journal.read(a)).entries.length, 1)
  assert.equal((await journal.read(b)).entries.length, 1)
  now += 31 * day
  await journal.sweep()
  assert.equal((await journal.read(b)).entries.length, 0)
  assert.deepEqual(readdirSync(join(f.home, 'project-journal')), [])
  add(b, 'retained')
  for (let i = 0; i < 6200; i++) add(a, String(i) + 'я'.repeat(485))
  await journal.dispose()
  const reopened = open()
  f.cleanup.push(() => reopened.dispose())
  const path = reopened.fileFor(a)
  // Rotation leaves room for the next burst without rewriting a full journal on each event.
  assert.ok(statSync(path).size <= 4 * 1024 * 1024)
  const stored = readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.ok(stored.length > 200 && stored.length < 6200)
  assert.match(stored.at(-1).text, /^6199/)
  const first = await reopened.read(a, { limit: 2 })
  const second = await reopened.read(a, { limit: 2, cursor: first.next })
  assert.deepEqual([...first.entries, ...second.entries].map(row => row.text.slice(0, 4)), ['6199', '6198', '6197', '6196'])
  assert.deepEqual((await reopened.read(b)).entries.map(row => row.text), ['retained'])
})

test('disposal waits for writes already in flight and the final batch on the same project', async t => {
  const f = fixture(t)
  const path = f.workspaces[0].path
  const { createProjectJournal } = await import('../plugins/dev-project/lib/project-journal.js')
  const journal = createProjectJournal({ home: f.home })
  const command = text => ({ sessionId: 'chat-a', kind: 'command', text })
  journal.add(path, command('first'))
  await setImmediate()
  journal.add(path, command('second'))
  await journal.dispose()
  journal.add(path, command('ignored'))
  const records = readFileSync(journal.fileFor(path), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(records.map(record => record.text), ['first', 'second'])
})

// Build a small, offline object database. The source checkout deliberately has local edits.
function repository(dir) {
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(dir, 'empty.gitconfig'), GIT_ALLOW_PROTOCOL: '', GIT_OPTIONAL_LOCKS: '0',
  }
  const git = (args, input) => execFileSync('git', args, {
    cwd: dir, env, input, encoding: 'utf8', windowsHide: true,
  }).trim()
  git(['init', '-q', '--initial-branch=main'])
  const content = git(['hash-object', '-w', '--stdin'], 'from HEAD')
  const tree = git(['mktree'], '100644 blob ' + content + '\tnotes.txt\n')
  const person = 'Fixture <fixture@example.invalid> 1735689600 +0000'
  const head = git(['hash-object', '-t', 'commit', '-w', '--stdin'],
    'tree ' + tree + '\nauthor ' + person + '\ncommitter ' + person + '\n\nfixture\n')
  git(['update-ref', 'refs/heads/main', head])
  writeFileSync(join(dir, 'notes.txt'), 'local changes')
  return git
}

function forkFixture(f) {
  const requireHost = createRequire(import.meta.resolve('@deepseek-ai/dsh-session-store/package.json'))
  const { buildForkCreation } = requireHost('@deepseek-ai/dsh-session-data')
  const parent = f.workspaces[0]
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'user/message', surfaceOp: 'append', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Hi' }] } },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'workspace-root/change', data: { cwd: parent.path } },
    { type: 'user/message', surfaceOp: 'append', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'pending' }] } },
    { type: 'turn/start', data: { turn: 2 } },
  ].map((event, seq) => ({ ...event, seq, time: seq + 1 }))
  const children = []
  const header = { cwd: parent.path, id: 'chat-a' }
  const source = {
    header,
    projections: { values: { title: 'Проверка', agentPreset: 'builder' } },
    get cursor() { return events.length - 1 },
    data: {
      header, readEvents: async (start, end) => events.slice(start, end), snapshotEvents: () => events.slice(),
      async fork(id, opts) {
        const child = buildForkCreation(this, id, opts)
        children.push(child)
        return child
      },
    },
    disposed: false,
    [Symbol.dispose]() { this.disposed = true },
  }
  const services = {
    sessionQuery: { observeSession: async () => source },
    workspaceRegistry: {
      list: () => f.workspaces, archivedSessionIds: [],
      async create(path, title) {
        const workspace = { id: 'new', path, title, sessionIds: [], async attachSession(id) { this.sessionIds.push(id) } }
        f.workspaces.push(workspace)
        return workspace
      },
    },
    workingDirectory: {
      get: session => session.cwd,
      async set(agent, cwd) { agent.session.cwd = cwd; return cwd },
    },
    agentDefaultModel: { currentSelection: () => ({ provider: 'fixture', model: 'offline' }) },
    agentPresets: { resolve: async id => ({ id }), mount: async () => {} },
    agents: {
      async createFromData(data, options) {
        data.agentOptions = options
        data.session = { id: data.header.id, cwd: parent.path }
        return { agent: { session: data.session } }
      },
    },
  }
  return { source, events, services, children }
}

const forkRequest = { action: 'fork', confirm: true, name: 'topic' }

test('worktree uses a committed snapshot and forks only the completed chat prefix without changing the source', async t => {
  const f = fixture(t)
  const parent = f.workspaces[0]
  const git = repository(parent.path)
  update(parent.path, { preset: 'general', projectJournal: true })
  const { children, events, source, services } = forkFixture(f)
  const initial = structuredClone({ parent, events })
  const { post } = await mount(t, f, services)
  const result = await (await post(forkRequest)).json()
  assert.equal(result.ok, true, result.message)
  assert.equal(result.branch, 'wt/topic')
  assert.notEqual(result.sessionId, 'chat-a')
  assert.equal(git(['branch', '--show-current']), 'main')
  assert.equal(git(['-C', result.cwd, 'branch', '--show-current']), 'wt/topic')
  assert.equal(readFileSync(join(result.cwd, 'notes.txt'), 'utf8'), 'from HEAD')
  assert.equal(readFileSync(join(parent.path, 'notes.txt'), 'utf8'), 'local changes')
  assert.deepEqual(readdirSync(parent.path).sort(), ['.git', 'nested', 'notes.txt'])
  assert.deepEqual({ parent, events }, initial)
  assert.equal(source.disposed, true)
  assert.equal(children.length, 1)
  const [child] = children
  assert.equal(child.header.cwd, result.cwd)
  assert.equal(child.header.agentPreset, 'builder')
  assert.equal(child.session.cwd, result.cwd)
  assert.equal(child.agentOptions.mode, 'create')
  assert.deepEqual(child.options.seed.map(e => e.type), [
    'turn/start', 'user/message', 'turn/end', 'workspace-root/change', 'session/end-seed',
  ])
  assert.deepEqual(child.options.parentSource, { sessionId: 'chat-a', endSeq: 4 })
  assert.equal(options(result.cwd).preset, 'general')
  assert.notEqual(options(result.cwd).projectJournal, true)
  assert.deepEqual(f.workspaces.at(-1).sessionIds, [result.sessionId])
  const duplicate = await post(forkRequest)
  assert.equal(duplicate.status, 409)
  assert.equal(children.length, 1)
  assert.equal(readFileSync(join(result.cwd, 'notes.txt'), 'utf8'), 'from HEAD')
})

test('no worktree appears without confirmation, valid names, a completed turn and a local repository', async t => {
  const f = fixture(t)
  const { children, events, services } = forkFixture(f)
  const { post } = await mount(t, f, services)
  assert.equal((await post({ ...forkRequest, confirm: false })).status, 400)
  assert.equal((await post({ ...forkRequest, name: '../outside' })).status, 400)
  assert.equal((await post({ ...forkRequest, baseRef: '--help' })).status, 400)
  const refusal = await (await post(forkRequest)).json()
  assert.equal(refusal.code, 'NOT_GIT_REPO')
  assert.match(refusal.message, /репозитор.*Git/u)
  const git = repository(f.workspaces[0].path)
  assert.equal((await (await post({ ...forkRequest, baseRef: 'missing' })).json()).code, 'BASE_REF_NOT_FOUND')
  events.length = 2
  assert.equal((await (await post(forkRequest)).json()).code, 'FORK_UNAVAILABLE')
  assert.equal(children.length, 0)
  assert.equal(git(['branch', '--format=%(refname:short)']), 'main')
  assert.equal(existsSync(join(f.home, 'worktrees')), false)
})

test('Git refusing the new branch leaves the original branch, files and chat intact', async t => {
  const f = fixture(t)
  const root = f.workspaces[0].path
  const git = repository(root)
  git(['update-ref', 'refs/heads/wt', 'HEAD'])
  const { children, events, services } = forkFixture(f)
  const initial = structuredClone(events)
  const { post } = await mount(t, f, services)
  const response = await (await post(forkRequest)).json()
  assert.equal(response.code, 'GIT_WORKTREE_ADD_FAILED')
  assert.match(response.message, /Git.*wt\/topic/u)
  assert.equal(children.length, 0)
  assert.deepEqual(events, initial)
  assert.equal(git(['branch', '--show-current']), 'main')
  assert.equal(git(['worktree', 'list', '--porcelain']).match(/^worktree /gm).length, 1)
  assert.equal(readFileSync(join(root, 'notes.txt'), 'utf8'), 'local changes')
})

test('workspace registration failure removes the clean new worktree and its unchanged branch', async t => {
  const f = fixture(t)
  const git = repository(f.workspaces[0].path)
  const { children, services } = forkFixture(f)
  services.workspaceRegistry.create = async () => { throw Error('private details') }
  const { post } = await mount(t, f, services)
  const result = await (await post(forkRequest)).json()
  assert.equal(result.code, 'WORKSPACE_CREATE_FAILED')
  assert.doesNotMatch(result.message, /private/)
  assert.equal(children.length, 0)
  assert.equal(git(['branch', '--format=%(refname:short)']), 'main')
  assert.equal(git(['worktree', 'list', '--porcelain']).match(/^worktree /gm).length, 1)
})

test('a late registration failure preserves a changed worktree for manual recovery', async t => {
  const f = fixture(t)
  const git = repository(f.workspaces[0].path)
  const { services } = forkFixture(f)
  writeFileSync(join(f.workspaces[0].path, '.git', 'info', 'exclude'), 'keep.txt\n')
  let newPath
  services.workspaceRegistry.create = async path => {
    newPath = path
    writeFileSync(join(path, 'keep.txt'), 'user contents')
    throw Error('registration failed')
  }
  const { post } = await mount(t, f, services)
  const result = await (await post(forkRequest)).json()
  assert.equal(result.code, 'FORK_INCOMPLETE')
  assert.match(result.message, /wt\/topic/u)
  assert.equal(readFileSync(join(newPath, 'keep.txt'), 'utf8'), 'user contents')
  assert.equal(git(['branch', '--show-current']), 'main')
})

test('right panel enables logging, filters rows, opens their chat and explicitly forks the active session', async t => {
  const entry = new URL('../plugins/dev-project/lib/client.js', import.meta.url)
  assert.ok(existsSync(entry), 'dev-project client entry is missing')
  const f = fixture(t)
  const git = repository(f.workspaces[0].path)
  const { services, children } = forkFixture(f)
  const { emit, route } = await mount(t, f, services)
  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM('<main></main>', { url: routeUrl })
  const globals = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true }
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    globalThis[key] = value
    f.cleanup.push(() => {
      if (previous) Object.defineProperty(globalThis, key, previous)
      else delete globalThis[key]
    })
  }
  const requireClient = createRequire(import.meta.resolve('../../packages/client/ui-sidebar-right/package.json'))
  const React = requireClient('react')
  const { createRoot } = requireClient('react-dom/client')
  const container = document.querySelector('main')
  const root = createRoot(container)
  f.cleanup.push(async () => { await React.act(() => root.unmount()); dom.window.close() })
  const opened = [], requests = new Set()
  t.mock.method(globalThis, 'fetch', (url, init) => {
    const response = route.fetch(new Request(new URL(url, routeUrl), init))
    requests.add(response)
    response.finally(() => requests.delete(response))
    return response
  })
  let panel, slot, plugin, dictionaries, definition
  window.__ModuleLoader__ = { load: entry => { plugin = entry.factory(requireClient) } }
  await import(entry)
  const client = {
    effect: run => run(),
    uiWorkspace: { openSession: id => opened.push(id) },
    locale: { register(_name, locales) { dictionaries = locales }, bind: () => key => dictionaries.ru[key] },
    sidebarRightTabs: { register: type => { definition = type } },
    slots: {
      inject: (_name, run) => run(),
      register(options, component) { slot = options; panel = component },
    },
  }
  plugin.apply(client)
  assert.equal(definition.guide[0].title(), 'Журнал проекта')
  assert.equal(slot.key, definition.id)
  const props = {
    sessionId: 'chat-a', t: client.locale.bind(slot.locale), ...slot.inject(),
    useSessions: select => select({ byId: { 'chat-b': { title: 'Второй чат' } } }),
    useSessionAccess: () => true,
  }
  async function act(run) {
    await React.act(run)
    await React.act(async () => {
      do { await setImmediate(); await Promise.all([...requests]) } while (requests.size)
    })
  }
  const button = text => [...container.querySelectorAll('button')].find(item => item.textContent.includes(text))
  await act(() => root.render(React.createElement(panel, props)))
  assert.ok(button('Включить журнал'))
  await act(() => button('Включить журнал').click())
  emit('chat-b', tool('bash', { command: 'git status' }))
  emit('chat-a', { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  const kinds = container.querySelector('select[name="kind"]')
  kinds.value = 'command'
  await act(() => button('Показать').click())
  assert.match(container.textContent, /git status/)
  assert.doesNotMatch(container.querySelector('ol').textContent, /завершён/iu)
  await act(() => button('Второй чат').click())
  assert.deepEqual(opened, ['chat-b'])
  assert.equal(children.length, 0)
  container.querySelector('details').open = true
  container.querySelector('input[name="name"]').value = 'demo'
  await act(() => button('Создать ветку и открыть чат').click())
  assert.equal(git(['branch', '--show-current']), 'main')
  assert.equal(children.length, 1)
  assert.equal(opened[1], children[0].header.id)
  assert.equal(git(['-C', children[0].header.cwd, 'branch', '--show-current']), 'wt/demo')
})
