import { createHash } from 'node:crypto'

export const TOOL_LOOP_LIMIT = 3

// Keep only a digest and a count; never persist tool arguments or results.
function signature(name, input, result) {
  return createHash('sha256').update(JSON.stringify([name, input, result], (_key, value) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
    }
    return value
  })).digest('hex')
}

export function toolLoopEvidence(name, input, result) {
  try {
    const error = result?.isError && (result.error?.code || result.error?.message || result.content?.filter(block => block.type === 'text').map(block => block.text).join('\n') || result.value?.error || 'tool-error')
    return { call: signature(name, input, result), error: error ? signature(name, null, error) : undefined }
  } catch { return undefined }
}

/** Stop only consecutive identical calls AND results; changing polling resets it. */
export class ToolLoopGuard {
  reset() {
    this.last = undefined
    this.lastCallId = undefined
    this.count = 0
    this.lastError = undefined
    this.errorCount = 0
  }

  constructor() { this.reset() }

  observe(callId, name, input, result) {
    const sample = toolLoopEvidence(name, input, result)
    return this.observeBatch(callId, [sample])
  }

  observeBatch(callId, samples) {
    if (callId && callId === this.lastCallId) return false
    if (!samples.length || samples.some(sample => !sample)) {
      this.reset()
      return false
    }
    const next = samples.map(sample => sample.call).sort().join(',')
    this.count = next === this.last ? this.count + 1 : 1
    this.last = next
    this.lastCallId = callId
    const errorKey = samples.every(sample => sample.error) && samples.map(sample => sample.error).sort().join(',')
    this.errorCount = errorKey && errorKey === this.lastError ? this.errorCount + 1 : errorKey ? 1 : 0
    this.lastError = errorKey
    return this.count >= TOOL_LOOP_LIMIT || this.errorCount >= TOOL_LOOP_LIMIT
  }
}
