import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'

const root = resolve(import.meta.dirname, '..')
const read = file => readFileSync(file, 'utf8')
const locales = ['', '.ru', '.zh']
const sections = ['.', 'guides/setup', 'guides/configuration', 'guides/extensions', 'guides/maintenance', 'portable']
const guide = (section, locale) => join(root, section, 'README' + locale + '.md')
const code = text => Array.from(text.matchAll(/^```[^\n]*\n([\s\S]*?)^```$/gm), match => match[1])
const variables = text => [...new Set(text.match(/\b(?:DSH|DEVDSH|DEV_TEAMS|COGNEE|OPENVIKING)_[A-Z_0-9]+\b/g))].sort()

for (const section of sections) {
  test('localized guides share code samples, settings and valid links in ' + section, () => {
    const english = read(guide(section, ''))
    for (const locale of locales) {
      const file = guide(section, locale)
      const text = read(file)
      assert.deepEqual(code(text), code(english), file)
      assert.deepEqual(variables(text), variables(english), file)
      for (const other of locales.filter(item => item !== locale)) {
        assert.ok(text.includes('](README' + other + '.md)'), file)
      }
      for (const [, href] of text.matchAll(/\]\(([^)]+)\)/g)) {
        if (href.startsWith('https://')) continue
        assert.ok(existsSync(resolve(dirname(file), href.split('#')[0])), file + ' -> ' + href)
      }
    }
  })
}

test('every extension catalog matches the bundled package names and versions', () => {
  const expected = []
  for (const group of ['plugins', 'waves/admin', 'waves/dev', 'waves/ui']) {
    for (const entry of readdirSync(join(root, group))) {
      const path = group + '/' + entry
      const file = join(root, path, 'package.json')
      if (!existsSync(file)) continue
      const { name, version } = JSON.parse(read(file))
      expected.push({ path, name, version })
    }
  }
  assert.ok(expected.length > 0)
  for (const locale of locales) {
    const text = read(guide('guides/extensions', locale))
    const rows = text.split('\n').filter(line => line.startsWith('| [`'))
    assert.equal(rows.length, expected.length)
    for (const { path, name, version } of expected) {
      const prefix = '| [`' + name + '`](../../' + path + '/) | `' + version + '` |'
      assert.equal(rows.filter(line => line.startsWith(prefix)).length, 1, prefix)
    }
  }
})
