export const name = 'dev-teams-workflow-policy'
export const inject = []

const REQUIRED_ROLES = Object.freeze(['researcher', 'planner', 'writer', 'reviewer', 'verifier'])
const REQUIRED_STAGES = Object.freeze([...REQUIRED_ROLES])

export const OPENSPEC_INVARIANT_ID = 'dev-teams.invariant.workflow.openspec'
export const OPENSPEC_INVARIANT = 'нетривиальная feature идёт через active OpenSpec change, пока explicit off'

// R358: OpenSpec-first включается только явным выбором пользователя.
function normalizedOpenSpecMode(value) {
  return value === 'on' ? 'on' : 'off'
}

export function readOpenSpecToggle(values = {}) {
  return normalizedOpenSpecMode(values.OPENSPEC_MODE)
}

function classifyTask(input = {}) {
  if (input.explicitTrivial === true) return 'trivial'
  const estimatedFiles = Number.isSafeInteger(input.estimatedFiles) && input.estimatedFiles >= 0
    ? input.estimatedFiles
    : 0
  if (input.readOnly === true && estimatedFiles <= 1) return 'trivial'
  return 'nontrivial'
}

/** Build a deterministic workflow without starting a child or mutating a project. */
export function buildWorkflowPlan(input = {}) {
  const classification = classifyTask(input)
  const openspecMode = normalizedOpenSpecMode(input.openspecMode)
  const openspecRequired = classification === 'nontrivial' && openspecMode === 'on'
  const readOnly = input.readOnly === true
  const roles = classification === 'nontrivial'
    ? [...REQUIRED_ROLES]
    : readOnly ? ['researcher', 'verifier'] : ['writer', 'verifier']
  return Object.freeze({
    task: String(input.task ?? '').replace(/[\r\n\0]/gu, ' ').slice(0, 1_024),
    classification,
    openspecMode,
    openspecRequired,
    roles,
    parallelResearchAllowed: classification === 'nontrivial',
    productionWriteAllowed: !readOnly && (classification === 'trivial' || openspecRequired || openspecMode === 'off'),
  })
}

/** Settings toggle + user intent → propose/apply/select without a second workflow owner. */
export function planOpenSpecAction(input = {}) {
  const openspecMode = normalizedOpenSpecMode(input.openspecMode ?? input.values?.OPENSPEC_MODE)
  const classification = classifyTask(input)
  const intent = String(input.userIntent ?? 'feature').toLocaleLowerCase('ru-RU')
  const proposeOnly = intent === 'propose-only' || intent === 'только propose' || input.proposeOnly === true
  const selectedChange = typeof input.selectedChange === 'string' && input.selectedChange !== ''
    ? input.selectedChange
    : null
  if (openspecMode === 'off') {
    return Object.freeze({
      openspecMode,
      classification,
      automaticPropose: false,
      apply: false,
      review: classification === 'nontrivial',
      selectedChange: null,
      requiresActiveChange: false,
      safetyPreserved: true,
      targetedCheck: true,
    })
  }
  if (proposeOnly) {
    return Object.freeze({
      openspecMode,
      classification,
      automaticPropose: classification === 'nontrivial',
      apply: false,
      review: false,
      selectedChange: classification === 'nontrivial' ? selectedChange ?? 'pending-new' : selectedChange,
      requiresActiveChange: classification === 'nontrivial',
      safetyPreserved: true,
      targetedCheck: true,
    })
  }
  if (classification === 'nontrivial') {
    return Object.freeze({
      openspecMode,
      classification,
      automaticPropose: selectedChange === null,
      apply: selectedChange !== null && input.changeValid === true,
      review: true,
      selectedChange: selectedChange ?? 'pending-new',
      requiresActiveChange: true,
      safetyPreserved: true,
      targetedCheck: true,
    })
  }
  return Object.freeze({
    openspecMode,
    classification,
    automaticPropose: false,
    apply: input.readOnly !== true,
    review: false,
    selectedChange: null,
    requiresActiveChange: false,
    safetyPreserved: true,
    targetedCheck: true,
  })
}

/** Propose another factual review identity; never invent a verdict. */
export function resolveReviewRoute(input = {}) {
  const skip = input.userSkipReview === true || /без\s+review/iu.test(String(input.userRequest ?? ''))
  if (skip) {
    return Object.freeze({
      status: 'skipped',
      verdict: null,
      fakeVerdict: false,
      targetedCheck: true,
      reason: 'user-no-review',
    })
  }
  const writer = String(input.writerIdentity ?? '')
  const routes = Array.isArray(input.availableRoutes) ? input.availableRoutes : []
  const distinct = routes.filter((route) => route?.available === true && route.identity && route.identity !== writer)
  if (distinct.length === 0) {
    return Object.freeze({
      status: 'unavailable',
      verdict: null,
      fakeVerdict: false,
      limitation: true,
      targetedCheck: true,
      reason: 'second-route-unavailable',
    })
  }
  const proposed = distinct[0]
  return Object.freeze({
    status: 'proposed',
    verdict: null,
    fakeVerdict: false,
    reviewer: proposed,
    identity: proposed.identity,
    targetedCheck: true,
    reason: null,
  })
}

/** Fail-closed release/production gate over externally collected stage evidence. */
export function evaluateProductionGate(state = {}) {
  const blockers = []
  const failed = []
  const classification = state.classification === 'trivial' ? 'trivial' : 'nontrivial'
  if (classification === 'nontrivial') {
    if (normalizedOpenSpecMode(state.openspecMode) === 'on') {
      if (state.changeExists !== true) blockers.push('openspec-change-required')
      if (state.changeValid !== true) blockers.push('openspec-validation-required')
    }
    for (const stage of REQUIRED_STAGES) {
      if (state.stages?.[stage] !== 'passed') failed.push(stage)
    }
    const writer = String(state.roleModels?.writer ?? '')
    const reviewer = String(state.roleModels?.reviewer ?? '')
    if (writer === '' || reviewer === '' || writer === reviewer) blockers.push('independent-review-model-required')
  }
  return Object.freeze({ allowed: blockers.length === 0 && failed.length === 0, blockers, failed })
}

// Секций промпта у workflow-policy нет: OpenSpec-инвариант входит в dev-teams:contract,
// единственный OpenSpec-контекст — dev-teams:openspec-selected из workspace.
// Функции политики остаются владельцем правил для goal-policy и приёмки.
export function apply(ctx) {
  ctx.provide('devTeamsWorkflowPolicy', { buildWorkflowPlan, planOpenSpecAction, resolveReviewRoute, evaluateProductionGate })
}

export default { name, inject, apply }
