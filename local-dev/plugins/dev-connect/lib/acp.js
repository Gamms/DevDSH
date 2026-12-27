/** User-initiated tasks for installed ACP adapters. */
import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import * as acp from '@deepseek-ai/dsh-subagent-acp'

export const name = 'dev-connect-acp'
export const inject = ['commands', 'subagents', 'subprocess']

function adapterConfig(id) {
  const key = 'DEVDSH_ACP_' + id.toUpperCase()
  const path = process.env[key]?.trim()
  if (!path) return
  const script = /\.[cm]?js$/iu.test(path)
  const executable = process.platform === 'win32' ? /\.exe$/iu.test(path) : !/\.(cmd|bat|ps1)$/iu.test(path)
  if (!isAbsolute(path) || !(script || executable) || !statSync(path, { throwIfNoEntry: false })?.isFile()) {
    throw Error(key + ' должен содержать абсолютный путь к установленному ACP-адаптеру.')
  }
  return {
    providerName: 'dev-acp-' + id,
    command: script ? process.execPath : path,
    args: script ? [path] : [],
    permission: 'reject',
    env: script && process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {},
  }
}

async function run(ctx, provider, agent, text, signal) {
  try {
    signal.throwIfAborted()
    const activation = await ctx.subagents.startActivation({
      provider, parent: agent, signal, delivery: 'caller', label: provider,
      prompt: [{ type: 'text', text }],
    })
    let cancellation
    const cancel = () => {
      cancellation ??= activation.dispose()
      cancellation.catch(() => { /* Awaited in finally along with the activation. */ })
    }
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) cancel()
    try {
      const result = await activation.result
      if (signal.aborted || result.stopReason !== 'completed') {
        return { kind: 'error', text: 'Задание ACP не завершено. Проверьте доступ и состояние адаптера.' }
      }
      return { kind: 'success', text: result.output.filter(block => block.type === 'text').map(block => block.text).join('\n') }
    } finally {
      signal.removeEventListener('abort', cancel)
      await cancellation
    }
  } catch (error) {
    const text = signal.aborted ? 'Вызов ACP отменён.' : 'Сбой ACP. Проверьте путь, настройку и вход в адаптер.'
    return { kind: 'error', text }
  }
}

/**
 * Register configured adapters and the /acp command. Only a command starts a process.
 * @param ctx Harness host with the subagent manager and command registry.
 */
export async function apply(ctx) {
  const providers = new Map()
  for (const id of ['codex', 'claude']) {
    const config = adapterConfig(id)
    if (!config) continue
    await ctx.plugin(acp, config)
    providers.set(id, config.providerName)
  }
  if (!providers.size) return
  const hint = [...providers.keys()].join('|') + ' <задание>'
  const lifetime = new AbortController()
  const running = new Set()
  ctx.effect(() => {
    const unregister = ctx.commands.register({
      name: 'acp', definitionId: 'dev-connect/acp', recordInput: false,
      description: 'Передать задание выбранному внешнему агенту ACP', input: { hint },
      async handler({ agent, rawInput, signal }) {
        const match = /^(codex|claude)\s+([\s\S]+)$/u.exec(rawInput.trim())
        const provider = providers.get(match?.[1])
        if (!provider) return { kind: 'error', text: 'Используйте /acp ' + hint }
        const task = run(ctx, provider, agent, match[2], AbortSignal.any([signal, lifetime.signal]))
        running.add(task)
        try { return await task } finally { running.delete(task) }
      },
    })
    return async () => {
      lifetime.abort()
      await unregister()
      await Promise.allSettled(running)
    }
  }, 'dev-connect.acp')
}
