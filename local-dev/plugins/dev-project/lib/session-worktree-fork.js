/** Fork a completed Session prefix into a local Git worktree on explicit owner request. */
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { assertNoFollowAncestors, sameResolvedPath } from '../../dev-workspace/lib/import-path-guard.js'
import { options, resolveDshHome, update } from '../../dev-workspace/lib/project-presets.js'

const execute = promisify(execFile)
const OPERATIONS = ['MERGE_HEAD', 'REBASE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG', 'rebase-merge', 'rebase-apply']
const TRANSLIT = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y',
  к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
  х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
}

/** Expected failures carry safe UI copy. Git stderr and host error messages remain private. */
export class ForkError extends HarnessError {
  constructor(code, message, status = 400, cause) {
    super(message, code, { cause })
    this.status = status
  }
}

function slug(value) {
  return value.trim().toLowerCase().replace(/[^a-z0-9._-]+/gu, '-').replace(/-{2,}/gu, '-')
    .replace(/^[-.]+|[-.]+$/gu, '').slice(0, 64)
}

function worktreeName(raw) {
  if (raw === undefined || raw === '') return 'fork-' + randomUUID().slice(0, 8)
  if (typeof raw === 'string' && /^[a-zа-яё0-9_][a-zа-яё0-9._ -]{0,63}$/iu.test(raw)) {
    const name = slug(raw.toLowerCase().replace(/[а-яё]/gu, ch => TRANSLIT[ch]))
    if (name && !name.includes('..') && !name.endsWith('.lock')
      && !/^(?:con|nul|prn|aux|com[0-9]|lpt[0-9])(?:\.|$)/iu.test(name)) return name
  }
  throw new ForkError('INVALID_WORKTREE_NAME', 'Введите имя из букв, цифр, пробелов, дефисов и подчёркиваний.')
}

function inside(parent, path) {
  const suffix = relative(parent, path)
  return suffix !== '..' && !suffix.startsWith('..' + sep) && !isAbsolute(suffix)
}

function git(cwd, args, { timeout = 15_000, signal } = {}) {
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
    GIT_NO_LAZY_FETCH: '1', GIT_LFS_SKIP_SMUDGE: '1', GIT_ALLOW_PROTOCOL: '', GIT_OPTIONAL_LOCKS: '0',
  }
  return execute(process.platform === 'win32' ? 'git.exe' : 'git', [
    '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'submodule.recurse=false', ...args,
  ], { cwd, env, timeout, signal, windowsHide: true, maxBuffer: 2 * 1024 * 1024 })
    .then(({ stdout }) => stdout.trim())
}

async function createWorktree(cwd, name, baseRef, signal) {
  const branch = 'wt/' + name
  const home = resolveDshHome()
  let root
  try { root = await realpath(await git(cwd, ['rev-parse', '--show-toplevel'], { signal })) }
  catch (cause) {
    if (cause.code === 'ENOENT') throw new ForkError('GIT_UNAVAILABLE', 'Проверьте установку Git и путь к проекту.', 400, cause)
    throw new ForkError('NOT_GIT_REPO', 'Откройте проект в локальном репозитории Git.', 400, cause)
  }
  // Match the Git graph's repository directory.
  const key = (slug(basename(root)) || 'repo') + '-' + createHash('sha1').update(root).digest('hex').slice(0, 8)
  const path = join(home, 'worktrees', key, name)
  if (!inside(root, cwd) || inside(root, path)) {
    throw new ForkError('WORKTREE_LOCATION', 'Каталог рабочих копий должен находиться вне исходного репозитория.')
  }
  const markerPaths = await git(root, ['rev-parse', ...OPERATIONS.flatMap(item => ['--git-path', item])], { signal })
  if (markerPaths.split(/\r?\n/u).some(item => existsSync(resolve(root, item)))) {
    throw new ForkError('GIT_BUSY', 'Завершите текущую операцию Git перед созданием ветки.', 409)
  }
  let base
  try { base = await git(root, ['rev-parse', '--verify', '--end-of-options', baseRef + '^{commit}'], { signal }) }
  catch (cause) {
    throw new ForkError('BASE_REF_NOT_FOUND', 'Укажите существующую ветку или коммит Git.', 400, cause)
  }
  if (existsSync(path) || await git(root, ['for-each-ref', '--format=%(refname)', 'refs/heads/' + branch], { signal })) {
    throw new ForkError('WORKTREE_EXISTS', 'Ветка или рабочая копия ' + branch + ' уже существует. Выберите другое имя.', 409)
  }
  assertNoFollowAncestors(home, path, { allowMissing: true })
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  signal?.throwIfAborted()
  try {
    await git(root, ['worktree', 'add', '-b', branch, '--', path, base], { timeout: 180_000 })
  } catch (cause) {
    throw new ForkError('GIT_WORKTREE_ADD_FAILED',
      'Git не создал рабочую копию ' + branch + '. Проверьте ветки, список рабочих копий и права на папку.', 500, cause)
  }
  return { root, path, branch, base }
}

function incomplete(tree, cause) {
  return new ForkError('FORK_INCOMPLETE', 'Не удалось завершить создание чата. Проверьте ветку ' + tree.branch
    + ' и рабочую копию ' + tree.path + ' перед повторной попыткой.', 500, cause)
}

