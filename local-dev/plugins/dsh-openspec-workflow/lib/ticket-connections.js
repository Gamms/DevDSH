import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { organization, redmineSource, yandexQueue } from './tracker-address.js'
import { youtrackTokenSite } from './openspec-youtrack.js'

function storagePath(cwd) {
  const root = realpathSync.native(cwd)
  const id = createHash('sha256').update(root).digest('hex')
  return join(process.env.DSH_HOME, 'ticket-connections', id + '.json')
}

function settings(cwd) {
  if (!cwd || !isAbsolute(cwd)) return {}
  try {
    return JSON.parse(readFileSync(storagePath(cwd), 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return {}
    throw new Error('OPENSPEC_TICKET_CONFIG_INVALID')
  }
}

export function accessStatus(workspace) {
  const source = workspace.ticketSource()
  const data = settings(workspace.workspaceRoot)
  let configured = false
  if (source.provider === 'redmine' && source.url) {
    configured = Boolean(data.redmineToken && data.redmineSite === redmineSource(source.url).base)
  } else if (source.provider === 'yandex' && source.url) {
    configured = Boolean(data.yandex?.token)
  } else if (source.provider === 'youtrack') {
    configured = Boolean(data.youtrackToken && data.youtrackSite === youtrackTokenSite(source))
  } else if (source.provider === 'bitrix24' && source.url && data.bitrixWebhook) {
    configured = new URL(data.bitrixWebhook).origin === new URL(source.url).origin
  }
  return { configured, revision: data.revision ?? null }
}

export function saveAccess(workspace, input) {
  const source = workspace.ticketSource()
  const file = storagePath(workspace.workspaceRoot)
  const value = input.value
  if (typeof value !== 'string' || !value || value.length > 4096 || /\s/u.test(value)) {
    throw new Error('OPENSPEC_TICKET_CONFIG_INVALID')
  }
  if (!source.url || source.invalid || source.provider !== input.provider ||
      source.revision !== input.sourceRevision) throw new Error('REVISION_CONFLICT')
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const temporary = file + '.' + randomUUID() + '.new'
  const data = settings(workspace.workspaceRoot)
  if ((data.revision ?? null) !== input.revision) throw new Error('REVISION_CONFLICT')
  if (input.provider === 'bitrix24') {
    const endpoint = URL.parse(value)
    if (!endpoint || endpoint.protocol !== 'https:' || endpoint.username || endpoint.password ||
        endpoint.search || endpoint.hash || !/^\/rest\/\d+\/[A-Za-z0-9_-]+\/?$/u.test(endpoint.pathname)) {
      throw new Error('OPENSPEC_BITRIX_CONNECTION_INVALID')
    }
    if (endpoint.origin !== new URL(source.url).origin) throw new Error('OPENSPEC_BITRIX_PORTAL_MISMATCH')
    data.bitrixWebhook = value
  } else if (input.provider === 'redmine') {
    data.redmineSite = redmineSource(source.url).base
    data.redmineToken = value
  } else if (input.provider === 'yandex') {
    yandexQueue(source.url)
    const identity = organization(input)
    if (!['oauth', 'iam'].includes(input.authType) || input.authType === 'iam' && identity.organizationType !== 'cloud') {
      throw new Error('OPENSPEC_TRACKER_ORG_INVALID')
    }
    data.yandex = { ...identity, authType: input.authType, token: value }
  } else if (input.provider === 'youtrack') {
    data.youtrackSite = youtrackTokenSite(source)
    if (!data.youtrackSite.startsWith('https://')) throw new Error('OPENSPEC_YOUTRACK_HTTPS_REQUIRED')
    data.youtrackToken = value
  } else throw new Error('OPENSPEC_TICKET_SOURCE_INVALID')
  data.revision = randomUUID()
  writeFileSync(temporary, JSON.stringify(data), { flag: 'wx', mode: 0o600 })
  try {
    if ((settings(workspace.workspaceRoot).revision ?? null) !== input.revision) throw new Error('REVISION_CONFLICT')
    renameSync(temporary, file)
  } finally {
    rmSync(temporary, { force: true })
  }
  return { configured: true }
}

export const ticketConnections = {
  redmineTokenFor(agent, site) {
    const project = settings(agent?.session?.header?.cwd)
    if (site && site === project.redmineSite) return project.redmineToken
  },
  yandexFor(agent) {
    return settings(agent?.session?.header?.cwd).yandex
  },
  bitrixWebhookFor(agent) {
    return settings(agent?.session?.header?.cwd).bitrixWebhook
  },
  youtrackTokenFor(agent, site) {
    const project = settings(agent?.session?.header?.cwd)
    if (site && site === project.youtrackSite) return project.youtrackToken
  },
}
