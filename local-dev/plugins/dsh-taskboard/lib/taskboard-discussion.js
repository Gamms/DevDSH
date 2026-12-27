/** Read tracker comments for this card only. Do not copy them into task metadata or chats. */
import { join } from 'node:path'
import { bitrixComments } from '../../dsh-openspec-workflow/lib/openspec-bitrix.js'
import { readJiraDiscussion } from '../../dsh-openspec-workflow/lib/openspec-ticket-source.js'
import { readTicketSourceConfig } from '../../dsh-openspec-workflow/lib/openspec-tickets.js'
import { readProjectTracker } from '../../dsh-openspec-workflow/lib/openspec-trackers.js'
import { youtrackRestClient, youtrackTokenSite } from '../../dsh-openspec-workflow/lib/openspec-youtrack.js'
import { optionalService } from '../../dsh-openspec-workflow/lib/runtime.js'
import { jiraLink } from './taskboard-jira-sync.js'
import { youtrackLink } from './taskboard-youtrack-sync.js'

async function comments(ctx, task, cwd) {
  const { ticket, tracker } = task.source
  const saved = readTicketSourceConfig(join(cwd, 'openspec'))
  if (!saved.url || tracker.provider !== saved.provider) throw new Error('TRACKER_REQUIRED')
  const project = { session: { header: { cwd } } }
  if (['redmine', 'yandex'].includes(tracker.provider)) return readProjectTracker(ctx, project, tracker, ticket, true)
  const connections = optionalService(ctx, 'ticketConnections')
  if (tracker.provider === 'bitrix24' && new URL(ticket).origin === new URL(saved.url).origin) {
    return bitrixComments(ticket, connections?.bitrixWebhookFor(project))
  }
  if (tracker.provider === 'youtrack') {
    const link = youtrackLink(task)
    if (!link || link.base !== youtrackTokenSite(saved)) throw new Error('TRACKER_REQUIRED')
    const get = youtrackRestClient(link.base, connections?.youtrackTokenFor(project, link.base))
    const rows = await get('issues/' + link.key + '/comments', { fields: 'id,author(name,login),created,text,deleted', $top: 100 })
    return rows.filter(item => !item.deleted).map(item => ({
      id: item.id, author: item.author?.name || item.author?.login, date: item.created, text: item.text,
    }))
  }
  if (tracker.provider === 'jira') {
    const agent = ctx.agents.get(task.source.dsh?.sessionId)
    if (!agent || agent.session.header.cwd !== cwd) throw new Error('TRACKER_REQUIRED')
    return readJiraDiscussion({ tools: optionalService(ctx, 'tools') }, agent, saved, ticket, tracker, jiraLink(task)?.key)
  }
  throw new Error('TRACKER_REQUIRED')
}

export async function readDiscussion(ctx, task, cwd) {
  const rows = await comments(ctx, task, cwd)
  const items = new Map()
  for (const row of rows) {
    if (row.id == null || typeof row.text !== 'string') throw new Error('COMMENT_INVALID')
    const id = String(row.id)
    const date = row.date == null ? null : new Date(row.date).toJSON()
    items.set(id, { id, author: String(row.author || 'Автор не указан'), date, text: row.text })
  }
  return [...items.values()].sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''))
}