async function registerWorkspace(ctx, tree, cwd) {
  const { root, path, branch, base } = tree
  try {
    const nested = join(path, relative(root, cwd))
    const target = existsSync(nested) ? nested : path
    const child = await realpath(target)
    if (!sameResolvedPath(child, target) || !inside(path, child) || !(await stat(child)).isDirectory()) {
      throw new ForkError('INVALID_CHILD_PATH', 'Проверьте папку проекта в новой ветке.')
    }
    return await ctx.workspaceRegistry.create(child, basename(root) + ' (' + branch + ')')
  } catch (cause) {
    // Even non-forced worktree removal discards ignored files.
    try {
      const current = await git(path, ['symbolic-ref', 'HEAD'])
      const head = await git(path, ['rev-parse', 'HEAD'])
      const changes = await git(path, ['status', '--porcelain', '--ignored', '--untracked-files=normal'])
      if (current !== 'refs/heads/' + branch || head !== base || changes) throw incomplete(tree, cause)
      await git(root, ['worktree', 'remove', '--', path], { timeout: 30_000 })
      await git(root, ['update-ref', '-d', 'refs/heads/' + branch, base])
    } catch (cleanupError) {
      if (cleanupError instanceof ForkError) throw cleanupError
      throw incomplete(tree, new AggregateError([cause, cleanupError]))
    }
    throw new ForkError('WORKSPACE_CREATE_FAILED', 'Не удалось зарегистрировать проект. Новая копия и ветка удалены.', 500, cause)
  }
}

async function completedPrefix(source) {
  const events = await source.data.readEvents(0, source.cursor + 1)
  const last = events.findLast(event => event.type === 'turn/end')
  if (!last) throw new ForkError('FORK_UNAVAILABLE', 'Дождитесь первого завершённого ответа в чате.', 409)
  let at = last.seq
  for (const event of events.slice(at + 1)) {
    if (event.type === 'turn/start' || event.type === 'agent/inbox/spliced'
      || (event.type === 'user/message' && event.surfaceOp === 'append')) break
    at = event.seq
  }
  return at
}

/** Create a branch under the profile home, then let Harness fork and publish the child.
 * @param ctx - Host services.
 * @param project - Registered workspace owning the requested Session.
 * @param input - Owner request, including an explicit confirmation.
 * @param signal - Cancellation until the first Git mutation.
 * @returns The new Session identity, workspace, directory and branch.
 */
export async function forkSessionToWorktree(ctx, project, input, signal) {
  const { sessionId, baseRef = 'HEAD' } = input
  if (input.confirm !== true) throw new ForkError('CONFIRM_REQUIRED', 'Подтвердите создание рабочей копии.')
  const name = worktreeName(input.name)
  if (typeof baseRef !== 'string' || !/^[\p{L}\d_][\p{L}\d_./-]{0,255}$/u.test(baseRef) || baseRef.includes('..')) {
    throw new ForkError('INVALID_BASE_REF', 'Проверьте имя исходной ветки или коммита.')
  }
  if (ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)) {
    throw new ForkError('SESSION_ARCHIVED', 'Сначала восстановите чат из архива.', 409)
  }
  const source = await ctx.sessionQuery.observeSession(sessionId)
  try {
    const { cwd, origin } = source.header
    const values = source.projections.values
    if (origin === 'subagent' || values.workingDirectoryHost || !cwd || !sameResolvedPath(cwd, project.path)) {
      throw new ForkError('SOURCE_UNAVAILABLE', 'Выберите основной чат локального проекта.', 409)
    }
    const at = await completedPrefix(source)
    const presets = ctx.get('agentPresets')
    const preset = (await presets?.resolve(values.agentPreset ?? undefined))?.id
    const { provider, model } = ctx.agentDefaultModel.currentSelection()
    const { preset: projectPreset } = options(project.path)
    const sourcePath = await realpath(cwd)
    const tree = await createWorktree(sourcePath, name, baseRef, signal)
    const workspace = await registerWorkspace(ctx, tree, sourcePath)
    const childId = 'session-' + randomUUID()
    try {
      update(workspace.path, { preset: projectPreset })
      const meta = { cwd: workspace.path }
      if (preset !== undefined) meta.agentPreset = preset
      const data = await source.data.fork(childId, { at, meta })
      const { agent } = await ctx.agents.createFromData(data, {
        mode: 'create',
        agentOptions: { provider, model },
        async setup(scope) {
          installModelSelection(scope)
          if (preset !== undefined) await presets.mount(scope, preset)
        },
      })
      // Older workspace-root/change events from the inherited prefix can override the child's header.
      if (ctx.workingDirectory.get(agent.session) !== workspace.path || ctx.workingDirectory.host?.(agent.session)) {
        await ctx.workingDirectory.set(agent, workspace.path)
      }
      await workspace.attachSession(childId)
      return { sessionId: childId, workspaceId: workspace.id, cwd: workspace.path, branch: tree.branch }
    } catch (cause) {
      // Session data may already be durable. Never delete its workspace on an uncertain outcome.
      throw incomplete(tree, cause)
    }
  } finally { source[Symbol.dispose]() }
}
