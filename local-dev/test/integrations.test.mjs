import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'

const root = resolve(import.meta.dirname, '..')
const read = name => readFileSync(join(root, name), 'utf8')
for (const [dir, version] of Object.entries({
  'waves/admin/dsh-remote': '1.5.0', 'waves/admin/dsh-relay': '0.5.1',
  'waves/dev/dsh-free-search': '0.9.92', 'plugins/dsh-agent-compare': '4.1.0',
})) {
  test(dir + ' loads without opening external connections', async () => {
    const pkg = JSON.parse(read(dir + '/package.json'))
    assert.equal(pkg.version, version)
    const mod = await import(new URL('../' + dir + '/' + pkg.main, import.meta.url))
    assert.ok(mod.apply || mod.default)
  })
}
test('SSH, relay and Telegram require an explicit choice', async () => {
  const { parse } = await import('yaml')
  const entries = ['waves/admin/cordis.patch.yml','cordis.patch.yml'].flatMap(f =>
    parse(read(f), {logLevel:'silent'}).flatMap(v => v.insert))
  const entry = name => entries.find(it => it.name === name)
  assert.equal(entry('dsh-remote').config.restoreOnStartup, false)
  assert.equal(entry('dsh-remote').config.updateMode, 'manual')
  assert.equal(entry('dsh-relay').disabled, true)
  assert.match(entry('dsh-telegram').disabled, /DSH_TELEGRAM_TOKEN && process.env.DSH_TELEGRAM_ALLOWED_USER_IDS/)
  assert.equal(entry('dsh-telegram').config.allowAllUsers, false)
  assert.equal(entry('@shengsheng/dsh-taskboard').config.enableAutomation, false)
})
