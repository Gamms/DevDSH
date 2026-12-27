/** DevDSH project tools on the existing, owner-only Harness Connection. */
import { createLocalHttpGuard, readLimitedBody } from '../../dev-memory/lib/local-http-security.js'
import { options, resolveDshHome, update } from '../../dev-workspace/lib/project-presets.js'
import { createProjectJournal } from './project-journal.js'
import { journalObserver } from './events.js'
import { ForkError, forkSessionToWorktree } from './session-worktree-fork.js'

export const name = 'dev-project'
export const inject = ['connection', 'workspaceRegistry', 'sessionQuery', 'agents', 'workingDirectory', 'agentDefaultModel']

function send(status, data) {
  return Response.json(data, { status, headers: { 'cache-control': 'no-store' } })
}

function reject(status, code, message) {
  return send(status, { ok: false, code, message })
}

function routeFor(ctx, journal) {
  const guard = createLocalHttpGuard()
  return {
    path: '/api/dev-project',
    methods: ['GET', 'POST'],
    requestBody: 'streaming',
    async fetch(request) {
      if (request.method === 'GET') return send(200, { ok: true, csrf: guard.token })
      if (!guard.matchesToken(request)) return reject(403, 'CSRF_REQUIRED', 'Обновите вкладку и повторите запрос.')
      if (!/^application\/json(?:\s*;|$)/iu.test(request.headers.get('content-type') ?? '')) {
        return reject(415, 'JSON_REQUIRED', 'Ожидается запрос в формате JSON.')
      }
      let input
      try { input = JSON.parse(await readLimitedBody(request, 16 * 1024)) }
      catch (error) {
        if (error.code === 'REQUEST_TOO_LARGE') return reject(413, error.code, 'Запрос превышает 16 КБ.')
        return reject(400, 'INVALID_JSON', 'Некорректный запрос.')
      }
      if (typeof input?.sessionId !== 'string' || !input.sessionId) return reject(400, 'SESSION_REQUIRED', 'Выберите чат.')
      const { action, sessionId } = input
      const project = ctx.workspaceRegistry.list().find(w => w.sessionIds.includes(sessionId))
      if (!project) return reject(404, 'PROJECT_NOT_FOUND', 'Откройте чат зарегистрированного проекта.')
      if (action === 'fork') {
        try {
          const result = await forkSessionToWorktree(ctx, project, input, request.signal)
          return send(200, { ok: true, ...result })
        } catch (error) {
          if (error instanceof ForkError) return reject(error.status, error.code, error.message)
          ctx.logger?.warn?.('Не удалось создать ветку чата (%s)', error.code ?? error.name)
          return reject(500, 'FORK_FAILED', 'Проверьте доступ к проекту, историю чата и настройки модели.')
        }
      }
      try {
        if (action === 'configure' && typeof input.enabled === 'boolean') {
          update(project.path, { projectJournal: input.enabled })
          return send(200, { ok: true, enabled: input.enabled })
        }
        if (action === 'read') {
          const enabled = options(project.path).projectJournal === true
          const page = await journal.read(project.path, input)
          return send(200, { ok: true, enabled, title: project.title, ...page })
        }
        return reject(400, 'INVALID_REQUEST', 'Проверьте параметры запроса.')
      } catch (error) {
        ctx.logger?.warn?.('Не удалось обработать запрос проекта (%s)', error.code ?? error.name)
        return reject(500, 'JOURNAL_FAILED', 'Проверьте доступ к журналу и настройкам проекта.')
      }
    },
  }
}

/** Register an owner action endpoint and observe only future events in opted-in projects.
 * @param ctx - Cordis plugin context.
 */
export function apply(ctx) {
  const journal = createProjectJournal({ home: resolveDshHome(), logger: ctx.logger })
  ctx.effect(() => {
    const sweep = () => journal.sweep().catch(error => ctx.logger?.warn?.('Очистка журнала не выполнена (%s)', error.code ?? error.name))
    const initial = sweep()
    const timer = setInterval(sweep, 86_400_000)
    timer.unref()
    return async () => {
      clearInterval(timer)
      await initial
      await journal.dispose()
    }
  })
  ctx.on('session/event', journalObserver(ctx, journal), { global: true })
  ctx.effect(() => ctx.connection.fetch.register(routeFor(ctx, journal)))
}

export default { name, inject, apply }
