/** Public tracker identifiers. Only the Host connection store handles credentials. */
const invalid = () => { throw new Error('OPENSPEC_TRACKER_ADDRESS_INVALID') }
const filters = ['project_id', 'status_id', 'assigned_to_id', 'tracker_id', 'priority_id', 'fixed_version_id', 'query_id', 'sort']

function address(value) {
  const url = URL.parse(value)
  if (url?.protocol !== 'https:' || url.username || url.password || url.hash || /%(?:2f|5c|25)/iu.test(url.pathname)) invalid()
  return url
}

/** Preserve a Redmine installation prefix, including when the filter belongs to a project. */
export function redmineSource(value) {
  const url = address(value)
  if ([...url.searchParams.keys()].some(key => !filters.includes(key))) invalid()
  const match = /^(.*?)\/(?:projects\/([^/]+)(?:\/issues)?|issues(?:\/[1-9]\d*)?)\/?$/u.exec(url.pathname)
  const base = url.origin + (match?.[1] ?? url.pathname).replace(/\/+$/u, '')
  const params = { status_id: 'open', sort: 'updated_on:desc', ...Object.fromEntries(url.searchParams) }
  if (match?.[2]) params.project_id = decodeURIComponent(match[2])
  return { base, params }
}

export function redmineIssue(ticket) {
  const url = address(ticket)
  const id = /\/issues\/([1-9]\d*)\/?$/u.exec(url.pathname)?.[1]
  if (!id || url.search || !Number.isSafeInteger(Number(id))) invalid()
  return { id, base: redmineSource(ticket).base }
}

export const yandexSite = 'https://tracker.yandex.ru'
export function yandexQueue(value) {
  const url = address(value)
  const queue = /^\/(?:queues\/)?([A-Z][A-Z0-9]{0,99})\/?$/iu.exec(url.pathname)?.[1]
  if (url.origin !== yandexSite || url.search || !queue) invalid()
  return queue.toUpperCase()
}
export function yandexKey(value) {
  const url = address(value)
  const key = /^\/([A-Z][A-Z0-9]*-[1-9]\d*)\/?$/iu.exec(url.pathname)?.[1]
  if (url.origin !== yandexSite || !key || url.search) invalid()
  return key.toUpperCase()
}

export function organization(value) {
  const { organizationType, organizationId } = value
  if (!['cloud', '360'].includes(organizationType) || typeof organizationId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/u.test(organizationId)) {
    throw new Error('OPENSPEC_TRACKER_ORG_INVALID')
  }
  return { organizationType, organizationId }
}
