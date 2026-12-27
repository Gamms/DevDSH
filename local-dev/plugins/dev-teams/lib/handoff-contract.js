/**
 * R119: контракт handoff субагентов (DESIGN.md раздел 2) на нативном пути субагентов DSH.
 *
 * Реальный путь субагентов в DSH —
 * штатные инструменты `subagent` (spawn, continuable, фон по умолчанию), `subagent_fork`
 * (one-shot, foreground) и `workflow` (скрипт `agent(prompt)`), события `subagent/start` /
 * `subagent/end` сервиса `subagents`. `subagents.create` из model-orchestration.js против
 * живого хоста недоступен (blocked-incompatible), поэтому интеграция здесь:
 *
 *   1. Ребёнок: секция системного промпта `dev-teams:handoff` (order 6) отдаёт `handoffInstruction()`
 *      агенту с `header.origin === 'subagent'` / delegationDepth > 0 — аргументы вызова в DSH
 *      неизменяемы (`tools/pre-execute` не переписывает input), поэтому требование едет
 *      через промпт ребёнка, а не через task. Родитель получает одну строку о контракте.
 *   2. Родитель, foreground (`subagent_fork`, `subagent` с run_in_background=false): в
 *      `tools/post-execute` вывод ребёнка проверяется; невалидный handoff → `block` с русской
 *      причиной (эквивалент isError в Pi), валидный — строка «Handoff: ok (…)» в content.
 *   3. Родитель, фон (continuable): на `subagent/end` последний ответ ребёнка проверяется, вердикт
 *      доставляется родителю уведомлением `agent.inject` (без фонового хода модели) и хранится в
 *      `handoffVerdicts` для статуса; стадия считается не засчитанной.
 *   4. Параллельная пачка: в `tools/pre-execute` второй одновременный пишущий запуск для того же
 *      родителя отклоняется до старта. Писатель — по определению агента канона (tools с
 *      write/edit/bash/powershell), роли devTeamsModelOrchestration или по описанию/имени запуска.
 *
 * Ограничение beta: скрипт `workflow` запускает `agent(prompt)` без имён — пачки внутри скрипта
 * счётчиком не покрыты, только промпт ребёнка и проверка `subagent/end`.
 *
 * @module dev-teams-bundle/handoff-contract
 */
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createUserMessage } from '@deepseek-ai/dsh-llm'

import {
  HANDOFF_HEADING,
  annotateSubagentResult,
  createWriterResolver,
  defaultAgentDirs,
  handoffInstruction,
  isWriterAgentName,
  scanAgentDefinitions,
} from './handoff-core.js'
import { canonicalRole } from './model-orchestration.js'
import { featuresFor } from './project-presets.js'

/** Имя плагина Cordis. */
export const name = 'dev-teams-handoff-contract'

/** Гейт и проверка результатов инструментов, секция промпта ребёнка/родителя. */
export const inject = ['tools', 'systemPrompt']

const BUNDLE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ORDER_HANDOFF = 6
export const PARENT_PROMPT_LINE = '# Handoff субагентов: результат subagent/subagent_fork/участника Team без валидной секции `## Upstream Handoff` не засчитан — верни замечания тому же участнику; секцию следующей стадии передавай verbatim под тем же заголовком; в параллельной пачке не больше одного пишущего субагента.'
const DELEGATION_TOOLS = /^subagent(?:_[a-z0-9_]+)?$/u
// Роли DSH с правом записи по умолчанию (workflow-policy: writer → development, verifier → testing).
const WRITER_ROLES = new Set(['writer', 'verifier'])
const WRITER_TEXT = /(?:реализ|напиш|написа|исправ|правк|измен|рефактор|внедр|создай|создат|добав|удал|перепиш|примен|implement|write|fix|edit|modify|refactor|create|delete|apply|develop)/iu
const READER_TEXT = /(?:read-only|только чтени|исслед|обзор|ревью|review|анализ|analy|explore|research|найди|найти|прочита|изучи|проверь|verify|inspect|audit)/iu

