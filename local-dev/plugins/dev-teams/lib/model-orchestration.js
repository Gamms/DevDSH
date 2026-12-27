export const ROLE_ALIASES = Object.freeze({
  researcher: 'researcher', research: 'researcher',
  planner: 'planner', planning: 'planner',
  writer: 'writer', development: 'writer',
  reviewer: 'reviewer', review: 'reviewer',
  verifier: 'verifier', testing: 'verifier',
})

export function canonicalRole(value) {
  const key = String(value ?? '').trim().toLowerCase()
  return Object.hasOwn(ROLE_ALIASES, key) ? ROLE_ALIASES[key] : ''
}
