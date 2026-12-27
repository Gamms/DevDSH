export const name = 'dev-model-orchestration'
export const inject = []
export const ROLE_IDS = Object.freeze(['classification', 'search', 'research', 'planning', 'development', 'testing', 'review'])
export const ROLE_ALIASES = Object.freeze({ researcher: 'research', planner: 'planning', writer: 'development', verifier: 'testing', reviewer: 'review', work: 'development' })

export function canonicalRole(value) {
  const role = String(value ?? '').trim().toLowerCase()
  if (ROLE_IDS.includes(role)) return role
  return Object.hasOwn(ROLE_ALIASES, role) ? ROLE_ALIASES[role] : ''
}

export function parseRoute(value) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  const slash = text.indexOf('/')
  if (slash <= 0 || slash === text.length - 1) return null
  const provider = text.slice(0, slash).trim()
  const model = text.slice(slash + 1).trim()
  return provider && model ? { provider, model } : null
}

// Team routes and retries remain owned by dsh-llm-fallbacks, which applies
// the native subagent allowlist. This service supplies explicit root routing.
export function createModelOrchestration(config = {}) {
  const roles = new Map()
  for (const [key, value] of Object.entries(config.roles ?? {})) {
    const role = canonicalRole(key)
    const route = parseRoute(typeof value === 'string' ? value : value?.route)
    if (!role || !route) throw new TypeError(`Invalid model route for role: ${key}`)
    if (roles.has(role)) throw new TypeError(`Duplicate model route for role: ${role}`)
    roles.set(role, route)
  }
  return Object.freeze({
    routeFor(role) { const route = roles.get(canonicalRole(role)); return route ? { ...route } : null },
    roles() { return Object.fromEntries([...roles].map(([key, route]) => [key, { ...route }])) },
  })
}

export function apply(ctx, config = {}) {
  const service = createModelOrchestration(config)
  ctx.provide('devModelOrchestration', service)
  ctx.inject(['commands', 'llm'], (scope) => {
    scope.commands.register({
      definitionId: 'dev-models/model-role',
      name: 'model-role',
      description: 'List configured model roles or select one for this session',
      input: { hint: '[role]' },
      handler: async ({ agent, rawInput, signal }) => {
        if (agent.session.header.origin === 'subagent') {
          return { kind: 'error', text: 'Model roles are available in root sessions only.' }
        }
        const role = rawInput.trim()
        if (!role) {
          const routes = Object.entries(service.roles()).map(([id, { provider, model }]) => `${id} — ${provider}/${model}`)
          return { kind: 'success', text: routes.join('\n') || 'No model roles are configured.' }
        }
        const route = service.routeFor(role)
        if (!route) return { kind: 'error', text: `No model is configured for role ${role}.` }
        const label = `${route.provider}/${route.model}`
        try {
          signal.throwIfAborted()
          if (!await scope.llm.isModelInCatalog(route.provider, route.model)) {
            return { kind: 'error', text: `Model ${label} is unavailable.` }
          }
          await scope.llm.resolveCallConfig(route, signal)
          signal.throwIfAborted()
          agent.model.select(route)
          return { kind: 'success', text: `Selected ${label} for ${canonicalRole(role)} in this session.` }
        } catch (error) {
          if (signal.aborted) throw signal.reason
          return { kind: 'error', text: `Could not select ${label}. ${error instanceof Error ? error.message : String(error)}` }
        }
      },
    })
  })
}