function toolName(exec) {
  return String(exec?.name ?? '').replace(/^builtin:/u, '')
}

/** Дочерний агент DSH: header.origin === 'subagent', delegationDepth > 0 или subagentDepth > 0. */
export function isChildAgent(agent) {
  const header = agent?.session?.header
  if (!header && !agent?.options) return false
  if (header?.origin === 'subagent') return true
  if (Number(header?.delegationDepth) > 0) return true
  if (Number(agent?.options?.subagentDepth) > 0) return true
  return Boolean(header?.parentSession)
}

function blocksText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter((block) => block?.type === 'text').map((block) => String(block.text ?? '')).join('\n')
}

/** Текст foreground-результата делегирования; null — фоновый receipt или не делегирование. */
export function foregroundOutput(exec, result) {
  if (!DELEGATION_TOOLS.test(toolName(exec)) || result?.isError) return null
  const value = result?.value
  if (value && typeof value === 'object') {
    if (value.kind === 'background' || value.kind === 'continuable' || value.kind === 'activation') return null
    if (value.kind === 'foreground') return blocksText(value.output)
  }
  const text = blocksText(result?.content)
  if (!text.trim() || /^started (?:background )?subagent\b/u.test(text.trim())) return null
  return text
}

/**
 * Пишущий ли запуск: имя агента канона / роль в описании или промпте, иначе глаголы записи.
 * `undefined` — не удалось определить (читателем не считается, но и пачку не блокирует).
 */
export function classifyLaunch(args = {}, isWriter = () => false) {
  const description = String(args?.description ?? args?.label ?? args?.name ?? '').trim()
  const value = args?.prompt ?? args?.task ?? args?.content ?? ''
  const prompt = Array.isArray(value) ? blocksText(value) : String(value)
  const explicitRole = canonicalRole(args?.role)
  if (explicitRole) return { writer: WRITER_ROLES.has(explicitRole), reason: `роль ${explicitRole}` }
  const agentName = typeof args.name === 'string' ? args.name.trim() : ''
  if (agentName && isWriter(agentName)) return { writer: true, reason: 'agent ' + agentName }
  const head = [agentName, description, prompt.slice(0, 600)].join(' ')
  const roles = [...head.matchAll(/\b(researcher|planner|writer|reviewer|verifier|research|planning|development|testing|review)\b/giu)].map((match) => match[1].toLowerCase())
  for (const role of roles) {
    const canonical = canonicalRole(role)
    if (WRITER_ROLES.has(canonical)) return { writer: true, reason: `роль ${role}` }
  }
  if (roles.length) return { writer: false, reason: `роль ${roles[0]} — читатель` }
  if (description && isWriterAgentName(description.replace(/\s+/gu, '-'))) return { writer: true, reason: `описание «${description}»` }
  if (READER_TEXT.test(description)) return { writer: false, reason: `описание «${description}» — чтение` }
  if (WRITER_TEXT.test(description)) return { writer: true, reason: `описание «${description}»` }
  return { writer: undefined, reason: 'не удалось определить' }
}

/**
 * Смонтировать контракт handoff.
 * @param {any} ctx контекст Cordis с сервисами tools и systemPrompt.
 * @param {{ roles?: Record<string, { tools?: string[] }>, cwd?: string }} [config] строка патча.
 */
