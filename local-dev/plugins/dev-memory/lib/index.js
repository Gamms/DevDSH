import { DEFAULT_OPENVIKING_URL, uploadOpenVikingFile } from './openviking-core.js'
import { createLocalHttpGuard, readLimitedBody } from './local-http-security.js'
import { runMemoryWorkspaceAction, uploadCogneeFile, COGNEE_UPLOAD_MAX_BYTES } from './memory-workspace.js'

export const name = 'dev-memory'
export const inject = ['connection']

const ACTIONS = new Set(['status', 'datasets', 'search', 'graph', 'processing', 'upload'])
const PROVIDERS = new Set(['cognee', 'openviking'])
const MAX_ENCODED = 4 * Math.ceil(COGNEE_UPLOAD_MAX_BYTES / 3)

export function apply(ctx, config = {}) {
  const security = createLocalHttpGuard()
  const settings = {
    cogneeUrl: config.cogneeUrl || process.env.COGNEE_URL,
    openvikingUrl: config.openvikingUrl || process.env.OPENVIKING_URL || DEFAULT_OPENVIKING_URL,
    cogneeApiKey: config.cogneeApiKey || process.env.COGNEE_API_KEY,
    openvikingApiKey: config.openvikingApiKey || process.env.OPENVIKING_API_KEY,
    memoryDataset: config.memoryDataset,
    memoryTargetUri: config.memoryTargetUri,
  }
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/dev-memory',
    methods: ['GET', 'POST'],
    requestBody: 'streaming',
    async fetch(request) {
      function send(status, data) {
        return Response.json(data, { status, headers: { 'cache-control': 'no-store' } })
      }
      if (request.method === 'GET') return send(200, { ok: true, csrf: security.token })
      if (!security.matchesToken(request)) return send(403, { ok: false, error: 'CSRF_REQUIRED' })
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) {
        return send(415, { ok: false, error: 'JSON_REQUIRED' })
      }
      try {
        const input = JSON.parse(await readLimitedBody(request, MAX_ENCODED + 4096))
        if (!input || !ACTIONS.has(input.action) || !PROVIDERS.has(input.provider)) {
          return send(400, { ok: false, error: 'INVALID_MEMORY_REQUEST' })
        }
        let answer
        if (input.action === 'upload') {
          if (input.confirm !== true || typeof input.data !== 'string' || input.data.length > MAX_ENCODED ||
              input.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(input.data)) {
            return send(400, { ok: false, error: 'INVALID_UPLOAD' })
          }
          const bytes = Buffer.from(input.data, 'base64')
          if (bytes.length > COGNEE_UPLOAD_MAX_BYTES) return send(413, { ok: false, error: 'REQUEST_TOO_LARGE' })
          answer = input.provider === 'openviking'
            ? await uploadOpenVikingFile({ url: settings.openvikingUrl, apiKey: settings.openvikingApiKey,
                body: [bytes], relativePath: input.filename, size: bytes.length, processingMode: 'vectors_only', signal: request.signal })
            : await uploadCogneeFile(input, bytes, settings, { signal: request.signal })
        } else {
          answer = await runMemoryWorkspaceAction(input, settings, { signal: request.signal })
        }
        return send(answer.ok ? 200 : 400, answer)
      } catch (error) {
        const tooLarge = error.code === 'REQUEST_TOO_LARGE'
        return send(tooLarge ? 413 : 400, { ok: false, error: tooLarge ? error.code : 'MEMORY_REQUEST_FAILED' })
      }
    },
  }))
}

export default { name, inject, apply }
