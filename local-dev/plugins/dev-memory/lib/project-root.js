import { resolve } from 'node:path'
export function getProjectRoot(){ return resolve(process.cwd()) }
export function sessionProjectRoot(agent){ return resolve(agent?.session?.header?.cwd ?? agent?.header?.cwd ?? process.cwd()) }
