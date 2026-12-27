import { featuresFor } from './project-presets.js'
/**
 * R118: узкий writer `/evolve` для `LLM-RULES.md`.
 *
 * Модель только ставит предложение в очередь (`llm_rules_write` → pending.json
 * в state проекта). Файл правил пишет оператор поштучно: `/evolve approve <id>`.
 * Формат записи и правила дедупликации/superseded — prompts/evolve.md.
 * Общие guards записи не трогаются: путь всегда `<cwd>/LLM-RULES.md`, symlink запрещён.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { resolveProjectStateDir } from './state-root.js'
import { containsSecretValue } from './local-extension-scan.js'
import { getProjectRoot } from './project-root.js'

export const name = 'dev-evolve-writer'
export const inject = ['tools']

const MAX_ACTIVE = 20
const LIMITS = { title: 120, rule: 1200, scope: 600, evidence: 800, refines: 200 }
const TEMPLATE = [
  '# LLM Rules', '',
  'Agent-maintained behavior rules for this project, written **only** by the `/evolve` command with per-entry user approval. Contract, precedence, capture discipline and entry format — `AGENTS.md → Rules self-improvement` and the `/evolve` command.', '',
  'Last /evolve run: never', '',
  '## Active rules', '',
  '## Superseded', '',
].join('\n')

export function pendingPath(cwd, stateRoot) {
  return join(resolveProjectStateDir(cwd, stateRoot), 'llm-rules', 'pending.json')
}
export function rulesPath(cwd) {
  const path = join(cwd, 'LLM-RULES.md')
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new Error('LLM_RULES_SYMLINK')
  return path
}
function readPending(cwd, stateRoot) {
  const path = pendingPath(cwd, stateRoot)
  if (!existsSync(path)) return { next: 1, items: [] }
  const data = JSON.parse(readFileSync(path, 'utf8'))
  return { next: Number(data.next) || 1, items: Array.isArray(data.items) ? data.items : [] }
}
function writePending(cwd, stateRoot, data) {
  const path = pendingPath(cwd, stateRoot)
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${randomUUID()}.tmp`
  writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
  renameSync(temp, path)
}
function today(now) { return new Date(typeof now === 'function' ? now() : Date.now()).toISOString().slice(0, 10) }

export function validateEntry(input = {}) {
  const entry = {}
  for (const key of ['title', 'rule', 'scope', 'evidence']) {
    const value = String(input[key] ?? '').replace(/\s+/gu, ' ').trim()
    if (!value) throw new Error(`LLM_RULES_FIELD_REQUIRED: ${key}`)
    if (value.length > LIMITS[key]) throw new Error(`LLM_RULES_FIELD_TOO_LONG: ${key}`)
    entry[key] = value
  }
  entry.refines = String(input.refines ?? 'none').replace(/\s+/gu, ' ').trim().slice(0, LIMITS.refines) || 'none'
  if (input.supersedes !== undefined && input.supersedes !== null && input.supersedes !== '') {
    if (!/^R-\d{3,}$/u.test(String(input.supersedes))) throw new Error('LLM_RULES_SUPERSEDES_ID')
    entry.supersedes = String(input.supersedes)
  }
  entry.safetyRelevant = input.safetyRelevant === true
  const joined = Object.values(entry).join('\n')
  if (containsSecretValue(joined) || /-----BEGIN|\b(?:пароль|password)\s*[:=]/iu.test(joined)) throw new Error('LLM_RULES_SECRET_REJECTED')
  return entry
}

export function renderEntry(id, entry, date) {
  return [
    `### ${id} — ${entry.title}${entry.safetyRelevant ? ' [safety-relevant]' : ''} (${date})`, '',
    `- **Rule:** ${entry.rule}`, `- **Scope:** ${entry.scope}`, `- **Evidence:** ${entry.evidence}`, `- **Refines:** ${entry.refines}`,
  ].join('\n')
}

/** Разобрать LLM-RULES.md на шапку и блоки `### R-NNN` в двух разделах. */
export function parseLlmRules(text) {
  const source = String(text ?? '').replace(/\r\n/gu, '\n')
  const activeAt = source.indexOf('\n## Active rules')
  const supersededAt = source.indexOf('\n## Superseded')
  if (activeAt < 0 || supersededAt < 0 || supersededAt < activeAt) throw new Error('LLM_RULES_STRUCTURE')
  const head = source.slice(0, activeAt + 1)
  const blocks = (chunk) => chunk.split(/\n(?=### R-\d+)/u).map((block) => block.trim()).filter((block) => block.startsWith('### R-')).map((block) => {
    const match = /^### (R-\d+) — (.+?)(?: \[safety-relevant\])? \((\d{4}-\d{2}-\d{2})\)/u.exec(block)
    return { id: match?.[1] ?? '', title: match?.[2] ?? '', date: match?.[3] ?? '', block }
  })
  const active = blocks(source.slice(activeAt + '\n## Active rules'.length, supersededAt))
  const superseded = blocks(source.slice(supersededAt + '\n## Superseded'.length))
  const lastRun = /Last \/evolve run: (.+)/u.exec(head)?.[1]?.trim() ?? 'never'
  return { head: head.replace(/\n+$/u, '\n'), active, superseded, lastRun }
}

