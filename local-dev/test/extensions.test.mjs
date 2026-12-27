import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { scanFingerprint } from '../plugins/dev-memory/lib/knowledge-core.js'

const base = resolve(import.meta.dirname, '..')
const read = file => readFileSync(join(base, file), 'utf8')
const releases = {
  'plugins/dsh-stream-rules': '0.1.13',
  'plugins/dsh-agent-message': '1.6.7',
  'plugins/dsh-context': '0.100.1',
  'waves/admin/dsh-ops': '0.5.11',
  'waves/dev/dsh-checkpoint-rewind': '0.6.52',
  'waves/dev/dsh-freehand': '0.1.2',
  'waves/dev/dsh-lsp-actions': '0.5.40',
  'waves/ui/dsh-composer-history': '0.8.35',
  'waves/ui/dsh-drop-to-path': '0.1.1',
  'waves/ui/dsh-effort-slider': '1.3.4',
  'waves/ui/dsh-file-mentions': '1.2.4',
  'waves/ui/dsh-genui': '0.22.0',
  'waves/ui/dsh-keyword-searcher': '0.1.5',
  'waves/ui/dsh-plan-note': '0.1.2',
  'waves/ui/dsh-skill-mcp-panel': '2.1.0',
}
for (const [dir, version] of Object.entries(releases)) {
  test(dir + ' ships the selected version and loadable host module', async () => {
    const pkg = JSON.parse(read(dir + '/package.json'))
    assert.equal(pkg.version, version)
    const entry = pkg.exports?.['.'] ?? pkg.main ?? './index.js'
    const file = typeof entry === 'string' ? entry : entry.import ?? entry.default
    const code = await import(new URL('../' + dir + '/' + file, import.meta.url))
    assert.ok(Object.keys(code).length)
  })
}
test('DevDSH clients and servers agree on workspace routes and events', () => {
  const openSpec = 'plugins/dsh-openspec-workflow/lib/'
  const client = read(openSpec + 'client.js')
  const host = read(openSpec + 'openspec-workspace.js')
  for (const suffix of ['', '/read', '/action']) {
    const route = '/devdsh/openspec' + suffix
    assert.ok(host.includes("'" + route + "'"), route)
    assert.ok(client.includes('"' + route + '"'), route)
  }
  for (const [producer, action] of [['dsh-taskboard', 'open'], ['dsh-plugin-atlassian', 'propose-ticket']]) {
    const event = 'devdsh:openspec-' + action
    assert.ok(client.includes(event))
    assert.ok(read('plugins/' + producer + '/lib/client.js').includes(event))
  }
  for (const file of ['client.js', 'index.js']) {
    assert.ok(read('waves/admin/dsh-open-in-agent/' + file).includes('/devdsh/open-in-agent'))
  }
})
test('the sidebar editor supports TypeScript', () => {
  assert.match(read('waves/ui/dsh-better-sidebar/lib/client-editor.js'), /typescript: true/)
})
test('source changes affect the project fingerprint while generated and dependency files do not', async t => {
  const root = mkdtempSync(join(tmpdir(), 'devdsh-sources-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const names = ['module.ts','module.tsx','tool.js','input.mjs','sync.py','build.ps1','legacy.json']
  for (const file of names) writeFileSync(join(root, file), 'first')
  const first = await scanFingerprint(root)
  assert.deepEqual(Object.keys(first.files).sort(), names.sort())
  for (const dir of ['node_modules','dist','.git','.worktrees','.desktop-build']) {
    mkdirSync(join(root, dir))
    writeFileSync(join(root, dir, 'copy.ts'), 'generated')
  }
  assert.equal((await scanFingerprint(root)).fingerprint, first.fingerprint)
  for (const file of names) {
    writeFileSync(join(root, file),'changed')
    assert.notEqual((await scanFingerprint(root)).fingerprint, first.fingerprint)
    writeFileSync(join(root, file),'first')
  }
})
test('skills expose their names and use the development document tools', () => {
  for (const name of ['diagram-design','document-import','github-solution-search']) {
    const text = read('skills/' + name + '/SKILL.md')
    assert.ok(text.includes('name: ' + name))
  }
  assert.match(read('skills/document-import/SKILL.md'), /project_docs/)
})

test('0.4 routes errors through the finish event and delegates successful requests', () => {
  for (const file of ['plugins/dev-teams/lib/auto-continue.js', 'plugins/dev-teams/lib/goal-policy.js',
    'plugins/dev-memory/lib/chat-token-budget.js', 'plugins/dsh-llm-fallbacks/dist/index.js']) {
    const source = read(file)
    assert.doesNotMatch(source, /agent\/request-error/, file)
    assert.match(source, /agent\/request-finish/, file)
    assert.match(source, /reason\.kind [!=]== ["']error["']/, file)
  }
})
test('GenUI and Context keep their Russian strings and project visibility settings', () => {
  const genui = read('waves/ui/dsh-genui/lib/client.js')
  const context = read('plugins/dsh-context/lib/client.js')
  assert.match(genui, /Локации/)
  assert.match(context, /Субагенты/)
  assert.match(context, /withProjectFeature/)
})

test('composer history starts without access to an undeclared Cordis service', () => {
  const script = read('waves/ui/dsh-composer-history/lib/client.js')
  assert.equal(script.includes('scope.projectPresetUi'), false)
})

test('OPS follows 0.4 tool registration and step visibility without widening permissions', async () => {
  const ops = await import('../waves/admin/dsh-ops/lib/adapter/dsh/tools-compat.js')
  const agent = {}
  const stat = { name: 'stat' }
  const tools = {
    getRegistration(name, scope) { return scope === agent && name === stat.name ? stat : undefined },
    getAll(scope) { return scope === agent ? [stat] : [] },
  }
  assert.deepEqual(ops.toolDefinitions(tools, agent), [stat])
  assert.equal(ops.toolLookup(tools, 'stat', agent), stat)
  assert.equal(ops.toolLookup(tools, 'stat', {}), undefined)
  const step = ops.buildToolStepSnapshot(tools, agent)
  assert.equal(ops.toolExecutable(tools, 'stat', agent, step), stat)
  assert.equal(ops.toolExecutable(tools, 'stat', {}, step), undefined)
  assert.equal(ops.toolExecutable(tools, 'stat', agent, { agent, declares: () => false }), undefined)
  assert.throws(() => ops.toolDefinitions({}, agent), /does not expose/)
})

test('0.4 conversation wrappers retain recallable text and skip missing payloads', async () => {
  const { runInNewContext } = await import('node:vm')
  const s = read('waves/ui/dsh-composer-history/lib/client.js')
  const fn = s.slice(s.indexOf('function viewOfNode(node)'), s.indexOf('function viewOfNodes(nodes)'))
  const view = runInNewContext(fn + '\nviewOfNode')
  const data = { content: [{ type: 'text', text: 'Повторить' }] }
  assert.equal(view({ kind: 'user', data }).texts[0], 'Повторить')
  assert.equal(view({ kind: 'steering', ...data }).texts[0], 'Повторить')
  assert.equal(view({ kind: 'user' }), undefined)
})
test('the sidebar gets a cold session path from the supported read API', async () => {
  const { runInNewContext } = await import('node:vm')
  const s = read('waves/ui/dsh-better-sidebar/lib/index.js')
  const fn = s.slice(s.indexOf('async function sessionCwdOf('), s.indexOf('function selectedRepoOf('))
  const cwd = runInNewContext(fn + '\nsessionCwdOf', { requireAbsolute: resolve })
  const ctx = { sessions: new Map(), get: () => ({ readSession: async () => ({ session: { cwd: base } }) }) }
  assert.equal(await cwd(ctx, 'test'), base)
  assert.equal(s.includes('persistence.inspect('), false)
})
test('LSP actions publish one resync service across agents and release their callbacks', async () => {
  const lsp = await import('../waves/dev/dsh-lsp-actions/lib/index.js')
  const services = new Map()
  const ctx = { on() {}, provide(name, service) { assert.ok(!services.has(name)); services.set(name, service) } }
  await lsp.apply(ctx, { servers: [] })
  assert.equal(typeof services.get('lspActions')?.resync, 'function')
  assert.deepEqual(await services.get('lspActions').resync([]), [])
})

test('Cordis 4.3 client services use the associated service separator', () => {
  for (const path of [
    'plugins/dsh-agent-compare/lib/client.js',
    'plugins/dsh-llm-fallbacks/dist/client/index.js',
    'plugins/dsh-routing-suite/lib/client.js',
    'plugins/dsh-taskboard/lib/client/index.js',
    'plugins/dsh-taskboard/lib/client.js',
    'plugins/dsh-vision-router/lib/client-host-compat-prelude.js',
    'plugins/dsh-vision-router/lib/client-presentation-boundary-main.js',
    'waves/admin/dsh-ops/lib/client/index.js',
    'waves/admin/dsh-ops/lib/client.js',
    'waves/dev/dsh-open-in-vscode/lib/client.js',
    'waves/ui/dsh-activity-pane/.dsh-plugin/client.js',
    'waves/ui/dsh-better-sidebar/lib/client-registry.js',
    'waves/ui/dsh-better-sidebar/lib/client.js',
    'waves/ui/dsh-skill-mcp-panel/lib/client.js',
    'waves/ui/dsh-turn-navigator/lib/client.js',
  ]) {
    const source = read(path).replace(/^\s*(?:\/\/|\*).*$/gm, '')
    assert.equal(/["']remote\.[\w-]+["']/.test(source), false, path)
  }
})
