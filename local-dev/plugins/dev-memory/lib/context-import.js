import { closeSync, fstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'dev-context-import'
export const inject = ['tools']

const MAX_BYTES = 128 * 1024
const PRIVATE_COMPONENT = /^(?:\.env(?:\..*)?|\.git|\.ssh|\.aws|\.dsh|\.npmrc|\.netrc|node_modules|credentials?|secrets?|id_rsa|id_ed25519)$|\.(?:pem|pfx|p12|key)$/i

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'context_import',
    description: 'Read an explicitly named UTF-8 context file inside the current project.',
    parameters: { path: { type: 'string', required: true } },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute({ path }, exec) {
      const cwd = exec.agent?.session?.header?.cwd
      if (!cwd || !path.trim() || isAbsolute(path)) throw Error('A project-relative file path is required')
      exec.signal?.throwIfAborted()
      const root = realpathSync(cwd)
      const target = realpathSync(resolve(root, path))
      const file = relative(root, target)
      if (!file || file === '..' || file.startsWith('..' + sep) || isAbsolute(file)) {
        throw Error('Path must be inside the current project')
      }
      if ([...path.split(/[\\/]/), ...file.split(sep)].some(part => PRIVATE_COMPONENT.test(part) || part.includes(':'))) {
        throw Error('Protected path')
      }
      const fd = openSync(target, 'r')
      try {
        const stat = fstatSync(fd)
        if (!stat.isFile() || stat.size > MAX_BYTES) throw Error('Expected a regular file up to 128 KiB')
        const bytes = Buffer.alloc(MAX_BYTES + 1)
        const size = readSync(fd, bytes, 0, bytes.length, 0)
        if (size > MAX_BYTES || bytes.subarray(0, size).includes(0)) throw Error('Expected a UTF-8 file up to 128 KiB')
        return { path: file, content: new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)) }
      } finally {
        closeSync(fd)
      }
    },
  }))
}