export function renderLlmRules({ head, active, superseded }, date) {
  const top = head.replace(/Last \/evolve run: .+/u, `Last /evolve run: ${date}`)
  return `${top.trimEnd()}\n\n## Active rules\n\n${active.map((item) => item.block).join('\n\n')}${active.length ? '\n\n' : ''}## Superseded\n\n${superseded.map((item) => item.block).join('\n\n')}${superseded.length ? '\n' : ''}`
}

function nextId(parsed) {
  const max = [...parsed.active, ...parsed.superseded].reduce((acc, item) => Math.max(acc, Number(item.id.slice(2)) || 0), 0)
  return `R-${String(max + 1).padStart(3, '0')}`
}

/** Поставить предложение в очередь; ничего в LLM-RULES.md не пишет. */
export function stageRule({ cwd, stateRoot, entry: input }) {
  const entry = validateEntry(input)
  const pending = readPending(cwd, stateRoot)
  const duplicate = pending.items.find((item) => item.entry.title.toLowerCase() === entry.title.toLowerCase())
  if (duplicate) return { ok: true, id: duplicate.id, duplicate: true, next: `/evolve approve ${duplicate.id}` }
  const id = `e-${String(pending.next).padStart(3, '0')}`
  pending.items.push({ id, entry, stagedAt: new Date().toISOString() })
  pending.next += 1
  writePending(cwd, stateRoot, pending)
  return { ok: true, id, staged: true, next: `/evolve approve ${id}` }
}

export function listPending(cwd, stateRoot) {
  return readPending(cwd, stateRoot).items.map(({ id, entry, stagedAt }) => ({ id, title: entry.title, safetyRelevant: entry.safetyRelevant, supersedes: entry.supersedes ?? null, stagedAt }))
}

export function diffPending(cwd, stateRoot, id, now) {
  const item = readPending(cwd, stateRoot).items.find((row) => row.id === id)
  if (!item) throw new Error(`LLM_RULES_PENDING_NOT_FOUND: ${id}`)
  const path = rulesPath(cwd)
  const parsed = parseLlmRules(existsSync(path) ? readFileSync(path, 'utf8') : TEMPLATE)
  const lines = [`+ ${renderEntry(nextId(parsed), item.entry, today(now)).split('\n').join('\n+ ')}`]
  if (item.entry.supersedes) {
    const old = parsed.active.find((row) => row.id === item.entry.supersedes)
    lines.push(old ? `- ${old.block.split('\n').join('\n- ')}\n  → переносится под ## Superseded` : `! ${item.entry.supersedes} среди активных не найдено`)
  }
  return { id, text: lines.join('\n\n'), entry: item.entry }
}

function applyEntry(parsed, entry, date) {
  if (parsed.active.some((row) => row.title.toLowerCase() === entry.title.toLowerCase())) throw new Error(`LLM_RULES_DUPLICATE_TITLE: ${entry.title}`)
  const id = nextId(parsed)
  if (entry.supersedes) {
    const index = parsed.active.findIndex((row) => row.id === entry.supersedes)
    if (index < 0) throw new Error(`LLM_RULES_SUPERSEDES_NOT_ACTIVE: ${entry.supersedes}`)
    const [old] = parsed.active.splice(index, 1)
    parsed.superseded.push({ ...old, block: `${old.block}\n- Superseded by ${id} (${date})` })
  }
  if (parsed.active.length >= MAX_ACTIVE) throw new Error(`LLM_RULES_CONSOLIDATION_REQUIRED: активных ${parsed.active.length}`)
  parsed.active.push({ id, title: entry.title, date, block: renderEntry(id, entry, date) })
  return id
}

