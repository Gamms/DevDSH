import { readFileSync } from 'node:fs'
import { parseLlmRules, rulesPath } from './evolve-writer.js'

export const name = 'dev-project-context'
export const inject = ['systemPrompt']

export function apply(ctx) {
  ctx.systemPrompt.context({
    name: 'dev-memory:approved-rules',
    order: 130,
    text(assembly) {
      const cwd = assembly?.agent?.session?.header?.cwd
      if (!cwd) return ''
      try {
        const { active } = parseLlmRules(readFileSync(rulesPath(cwd), 'utf8'))
        return active.map(rule => rule.block).join('\n\n').slice(0, 32000)
      } catch {
        return ''
      }
    },
  })
}
