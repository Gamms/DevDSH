import { BoardError } from './board.js';
import { issueKeys } from './taskboard-import.js';
/** Everything the Settings page and the Jira board talk to lives under this prefix. */
export const ROUTE_PREFIX = '/plugins/atlassian';
function sendJson(res, status, payload) {
    res.statusCode = status;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.end(JSON.stringify(payload));
}
function body(bridge, ok, options) {
    return {
        ...bridge.snapshot(),
        ok,
        board: { jql: options.jql, limit: options.limit, promptTemplate: options.promptTemplate },
    };
}
/** A ceiling on request bodies: every one of them is a small JSON object. */
const MAX_BODY_BYTES = 64 * 1024;
/**
 * Read and parse a JSON request body.
 *
 * Bounded on purpose: the route is reachable from the page, and an unbounded
 * `for await` over `req` would let one request hold as much memory as it likes.
 */
async function readJsonBody(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
        size += buffer.length;
        if (size > MAX_BODY_BYTES)
            throw new BoardError('too-large', 'Тело запроса слишком велико');
        chunks.push(buffer);
    }
    if (size === 0)
        return {};
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new BoardError('bad-request', 'Тело запроса должно быть объектом JSON');
    }
    return parsed;
}
/** A required non-empty string field of a request body. */
function requireString(input, field) {
    const value = input[field];
    if (typeof value !== 'string' || value.trim() === '') {
        throw new BoardError('bad-request', `Не заполнено поле ${field}`);
    }
    return value;
}
/**
 * Register this plugin's HTTP endpoints behind one prefix route.
 *
 * Path shapes:
 * - `GET  /status`, `POST /connect`, `POST /disconnect` — the Settings page.
 * - `GET  /board?jql=` — issues for the board, grouped client-side.
 * - `GET  /projects` — projects the authorization can see.
 * - `GET  /issue/<key>` — one issue with its description.
 * - `GET  /issue/<key>/transitions` — transitions currently offered.
 * - `POST /transition` — apply one transition by id.
 *
 * @param web - The composition's web server service.
 * @param bridge - The connection the Settings endpoints drive.
 * @param board - The Jira projection the board endpoints read.
 * @param options - Deployment defaults for board reads.
 * @param fence - Optional request fence, when the `connection` service exists.
 * @returns A disposer that unregisters the route.
 *
 * Also serves `GET /debug-tools`: the raw MCP tool names this connection
 * discovered, which is the only way to tell a renamed tool from an
 * authorization that granted no Jira product.
 */
export function registerRoutes(web, bridge, board, options, fence, accessForSession = async () => ({ enabled: true, openspecEnabled: false }), taskboard = undefined) {
    return web.register({
        kind: 'prefix',
        path: ROUTE_PREFIX,
        handler: async (req, res) => {
            if (fence !== undefined) {
                const rejection = fence.requestRejection?.(req);
                if (rejection !== undefined) {
                    res.statusCode = rejection;
                    res.end();
                    return;
                }
            }
            const url = new URL(String(req.url), 'http://localhost');
            const pathname = url.pathname;
            const action = pathname.slice(ROUTE_PREFIX.length).replace(/^\//, '');
            const method = req.method ?? 'GET';
            try {
                const access = await accessForSession(url.searchParams.get('sessionId'));
                if (!['status', 'connect', 'disconnect'].includes(action) && !access.enabled) {
                    sendJson(res, 403, { ok: false, error: 'Atlassian отключён для этого чата.', ...access });
                    return;
                }
                if (action === 'status' && method === 'GET') {
                    sendJson(res, 200, { ...body(bridge, true, options), ...access, taskboardAvailable: taskboard?.available?.() === true });
                    return;
                }
                if (action === 'connect' && method === 'POST') {
                    const snapshot = await bridge.authorize();
                    sendJson(res, 200, { ...snapshot, ok: true });
                    return;
                }
                if (action === 'disconnect' && method === 'POST') {
                    const snapshot = await bridge.disconnect();
                    sendJson(res, 200, { ...snapshot, ok: true });
                    return;
                }
                if (action === 'debug-tools' && method === 'GET') {
                    // Diagnostics for the board's pattern-based lookup: when a pattern
                    // misses, this is what distinguishes "renamed server-side" from
                    // "authorized no Jira at all".
                    sendJson(res, 200, { ok: true, names: bridge.rawNames() });
                    return;
                }
                if (action === 'board' && method === 'GET') {
                    const requested = url.searchParams.get('jql');
                    const payload = await board.load({
                        jql: requested === null ? options.jql : requested,
                        limit: options.limit,
                        timeoutMs: options.timeoutMs,
                    });
                    sendJson(res, 200, { ok: true, ...payload, limit: options.limit });
                    return;
                }
                if (action === 'projects' && method === 'GET') {
                    const projects = await board.projects(options.timeoutMs);
                    sendJson(res, 200, { ok: true, projects });
                    return;
                }
                if (action === 'import-tasks' && method === 'POST') {
                    // R357: explicit user action; the bridge never starts work or writes Jira.
                    if (taskboard?.available?.() !== true) {
                        throw new BoardError('taskboard-unavailable', 'Общие задачи недоступны: мост задач Desktop не запущен.');
                    }
                    const input = await readJsonBody(req);
                    const keys = issueKeys(input['keys']);
                    const result = await taskboard.importIssues(url.searchParams.get('sessionId'), keys, options.timeoutMs);
                    sendJson(res, 200, { ok: true, ...result });
                    return;
                }
                if (action === 'transition' && method === 'POST') {
                    const input = await readJsonBody(req);
                    const key = requireString(input, 'key');
                    const transitionId = requireString(input, 'transitionId');
                    await board.transition(key, transitionId, options.timeoutMs);
                    sendJson(res, 200, { ok: true });
                    return;
                }
                const issueMatch = /^issue\/([^/]+)$/.exec(action);
                if (issueMatch !== null && method === 'GET') {
                    const key = decodeURIComponent(issueMatch[1] ?? '');
                    const detail = await board.detail(key, options.timeoutMs);
                    sendJson(res, 200, { ok: true, ...detail });
                    return;
                }
                const transitionMatch = /^issue\/([^/]+)\/transitions$/.exec(action);
                if (transitionMatch !== null && method === 'GET') {
                    const key = decodeURIComponent(transitionMatch[1] ?? '');
                    const transitions = await board.transitions(key, options.timeoutMs);
                    sendJson(res, 200, { ok: true, transitions });
                    return;
                }
                sendJson(res, 404, { ok: false, error: `unknown endpoint: ${method} ${pathname}` });
            }
            catch (error) {
                if (error instanceof BoardError) {
                    sendJson(res, 400, { ok: false, code: error.code, error: error.message });
                    return;
                }
                sendJson(res, 500, {
                    ok: false,
                    error: error instanceof Error ? error.message : String(error),
                });
            }
        },
    });
}