/** Оператор подтвердил: записать одну (или все) staged-записи в LLM-RULES.md. */
export function approvePending({ cwd, stateRoot, id, now }) {
  const pending = readPending(cwd, stateRoot)
  const targets = id === 'all' ? pending.items : pending.items.filter((row) => row.id === id)
  if (!targets.length) throw new Error(`LLM_RULES_PENDING_NOT_FOUND: ${id}`)
  const path = rulesPath(cwd)
  const parsed = parseLlmRules(existsSync(path) ? readFileSync(path, 'utf8') : TEMPLATE)
  const date = today(now)
  const written = []
  for (const item of targets) written.push({ pending: item.id, id: applyEntry(parsed, item.entry, date), title: item.entry.title })
  const temp = `${path}.${randomUUID()}.tmp`
  writeFileSync(temp, renderLlmRules(parsed, date), { encoding: 'utf8', flag: 'wx' })
  renameSync(temp, path)
  pending.items = pending.items.filter((row) => !targets.includes(row))
  writePending(cwd, stateRoot, pending)
  return { ok: true, path, written, active: parsed.active.length }
}

export function rejectPending({ cwd, stateRoot, id }) {
  const pending = readPending(cwd, stateRoot)
  const targets = id === 'all' ? pending.items : pending.items.filter((row) => row.id === id)
  if (!targets.length) throw new Error(`LLM_RULES_PENDING_NOT_FOUND: ${id}`)
  pending.items = pending.items.filter((row) => !targets.includes(row))
  writePending(cwd, stateRoot, pending)
  return { ok: true, rejected: targets.map((row) => ({ id: row.id, title: row.entry.title })) }
}

/** Подкоманды `/evolve pending|diff|approve|reject`; остальное — не наше. */
export function handleEvolveSubcommand(raw, { cwd, stateRoot, now } = {}) {
  const [action, target] = String(raw ?? '').trim().split(/\s+/u)
  if (!['pending', 'diff', 'approve', 'reject'].includes(action)) return null
  try {
    if (action === 'pending') {
      const rows = listPending(cwd, stateRoot)
      return { kind: 'success', text: rows.length ? rows.map((row) => `${row.id} · ${row.title}${row.safetyRelevant ? ' [safety-relevant]' : ''}${row.supersedes ? ` · supersedes ${row.supersedes}` : ''}`).join('\n') : 'Очередь /evolve пуста.', data: { pending: rows } }
    }
    if (!target) return { kind: 'error', text: `Использование: /evolve ${action} <id${action !== 'diff' ? '|all' : ''}>` }
    if (action === 'diff') { const data = diffPending(cwd, stateRoot, target, now); return { kind: 'success', text: data.text, data } }
    if (action === 'approve') {
      const data = approvePending({ cwd, stateRoot, id: target, now })
      return { kind: 'success', text: `Записано в ${data.path}: ${data.written.map((row) => `${row.id} (${row.title})`).join(', ')}. Активных: ${data.active}.`, data }
    }
    const data = rejectPending({ cwd, stateRoot, id: target })
    return { kind: 'success', text: `Отклонено: ${data.rejected.map((row) => row.id).join(', ')}.`, data }
  } catch (error) { return { kind: 'error', text: error.message } }
}

export function apply(ctx, config = {}) {
  ctx.inject(['commands'], scope => scope.commands.register({
    definitionId: 'dev-memory/evolve',
    name: 'evolve',
    description: 'Review staged project rules',
    input: { hint: 'pending | diff <id> | approve <id> | reject <id>' },
    handler: async ({ agent, rawInput }) => handleEvolveSubcommand(rawInput || 'pending', {
      cwd: agent.session.header.cwd ?? config.cwd ?? getProjectRoot(),
      stateRoot: config.stateRoot,
    }) ?? { kind: 'error', text: 'Usage: /evolve pending | diff <id> | approve <id> | reject <id>' },
  }))
  ctx.tools.register(defineTool({
    name: 'llm_rules_write',
    description: 'Поставить одно предложение правила в очередь /evolve. В LLM-RULES.md не пишет: это делает оператор через /evolve approve <id>. Поля формата R-NNN: title, rule, scope, evidence, refines; supersedes — R-NNN; safetyRelevant — ослабляет защиту, нужно отдельное подтверждение.',
    parameters: {
      title: { type: 'string', required: true }, rule: { type: 'string', required: true }, scope: { type: 'string', required: true },
      evidence: { type: 'string', required: true }, refines: { type: 'string' }, supersedes: { type: 'string' }, safetyRelevant: { type: 'boolean' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    execute(input, exec) {
      if (!featuresFor(exec.agent).development) throw new Error('PROJECT_PRESET_REQUIRES_DEVELOPMENT')
      const cwd = exec?.agent?.session?.header?.cwd ?? config.cwd ?? getProjectRoot()
      try { return { ...stageRule({ cwd, stateRoot: config.stateRoot, entry: input }), message: 'Ожидает оператора: /evolve pending, /evolve diff <id>, /evolve approve <id>.' } }
      catch (error) { return { ok: false, error: error.message } }
    },
  }))
}
