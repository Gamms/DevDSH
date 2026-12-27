import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'

export const CHECKPOINT_GUIDANCE = 'Preserve exact paths, identifiers, commands, errors, test results, and unresolved decisions needed to resume development. Use history_search and history_read to recover exact excerpts when appropriate.'

export default class DevelopmentCompaction extends BasicCompactionEngine {
  constructor(ctx, config = {}) {
    // Match the native model-policy rules by keeping this as the reserve
    // default. An explicit summary output cap can still vary by route.
    super(ctx, { headroomTokens: 8192, ...config })
  }
}
