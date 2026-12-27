/** R212. Local detection only; aliases and originals never leave this process. */
import { LlmError } from '@deepseek-ai/dsh-llm'
import z from '@deepseek-ai/schemastery'
import { PiiMasker } from './ru-pii-core/index.mjs'
import { sessionProjectRoot } from './project-root.js'

export const name = 'Р—Р°С‰РёС‚Р° РїРµСЂСЃРѕРЅР°Р»СЊРЅС‹С… РґР°РЅРЅС‹С… (Р РѕСЃСЃРёСЏ)'
export const inject = ['llm', 'commands', 'sessions', 'tools']
export const Config = z.object({ enabled: z.boolean().default(true).description('РњР°СЃРєРёСЂРѕРІР°С‚СЊ СЂРѕСЃСЃРёР№СЃРєРёРµ РїРµСЂСЃРѕРЅР°Р»СЊРЅС‹Рµ РґР°РЅРЅС‹Рµ РїРµСЂРµРґ РѕС‚РїСЂР°РІРєРѕР№ РјРѕРґРµР»Рё') })
const BLOCKED_MEDIA = new Set(['image', 'image_url', 'input_image', 'file', 'input_file', 'audio', 'input_audio', 'video'])
const FILTER_ERROR = 'Р—Р°С‰РёС‚Р° РїРµСЂСЃРѕРЅР°Р»СЊРЅС‹С… РґР°РЅРЅС‹С…: С„РёР»СЊС‚СЂ РЅРµ СЃРјРѕРі Р±РµР·РѕРїР°СЃРЅРѕ РїРѕРґРіРѕС‚РѕРІРёС‚СЊ Р·Р°РїСЂРѕСЃ. РћС‚РїСЂР°РІРєР° РјРѕРґРµР»Рё РѕСЃС‚Р°РЅРѕРІР»РµРЅР°.'
const MEDIA_ERROR = 'Р—Р°С‰РёС‚Р° РїРµСЂСЃРѕРЅР°Р»СЊРЅС‹С… РґР°РЅРЅС‹С…: РёР·РѕР±СЂР°Р¶РµРЅРёСЏ Рё РІР»РѕР¶РµРЅРёСЏ РЅРµ РѕС‚РїСЂР°РІР»РµРЅС‹. Р’ СЌС‚РѕР№ РІРµСЂСЃРёРё РЅРµС‚ Р»РѕРєР°Р»СЊРЅРѕРіРѕ OCR; РёСЃРїРѕР»СЊР·СѓР№С‚Рµ С‚РµРєСЃС‚ Р±РµР· РІР»РѕР¶РµРЅРёСЏ.'
const EXTERNAL_ERROR = 'Р—Р°С‰РёС‚Р° РїРµСЂСЃРѕРЅР°Р»СЊРЅС‹С… РґР°РЅРЅС‹С…: РІРЅРµС€РЅРёР№ РґРµР»РµРіР°С‚ РјРѕР¶РµС‚ РѕС‚РїСЂР°РІР»СЏС‚СЊ РґР°РЅРЅС‹Рµ РІРЅРµ С„РёР»СЊС‚СЂР°. РСЃРїРѕР»СЊР·СѓР№С‚Рµ РІСЃС‚СЂРѕРµРЅРЅРѕРіРѕ СЃСѓР±Р°РіРµРЅС‚Р° DSH.'
const IDENTITY_ERROR = 'Р—Р°С‰РёС‚Р° РїРµСЂСЃРѕРЅР°Р»СЊРЅС‹С… РґР°РЅРЅС‹С…: С‡СѓРІСЃС‚РІРёС‚РµР»СЊРЅС‹Рµ РґР°РЅРЅС‹Рµ РѕР±РЅР°СЂСѓР¶РµРЅС‹ РІ РёРґРµРЅС‚РёС„РёРєР°С‚РѕСЂРµ РїСЂРѕС‚РѕРєРѕР»Р°. РћС‚РїСЂР°РІРєР° РѕСЃС‚Р°РЅРѕРІР»РµРЅР°. РќР°С‡РЅРёС‚Рµ РЅРѕРІС‹Р№ С‡Р°С‚ Р»РёР±Рѕ РѕС‚РєР»СЋС‡РёС‚Рµ Р·Р°С‰РёС‚Сѓ РІ СЌС‚РѕРј С‡Р°С‚Рµ РєРѕРјР°РЅРґРѕР№ /pii off.'
const CLI_PROVIDER_ERROR = 'Р—Р°С‰РёС‚Р° РїРµСЂСЃРѕРЅР°Р»СЊРЅС‹С… РґР°РЅРЅС‹С…: Claude Max / Claude CLI РјРѕР¶РµС‚ С‡РёС‚Р°С‚СЊ Р»РѕРєР°Р»СЊРЅС‹Р№ РєРѕРЅС‚РµРєСЃС‚ РІРЅРµ С„РёР»СЊС‚СЂР°. Р’С‹Р±РµСЂРёС‚Рµ РґСЂСѓРіРѕРіРѕ РїСЂРѕРІР°Р№РґРµСЂР° (РЅР°РїСЂРёРјРµСЂ, Cursor) РёР»Рё СЏРІРЅРѕ РѕС‚РєР»СЋС‡РёС‚Рµ Р·Р°С‰РёС‚Сѓ РєРѕРјР°РЅРґРѕР№ /pii off.'
const UNISOLATED_CLI_PROVIDERS = new Set(['claude-max', 'anthropic-claude-cli'])
const PRIVATE_FIELDS = new Set(['replayState', 'providerMetadata'])

