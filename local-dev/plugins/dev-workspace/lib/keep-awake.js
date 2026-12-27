import { featuresFor } from './project-presets.js'
// Windows inhibitor derived from @narumitw/pi-caffeinate 0.49.11 (MIT).
// No display flag: Windows may still switch the screen off.
import { spawn } from 'node:child_process'
import { join } from 'node:path'

export const name = 'dev-keep-awake'
export const inject = ['agents', 'goals', 'jobs', 'commands', 'sessions']
export const inhibitorScript = `$ErrorActionPreference = 'Stop'; Add-Type -Namespace Native -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);'; $flags = [uint32]'0x80000001'; $release = [uint32]'0x80000000'; $stdin = [Console]::OpenStandardInput(); $buffer = New-Object byte[] 1; $readTask = $stdin.ReadAsync($buffer, 0, 1); try { while ($true) { [Native.Power]::SetThreadExecutionState($flags) | Out-Null; if ($readTask.Wait(30000)) { break } } } finally { [Native.Power]::SetThreadExecutionState($release) | Out-Null }`

export function createInhibitor({ spawnImpl = spawn, platform = process.platform, warn = () => {} } = {}) {
  let child, failed = false
  return {
    get active() { return Boolean(child) },
    set(active) {
      if (!active) { const previous = child; child = undefined; previous?.stdin?.end(); if (platform !== 'win32') previous?.kill(); failed = false; return }
      if (child || failed || !['win32', 'linux', 'darwin'].includes(platform)) return
      try {
        const command = platform === 'darwin' ? ['/usr/bin/caffeinate', ['-i']]
          : platform === 'linux' ? ['systemd-inhibit', ['--what=sleep', '--mode=block', '--who=DSH', '--why=Выполняется задача DSH', '--', '/bin/cat']]
          : [join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', inhibitorScript]]
        const current = spawnImpl(command[0], command[1], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] })
        child = current
        let diagnostic = ''
        current.stdin.on('error', () => {})
        current.stderr?.on('data', data => { diagnostic = (diagnostic + data).slice(-1500) })
        current.on('error', error => { failed = true; if (child === current) child = undefined; warn(`Запрет сна недоступен: ${error.message}`) })
        current.on('close', code => { if (child === current) { child = undefined; failed = true; if (code) warn(`Запрет сна недоступен (${platform} ${code}): ${diagnostic.trim()}`) } })
      } catch (error) { failed = true; warn(`Запрет сна недоступен: ${error.message}`) }
    },
  }
}

export function apply(ctx, config = {}) {
  const inhibitor = config.inhibitor ?? createInhibitor({ warn: text => ctx.logger?.warn?.(text) })
  let enabled = config.enabled !== false
  const activeJobs = new Map()
  const allowed = target => featuresFor(target).enhancements
  const refresh = () => {
    const agents = ctx.agents.list()
    const work = [...activeJobs.values()].some(owner => !owner || allowed(ctx.agents.get?.(owner) ?? ctx.get?.('sessions')?.get(owner)))
      || agents.some(agent => allowed(agent) && (!['idle', 'disposed'].includes(agent.status) || ctx.goals.get(agent)?.phase === 'active'))
    inhibitor.set(enabled && work)
  }
  for (const agent of ctx.agents.list()) for (const job of ctx.jobs.list(agent.id)) if (['running', 'stopping'].includes(job.status)) activeJobs.set(job.id, job.owner ?? agent.id)
  for (const job of ctx.jobs.list()) if (['running', 'stopping'].includes(job.status)) activeJobs.set(job.id, job.owner)
  ctx.jobs.events.subscribe({ owners: 'all' }, event => {
    if (event.type === 'output') return
    if (['running', 'stopping'].includes(event.job.status) && event.type !== 'removed') activeJobs.set(event.job.id, event.job.owner)
    else activeJobs.delete(event.job.id)
    refresh()
  })
  for (const event of ['agent/status', 'agent/created', 'agent/disposed', 'goal/changed']) ctx.on(event, refresh)
  ctx.commands.register({ name: 'awake', description: 'Запрет сна во время работы: on | off | status; экран может гаснуть', input: { hint: '[on|off|status]' }, recordInput: false, handler(invocation) {
    if (!allowed(invocation.agent)) return { kind: 'error', text: 'Запрет сна отключён в пресете этого чата.' }
    const action = String(invocation.rawInput ?? '').trim()
    if (action === 'on' || action === 'off') enabled = action === 'on'
    refresh()
    return { kind: 'success', text: `Запрет сна ${enabled ? 'включён' : 'выключен'}; ${inhibitor.active ? 'есть работа' : 'нет блокировки'}. Экран может гаснуть.` }
  } })
  refresh()
  ctx.effect(() => () => inhibitor.set(false))
}
