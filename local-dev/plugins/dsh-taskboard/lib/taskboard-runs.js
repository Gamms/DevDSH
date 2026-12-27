/** Turn history, linked output paths and budget estimates from the local TokenLedger rates. */
import { lstatSync, realpathSync } from 'node:fs'
import { extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { estimateCost, RateTable } from '../../dsh-tokenledger/src/pricing.js'
import { referenceRates } from './taskboard-rates.js'
import { TaskboardError } from './domain/error.js'

export const RUN_FILES_LIMIT = 50
export const BUDGET_WARNING_RATIO = 0.8
export const MAX_BUDGET_TOKENS = 1e12
export const MAX_BUDGET_USD = 1e6
export const BUDGET_CURRENCY = 'USD'
/** Метка записи хода: файлы взяты из сводки ядра, а не восстановлены по инструментам. В JSON не попадает. */
export const EXACT_FILES = Symbol('taskboard run files from workspace/changes')

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const CONTROL = /\p{Cc}/u

/**
 * Источник одного сообщения, открывшего ход. Служебные вставки контекста (правила, время,
 * уведомления) дают undefined и пропускаются. Плагины webhook и Telegram распознаются по
 * `source.kind`, `source.via` либо по префиксу requestId (`webhook:…`, `telegram:…`).
 */
export function triggerOfSource(source) {
  if (!plain(source) || typeof source.kind !== 'string') return undefined
  const kind = source.kind
  const rpc = typeof source.rpcId === 'string' ? source.rpcId : ''
  const via = typeof source.via === 'string' ? source.via.toLowerCase() : ''
  if (kind === 'schedule' || via === 'schedule') return 'schedule'
  if (/webhook/iu.test(kind) || /webhook/iu.test(rpc) || via === 'webhook') return 'webhook'
  if (/telegram/iu.test(kind) || /telegram/iu.test(rpc) || via === 'telegram') return 'telegram'
  if (/^(?:taskboard-)?assistant[:/-]/iu.test(rpc) || via === 'assistant') return 'assistant'
  if (kind === 'goal' || kind === 'retry' || /^(?:continue|autonomy|later)[:/-]/iu.test(rpc) || via === 'continue') return 'continue'
  // `user` с rpcId — сообщение через session.prompt (чат, карточка задачи); без rpcId —
  // agent.followup плагина (Telegram, автопродолжение, команды), источник не различить.
  if (kind === 'user') return rpc ? 'user' : 'other'
  if (kind === 'agent-message' || kind === 'team-message') return 'other'
  return undefined
}

/** Источник хода: первое пользовательское сообщение хода с узнаваемым источником. */
export function runTrigger(events) {
  for (const event of events) {
    if (event?.type !== 'user/message') continue
    const trigger = triggerOfSource(event.data?.source)
    if (trigger) return trigger
  }
  return 'other'
}

/** Return a normalized relative file name only for a path below the project. */
export function projectPath(root, path) {
  if (!root || !isAbsolute(root) || typeof path !== 'string' || !path.trim() || path.length > 1024 || CONTROL.test(path)) return
  const rel = relative(root, resolve(root, path))
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel) || rel.includes(':')) return
  return rel.split(sep).join('/')
}

/** Only an existing regular file under this task's current project may reach the native opener. */
export async function openRunFile(task, root, path, desktopFiles) {
  const unknown = () => { throw new TaskboardError('Файл недоступен среди результатов задачи.', 'TASK_FILE_UNKNOWN') }
  const linked = task.source?.dsh?.runs?.some(run =>
    run.projectId === task.projectId && Array.isArray(run.files) && run.files.includes(path))
  if (!linked || !path || projectPath(root, path) !== path) unknown()
  let target
  try {
    target = realpathSync.native(root)
    for (const part of path.split('/')) {
      target = resolve(target, part)
      if (lstatSync(target).isSymbolicLink()) unknown()
    }
    const stat = lstatSync(target)
    if (!stat.isFile() || stat.nlink !== 1 || realpathSync.native(target) !== target) unknown()
  } catch (error) {
    if (error instanceof TaskboardError) throw error
    unknown()
  }
  if (!desktopFiles?.canOpen?.()) throw new TaskboardError('Открытие файлов недоступно. Скопируйте путь.', 'TASK_FILE_OPEN_UNAVAILABLE')
  // An output can be executable. Reveal unrecognized formats without invoking the file association.
  const reveal = !/^\.(?:txt|md|json|csv|pdf|png|jpe?g|gif|webp|log)$/iu.test(extname(path))
  await desktopFiles.open({ path: target, ...(reveal ? { action: 'reveal' } : {}) }, new AbortController().signal)
  return { opened: true, revealed: reveal }
}

const FILE_TOOL_ARGUMENT = { write: 'file_path', edit: 'file_path', str_replace_editor: 'path' }
const EDITOR_MUTATIONS = new Set(['create', 'str_replace', 'insert'])
function toolTarget(name, raw) {
  const field = Object.hasOwn(FILE_TOOL_ARGUMENT, name) && FILE_TOOL_ARGUMENT[name]
  if (!field) return undefined
  let args
  try { args = typeof raw === 'string' ? JSON.parse(raw) : raw } catch { return undefined }
  if (!plain(args) || typeof args[field] !== 'string') return undefined
  if (name === 'str_replace_editor' && !EDITOR_MUTATIONS.has(args.command)) return undefined
  return args[field]
}