function failure(message = FILTER_ERROR, code = 'PII_FILTER_FAILED') { return new LlmError(message, code) }
// R407. Numeric detectors (card, INN, OGRN) also match random host ids, and one
// hit in the history used to block every later turn of the chat.
// Host-generated parts: UUIDs and epoch milliseconds (years 2017-2033; no OGRN
// or card number has this prefix and length).
const UUID_PART = /(?<![\p{L}\p{N}])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![\p{L}\p{N}])/giu
const EPOCH_MS_PART = /(?<![\p{L}\p{N}])1[5-9]\d{11}(?![\p{L}\p{N}])/gu
const technical = text => text.replace(UUID_PART, 'id').replace(EPOCH_MS_PART, 'id')
// Tool-call ids are issued by the model provider, so echoing one back reveals
// nothing new. Anything outside this opaque ASCII grammar (e-mail, Cyrillic,
// spaces) still goes through the detector.
const PROVIDER_CALL_ID = /^[A-Za-z0-9_.:|+/=~-]+$/u
const TOOL_CALL_ID = new Set(['id']), RESULT_CALL_ID = new Set(['toolCallId']), SOURCE_CALL_ID = new Set(['callId'])
function identityFailure(field, counts) { return failure(`${IDENTITY_ERROR} (${field}: ${Object.keys(counts).join(', ')})`, 'PII_PROTOCOL_BLOCKED') }
function assertIdentity(value, field, masker, callId = false) {
  if (Array.isArray(value)) { for (const item of value) assertIdentity(item, field, masker, callId); return }
  if (typeof value !== 'string') {
    if (JSON.stringify(maskValue(value, masker)) !== JSON.stringify(value)) throw identityFailure(field, { DATA: 1 })
    return
  }
  if (callId && PROVIDER_CALL_ID.test(value)) return
  const result = masker.mask(technical(value))
  if (result.changed) throw identityFailure(field, result.counts ?? {})
}
function assertNoMedia(value, seen = new WeakSet()) {
  if (!value || typeof value !== 'object') return
  if (seen.has(value)) throw failure()
  seen.add(value)
  if (BLOCKED_MEDIA.has(value.type) || value instanceof Uint8Array || value instanceof ArrayBuffer) throw failure(MEDIA_ERROR, 'PII_MEDIA_BLOCKED')
  for (const [key, child] of Object.entries(value)) if (!PRIVATE_FIELDS.has(key)) assertNoMedia(child, seen)
  seen.delete(value)
}

