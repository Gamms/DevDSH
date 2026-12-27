/** Daily Telegram summary computed locally from Taskboard records. */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dshPath } from '@deepseek-ai/dsh-home-paths'

export const name = 'dev-connect-digest'
export const inject = ['devTelegram', 'taskboard']

const statuses = new Map([
  ['in_progress', 'В работе'],
  ['in_review', 'На проверке'],
  ['blocked', 'Заблокировано'],
])
const pad = n => String(n).padStart(2, '0')
const dateKey = now => [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join('-')
const safeKey = value => typeof value === 'string' && /^[a-z0-9-]{1,48}$/iu.test(value)

function summary(provider, projectKey, now) {
  const projects = new Map(provider.listProjects().map(project => [project.id, project.key]))
  if (projectKey && ![...projects.values()].includes(projectKey)) throw Error('Проект сводки не найден.')
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  const yesterday = new Date(today)
  yesterday.setDate(yesterday.getDate() - 1)
  const groups = new Map()
  const limit = 500
  for (let offset = 0; ; offset += limit) {
    const page = provider.listTasks({ limit, offset })
    for (const task of page) {
      const key = projects.get(task.projectId)
      if (projectKey && key !== projectKey) continue
      let group = groups.get(task.projectId)
      if (!group) {
        group = { key, done: 0, tokens: 0, open: new Map() }
        groups.set(task.projectId, group)
      }
      if (task.status === 'done' && task.updatedAt >= yesterday && task.updatedAt < today) group.done++
      if (statuses.has(task.status)) {
        const row = group.open.get(task.status) ?? { count: 0, ids: [] }
        row.count++
        if (row.ids.length < 3 && safeKey(task.identifier)) row.ids.push(task.identifier)
        group.open.set(task.status, row)
      }
      const runs = task.source?.dsh?.runs
      if (!Array.isArray(runs)) continue
      for (const run of runs) {
        if ((run?.projectId ?? task.projectId) !== task.projectId) continue
        if (!(run?.at >= yesterday && run.at < today)) continue
        const total = run.tokens?.total
        if (run.tokens?.complete !== false && Number.isSafeInteger(total) && total > 0) group.tokens += total
      }
    }
    if (page.length < limit) break
  }
  const lines = ['**DevDSH · ' + dateKey(now) + '**']
  for (const group of groups.values()) {
    if (!group.done && !group.tokens && !group.open.size) continue
    lines.push('', safeKey(group.key) ? group.key : 'Без ключа проекта')
    if (group.done) lines.push('Завершено за вчера — ' + group.done)
    for (const [status, label] of statuses) {
      const row = group.open.get(status)
      if (!row) continue
      const identifiers = row.ids.length ? ' · ' + row.ids.join(', ') : ''
      lines.push(label + ' — ' + row.count + identifiers)
    }
    if (group.tokens) lines.push('Токены за вчера — ' + group.tokens)
  }
  if (lines.length === 1) lines.push('Новостей нет.')
  const text = lines.join('\n')
  return text.length > 3900 ? text.slice(0, 3899) + '…' : text
}

/**
 * Allow at most one attempt per profile and local date, including concurrent
 * launches. A transport failure can mean the message was already accepted.
 * @param ctx Harness host with the Telegram bridge and Taskboard provider.
 */
export function apply(ctx) {
  if (process.env.DEVDSH_TELEGRAM_DIGEST !== 'on') return
  const rawId = process.env.DEVDSH_TELEGRAM_DIGEST_USER_ID?.trim()
  const id = Number(rawId)
  if (!/^[1-9]\d*$/u.test(rawId ?? '') || !Number.isSafeInteger(id) || !ctx.devTelegram.allows(id)) {
    throw Error('DEVDSH_TELEGRAM_DIGEST_USER_ID должен указывать один разрешённый Telegram ID.')
  }
  const time = process.env.DEVDSH_TELEGRAM_DIGEST_TIME?.trim() || '09:00'
  if (!/^(0\d|1[01]):[0-5]\d$/u.test(time)) {
    throw Error('DEVDSH_TELEGRAM_DIGEST_TIME должен быть в диапазоне 00:00–11:59.')
  }
  const project = process.env.DEVDSH_TELEGRAM_DIGEST_PROJECT?.trim()
  const directory = dshPath('state', 'dev-connect')
  ctx.effect(() => {
    let stopped = false
    let attempted
    let sending
    async function tick() {
      if (stopped || !ctx.devTelegram.ready) return
      const now = new Date(Date.now())
      const today = dateKey(now)
      if (attempted === today || now.getHours() >= 12 || pad(now.getHours()) + ':' + pad(now.getMinutes()) < time) return
      attempted = today
      try {
        const text = summary(ctx.taskboard.provider, project, now)
        mkdirSync(directory, { recursive: true, mode: 0o700 })
        try {
          writeFileSync(join(directory, 'digest-' + today), '', { flag: 'wx', mode: 0o600 })
        } catch (error) {
          if (error.code === 'EEXIST') return
          throw error
        }
        sending = ctx.devTelegram.sendDigest(id, text)
        await sending
      } catch (error) {
        ctx.logger.warn('Не удалось подготовить или отправить сводку. Проверьте проект, папку профиля и связь с Telegram.')
      } finally { sending = undefined }
    }
    const timer = setInterval(tick, 60_000)
    timer.unref()
    return async () => {
      stopped = true
      clearInterval(timer)
      await sending?.catch(() => { /* The owning tick logs any delivery error. */ })
    }
  }, 'dev-connect.digest')
}
