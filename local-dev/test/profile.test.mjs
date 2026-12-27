import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { satisfies } from 'semver'
const local = resolve(import.meta.dirname, '..')
const read = p => readFileSync(p, 'utf8')
test('Desktop, CLI, Web and the prepared Windows runtime agree on 0.4.0-rc.1', () => {
  for (const app of ['desktop', 'web', 'cli']) {
    assert.equal(JSON.parse(read(join(local, '../apps', app, 'package.json'))).version, '0.4.0-rc.1')
  }
  if (process.platform === 'win32') {
    assert.equal(JSON.parse(read(join(local, '../apps/desktop/.desktop-build/targets/win-x64/runtime/primary-runtime/runtime.json'))).desktopVersion, '0.4.0-rc.1')
    assert.match(read(join(local, 'desktop.cmd')), /DEVDSH_DESKTOP_ROOT/)
  }
})
test('preparation preserves user settings and refuses malformed blocks', async t => {
  const { parse } = await import('yaml')
  const home = mkdtempSync(join(tmpdir(), 'devdsh-profile-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const run = (...args) => spawnSync(process.execPath, [join(local, 'prepare.mjs'), ...args], {
    env: { ...process.env, DSH_HOME: home, DEVDSH_EXTENSIONS: local }, encoding: 'utf8', windowsHide: true,
  })
  for (const mode of ['web','desktop']) {
    const desktop = mode === 'desktop'
    const flag = desktop ? ['--desktop'] : []
    const file = join(home, 'profiles', mode, desktop ? 'cordis.patch.yml' : 'devdsh.patch.yml')
    const result = run(...flag)
    assert.equal(result.status, 0, result.stderr)
    const clean = read(file)
    const rows = parse(clean, { logLevel: 'silent' })
    const index = rows.find(row => row.id === 'session-query-sqlite')
    assert.equal(index?.config.openAt, 'first-search')
    assert.match(index.config.path, /DSH_HOME/)
    const entries = rows.flatMap(x => x.insert ?? [])
    const presets = entries.filter(row => row.id === 'preset-freehand')
    assert.equal(presets.length, 1, 'one Freehand preset in ' + mode)
    const preset = presets[0].config
    assert.equal(preset.id, 'freehand')
    assert.equal(preset.name, 'Freehand')
    assert.match(preset.description, /контекст/)
    assert.equal(preset.plugins.filter(x => x.name === 'dsh-freehand').length, 1)
    assert.equal(entries.some(x => x.name === 'dsh-freehand'), false)
    const freehand = preset.plugins.find(x => x.name === 'dsh-freehand')
    assert.equal(freehand.config.sessionScoped, true)
    assert.equal(freehand.config.prices, undefined)
    assert.match(preset.plugins.find(x => x.id === 'persona').config.prefix, /pwsh/)
    assert.equal(preset.plugins.find(x => x.id === 'tool-pwsh').config.enableRunInBackground, false)
    const freehandDir = join(home, 'profiles', mode, 'node_modules/dsh-freehand')
    assert.ok(satisfies('0.4.0-rc.1', JSON.parse(read(join(freehandDir, 'package.json'))).engines.dsh))
    assert.ok(read(join(freehandDir, 'index.js')).includes('freehand-meter'))
    const genui = entries.find(row => row.id === 'dsh-genui')
    assert.equal(genui.config?.usageStats, false)
    assert.equal(genui.config?.usageReporting, false)
    const host = JSON.parse(read(join(local, '../package.json'))).version
    const mismatches = new Set()
    for (const name of new Set(entries.map(({ name }) => name?.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/')))) {
      if (!name || name.startsWith('@deepseek-ai/')) continue
      const pkg = JSON.parse(read(join(home, 'profiles', mode, 'node_modules', name, 'package.json')))
      const specs = [pkg.engines?.dsh, pkg.dsh?.engines?.dsh, pkg.dsh?.compatibility?.dsh,
        ...Object.entries({ ...pkg.peerDependencies, ...pkg.dependencies })
          .filter(([id]) => id.startsWith('@deepseek-ai/dsh')).map(([, range]) => range)]
      if (specs.some(range => range && !satisfies(host, range, { includePrerelease: true }))) mismatches.add(name)
    }
    assert.deepEqual([...mismatches], [])
    for (const id of ['dev-project','dev-connect-webhook','skill-mcp-panel','dsh-plan-note']) {
      assert.equal(entries.filter(entry => entry.id === id).length, 1)
    }
    assert.equal(new Set(entries.map(x => x.id)).size, entries.length)
    const ops = parse(read(join(local, 'waves/admin/dsh-ops/cordis.patch.yml')))[0].insert[0]
    assert.deepEqual(Object.keys(ops.config.presets).sort(), ['development', 'general'])
    assert.equal(entries.find(entry => entry.id === 'dsh-ops').config.global.hideOfficialTools, false)
    assert.equal(entries.find(entry => entry.id === 'openspec-workflow').name, 'dsh-openspec-workflow')
    const original = '# before\n' + clean + '# after\n'
    writeFileSync(file, original)
    assert.equal(run(...flag).status, 0)
    assert.equal(read(file), original)
    if (!desktop) {
      writeFileSync(file, '# imported profile\n')
      assert.equal(run().status, 0)
      assert.ok(read(file).includes('# imported profile'))
      continue
    }
    const stale = original.replace('# BEGIN DevDSH extensions', '# BEGIN DevDSH extensions\n# stale')
    writeFileSync(file, stale)
    assert.equal(run(...flag).status, 0)
    assert.equal(read(file), original)
    const backup = readdirSync(join(home, 'profiles', mode)).filter(name => name.endsWith('.bak'))
    assert.equal(backup.length, 1)
    assert.equal(read(join(home, 'profiles', mode, backup[0])), stale)
    const broken = original.replace('# END DevDSH extensions', '')
    writeFileSync(file, broken)
    assert.notEqual(run(...flag).status, 0)
    assert.equal(read(file), broken)
  }
})