/** Clone only model-visible JSON, not AbortSignal or transport configuration. */
export function maskValue(value, masker, counts = {}, ancestors = new WeakSet()) {
  if (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) >= 1e9) {
    const result = masker.mask(String(value))
    if (result.changed) { for (const [category, count] of Object.entries(result.counts ?? {})) counts[category] = (counts[category] ?? 0) + count; return result.text }
    return value
  }
  if (typeof value === 'string') {
    const result = masker.mask(value)
    if (!result || typeof result.text !== 'string' || typeof result.changed !== 'boolean') throw failure()
    for (const [category, count] of Object.entries(result.counts ?? {})) counts[category] = (counts[category] ?? 0) + count
    return result.text
  }
  if (!value || typeof value !== 'object') return value
  if (ancestors.has(value)) throw failure()
  ancestors.add(value)
  let output
  if (Array.isArray(value)) output = value.map(item => maskValue(item, masker, counts, ancestors))
  else {
    output = {}
    for (const [key, child] of Object.entries(value)) {
      // Keys are protocol/schema identifiers. Data embedded in textual JSON is
      // still masked, but structural keys must not invalidate tools or schemas.
      assertIdentity(key, 'РєР»СЋС‡ РґР°РЅРЅС‹С…', masker)
      Object.defineProperty(output, key, { value: maskValue(child, masker, counts, ancestors), enumerable: true, writable: true, configurable: true })
    }
  }
  ancestors.delete(value)
  return output
}

