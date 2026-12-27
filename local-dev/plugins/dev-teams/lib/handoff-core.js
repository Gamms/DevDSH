// R119: контракт handoff субагентов (DESIGN.md раздел 2). Чистая логика без Cordis/DSH API.
// Портировано из материалов z03ps00, MIT (lib/handoff.mjs, lib/agent-policy.mjs) через
// pi/lib/handoff-core.mjs: HANDOFF_HEADING, HANDOFF_FIELDS, validateHandoff, parseUpstreamHandoff,
// annotateSubagentResult, isWriterAgent, parallelSafety, разбор frontmatter определений агентов.
// Инструкция и сообщения — по-русски. Разбор workflowScript pi-subagents (runs.all/runs.lanes)
// сохранён для совместимости тестов; в DSH инструмент workflow пишет `agent(prompt)` без имён,
// поэтому пачки DSH считает плагин handoff-contract по живым запускам.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'

export const HANDOFF_HEADING = '## Upstream Handoff'
export const HANDOFF_FIELDS = Object.freeze([
  'task', 'artifacts', 'findings', 'public_surface', 'locked_decisions',
  'constraints', 'unresolved', 'verification',
])
export const WRITER_TOOLS = Object.freeze(['write', 'edit', 'bash', 'powershell'])
export const MAX_PARALLEL_ITEMS = 8

const HANDOFF_TEMPLATE = [
  '{',
  '  "task": "короткое описание задачи",',
  '  "artifacts": ["src/module.js — выполненная правка [done]"],',
  '  "findings": [],',
  '  "public_surface": ["module.function(input) → result — назначение"],',
  '  "locked_decisions": [],',
  '  "constraints": [],',
  '  "unresolved": [],',
  '  "verification": ["node --check src/module.js — ok, 1 запуск"]',
  '}',
].join('\n')

const TOOL_ALIASES = Object.freeze({
  read: 'read', write: 'write', edit: 'edit', grep: 'grep', glob: 'find', find: 'find', ls: 'ls',
  shell: 'bash', bash: 'bash', powershell: 'powershell', pwsh: 'powershell', mcp: 'mcp',
})
const WRITER_TOOL_SET = new Set(WRITER_TOOLS)
const WRITER_NAME_PATTERN = /(?:^|[-_])(?:worker|writer|developer|coder|implementer|develop|metadata-manager|refactoring|error-fixer)(?:$|[-_])/iu

export function handoffInstruction({ neutral = false } = {}) {
  return [
    neutral ? '# Обязательный handoff' : '# Обязательный handoff development',
    'Заверши финальный ответ ровно этой секцией и валидным JSON:',
    '',
    HANDOFF_HEADING,
    '',
    '```json',
    HANDOFF_TEMPLATE,
    '```',
    '',
    'Правила: `task` — непустая строка, остальные 7 полей — массивы; в `verification` только реально выполненные проверки; зафиксированные решения не менять; нерешённое перечислить явно. Без этой секции стадия не засчитывается.',
  ].join('\n')
}

export function validateHandoff(value) {
  const errors = []
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, errors: ['handoff должен быть объектом'] }
  if (typeof value.task !== 'string' || !value.task.trim()) errors.push('task должен быть непустой строкой')
  for (const key of HANDOFF_FIELDS) {
    if (key === 'task') continue
    if (!Array.isArray(value[key])) errors.push(`${key} должен быть массивом`)
  }
  return { ok: errors.length === 0, errors }
}

export function parseUpstreamHandoff(output) {
  if (typeof output !== 'string') return { ok: false, errors: ['вывод не текст'] }
  const index = output.lastIndexOf(HANDOFF_HEADING)
  if (index < 0) return { ok: false, errors: [`нет секции '${HANDOFF_HEADING}'`] }
  const tail = output.slice(index + HANDOFF_HEADING.length)
  const fenced = tail.match(/```json\s*([\s\S]*?)```/iu)
  if (!fenced) return { ok: false, errors: ['после заголовка нет блока ```json'] }
  let value
  try {
    value = JSON.parse(fenced[1])
  } catch (error) {
    return { ok: false, errors: [`невалидный JSON handoff: ${String(error?.message ?? error)}`] }
  }
  const valid = validateHandoff(value)
  if (!valid.ok) return { ok: false, errors: valid.errors }
  const section = `${HANDOFF_HEADING}\n\n\`\`\`json\n${JSON.stringify(value, null, 2)}\n\`\`\``
  return { ok: true, handoff: value, section }
}

