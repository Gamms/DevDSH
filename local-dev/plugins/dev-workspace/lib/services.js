import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { evidenceSnapshot, evidenceSummary } from '../../dev-teams/lib/evidence-ledger.js'
import { options, update, resolveDshHome, sessionProjectRoot } from './project-presets.js'

export const name = 'dev-workspace'
export const inject = ['commands', 'skills', 'jobs', 'systemPrompt']
export function configure(root, input) {
  if (!input) return options(root)
  const [key, ...args] = input.split(/\s+/)
  if (key === 'completionGate' && ['on', 'off'].includes(args[0])) return update(root, { completionGate: args[0] === 'on' })
  if (key === 'verifyCommand') return update(root, { verifyCommand: args.join(' ').slice(0, 512) })
  throw Error('completionGate on|off, verifyCommand <команда>')
}
export function apply(ctx, pluginConfig = {}) {
  function register(command, description, run) {
    ctx.commands.register({
      name: command, definitionId: 'dev-workspace/' + command, description, recordInput: false,
      async handler({ agent, rawInput = '', signal }) {
        try {
          const root = sessionProjectRoot(agent)
          if (!root) throw Error('Выберите рабочую область')
          const result = await run(root, rawInput.trim(), agent, signal)
          return { kind: 'success', text: typeof result === 'string' ? result : JSON.stringify(result, null, 2) }
        } catch (error) { return { kind: 'error', text: error.message } }
      },
    })
  }
  register('project-preset', 'Профиль проекта: general | development', (root, input) =>
    input ? update(root, { preset: input }) : options(root))
  register('features', 'Настроить контроль завершения и команду проверки', configure)
  register('preflight', 'Готовность проекта и результаты проверок', (root, _, agent) => ({
    root, ...options(root), model: agent.model.current() ?? null, node: process.version,
    files: ['.git', 'AGENTS.md', 'openspec', 'package.json', '.mcp.json'].filter(path => existsSync(join(root, path))),
    evidence: evidenceSummary(evidenceSnapshot(root)),
  }))
  register('skill-catalog', 'Найти доступные навыки', async (cwd, input, scope, signal) => {
    const snapshot = await ctx.skills.snapshot({ cwd, scope, signal })
    return snapshot.skills.filter(skill => skill.name.toLowerCase().includes(input.toLowerCase()))
      .map(skill => skill.name + ' — ' + skill.description).join('\n') || 'Нет совпадений'
  })
  register('local-extensions', 'Каталог локальных расширений', () => {
    const dir = join(resolveDshHome(), 'local-extensions')
    return { dir, available: existsSync(dir) ? readdirSync(dir) : [], enabled: pluginConfig.extensions ?? [] }
  })
  register('long-operations', 'Фоновые задания сеанса и ожидание по ID', async (_, input, agent, signal) => {
    const id = agent.session.id
    if (input) {
      if (!ctx.jobs.list(id).some(job => job.id === input)) throw Error('Задание не принадлежит сеансу')
      await ctx.jobs.wait(input, 30000, id, signal)
    }
    return ctx.jobs.list(id).map(({ id, label, status, kind }) => ({ id, label, status, kind }))
  })
  ctx.systemPrompt.context({
    name: 'dev-workspace:verification', order: 138,
    text({ agent }) {
      const { verifyCommand, preset } = options(sessionProjectRoot(agent))
      return preset === 'development' && verifyCommand ? 'Project verification command: ' + verifyCommand : ''
    },
  })
  const nudged = new WeakMap()
  ctx.on('agent/turn-stopping', ({ agent, turn, signal }) => {
    const root = sessionProjectRoot(agent)
    if (!root || signal.aborted || nudged.get(agent) === turn) return
    const config = options(root)
    if (!config.completionGate || config.preset !== 'development') return
    const snapshot = evidenceSnapshot(root)
    if (!snapshot.changedFiles.length || snapshot.checks.some(check => check.state === 'pass')) return
    nudged.set(agent, turn)
    agent.steer(createUserMessage({ source: { kind: 'plugin:dev-workspace', form: 'notice' },
      content: [{ type: 'text', text: 'Изменения требуют проверки. Выполни разрешённую проверку или укажи причину пропуска. ' + config.verifyCommand }] }))
  })
}