/**
 * Файлы, изменённые ходом. Сначала сводка `workspace/changes` ядра (последняя для хода),
 * иначе успешные правки write/edit/str_replace_editor. undefined — сведений нет.
 */
export function runFiles(session, events, summaryOf) {
  const root = session?.header?.cwd
  const files = new Map()
  let total = 0
  const add = path => {
    const value = projectPath(root, path)
    if (!value) return
    const key = process.platform === 'win32' ? value.toLowerCase() : value
    if (files.has(key)) return
    total++
    if (files.size < RUN_FILES_LIMIT) files.set(key, value)
  }
  const announced = events.filter(event => event?.type === 'workspace/changes').at(-1)
  let summary
  try { summary = announced && typeof summaryOf === 'function' ? summaryOf(session.id, announced.seq) : undefined } catch { summary = undefined }
  if (plain(summary) && Array.isArray(summary.files)) {
    const base = typeof summary.cwd === 'string' && summary.cwd ? summary.cwd : root
    for (const file of summary.files) {
      if (typeof file?.path !== 'string') continue
      add(isAbsolute(file.path) ? file.path : resolve(base ?? '', file.path))
    }
    if (Number.isSafeInteger(summary.total)) total = Math.max(total, summary.total)
    return { files: [...files.values()], total, exact: true, seq: announced.seq }
  }
  const calls = new Map()
  for (const event of events) {
    if (event?.type === 'tool/call') {
      const target = toolTarget(event.data?.name, event.data?.arguments)
      if (target) calls.set(event.data.callId, target)
    } else if (event?.type === 'tool/result') {
      const message = event.data?.message
      const id = message?.toolCallId ?? message?.source?.callId
      if (calls.has(id) && message?.isError !== true && !event.data?.error) add(calls.get(id))
    }
  }
  return files.size ? { files: [...files.values()], total, exact: false } : undefined
}

/**
 * Объединение новой записи хода с прежней: время и файлы, которых уже нет у ядра
 * (после перезапуска сводка ходов пропадает), сохраняются из прежней записи.
 */
export function mergeRun(previous, run, now = Date.now()) {
  const next = { ...run }
  if (previous?.cost?.usd != null && previous.tokens?.total === run.tokens.total) next.cost = previous.cost
  if (previous?.projectId !== undefined) next.projectId = previous.projectId
  for (const key of ['startedAt', 'at']) {
    if (next[key] !== undefined) continue
    next[key] = Number.isFinite(previous?.[key]) ? previous[key] : now
  }
  delete next[EXACT_FILES]
  if ((!run[EXACT_FILES] || previous?.filesSeq > run.filesSeq) && Array.isArray(previous?.files)) {
    if (Number.isSafeInteger(previous.filesSeq)) next.filesSeq = previous.filesSeq
    next.files = previous.files
    if (Number.isSafeInteger(previous.filesTotal)) next.filesTotal = previous.filesTotal
    else delete next.filesTotal
  }
  return next
}

export const budgetTokens = value => Number.isSafeInteger(value) && value > 0 && value <= MAX_BUDGET_TOKENS ? value : null
/** Денежный лимит: доллары с точностью до цента, больше нуля. */
export function budgetUsd(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > MAX_BUDGET_USD) return null
  const cents = Math.round(value * 100) / 100
  return cents > 0 ? cents : null
}
const knownTotal = run => run?.tokens?.complete === true && Number.isSafeInteger(run.tokens.total) && run.tokens.total >= 0 ? run.tokens.total : null
const knownUsd = run => typeof run?.cost?.usd === 'number' && Number.isFinite(run.cost.usd) && run.cost.usd >= 0 ? run.cost.usd : null
const round6 = value => Math.round(value * 1e6) / 1e6

const referenceTable = new RateTable(referenceRates)
/** TokenLedger validates per-model prices and effective dates. */
export function createRateTable(rates) {
  if (rates === undefined) return referenceTable
  if (!Array.isArray(rates)) throw new TaskboardError('Тарифы моделей должны быть списком.', 'TASK_RATES_INVALID')
  return new RateTable(rates)
}
const dayOf = ms => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }

/**
 * Справочная стоимость хода по счётчикам ядра (`deriveTurnTokenUsage`).
 * null — модель без тарифа (подписка, свой провайдер), неизвестный маршрут, не доллары или
 * разные тарифы в одном ходе (корзины хода по моделям не разделены). Часть входа, которую
 * провайдер не разнёс по кэшу, считается по цене входа вне кэша.
 */
