import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { createLocalHttpGuard } from './local-http-security.js'

export const name = 'dsh-openwhispr'
export const inject = ['commands']
export const OPENWHISPR_API = '/plugins/dsh-openwhispr'
export const OPENWHISPR_GUIDANCE = 'Рекомендуется OpenAI API для распознавания: выберите OpenAI в настройках OpenWhispr. Ключ вводится только там. Для диктовки вернитесь в поле сообщения и нажмите свою Dictation Hotkey в OpenWhispr (по умолчанию Windows: Ctrl+Win). Команда /openwhispr открывает приложение; запись и отправка сообщения автоматически не начинаются.'
const script = fileURLToPath(new URL('./openwhispr.ps1', import.meta.url))

export function runOpenWhispr(action, { execFileImpl = execFile, platform = process.platform } = {}) {
  if (!['status', 'launch', 'install'].includes(action)) return Promise.reject(new Error('Допустимо: status, launch или install.'))
  if (platform !== 'win32') return Promise.reject(new Error('Этот помощник рассчитан на Windows. Установите OpenWhispr с официального сайта для своей ОС.'))
  return new Promise((resolve, reject) => {
    execFileImpl(join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Action', action, '-Json'],
      { windowsHide: true, encoding: 'utf8', maxBuffer: 65536, timeout: action === 'install' ? 900000 : 15000 },
      (error, stdout) => {
        let result
        try { result = JSON.parse(String(stdout).replace(/^\uFEFF/u, '').trim()) } catch { /* Не выводить произвольный вывод дочернего процесса. */ }
        if (error || !result || result.status === 'failed') return reject(new Error(result?.message || 'OpenWhispr: операция не завершена. Проверьте установку отдельной командой /openwhispr status.'))
        resolve(result)
      })
  })
}

function sendJson(response, status, value) {
  response.statusCode = status
  response.setHeader('content-type', 'application/json; charset=utf-8')
  response.setHeader('cache-control', 'no-store')
  response.end(JSON.stringify(value))
}

export function apply(ctx, config = {}) {
  const run = config.run ?? runOpenWhispr
  const disposers = []
  const handler = async (action) => {
    if (action === 'help') return { kind: 'success', text: `/openwhispr [status|launch|install]. /install-openwhispr устанавливает приложение. ${OPENWHISPR_GUIDANCE}` }
    try {
      const data = await run(action)
      return { kind: 'success', text: `${data.message}\n${OPENWHISPR_GUIDANCE}`, data }
    } catch (error) { return { kind: 'error', text: error.message } }
  }
  disposers.push(ctx.commands.register({ name: 'openwhispr', description: 'Открыть внешнее приложение OpenWhispr для диктовки; собственный движок не используется', input: { hint: '[launch|status|install|help]' }, recordInput: false,
    handler: invocation => handler(String(invocation.rawInput ?? '').trim() || 'launch') }))
  disposers.push(ctx.commands.register({ name: 'install-openwhispr', description: 'Установить OpenWhispr через WinGet; штатное окно установки может требовать выбора папки', input: { hint: '[status]' }, recordInput: false,
    handler: invocation => {
      const arg = String(invocation.rawInput ?? '').trim()
      return arg && arg !== 'status' ? { kind: 'error', text: 'Допустимо: /install-openwhispr или /install-openwhispr status.' } : handler(arg || 'install')
    } }))
  const web = ctx.inject(['webServer'], webCtx => webCtx.effect(() => {
    const guard = createLocalHttpGuard()
    return webCtx.webServer.register({ kind: 'exact', path: OPENWHISPR_API, async handler(request, response, peer) {
      const allowed = guard.authorize(request, { peer })
      if (peer?.principal.kind !== 'owner' || !allowed.ok) return sendJson(response, 403, { ok: false, error: allowed.code ?? 'OWNER_REQUIRED' })
      if (request.method === 'GET') return sendJson(response, 200, { ok: true, csrfToken: guard.token, message: OPENWHISPR_GUIDANCE })
      if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' })
      try { const data = await run('launch'); return sendJson(response, 200, { ok: true, ...data, message: `${data.message}\n${OPENWHISPR_GUIDANCE}` }) }
      catch (error) { return sendJson(response, 400, { ok: false, message: error.message }) }
    } })
  }))
  if (web) disposers.push(web)
  return () => { for (const dispose of disposers.toReversed()) dispose?.() }
}

export default { name, inject, apply }
