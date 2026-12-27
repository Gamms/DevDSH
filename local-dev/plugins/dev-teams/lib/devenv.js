import { readFileSync } from 'node:fs'

const settingKeys = new Set([
  'DEV_TEAMS_EXECUTION', 'DEV_TEAMS_MODE_DEFAULT', 'QUALITY_MODE',
  'VERIFICATION_DEPTH', 'ORCHESTRATION', 'ECONOMY_MODE', 'ECONOMY',
  'UI_TESTING', 'CAVEMAN_MODE', 'CAVEMAN',
])

export function loadRedactedDevEnv(path) {
  const values = {}
  let text
  try { text = readFileSync(path, 'utf8') } catch { return { values } }
  for (const line of text.split(/\r?\n/u)) {
    const match = /^\s*([A-Za-z_]\w*)\s*=\s*(.*?)\s*$/u.exec(line)
    if (!match || !settingKeys.has(match[1])) continue
    const raw = match[2]
    values[match[1]] = /^(['"]).*\1$/u.test(raw) ? raw.slice(1, -1) : raw
  }
  return { values }
}