export function runCostUsd(usage, table, at = Date.now()) {
  if (!usage || !table || !Array.isArray(usage.routes) || usage.routes.length === 0) return null
  const day = dayOf(at)
  const rates = usage.routes.map(route => table.rateFor(route?.model, day, at))
  const [rate] = rates
  if (!rate || rate.currency !== BUDGET_CURRENCY) return null
  if (rates.some(other => other !== rate && (other?.currency !== rate.currency || JSON.stringify(other?.perMillion) !== JSON.stringify(rate.perMillion)))) return null
  const cacheRead = usage.cacheReadTokens ?? 0, cacheWrite = usage.cacheWriteTokens ?? 0
  const rest = usage.totalTokens - usage.outputTokens - usage.uncachedInputTokens - cacheRead - cacheWrite
  if (!Number.isSafeInteger(rest) || rest < 0) return null
  const { cost, unpricedBuckets } = estimateCost({ inputTokens: usage.uncachedInputTokens + rest, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite, outputTokens: usage.outputTokens }, rate)
  return Number.isFinite(cost) && unpricedBuckets.length === 0 ? cost : null
}

/** Persist the effective tariff date with each estimate so the card can identify its basis. */
export function runCost(usage, table, at = Date.now()) {
  const usd = runCostUsd(usage, table, at)
  if (usd == null) return { usd: null }
  const rate = table.rateFor(usage.routes[0].model, dayOf(at), at)
  return { usd, effectiveFrom: rate.effectiveFrom, reference: table === referenceTable }
}

function dimension(limit, spent, incomplete) {
  if (!limit) return { limit: null, spent, ratio: null, state: 'none', incomplete }
  const ratio = spent / limit
  let state = 'ok'
  if (ratio >= 1) state = 'exceeded'
  else if (ratio >= BUDGET_WARNING_RATIO) state = 'warning'
  return { limit, spent, ratio, state, incomplete }
}
const RANK = { none: 0, ok: 1, warning: 2, exceeded: 3 }
/**
 * Поля `limit/spent/incomplete` относятся к токенам, `money` — к долларам. Поля `state`
 * и `ratio` показывают наибольшую долю израсходованного лимита.
 */
export function budgetView(limits, spend) {
  const tokens = dimension(budgetTokens(limits?.tokens), spend.tokens, spend.tokensIncomplete)
  const money = { ...dimension(budgetUsd(limits?.usd), round6(spend.usd), spend.usdIncomplete), currency: BUDGET_CURRENCY }
  const worst = RANK[money.state] > RANK[tokens.state] ? money : tokens
  const ratio = tokens.ratio == null || money.ratio == null ? tokens.ratio ?? money.ratio : Math.max(tokens.ratio, money.ratio)
  return { ...tokens, ratio, state: worst.state, money }
}
function addRun(spend, run) {
  const total = knownTotal(run)
  if (total === null) spend.tokensIncomplete = true
  else spend.tokens += total
  const usd = knownUsd(run)
  if (usd === null) spend.usdIncomplete = true
  else spend.usd += usd
}
const emptySpend = () => ({ tokens: 0, tokensIncomplete: false, usd: 0, usdIncomplete: false })
/** Лимиты задачи: `source.dsh.budget = { tokens?, usd? }`. */
export const taskLimits = task => { const budget = plain(task?.source?.dsh?.budget) ? task.source.dsh.budget : {}; return { tokens: budgetTokens(budget.tokens), usd: budgetUsd(budget.usd) } }

/** Бюджет задачи: суммы известных ходов (токены и доллары) против `source.dsh.budget`. */
export function taskBudgetState(task) {
  const dsh = plain(task?.source?.dsh) ? task.source.dsh : {}
  const spend = emptySpend()
  for (const run of Array.isArray(dsh.runs) ? dsh.runs : []) addRun(spend, run)
  return budgetView(taskLimits(task), spend)
}

/** Начало календарного месяца по местному времени и начало следующего. */
export function monthRange(now = Date.now()) {
  const date = new Date(now)
  return { from: new Date(date.getFullYear(), date.getMonth(), 1).getTime(), to: new Date(date.getFullYear(), date.getMonth() + 1, 1).getTime() }
}

/**
 * Расход проекта за текущий месяц по ходам его задач. Ход без времени (запись до R424)
 * относится к месяцу неизвестно: если задача менялась в этом месяце, расход неполный.
 */
export function projectMonthSpend(tasks, now = Date.now(), projectId) {
  const { from, to } = monthRange(now)
  const spend = emptySpend()
  for (const task of tasks) {
    for (const run of Array.isArray(task?.source?.dsh?.runs) ? task.source.dsh.runs : []) {
      if (projectId && (run?.projectId ?? task.projectId) !== projectId) continue
      if (!Number.isFinite(run?.at)) { if ((task.updatedAt ?? 0) >= from) spend.tokensIncomplete = spend.usdIncomplete = true; continue }
      if (run.at < from || run.at >= to) continue
      addRun(spend, run)
    }
  }
  return spend
}

/** `limits` — `{ tokens, usd }` из `createProjectBudgets().get`. */
export const projectBudgetView = (limits, spend) => budgetView(limits, spend)

/** Названия моделей из маршрутов, подтверждённых ядром. */
export function usageModels(usage) {
  if (!Array.isArray(usage?.routes)) return []
  return [...new Set(usage.routes.map(route => route?.model).filter(model => typeof model === 'string' && model !== '' && model.length <= 200 && !CONTROL.test(model)))].slice(0, 8)
}