/** Родительская сторона: разбор вывода ребёнка → строка для content и данные для details. */
export function annotateSubagentResult(text) {
  const parsed = parseUpstreamHandoff(text)
  if (!parsed.ok) {
    return {
      ok: false,
      handoff: null,
      section: null,
      message: `Handoff отсутствует/невалиден: ${parsed.errors.join('; ')} — перезапроси стадию с обязательной секцией ${HANDOFF_HEADING} (JSON: ${HANDOFF_FIELDS.join(', ')}). Стадия не засчитана.`,
    }
  }
  const artifacts = parsed.handoff.artifacts.length
  const verification = parsed.handoff.verification.length
  return {
    ok: true,
    handoff: parsed.handoff,
    section: parsed.section,
    message: `Handoff: ok (${artifacts} artifacts, ${verification} verification)`,
  }
}

export function normalizeAgentTools(tools = []) {
  const list = Array.isArray(tools) ? tools : String(tools ?? '').split(',')
  return [...new Set(list
    .map((item) => String(item ?? '').trim().replace(/^["']|["']$/gu, ''))
    .filter(Boolean)
    .map((item) => TOOL_ALIASES[item.toLowerCase()] ?? item.toLowerCase()))]
}

export function isWriterAgent(agent = {}) {
  if (agent?.tools === 'inherit') return true
  return normalizeAgentTools(agent?.tools ?? []).some((name) => WRITER_TOOL_SET.has(name))
}

export function isWriterAgentName(name) {
  return WRITER_NAME_PATTERN.test(String(name ?? ''))
}

/** В параллельной пачке — не более одного пишущего агента. writers: Set имён или функция(name) → boolean. */
export function parallelSafety(items = [], writers = new Set()) {
  const list = Array.isArray(items) ? items : []
  if (list.length > MAX_PARALLEL_ITEMS) return { ok: false, reason: `параллельная пачка больше ${MAX_PARALLEL_ITEMS} задач`, writers: [] }
  const isWriter = typeof writers === 'function'
    ? writers
    : (name) => (writers instanceof Set ? writers : new Set(writers)).has(name)
  const conflicting = list
    .map((item) => (typeof item === 'string' ? item : item?.agent))
    .filter((name) => typeof name === 'string' && name && isWriter(name))
  if (conflicting.length > 1) {
    return { ok: false, reason: `в параллельной пачке может быть не больше одного пишущего субагента: ${conflicting.join(', ')}`, writers: conflicting }
  }
  return { ok: true, writers: conflicting }
}

// --- определения агентов (frontmatter *.md) -------------------------------------------------

export function parseAgentFrontmatter(text) {
  const match = String(text ?? '').replace(/^﻿/u, '').match(/^---\r?\n([\s\S]*?)\r?\n---/u)
  if (!match) return null
  const lines = match[1].split(/\r?\n/u)
  let name
  let tools
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const nameMatch = line.match(/^name:\s*(.+?)\s*$/u)
    if (nameMatch) {
      name = nameMatch[1].replace(/^["']|["']$/gu, '')
      continue
    }
    const toolsMatch = line.match(/^tools:\s*(.*?)\s*$/u)
    if (!toolsMatch) continue
    const value = toolsMatch[1]
    if (!value) {
      // YAML-список на следующих строках
      const items = []
      for (let next = index + 1; next < lines.length; next += 1) {
        const item = lines[next].match(/^\s+-\s*(.+?)\s*$/u)
        if (!item) break
        items.push(item[1])
      }
      tools = items
      continue
    }
    if (value === 'inherit' || value === '"inherit"') {
      tools = 'inherit'
      continue
    }
    tools = value.replace(/^\[|\]$/gu, '').split(',')
  }
  if (!name) return null
  // `tools` не указан → у ребёнка обычные builtins Pi (в том числе write/edit/bash) — это писатель.
  if (tools === undefined || tools === 'inherit') return { name, tools: 'inherit' }
  return { name, tools: normalizeAgentTools(tools) }
}

export function scanAgentDefinitions(dirs = []) {
  const agents = new Map()
  for (const dir of dirs) {
    if (typeof dir !== 'string' || !dir || !existsSync(dir)) continue
    let entries
    try {
      entries = readdirSync(dir)
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.endsWith('.md')) continue
      const file = join(dir, entry)
      try {
        if (!statSync(file).isFile()) continue
        const parsed = parseAgentFrontmatter(readFileSync(file, 'utf8'))
        const name = parsed?.name ?? basename(entry, '.md')
        // Первый найденный (более приоритетный каталог) выигрывает.
        if (!agents.has(name)) agents.set(name, { name, tools: parsed?.tools ?? 'inherit', source: file })
      } catch {
        // нечитаемый файл — не определение агента
      }
    }
  }
  return agents
}

/** Каталоги определений агентов DSH: проектные `.ai-rules/agents`, затем 13 агентов канона из DevDSH. */
export function defaultAgentDirs({ cwd, stateDir, bundleRoot } = {}) {
  const dirs = []
  if (cwd) dirs.push(join(cwd, '.ai-rules', 'agents'))
  if (stateDir) dirs.push(join(stateDir, 'agents'))
  if (bundleRoot) dirs.push(join(bundleRoot, 'agents'))
  return dirs
}

/**
 * Резолвер «пишущий ли агент»: определения (tools) → роли devTeamsModelOrchestration → имя.
 * roles: { development: { tools: [...] }, ... } из agent/settings.json.
 */
export function createWriterResolver({ agents = new Map(), roles = {} } = {}) {
  return (name) => {
    const key = String(name ?? '').trim()
    if (!key) return false
    const agent = agents.get(key)
    if (agent) return isWriterAgent(agent)
    const role = roles?.[key]
    if (role && Array.isArray(role.tools)) return isWriterAgent(role)
    return isWriterAgentName(key)
  }
}

// --- разбор workflowScript pi-subagents -------------------------------------------------------

function sliceBalanced(script, start) {
  let depth = 0
  let quote = null
  for (let index = start; index < script.length; index += 1) {
    const char = script[index]
    if (quote) {
      if (char === '\\') index += 1
      else if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === '\'' || char === '`') {
      quote = char
      continue
    }
    if (char === '(' || char === '[' || char === '{') depth += 1
    if (char === ')' || char === ']' || char === '}') {
      depth -= 1
      if (depth === 0) return script.slice(start, index + 1)
    }
  }
  return script.slice(start)
}

function agentNames(fragment) {
  return [...fragment.matchAll(/\bagent\s*:\s*(["'`])([^"'`]+)\1/gu)].map((match) => match[2])
}

/** Пачки одновременно запускаемых агентов: runs.all([...]) и первые стадии runs.lanes([...]). */
export function extractWorkflowBatches(script) {
  const text = String(script ?? '')
  const batches = []
  const allPattern = /\bruns\s*\.\s*all\s*\(/gu
  for (const match of text.matchAll(allPattern)) {
    const fragment = sliceBalanced(text, match.index + match[0].length - 1)
    const names = agentNames(fragment)
    if (names.length) batches.push(names)
  }
  const lanesPattern = /\bruns\s*\.\s*lanes\s*\(/gu
  for (const match of text.matchAll(lanesPattern)) {
    const fragment = sliceBalanced(text, match.index + match[0].length - 1)
    const firstStages = []
    for (const stage of fragment.matchAll(/\bstages\s*:\s*\[/gu)) {
      const lane = sliceBalanced(fragment, stage.index + stage[0].length - 1)
      const names = agentNames(lane)
      if (names.length) firstStages.push(names[0])
    }
    if (firstStages.length) batches.push(firstStages)
  }
  return batches
}

/** Проверка запуска subagent перед выполнением: одна параллельная пачка — не более одного писателя. */
export function evaluateSubagentBatch(input = {}, isWriter = () => false) {
  const script = typeof input?.workflowScript === 'string' ? input.workflowScript : ''
  if (!script) return { ok: true, batches: [] }
  const batches = extractWorkflowBatches(script)
  for (const batch of batches) {
    const verdict = parallelSafety(batch, isWriter)
    if (!verdict.ok) return { ok: false, reason: verdict.reason, writers: verdict.writers, batches }
  }
  return { ok: true, batches }
}
