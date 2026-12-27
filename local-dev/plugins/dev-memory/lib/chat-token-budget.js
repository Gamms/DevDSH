/**
 * Admission and per-dispatch sampling adapted from winter-street/dsh-plugin-agent-budget
 * (MIT, commit 28c77462aa20ceb27acc0cec99db0dea11087dbc).
 * Copyright (c) 2026 dsh-plugin-agent-budget contributors
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { LlmError, lastAssistantStreamChunk } from '@deepseek-ai/dsh-llm'
import { createLocalHttpGuard, readLimitedBody } from './local-http-security.js'

export const name = 'dev-chat-token-budget'
export const inject = ['agents', 'sessions', 'llm', 'sessionQuery']
const EXHAUSTED = 'CHAT_TOKEN_BUDGET_EXHAUSTED'

function total(usage) {
  const buckets = [usage.inputTokens ?? usage.uncachedInputTokens, usage.outputTokens, usage.cacheReadTokens ?? 0, usage.cacheWriteTokens ?? 0]
  const tokens = buckets.reduce((sum, n) => sum + n, 0)
  if (!buckets.every(n => Number.isSafeInteger(n) && n >= 0) || !Number.isSafeInteger(tokens)) {
    throw new Error('Некорректные данные о расходе токенов.')
  }
  return tokens
}

function historicalUsage(observation) {
  const own = observation.inheritedEventCount ?? 0
  const samples = observation.projections?.values?.tokenUsage
  let unmetered = 0, compactionTokens = 0
  const events = observation.events
  for (let i = own; i < events.length; i++) {
    const { type, data } = events[i]
    if (type === 'compaction/summary') {
      if (data.usage) compactionTokens += total(data.usage)
      else if (data.llmStreamCall) unmetered++
      continue
    }
    // Native title generation retains the model that answered, without its usage.
    if (type === 'session/title' && data.source?.kind === 'provider' && data.source.model) unmetered++
    if (type !== 'assistant/message' && type !== 'assistant/attempt') continue
    const stream = data.stream ?? []
    if (data.usage || lastAssistantStreamChunk(stream, 'usage')) {
      if (!samples) throw new Error('Счётчик токенов чата ещё недоступен.')
    } else if (type === 'assistant/message' || stream.some(item => item.type !== 'chunk' || item.chunk.type !== 'finish')) {
      unmetered++
    }
  }
  return { used: (samples ? total(samples) : 0) + compactionTokens, unmetered }
}

export function createChatBudget(ctx, file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec('PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;')
  db.exec('CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, root TEXT NOT NULL, used INTEGER NOT NULL, unmetered INTEGER NOT NULL);' +
    'CREATE INDEX IF NOT EXISTS sessions_root ON sessions(root);' +
    'CREATE TABLE IF NOT EXISTS limits (root TEXT PRIMARY KEY, tokens INTEGER, acknowledged INTEGER NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS pending (call INTEGER PRIMARY KEY, session TEXT NOT NULL, pid INTEGER NOT NULL);')
  const statement = sql => db.prepare(sql)
  const binding = statement('SELECT root FROM sessions WHERE id=?')
  const seed = statement('INSERT OR IGNORE INTO sessions(id,root,used,unmetered) VALUES(?,?,?,?)')
  const count = statement('SELECT COALESCE(sum(used),0) used, COALESCE(sum(unmetered),0) unknown FROM sessions WHERE root=?')
  const limit = statement('SELECT tokens,acknowledged FROM limits WHERE root=?')
  const setLimit = statement('INSERT INTO limits VALUES(?,?,?) ON CONFLICT(root) DO UPDATE SET tokens=excluded.tokens,acknowledged=excluded.acknowledged')
  const beginCall = statement('INSERT INTO pending(session,pid) VALUES(?,?)')
  const endCall = statement('DELETE FROM pending WHERE call=?')
  const credit = statement('UPDATE sessions SET used=used+?,unmetered=unmetered+? WHERE id=?')
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE')
    try { const result = fn(); db.exec('COMMIT'); return result }
    catch (error) { db.exec('ROLLBACK'); throw error }
  }
  // A terminated host may have dispatched a call without receiving final usage.
  // Preserve other live processes' claims when they share the same DSH home.
  transaction(() => {
    for (const row of statement('SELECT * FROM pending').all()) {
      try { process.kill(row.pid, 0) }
      catch (error) {
        if (error.code !== 'ESRCH') continue
        credit.run(0, 1, row.session)
        endCall.run(row.call)
      }
    }
  })
  const indexing = new Map()
  async function ensureSession(id, ancestors = new Set(), allowMissing = false) {
    const known = binding.get(id)
    if (known) return known.root
    if (ancestors.has(id)) throw new Error('Цикл в истории родительских чатов.')
    ancestors.add(id)
    // A cold chat can still own active children after a host restart.
    let cut
    try { cut = await ctx.sessionQuery.observeSession(id) } catch (error) {
      if (allowMissing && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') return null
      throw error
    }
    try {
      const parent = cut.header.origin === 'subagent' ? cut.header.parentSession : undefined
      if (!parent && cut.header.origin === 'subagent') throw new Error('Не удалось определить родительский чат субагента.')
      const root = parent ? await ensureSession(parent, ancestors) : id
      const baseline = historicalUsage(cut)
      seed.run(id, root, baseline.used, baseline.unmetered)
      return root
    } finally { cut[Symbol.dispose]() }
  }
  async function indexTree(root) {
    const lineage = await ctx.sessionQuery.traceSession(root)
    const children = [...lineage.descendants]
    while (children.length) {
      const child = children.pop()
      if (child.session.header.origin !== 'subagent') continue
      await ensureSession(child.session.header.id)
      children.push(...child.descendants)
    }
  }
  async function rootForSettings(id) {
    if (typeof id !== 'string' || !id.length || id.length > 256 || /[\x00-\x1f\x7f]/u.test(id)) throw new Error('Выберите чат.')
    const root = await ensureSession(id)
    if (!indexing.has(root)) indexing.set(root, indexTree(root).catch(error => { indexing.delete(root); throw error }))
    await indexing.get(root)
    return root
  }
  function status(root) {
    const { used, unknown } = count.get(root)
    const settings = limit.get(root)
    const limitTokens = settings?.tokens ?? null
    const unknownSinceSave = unknown > (settings?.acknowledged ?? 0)
    return { rootSessionId: root, usedTokens: used, limitTokens, remainingTokens: limitTokens === null ? null : Math.max(0, limitTokens - used),
      unmeteredCalls: unknown, meteringComplete: unknown === 0, blocked: limitTokens !== null && (used >= limitTokens || unknownSinceSave) }
  }
  function change(root, value) {
    if (value !== null && (!Number.isSafeInteger(value) || value < 1)) throw new Error('Введите целое положительное число токенов.')
    return transaction(() => {
      setLimit.run(root, value, count.get(root).unknown)
      return status(root)
    })
  }
  const active = new Set()
  let disposed = false
  async function* stream(request, next) {
    if (!request.sessionId) { yield* next(); return }
    const id = request.sessionId
    const root = await ensureSession(id, new Set(), true)
    if (root === null) { yield* next(); return }
    request.signal?.throwIfAborted()
    const admission = transaction(() => {
      const before = status(root)
      return before.blocked ? { before } : { call: beginCall.run(id, process.pid).lastInsertRowid }
    })
    if (admission.before) {
      const { usedTokens, limitTokens } = admission.before
      const message = usedTokens >= limitTokens
        ? 'Лимит токенов чата исчерпан (' + usedTokens + ' из ' + limitTokens + '). Увеличьте или снимите лимит, чтобы продолжить.'
        : 'Провайдер не сообщил расход токенов. Проверьте бюджет чата и сохраните лимит, чтобы продолжить.'
      const goals = ctx.get?.('goals')
      for (const agentId of new Set([id, root])) {
        const agent = ctx.agents.get(agentId)
        const goal = agent && goals?.get(agent)
        if (goal?.phase === 'active') goals.block(agent, { id: goal.id, revision: goal.revision }, { code: 'chat-token-budget', message })
      }
      throw new LlmError(message, EXHAUSTED)
    }
    const { call } = admission
    active.add(call)
    let sampled = false, credited = 0, meaningful = false, finished = false, invalid = false
    try {
      for await (const chunk of next()) {
        if (chunk.type === 'usage') {
          // Replacement samples belong to the same provider call.
          let tokens
          try { tokens = total(chunk.usage) } catch { invalid = true }
          if (tokens !== undefined) {
            credit.run(tokens - credited, 0, id)
            credited = tokens
            sampled = true
          }
        } else if (chunk.type === 'finish') {
          finished = true
          if (chunk.reason.kind !== 'error' && chunk.reason.kind !== 'aborted') meaningful = true
        } else meaningful = true
        yield chunk
      }
    } finally {
      try {
        transaction(() => {
          if (invalid || !finished || (!sampled && meaningful)) credit.run(0, 1, id)
          endCall.run(call)
        })
      } finally {
        active.delete(call)
        if (disposed && !active.size) db.close()
      }
    }
  }
  return { stream, async get(id) { return status(await rootForSettings(id)) },
    async set(id, value) { return change(await rootForSettings(id), value) },
    close() { disposed = true; if (!active.size) db.close() } }
}

export function apply(ctx, config = {}) {
  const budget = createChatBudget(ctx, config.database ?? join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'dev-memory-chat-budget.sqlite'))
  ctx.on('llm/stream', budget.stream, { prepend: true, global: true })
  ctx.on('agent/request-finish', async ({ reason }, next) =>
    reason.kind === 'error' && reason.failure.code === EXHAUSTED ? undefined : next(), { prepend: true })
  const security = createLocalHttpGuard()
  ctx.inject(['connection'], scope => scope.effect(() => scope.connection.fetch.register({
    path: '/api/dev-memory/chat-budget',
    methods: ['GET', 'POST'],
    requestBody: 'streaming',
    async fetch(request) {
      const headers = { 'cache-control': 'no-store' }
      const post = request.method === 'POST'
      if (post && !security.matchesToken(request)) {
        return Response.json({ error: 'CSRF_REQUIRED' }, { status: 403, headers })
      }
      try {
        const input = post
          ? JSON.parse(await readLimitedBody(request, 2048))
          : Object.fromEntries(new URL(request.url).searchParams)
        const value = post ? await budget.set(input.sessionId, input.limitTokens) : await budget.get(input.sessionId)
        return Response.json({ ...value, csrfToken: security.token }, { headers })
      } catch (error) {
        const status = error.code === 'REQUEST_TOO_LARGE' ? 413 : 400
        return Response.json({ error: 'CHAT_BUDGET_REQUEST_FAILED' }, { status, headers })
      }
    },
  })))
  ctx.on('dispose', () => budget.close())
}
