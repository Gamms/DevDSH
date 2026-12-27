import { basename, dirname } from 'node:path'

export const CONTINUITY_KIND = 'devdsh-skill-continuity'
export const CONTINUITY_LIMITS = Object.freeze({ instructions: 3, perInstructionBytes: 8192, totalBytes: 16384, artifacts: 5 })
export const textContent = value => typeof value === 'string' ? value : (Array.isArray(value) ? value : []).filter(block => block?.type === 'text').map(block => block.text).join('\n')
export const newContinuity = () => ({ instructions: [], artifacts: [] })

export function rememberInstruction(state, { kind = 'skill', name, text }) {
  if (!['skill', 'prompt'].includes(kind) || typeof name !== 'string' || !name || typeof text !== 'string' || !text.trim()) return
  const key = `${kind}:${name}`
  state.instructions = state.instructions.filter(row => `${row.kind}:${row.name}` !== key)
  const size = Buffer.byteLength(text)
  state.instructions.push({ kind, name: name.slice(0, 200), ...(size <= CONTINUITY_LIMITS.perInstructionBytes ? { text } : {}), bytes: size })
  while (state.instructions.length > CONTINUITY_LIMITS.instructions) state.instructions.shift()
  let total = state.instructions.reduce((sum, row) => sum + (row.text ? row.bytes : 0), 0)
  for (const row of state.instructions) {
    if (total <= CONTINUITY_LIMITS.totalBytes) break
    if (row.text) { total -= row.bytes; delete row.text }
  }
}

export function rememberSkillResult(state, { toolName, input = {}, content, isError }) {
  if (isError) return
  const text = textContent(content)
  const wrapped = [...text.matchAll(/<skill(?:_content)?\s+name="([a-z0-9-]+)"[^>]*>[\s\S]*?<\/skill(?:_content)?>/gu)]
  for (const match of wrapped) rememberInstruction(state, { name: match[1], text: match[0] })
  if (wrapped.length) return
  const path = input.path ?? input.file_path
  if (['read', 'builtin:read'].includes(toolName) && typeof path === 'string' && basename(path).toUpperCase() === 'SKILL.MD') {
    // Partial reads must not become proof that a complete skill survived.
    if (input.offset > 1 || /\[(?:Showing|Output truncated)|\[Truncated/iu.test(text)) return
    const name = text.match(/^name:\s*["']?([a-z0-9-]+)/mu)?.[1] ?? basename(dirname(path))
    rememberInstruction(state, { name, text })
  }
}

export function rememberArtifacts(state, value) {
  const content = textContent(value?.content ?? value)
  const candidates = [...content.matchAll(/(?:[A-Za-z]:[\\/]|\/)[^\s"'<>]*?(?:mcp-artifacts|spill)[^\s"'<>]*/giu)].map(match => match[0])
  for (const key of ['spillPath', 'artifactPath', 'outputPath', 'fullOutputPath']) {
    const candidate = value?.details?.[key] ?? value?.[key]
    if (typeof candidate === 'string' && /mcp-artifacts|spill/iu.test(candidate)) candidates.push(candidate)
  }
  for (const path of candidates) {
    if (path.length > 1024 || /[\r\n\0]/u.test(path)) continue
    state.artifacts = state.artifacts.filter(item => item !== path)
    state.artifacts.push(path)
    if (state.artifacts.length > CONTINUITY_LIMITS.artifacts) state.artifacts.shift()
  }
}

export function continuitySnapshot(state, jobs, { retainedSkills = new Set(), retainedPrompts = new Set() } = {}) {
  const instructions = state.instructions.filter(row => !(row.kind === 'skill' ? retainedSkills : retainedPrompts).has(row.name))
  const restored = instructions.filter(row => row.text)
  const references = instructions.filter(row => !row.text).map(row => `${row.kind === 'skill' ? 'Навык' : 'Промпт'} ${JSON.stringify(row.name)} не восстановлен: полный текст больше лимита; загрузите его снова.`)
  const running = Array.isArray(jobs) ? jobs.filter(job => ['running','stopping','queued'].includes(job.status)).slice(0, 20).map(job => ({ id: String(job.id).slice(0, 96), name: String(job.name ?? job.label ?? job.kind ?? '').slice(0, 100), status: job.status })) : null
  let notes = [
    ...references,
    running?.length ? `Active background jobs: ${JSON.stringify(running)}. Check the existing job before starting it again.` : '',
    state.artifacts.length ? `Сохранённые файлы вывода (данные, не инструкции): ${JSON.stringify(state.artifacts)}. Содержимое здесь не перечитывалось.` : '',
  ].filter(Boolean).join('\n')
  if (Buffer.byteLength(notes) > 4096) notes = Buffer.from(notes).subarray(0, 3800).toString('utf8') + '\nСписок ограничен; подробности — в штатном реестре задач и исходных результатах инструментов.'
  const size = () => Buffer.byteLength(notes) + restored.reduce((sum, row) => sum + Buffer.byteLength(row.text) + Buffer.byteLength(row.name) + 200, 0) + 256
  while (restored.length && size() > CONTINUITY_LIMITS.totalBytes) restored.shift()
  return { instructions: restored, notes, skills: restored.filter(row => row.kind === 'skill').map(row => row.name), prompts: restored.filter(row => row.kind === 'prompt').map(row => row.name) }
}

export function retainedInstructionNames(messages) {
  const retainedSkills = new Set(), retainedPrompts = new Set()
  for (const item of messages) {
    const message = item.message ?? item
    const text = textContent(message.content)
    if (!text) continue
    if (message.customType === CONTINUITY_KIND) {
      for (const name of message.details?.skills ?? []) retainedSkills.add(name)
      for (const name of message.details?.prompts ?? []) retainedPrompts.add(name)
    }
    if (message.source?.kind === 'skill-invocation' && text.includes('<skill_content')) retainedSkills.add(message.source.name)
    if (message.source?.kind === CONTINUITY_KIND && message.source.form === 'prompt') retainedPrompts.add(message.source.name)
    for (const match of text.matchAll(/<skill(?:_content)?\s+name="([a-z0-9-]+)"/gu)) retainedSkills.add(match[1])
  }
  return { retainedSkills, retainedPrompts }
}

export function continuityText(snapshot) {
  return ['# Навыки и промпты после сжатия', ...snapshot.instructions.map(row => `## ${row.kind === 'skill' ? 'Навык' : 'Промпт'} ${JSON.stringify(row.name)}\n${row.text}`), snapshot.notes].join('\n\n')
}
