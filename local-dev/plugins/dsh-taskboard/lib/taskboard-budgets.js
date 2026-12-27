/** Local project limits live next to the board database, independently from shared task files. */
import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { TaskboardError } from './domain/error.js'
import { budgetTokens, budgetUsd } from './taskboard-runs.js'

function invalid() {
  throw new TaskboardError('Укажите лимит от 1 до 10¹² токенов или от 0,01 до 1 000 000 USD.', 'TASK_BUDGET_INVALID')
}

/** Partial update, null removes an individual limit, omitted keys keep their previous values. */
export function patchBudget(previous, input) {
  const limits = { tokens: budgetTokens(previous?.tokens), usd: budgetUsd(previous?.usd) }
  if (input.tokens === undefined && input.usd === undefined) invalid()
  for (const [field, parse] of [['tokens', budgetTokens], ['usd', budgetUsd]]) {
    if (input[field] === undefined) continue
    limits[field] = parse(input[field])
    if (input[field] !== null && limits[field] !== input[field]) invalid()
  }
  return limits
}

/** Read the persisted version on every access. An unreadable budget must not authorize dispatch. */
export function createProjectBudgets(databasePath) {
  const file = databasePath && databasePath + '.budgets.json'
  function load() {
    if (!file) return {}
    try {
      const data = JSON.parse(readFileSync(file, 'utf8'))
      if (data?.version === 1 && data.projects && typeof data.projects === 'object' && !Array.isArray(data.projects)) {
        return data.projects
      }
    } catch (error) {
      if (error.code === 'ENOENT') return {}
    }
    throw new TaskboardError('Не удалось прочитать бюджеты проектов. Проверьте файл рядом с базой задач.', 'TASK_BUDGET_READ')
  }
  function entry(projects, projectId) {
    if (!Object.hasOwn(projects, projectId)) return { revision: null }
    const value = projects[projectId]
    if (typeof value?.revision !== 'string') invalid()
    return { ...patchBudget({}, value), revision: value.revision }
  }
  return {
    get: projectId => entry(load(), projectId),
    set(projectId, input) {
      if (!file || !projectId) throw new TaskboardError('Выберите проект с локальной базой задач.', 'TASK_WORKSPACE_REQUIRED')
      const projects = load()
      const current = entry(projects, projectId)
      const next = patchBudget(current, input)
      if (input.projectRevision !== current.revision) {
        throw new TaskboardError('Бюджет проекта изменился. Обновите карточку.', 'TASK_STALE_VERSION')
      }
      projects[projectId] = { ...next, revision: randomUUID() }
      const temporary = file + '.' + randomUUID() + '.tmp'
      try {
        writeFileSync(temporary, JSON.stringify({ version: 1, projects }) + '\n', { flag: 'wx', mode: 0o600 })
        renameSync(temporary, file)
      } finally {
        rmSync(temporary, { force: true })
      }
    },
  }
}
