import { fileURLToPath } from 'node:url'
import { ticketConnections } from './ticket-connections.js'
import { FileSystemSkillProvider } from '@deepseek-ai/dsh-skill-filesystem'
import { apply as applyWorkspace, inject as workspaceInject } from './openspec-workspace.js'
import { registerOpenSpecCommands } from './openspec-commands.js'
import { openSpecEnabled, requireOpenSpec, CLI_ROOT, CLI_PATH } from './runtime.js'

export const name = 'openspec-workflow'
export const inject = [...workspaceInject, 'skills']

export function apply(ctx, config = {}) {
  ctx.provide('ticketConnections', ticketConnections)
  ctx.provide('openSpecWorkflow', { enabledFor: target => openSpecEnabled(ctx, target) })
  let provider
  ctx.skills.registerProvider(control => {
    provider = new FileSystemSkillProvider(ctx, control, {
      providerName: 'dsh-openspec-workflow', includeDefaultRoots: false,
      customSkillDirs: [fileURLToPath(new URL('../skills', import.meta.url))], watch: false,
    })
    const list = provider.list.bind(provider), get = provider.get.bind(provider)
    provider.list = async options => openSpecEnabled(ctx, options.scope ?? options.cwd) ? list(options) : []
    provider.get = async (candidate, options) => {
      requireOpenSpec(ctx, options.scope ?? options.cwd)
      const skill = await get(candidate, options)
      if (!skill) return skill
      return { ...skill, content: skill.content.replaceAll('<каталог CLI OpenSpec, указанный командой>', CLI_ROOT)
        + '\n\nКаталог CLI OpenSpec для относительных ссылок навыка: ' + CLI_ROOT
        + '\nЛокальный CLI OpenSpec 1.12.0: node "' + CLI_PATH + '". В примерах навыка openspec означает этот CLI с cwd текущей сессии. Не используй npx, глобальную установку или openspec explore. Соблюдай разрешения текущей сессии; не ищи CLI по диску.' }
    }
    return provider
  })
  ctx.effect(() => () => provider?.dispose())
  const mounted = new WeakSet()
  const mount = agent => {
    if (!agent?.ctx || mounted.has(agent) || !openSpecEnabled(ctx, agent)) return
    mounted.add(agent)
    const fiber = agent.ctx.plugin({ name: 'openspec-agent-commands', inject: ['commands', 'skills'], apply(scope) {
      registerOpenSpecCommands(scope)
    } })
    ctx.effect(() => () => fiber.dispose())
  }
  for (const agent of ctx.agents.list?.() ?? []) mount(agent)
  ctx.on('agent/created', ({ agent }) => mount(agent))
  return applyWorkspace(ctx, config)
}

export default { name, inject, apply }