export function apply(ctx, config = {}) {
  const disposers = []
  const roles = config.roles ?? {}
  // runId → { parentSession, callId, writer }; parentSession → Set(runId) пишущих в полёте.
  const liveWriters = new Map()
  const launchByCall = new Map()
  const tokenByExec = new WeakMap()
  const verdicts = new Map()
  const resolverCache = new Map()
  const agentsService = () => {
    try { return typeof ctx.get === 'function' ? ctx.get('agents') : ctx.agents } catch { return undefined }
  }

  const writerResolver = (cwd) => {
    const root = cwd ?? config.cwd ?? process.cwd()
    if (!resolverCache.has(root)) {
      resolverCache.set(root, createWriterResolver({
        agents: scanAgentDefinitions(defaultAgentDirs({ cwd: root, stateDir: config.stateDir, bundleRoot: BUNDLE_ROOT })),
        roles,
      }))
    }
    return resolverCache.get(root)
  }

  const release = (parentSession, runId) => {
    const set = liveWriters.get(parentSession)
    if (!set) return
    set.delete(runId)
    if (set.size === 0) liveWriters.delete(parentSession)
  }

  ctx.provide('devTeamsHandoff', {
    reserveTeam({ parent, childId, request }) {
      if (!featuresFor(parent).development) return { failed() {} }
      if (launchByCall.has(childId)) return { failed() {} }
      const parentSession = parent.session.id
      const classified = classifyLaunch(request, featuresFor(parent).full ? writerResolver(parent.session.header.cwd) : undefined)
      // Unknown Team responsibility is not proof of read-only work.
      const writer = classified.writer !== false
      if (writer && liveWriters.get(parentSession)?.size) throw Object.assign(new Error('В команде уже работает пишущий участник. Дождитесь его завершения или фактической остановки перед следующим пишущим поручением.'), { code: 'DEV_TEAMS_TEAM_WRITER_ACTIVE' })
      launchByCall.set(childId, { parentSession, writer, team: true })
      if (writer) (liveWriters.get(parentSession) ?? liveWriters.set(parentSession, new Set()).get(parentSession)).add(childId)
      return { failed() {
        if (launchByCall.get(childId)?.accepted || agentsService()?.get?.(childId)?.status === 'running') return // accepted cancellation waits for native end
        launchByCall.delete(childId)
        release(parentSession, childId)
      } }
    },
    verdict: childId => verdicts.get(childId),
  })

  disposers.push(ctx.systemPrompt.section({
    name: 'dev-teams:handoff',
    order: ORDER_HANDOFF,
    text: (context) => !featuresFor(context?.agent).development ? '' : (context?.agent && isChildAgent(context.agent) ? handoffInstruction({ neutral: !featuresFor(context.agent).full }) : PARENT_PROMPT_LINE),
  }))

  disposers.push(ctx.on('tools/pre-execute', async (exec, next) => {
    if (!featuresFor(exec.agent).development || !DELEGATION_TOOLS.test(toolName(exec))) return next()
    const parentSession = exec?.agent?.session?.id ?? '__global__'
    const launch = classifyLaunch(exec?.arguments, featuresFor(exec.agent).full ? writerResolver(exec?.agent?.session?.header?.cwd) : undefined)
    if (launch.writer === true) {
      const inFlight = liveWriters.get(parentSession)
      if (inFlight && inFlight.size > 0) {
        return {
          kind: 'deny',
          reason: `Параллельная пачка субагентов заблокирована: в параллельной пачке может быть не больше одного пишущего субагента (${launch.reason}; уже выполняется пишущий субагент). Пишущим считается агент с write/edit/bash/powershell; дождитесь результата (run_in_background: false) или запустите стадии последовательно.`,
        }
      }
      const token = `call:${String(exec?.callId ?? Math.random())}`
      launchByCall.set(token, { parentSession, writer: true })
      ;(liveWriters.get(parentSession) ?? liveWriters.set(parentSession, new Set()).get(parentSession)).add(token)
      if (exec && typeof exec === 'object') tokenByExec.set(exec, token)
    }
    return next()
  }))

  disposers.push(ctx.on('tools/post-execute', async (exec, result, next) => {
    if (!featuresFor(exec.agent).development || !DELEGATION_TOOLS.test(toolName(exec))) return next()
    const token = exec && typeof exec === 'object' ? tokenByExec.get(exec) : undefined
    const parentSession = exec?.agent?.session?.id ?? '__global__'
    const value = result?.value
    if (token) {
      // Фоновый ребёнок остаётся в полёте до subagent/end; foreground — снимается сразу.
      const childId = value && typeof value === 'object' && ['continuable', 'activation'].includes(value.kind) ? String(value.subagentId ?? '') : ''
      release(parentSession, token)
      launchByCall.delete(token)
      if (childId && !result?.isError) {
        launchByCall.set(childId, { parentSession, writer: true, accepted: true })
        ;(liveWriters.get(parentSession) ?? liveWriters.set(parentSession, new Set()).get(parentSession)).add(childId)
      }
    }
    const output = foregroundOutput(exec, result)
    if (output === null) return next()
    const annotated = annotateSubagentResult(output)
    verdicts.set(String(exec?.callId ?? ''), { ok: annotated.ok, handoff: annotated.handoff })
    if (!annotated.ok) {
      return { kind: 'block', feedback: [...(Array.isArray(result?.content) ? result.content : []), { type: 'text', text: annotated.message }] }
    }
    return { kind: 'accept', content: [...(Array.isArray(result?.content) ? result.content : []), { type: 'text', text: annotated.message }] }
  }))

  disposers.push(ctx.on('subagent/start', (info) => {
    const childId = String(info?.id ?? '')
    if (!childId) return
    if (!featuresFor(agentsService()?.get?.(childId)).development) return
    if (launchByCall.has(childId)) { launchByCall.get(childId).accepted = true; return }
    let parentSession = null
    try { parentSession = agentsService()?.get?.(childId)?.session?.header?.parentSession ?? null } catch { parentSession = null }
    launchByCall.set(childId, { parentSession, writer: false })
  }))

  disposers.push(ctx.on('subagent/end', (info) => {
    const childId = String(info?.id ?? '')
    const launch = launchByCall.get(childId)
    if (!launch) return
    launchByCall.delete(childId)
    if (launch?.writer && launch.parentSession) release(launch.parentSession, childId)
    if (info?.stopReason === 'cancelled') {
      if (launch?.team) verdicts.set(childId, { ok: false, handoff: null, stopReason: 'cancelled' })
      return
    }
    // A syntactically valid handoff is still partial when the native child failed.
    // Native settlement already delivers its exact output with stopReason=error.
    const failed = info?.stopReason === 'error'
    if (info?.lastAssistantMessage === undefined && !launch?.team && !failed) return
    const output = blocksText(info.lastAssistantMessage)
    const annotated = annotateSubagentResult(output)
    verdicts.set(childId, { ok: !failed && annotated.ok, handoff: annotated.handoff, stopReason: info?.stopReason ?? null })
    const parentId = launch?.parentSession
    if (!parentId) return
    let parent
    try { parent = agentsService()?.get?.(parentId) } catch { parent = undefined }
    if (typeof parent?.inject !== 'function') return
    const text = failed
      ? `Субагент ${childId}: завершение не подтверждено (stopReason=error). ${output.trim() ? 'Уже переданный текст — частичный результат, даже если он содержит валидный Upstream Handoff. Проверь перечисленные артефакты и используй подтверждённую работу; при необходимости продолжи того же субагента. Не запускай всю задачу заново автоматически.' : 'Текст результата не получен.'} Ошибка сохранена; стадию не засчитывать как успешно завершённую.`
      : annotated.ok
        ? `Субагент ${childId}: ${annotated.message}.`
        : `Субагент ${childId}: ${annotated.message}`
    try {
      parent.inject(createUserMessage({
        content: [{ type: 'text', text }],
        source: { kind: 'plugin:' + name, form: 'notice', summary: text.slice(0, 120) },
      }))
    } catch { /* родитель без inject — вердикт остаётся в handoffVerdicts */ }
  }))

  disposers.push(ctx.on('agent/disposed', ({ agent }) => {
    const id = agent?.session?.id
    if (id) liveWriters.delete(id)
  }))

  ctx.logger?.(name)?.info?.('dev-teams-handoff-contract: секция dev-teams:handoff, проверка результатов subagent* и гейт параллельных писателей смонтированы')
  const dispose = () => {
    for (const disposer of disposers.toReversed()) {
      try { disposer?.() } catch { /* уже снято */ }
    }
  }
  dispose.handoffVerdicts = verdicts
  dispose.liveWriters = liveWriters
  return dispose
}

export default { name, inject, apply }
