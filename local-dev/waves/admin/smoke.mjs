import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { prepareNiubash } from './dsh-ops/lib/niubash/runtime.js'
import { apply } from './dsh-ru-pii/index.js'
import { verifyNiubashTree } from './dsh-ops/lib/cli/niubash-payload.js'

const runtime = fileURLToPath(new URL('./dsh-ops/runtime/win32-x64/', import.meta.url))
const root = mkdtempSync(join(tmpdir(), 'devdsh-admin-test-'))
try {
  const file = join(root, 'sample.txt')
  writeFileSync(file, 'admin-wave-marker\n')
  const worker = spawnSync(join(runtime, 'dsh-ops-worker.exe'), [], {
    input: JSON.stringify({ root, scope: 'session', tool: 'stat', args: { path: file }, read_only: true }),
    encoding: 'utf8',
  })
  assert.equal(JSON.parse(worker.stdout).status, 'completed', worker.stdout)

  const niubash = join(runtime, 'niubash')
  verifyNiubashTree(niubash)
  const shellCopy = join(root, 'niubash')
  cpSync(niubash, shellCopy, { recursive: true })
  const bash = spawnSync(join(shellCopy, 'winuxcmd', 'bin', 'bash.exe'), [
    '--noprofile', '--norc', '-c', 'cat sample.txt',
  ], { cwd: root, encoding: 'utf8' })
  assert.equal(bash.status, 0, bash.stderr)
  assert.match(bash.stdout, /admin-wave-marker/)

  const { env: shellEnv } = await prepareNiubash(join(niubash, 'niu.exe'), process.env.PATH,
    new AbortController().signal, { env: { DSH_HOME: join(root, 'shell-home') } })
  assert.ok(shellEnv.NIU_ENV, 'guard required for empty operands')
  const shell = join(shellEnv.NIU_ROOT, 'bin', 'bash.exe')
  for (const command of ['type -t rm', 'type -t rmdir', 'type -t cp', 'type -t mv']) {
    const probe = spawnSync(shell, ['--noprofile', '--norc', '-c', command], {
      env: { ...process.env, ...shellEnv, BASH_ENV: '' }, cwd: root, encoding: 'utf8',
    })
    assert.equal(probe.stdout.trim(), 'function', probe.stderr)
  }
  for (const command of ['cp "" test-target', "bash -c 'cp \"\" test-target'"]) {
    const invalid = spawnSync(shell, ['--noprofile', '--norc', '-c', command], {
      env: { ...process.env, ...shellEnv, BASH_ENV: '' }, cwd: root, encoding: 'utf8',
    })
    assert.notEqual(invalid.status, 0)
    assert.match(invalid.stderr, /пустой операнд|empty operand/i)
  }
  const ordinary = spawnSync(shell, ['--noprofile', '--norc', '-c', 'cp sample.txt copy.txt && cat copy.txt'], {
    env: { ...process.env, ...shellEnv, BASH_ENV: '' }, cwd: root, encoding: 'utf8',
  })
  assert.equal(ordinary.status, 0, ordinary.stderr)
  assert.match(ordinary.stdout, /admin-wave-marker/)

  const hooks = new Map()
  const ctx = {
    sessions: { get: () => undefined },
    tools: { guard() {} },
    commands: { register() {} },
    on: (name, fn) => hooks.set(name, fn),
  }
  delete process.env.DEVDSH_PII
  apply(ctx)
  assert.equal(hooks.size, 0)
  process.env.DEVDSH_PII = 'on'
  apply(ctx)
  const stream = hooks.get('llm/stream')
  const request = { provider: 'mock', model: 'test', messages: [{ role: 'user', content: [{ type: 'text', text: 'example.person@example.com' }] }] }
  stream(request, () => assert.doesNotMatch(JSON.stringify(request.messages), /example\.person@example\.com/))
  assert.throws(() => stream({ ...request, messages: [{ role: 'user', content: [{ type: 'image' }] }] },
    () => assert.fail('provider invoked')), error => error.code === 'PII_MEDIA_BLOCKED')
  console.log('OPS stat, verified Niubash read, PII opt-in, masking and media rejection passed')
} finally {
  rmSync(root, { recursive: true, force: true })
}
