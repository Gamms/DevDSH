import { relative, resolve, isAbsolute, sep } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { sessionProjectRoot } from './project-root.js'

export const name = 'dev-teams-evidence-ledger'
export const inject = ['tools']

const writes = new Set(['write', 'edit', 'write_file', 'edit_file', 'apply_patch'])
const searches = new Set(['grep', 'glob', 'find_files', 'search'])
const projects = new Map()
const date = () => new Date().toISOString()

function project(root) {
  const path = resolve(root)
  if (!projects.has(path)) projects.set(path, { changed: new Map(), checks: new Map(), searches: 0 })
  return projects.get(path)
}

export function recordChangedFiles(root, paths, { at = date() } = {}) {
  const row = project(root)
  for (const path of paths) {
    const file = relative(resolve(root), resolve(root, path))
    if (file && !isAbsolute(file) && file !== '..' && !file.startsWith('..' + sep)) row.changed.set(file, at)
  }
}

export function recordCheckEvidence(root, targetId, kind, result = {}, { at = date() } = {}) {
  const failed = result.ok === false || result.clean === false || result.valid === false ||
    result.success === false || Number(result.errorCount) > 0 || result.errors?.length > 0
  const passed = result.clean === true || result.valid === true || result.passed === true ||
    result.success === true && Array.isArray(result.errors) && result.errors.length === 0
  const target = targetId ?? 'workspace'
  project(root).checks.set(JSON.stringify([target, kind]), {
    target, kind, at, startedAt: result.startedAt ?? at,
    state: failed ? 'fail' : result.skipped === true ? 'skipped' : passed ? 'pass' : 'unverified',
  })
}

export function observeToolEvidence(root, tool, args = {}, result, { cwd = root } = {}) {
  const name = String(tool).replace(/^builtin:/u, '')
  const value = result?.structuredContent ?? result?.value ?? result?.data ?? result ?? {}
  if (writes.has(name) && result?.isError !== true && value.ok !== false) {
    const paths = [args.path, args.file, args.file_path, ...(Array.isArray(value.files) ? value.files : [])]
      .map(item => typeof item === 'object' && item ? item.path : item)
      .filter(path => typeof path === 'string' && path.trim())
    recordChangedFiles(root, paths.map(path => resolve(cwd, path)))
  }
  if (searches.has(name) && result?.isError !== true && value.ok !== false) project(root).searches++
  const method = name === 'mcp_call' ? String(args.method ?? '') : name
  if (/(?:^|[_-])(?:test|lint|check|validate)(?:$|[_-])/iu.test(method)) {
    recordCheckEvidence(root, null, method, result?.isError === true ? { ok: false } : value)
  }
}

export function evidenceSnapshot(root) {
  const row = project(root)
  const checks = [...row.checks.values()].map(({ startedAt, ...check }) => ({
    ...check,
    state: check.state === 'pass' && [...row.changed.values()].some(at => Date.parse(at) > Date.parse(startedAt)) ? 'stale' : check.state,
  }))
  return { workspace: root, changedFiles: [...row.changed.keys()], checks, searches: row.searches }
}

export function evidenceSummary(snapshot) {
  const checks = snapshot.checks.map(check => check.kind + ' (' + check.target + ') ' + check.state)
  return [snapshot.changedFiles.length + ' changed files, ' + snapshot.searches + ' searches', ...checks].join('\n')
}

export function apply(ctx) {
  ctx.on('tools/result', (exec, result) => {
    const root = sessionProjectRoot(exec.agent)
    if (root) observeToolEvidence(root, exec.name, exec.arguments, result, { cwd: exec.agent.session.header.cwd })
  })
  ctx.tools.register(defineTool({
    name: 'development_evidence',
    description: 'Report observed workspace edits, searches, and check outcomes.',
    parameters: {},
    output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: evidenceSummary(value) }] },
    execute(_args, exec) {
      const root = sessionProjectRoot(exec.agent)
      if (!root) throw new Error('Choose a session workspace.')
      return evidenceSnapshot(root)
    },
  }))
  ctx.inject?.(['commands'], ready => ready.commands.register({
    name: 'development-evidence',
    description: 'Show observed development checks for the workspace.',
    handler(invocation) {
      const root = sessionProjectRoot(invocation.agent)
      return root ? { kind: 'success', text: evidenceSummary(evidenceSnapshot(root)) } : { kind: 'error', text: 'Choose a session workspace.' }
    },
  }))
}

export default { name, inject, apply }
