import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export function optionalService(ctx, name) {
  try { return ctx?.get?.(name) ?? ctx?.[name] } catch { return undefined }
}

export function projectFeatures(ctx, target) {
  return optionalService(ctx, 'projectPresets')?.featuresFor(target)
    ?? { openspec: true, atlassian: false, full: false }
}

export function openSpecEnabled(ctx, target) {
  return projectFeatures(ctx, target).openspec === true
}

export function requireOpenSpec(ctx, target) {
  if (!openSpecEnabled(ctx, target)) throw new Error('OPENSPEC_DISABLED: OpenSpec отключён для этого чата. Включите плагин в настройках проекта и создайте новый чат.')
}

export function agentEffectiveMode(agent, ctx = agent?.ctx) {
  const selected = optionalService(ctx, 'projectPresets')?.modeFor?.(agent)
  if (selected?.effectiveMode) return selected.effectiveMode
  const plan = optionalService(ctx, 'planMode')?.get?.(agent)
  return (plan?.pending ?? plan?.active) ? 'plan' : 'build'
}

export function taskModeFor(ctx, agent) {
  if (!projectFeatures(ctx, agent).full) return null
  return optionalService(ctx, 'projectPresets')?.modeFor?.(agent)?.taskMode ?? null
}

export function taskModeLabel(mode) {
  return ({ spec: 'Спецификация', doc: 'Документация', full: 'Полный цикл', analysis: 'Анализ' })[mode] ?? mode
}

export const neutralizeTemplates = text => String(text).replace(/\{\{/gu, '{ {').replace(/\}\}/gu, '} }')
export const CLI_ROOT = dirname(dirname(fileURLToPath(import.meta.resolve('@fission-ai/openspec'))))
export const CLI_PATH = join(CLI_ROOT, 'bin', 'openspec.js')
export const CLI_MANIFEST_PATH = join(CLI_ROOT, 'package.json')

export function buildChildPolicy({ role = 'openspec' } = {}) {
  return Object.freeze({ role, model: null, toolPolicy: 'inherit', timeoutMs: 120_000,
    cancellation: true, provenance: true, allowQuestions: false, partialIsCompleted: false })
}
