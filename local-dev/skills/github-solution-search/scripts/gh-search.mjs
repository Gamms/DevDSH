export async function repositories(query, request = fetch) {
  if (!query?.trim() || query.length > 256) throw new Error('Expected a public query of 1–256 characters')
  const url = new URL('https://api.github.com/search/repositories')
  url.searchParams.set('q', query.trim())
  url.searchParams.set('per_page', '10')
  const response = await request(url, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'DevDSH-search' },
    signal: AbortSignal.timeout(15000), redirect: 'error',
  })
  if (!response.ok) throw new Error('GitHub HTTP ' + response.status)
  const { items } = await response.json()
  return items.filter(item => !item.private && !item.disabled).map(item => ({
    name: item.full_name, link: item.html_url, stars: item.stargazers_count,
    pushed: item.pushed_at, license: item.license?.spdx_id ?? null, description: item.description,
  }))
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(await repositories(process.argv.slice(2).join(' ')), null, 2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
