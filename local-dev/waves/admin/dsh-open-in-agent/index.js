import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, extname, isAbsolute, join } from 'node:path'
import { commandFor, probe } from './lib/catalog.js'

export const name = 'dsh-open-in-agent'
export const inject = ['webServer']

const HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])
const CACHE_MS = 60_000

// Уточнение п.348 от 23.11.2026: прежде каждый CLI искали отдельным синхронным where.exe
// (до 30 вызовов, 4–7 с), и на это время подвисал весь хост. Теперь — просмотр PATH без процессов.
export function pathLookup(env = process.env, platform = process.platform) {
  const raw = env.PATH ?? env.Path ?? ''
  const dirs = String(raw).split(delimiter).map(dir => dir.trim().replace(/^"(.*)"$/, '$1')).filter(dir => dir && isAbsolute(dir))
  const exts = String(env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').map(ext => ext.trim().toLowerCase()).filter(Boolean)
  const usable = full => {
    try {
      if (!statSync(full).isFile()) return false
      if (platform !== 'win32') accessSync(full, constants.X_OK)
      return true
    } catch {
      return false
    }
  }
  return commandName => {
    // Как where.exe: имя без расширения ищется с расширениями PATHEXT.
    const candidates = platform === 'win32' && !extname(commandName) ? exts.map(ext => commandName + ext) : [commandName]
    for (const dir of dirs) {
      for (const candidate of candidates) {
        const full = join(dir, candidate)
        if (usable(full)) return full
      }
    }
    return null
  }
}

export function cachedProbe(makeLookup = pathLookup, now = Date.now) {
  let value
  let at = 0
  return () => {
    if (!value || now() - at > CACHE_MS) {
      value = probe(makeLookup())
      at = now()
    }
    return value
  }
}

function localRequest(req) {
  const address = req.socket?.remoteAddress
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address)) return false
  try {
    const raw = String(req.headers.host ?? '')
    if (!raw || /[\\/@?#]/.test(raw)) return false
    const host = new URL(`http://${raw}`)
    if (!HOSTS.has(host.hostname)) return false
    if (req.socket.localPort && Number(host.port || 80) !== req.socket.localPort) return false
    return true
  } catch {
    return false
  }
}

function send(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(JSON.stringify(body))
}

function directory(cwd) {
  try {
    return statSync(cwd).isDirectory()
  } catch {
    return false
  }
}

export function createHandler(resolveCommand) {
  const installedAgents = resolveCommand ? () => probe(resolveCommand) : cachedProbe()
  return (req, res) => {
    if (!localRequest(req)) return send(res, 403, { ok: false, message: 'Запрос отклонён.' })
    if (req.method !== 'GET') return send(res, 405, { ok: false, message: 'Нужен GET.' })
    const url = new URL(req.url, 'http://127.0.0.1')
    const installed = installedAgents()
    const id = url.searchParams.get('id')
    if (!id) {
      return send(res, 200, {
        ok: true,
        agents: installed.map(agent => ({ id: agent.id, label: agent.label })),
      })
    }
    const cwd = url.searchParams.get('cwd') ?? ''
    if (!directory(cwd)) return send(res, 404, { ok: false, message: 'Папка проекта не найдена.' })
    try {
      const line = commandFor(id, cwd, url.searchParams.get('shell') ?? '', installed)
      if (/acp|claude-agent-sdk|app-server/i.test(line)) {
        return send(res, 500, { ok: false, message: 'Команда агента собрана неверно.' })
      }
      return send(res, 200, { ok: true, line })
    } catch {
      return send(res, 404, { ok: false, message: 'Этот агент не установлен.' })
    }
  }
}

export function apply(ctx) {
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/devdsh/open-in-agent', handler: createHandler(),
  }), 'open-in-agent route')
}