function keepFields(result, source, keys, masker, callIds) {
  for (const key of keys) if (source[key] !== undefined) {
    assertIdentity(source[key], key, masker, callIds?.has(key))
    result[key] = source[key]
  }
  return result
}
function maskContent(blocks, masker, counts = {}) {
  return blocks.map(block => {
    // The native ContentBlock contract carries opaque signatures only in
    // source.replayState. Emit its exact canonical fields, never hidden extras.
    if (block.type === 'text' || block.type === 'reasoning') return { type: block.type, text: maskValue(block.text, masker, counts) }
    if (block.type === 'tool-call') return keepFields({ type: block.type, arguments: maskValue(block.arguments, masker, counts) }, block, ['id', 'name'], masker, TOOL_CALL_ID)
    if (block.type === 'tool-addition' || block.type === 'tool-removal') return keepFields({ type: block.type }, block, ['toolName'], masker)
    throw failure('Р—Р°С‰РёС‚Р° РїРµСЂСЃРѕРЅР°Р»СЊРЅС‹С… РґР°РЅРЅС‹С…: РЅРµРїРѕРґРґРµСЂР¶РёРІР°РµРјС‹Р№ Р±Р»РѕРє СЃРѕРґРµСЂР¶РёРјРѕРіРѕ РЅРµ РѕС‚РїСЂР°РІР»РµРЅ РјРѕРґРµР»Рё.', 'PII_UNSUPPORTED_CONTENT')
  })
}
function maskMessage(message, masker, counts = {}) {
  const { content, source, ...metadata } = message
  const output = keepFields(maskValue(metadata, masker, counts), message, ['id', 'role', 'toolCallId'], masker, RESULT_CALL_ID)
  output.content = maskContent(message.content, masker, counts)
  if (message.source) {
    const publicSource = Object.fromEntries(Object.entries(source).filter(([key]) => !PRIVATE_FIELDS.has(key)))
    output.source = keepFields(maskValue(publicSource, masker, counts), message.source, ['kind', 'form', 'callId', 'provider', 'model', 'senderSessionId', 'parentSessionId', 'sessionId'], masker, SOURCE_CALL_ID)
  }
  return output
}
const SCHEMA_IDENTIFIERS = new Set(['type', 'format', '$ref', '$id', '$schema', 'required', 'discriminator'])
function maskSchema(schema, masker, counts) {
  if (Array.isArray(schema)) return schema.map(item => maskSchema(item, masker, counts))
  if (!schema || typeof schema !== 'object') return schema
  const result = {}
  for (const [key, value] of Object.entries(schema)) {
    if (SCHEMA_IDENTIFIERS.has(key)) { keepFields(result, schema, [key], masker) }
    else if (['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas'].includes(key)) result[key] = Object.fromEntries(Object.entries(value).map(([name, child]) => [name, maskSchema(child, masker, counts)]))
    else if (['items', 'prefixItems', 'contains', 'additionalProperties', 'allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'else'].includes(key)) result[key] = maskSchema(value, masker, counts)
    else result[key] = maskValue(value, masker, counts)
  }
  return result
}
function maskTools(tools, masker, counts) {
  return tools.map(tool => {
    const { parameters, ...metadata } = tool
    const output = keepFields(maskValue(metadata, masker, counts), tool, ['name'], masker)
    if (tool.parameters !== undefined) output.parameters = maskSchema(tool.parameters, masker, counts)
    return output
  })
}
function maskRequestField(key, value, masker, counts) {
  if (key === 'messages') return value.map(message => maskMessage(message, masker, counts))
  if (key === 'tools') return maskTools(value, masker, counts)
  if (key === 'toolHistory') return { ...value, tools: maskTools(value.tools, masker, counts), updates: value.updates.map(update => ({ ...update, additions: maskTools(update.additions, masker, counts) })) }
  return maskValue(value, masker, counts)
}

export class PrivacyController {
  constructor(ctx, config = {}, makeMasker = () => new PiiMasker()) {
    this.ctx = ctx; this.config = config; this.makeMasker = makeMasker
    this.states = new WeakMap(); this.projects = new Map(); this.anonymous = this.newState()
  }
  newState() { return { masker: this.makeMasker(), enabled: undefined, requests: 0, counts: {} } }
  session(id) { try { return id ? this.ctx.sessions.get(id) : undefined } catch { return undefined } }
  rootSession(session) {
    const seen = new Set()
    while (session?.header?.parentSession && !seen.has(session.id)) {
      seen.add(session.id)
      const parent = this.session(session.header.parentSession)
      if (!parent) break
      session = parent
    }
    return session
  }
  state(session) {
    session = this.rootSession(session)
    if (!session) return this.anonymous
    let value = this.states.get(session)
    if (!value) { value = this.newState(); this.states.set(session, value) }
    return value
  }
  project(session) { return session ? sessionProjectRoot({ session: this.rootSession(session) }) : undefined }
  enabled(session) { return this.state(session).enabled ?? this.projects.get(this.project(session)) ?? this.config.enabled !== false }
  safe(run) { try { return run() } catch (error) { if (error instanceof LlmError && /^PII_/.test(error.code)) throw error; throw failure() } }
  content(value, session) {
    return this.safe(() => { assertNoMedia(value); return maskValue(value, this.state(session).masker) })
  }
  message(value, session) {
    return this.safe(() => { assertNoMedia(value); return maskMessage(value, this.state(session).masker) })
  }
  blocks(value, session) {
    return this.safe(() => { assertNoMedia(value); return maskContent(value, this.state(session).masker) })
  }
  projectRequest(request) {
    const session = this.session(request.sessionId)
    if (!this.enabled(session)) return request
    if (UNISOLATED_CLI_PROVIDERS.has(request.provider)) throw failure(CLI_PROVIDER_ERROR, 'PII_CLI_PROVIDER_BLOCKED')
    return this.safe(() => {
      const state = this.state(session), counts = {}, output = { ...request }
      keepFields(output, request, ['provider', 'model', 'sessionId', 'reasoningEffort', 'stop'], state.masker)
      for (const key of ['messages', 'system', 'tools', 'toolHistory']) if (request[key] !== undefined) {
        assertNoMedia(request[key])
        output[key] = maskRequestField(key, request[key], state.masker, counts)
        const checked = maskRequestField(key, output[key], state.masker, {})
        if (JSON.stringify(checked) !== JSON.stringify(output[key])) throw failure()
      }
      state.requests++; state.counts = counts
      return output
    })
  }
  command(invocation) {
    const session = invocation.agent?.session
    if (!session) return { kind: 'error', text: 'РћС‚РєСЂРѕР№С‚Рµ С‡Р°С‚ РїСЂРѕРµРєС‚Р° РґР»СЏ СѓРїСЂР°РІР»РµРЅРёСЏ Р·Р°С‰РёС‚РѕР№ РџР”.' }
    const parts = String(invocation.rawInput ?? '').trim().toLowerCase().split(/\s+/u).filter(Boolean)
    const scope = parts[0] === 'project' ? 'project' : 'session', action = parts[scope === 'project' ? 1 : 0] ?? 'status'
    if (!['on', 'off', 'status'].includes(action) || parts.length > (scope === 'project' ? 2 : 1)) return { kind: 'error', text: 'РљРѕРјР°РЅРґС‹: /pii status В· /pii on В· /pii off В· /pii project on|off.' }
    if (action !== 'status') {
      if (session.header?.parentSession) return { kind: 'error', text: 'Р—Р°С‰РёС‚Р° РґРѕС‡РµСЂРЅРµРіРѕ Р°РіРµРЅС‚Р° СѓРїСЂР°РІР»СЏРµС‚СЃСЏ РІ СЂРѕРґРёС‚РµР»СЊСЃРєРѕРј С‡Р°С‚Рµ.' }
      if (scope === 'project') { this.projects.set(this.project(session), action === 'on'); this.state(session).enabled = undefined }
      else this.state(session).enabled = action === 'on'
    }
    const state = this.state(session), enabled = this.enabled(session)
    return { kind: 'success', text: `Р—Р°С‰РёС‚Р° РїРµСЂСЃРѕРЅР°Р»СЊРЅС‹С… РґР°РЅРЅС‹С… (Р РѕСЃСЃРёСЏ): ${enabled ? 'РІРєР»СЋС‡РµРЅР°' : 'Р’Р«РљР›Р®Р§Р•РќРђ'}.\n${scope === 'project' ? 'РќР°СЃС‚СЂРѕР№РєР° РїСЂРѕРµРєС‚Р° РґРµР№СЃС‚РІСѓРµС‚ РґРѕ РїРµСЂРµР·Р°РїСѓСЃРєР° DSH; СЏРІРЅР°СЏ РЅР°СЃС‚СЂРѕР№РєР° РґСЂСѓРіРѕРіРѕ С‡Р°С‚Р° РёРјРµРµС‚ РїСЂРёРѕСЂРёС‚РµС‚.' : 'РќР°СЃС‚СЂРѕР№РєР° С‚РµРєСѓС‰РµРіРѕ С‡Р°С‚Р° Рё РµРіРѕ РІСЃС‚СЂРѕРµРЅРЅС‹С… СЃСѓР±Р°РіРµРЅС‚РѕРІ.'}\nРћР±СЂР°Р±РѕС‚Р°РЅРѕ Р·Р°РїСЂРѕСЃРѕРІ: ${state.requests}. РќР°С…РѕРґРѕРє РІ РїРѕСЃР»РµРґРЅРµР№ РѕС‚РїСЂР°РІРєРµ: ${Object.values(state.counts).reduce((a, b) => a + b, 0)}.\nРџСЂРё РІРєР»СЋС‡РµРЅРёРё РёР·РѕР±СЂР°Р¶РµРЅРёСЏ, РІРЅРµС€РЅРёРµ РґРµР»РµРіР°С‚С‹ Рё Claude Max / Claude CLI Р±Р»РѕРєРёСЂСѓСЋС‚СЃСЏ. РСЃС…РѕРґРЅС‹Рµ Р»РѕРєР°Р»СЊРЅС‹Рµ Р¶СѓСЂРЅР°Р»С‹ РјРѕРіСѓС‚ СЃРѕРґРµСЂР¶Р°С‚СЊ РџР”. Р Р°СЃРїРѕР·РЅР°РІР°РЅРёРµ РїРѕ Р»РѕРєР°Р»СЊРЅС‹Рј РїСЂР°РІРёР»Р°Рј РЅРµ РіР°СЂР°РЅС‚РёСЂСѓРµС‚ РѕР±РЅР°СЂСѓР¶РµРЅРёРµ РІСЃРµС… РџР”.` }
  }
}

export function apply(ctx, config = {}) {
  if (process.env.DEVDSH_PII !== 'on') return
  const controller = new PrivacyController(ctx, config)
  // The host waterfall closes over the original request passed to the adapter.
  // Compute and validate the whole projection before replacing its content fields.
  ctx.on('llm/stream', (request, next) => {
    const projected = controller.projectRequest(request)
    if (projected !== request) {
      for (const key of ['messages', 'system', 'tools', 'toolHistory']) {
        if (projected[key] !== undefined) request[key] = projected[key]
      }
    }
    return next()
  }, { global: true })
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    const decision = await next()
    if (decision.kind === 'reject' || !controller.enabled(agent.session)) return decision
    return { ...decision, messages: decision.messages.map(message => controller.message(message, agent.session)) }
  }, { global: true, prepend: true })
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    if (!controller.enabled(exec.agent?.session)) return decision
    if (decision.kind === 'block') return { ...decision, feedback: controller.blocks(decision.feedback, exec.agent?.session) }
    const additionalContexts = decision.additionalContexts?.map(item => controller.message(item, exec.agent?.session))
    // A typed local value may require numbers/enum literals. Preserve its schema;
    // the final outbound projection masks its rendered model-facing copy.
    if (decision.value !== undefined) return { ...decision, ...(additionalContexts ? { additionalContexts } : {}) }
    return { ...decision, content: controller.blocks(decision.content ?? result.content, exec.agent?.session), ...(additionalContexts ? { additionalContexts } : {}) }
  }, { global: true, prepend: true })
  ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const assembly = await next(), session = context.agent?.session
    if (!controller.enabled(session)) return assembly
    return { ...assembly, ...Object.fromEntries(['sections', 'contexts', 'variables'].filter(key => assembly[key] !== undefined).map(key => [key, controller.content(assembly[key], session)])) }
  }, { global: true, prepend: true })
  // Model provider fields on native subagent tools are LLM routes, not execution backends.
  ctx.tools.guard(exec => {
    if (!controller.enabled(exec.agent?.session)) return
    const args = exec.arguments ?? {}
    if (/^(?:subagent|delegate|acp|claude|codex|cursor)(?:_|$)/iu.test(exec.name)) return EXTERNAL_ERROR
    if (/cordis|plugin/iu.test(exec.name) && /(?:dsh-ru-pii|pii-privacy)/iu.test(JSON.stringify(args))) return 'Р—Р°С‰РёС‚Сѓ РџР” РјРµРЅСЏРµС‚ РѕРїРµСЂР°С‚РѕСЂ РєРѕРјР°РЅРґРѕР№ /pii РёР»Рё РІ СѓРїСЂР°РІР»РµРЅРёРё РїР»Р°РіРёРЅР°РјРё.'
  })
  ctx.commands.register({ name: 'pii', description: 'Р—Р°С‰РёС‚Р° РїРµСЂСЃРѕРЅР°Р»СЊРЅС‹С… РґР°РЅРЅС‹С… (Р РѕСЃСЃРёСЏ): СЃС‚Р°С‚СѓСЃ Рё РІРєР»СЋС‡РµРЅРёРµ/РІС‹РєР»СЋС‡РµРЅРёРµ РѕРїРµСЂР°С‚РѕСЂРѕРј', input: { hint: '[status|on|off|project on|project off]' }, recordInput: false, handler: invocation => controller.command(invocation) })
}

export default { name, inject, Config, apply }
