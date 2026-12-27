/**
 * R357: Jira board → общие задачи DSH Desktop.
 *
 * Панель передаёт только ключи. Название, статус и ссылку сервер берёт из того
 * же Jira MCP, а запись делает штатный мост `taskboardDesktop.importTickets`.
 * Импорт не запускает работу и ничего не пишет в Jira.
 *
 * @module
 */
import { BoardError } from './board.js';
const KEY = /^[A-Z][A-Z0-9_]*-\d+$/u;
export const IMPORT_LIMIT = 50;
function service(ctx, name) {
    try { return ctx?.get?.(name) ?? ctx?.[name]; } catch { return undefined; }
}
/** Validate and deduplicate keys from the request body. */
export function issueKeys(value) {
    if (!Array.isArray(value) || value.length === 0 || value.length > IMPORT_LIMIT) {
        throw new BoardError('bad-request', `Выберите от 1 до ${String(IMPORT_LIMIT)} тикетов.`);
    }
    const keys = [];
    for (const item of value) {
        const key = typeof item === 'string' ? item.trim().toUpperCase() : '';
        if (key.length > 128 || !KEY.test(key)) throw new BoardError('bad-request', 'Некорректный ключ тикета Jira.');
        if (!keys.includes(key)) keys.push(key);
    }
    return keys;
}
export function createTaskboardImport(ctx, board, serverName) {
    const bridge = () => service(ctx, 'taskboardDesktop');
    return {
        available: () => typeof bridge()?.importTickets === 'function',
        async importIssues(sessionId, keys, timeoutMs) {
            const target = bridge();
            if (typeof target?.importTickets !== 'function') {
                throw new BoardError('taskboard-unavailable', 'Общие задачи недоступны: мост задач Desktop не запущен.');
            }
            const id = typeof sessionId === 'string' ? sessionId : '';
            const cwd = (id && service(ctx, 'agents')?.get(id)?.session?.header?.cwd) || (id && service(ctx, 'sessions')?.get?.(id)?.header?.cwd);
            if (typeof cwd !== 'string' || cwd === '') {
                throw new BoardError('session-required', 'Откройте чат проекта, в который нужно перенести тикеты.');
            }
            const payload = await board.load({ jql: `key in (${keys.join(', ')}) ORDER BY key ASC`, limit: keys.length, timeoutMs });
            const found = new Map(payload.issues.map((issue) => [issue.key.toUpperCase(), issue]));
            const rows = keys.filter((key) => found.has(key)).map((key) => found.get(key));
            if (rows.length === 0) throw new BoardError('not-found', 'Jira не вернула выбранные тикеты. Обновите доску и повторите.');
            if (rows.some((issue) => !issue.url)) {
                throw new BoardError('no-site', 'Не удалось определить сайт Jira для ссылки на тикет. Переподключите Atlassian.');
            }
            const source = { provider: 'jira', server: serverName, ...(payload.cloudId ? { cloudId: String(payload.cloudId) } : {}) };
            let result;
            try {
                result = await target.importTickets({
                    cwd,
                    issues: rows.map((issue) => ({ ticket: issue.url, key: issue.key, summary: issue.summary, status: issue.status?.name ?? '', source })),
                });
            }
            catch (error) {
                throw new BoardError(typeof error?.code === 'string' ? error.code : 'import-failed', error instanceof Error ? error.message : String(error));
            }
            return {
                imported: result.imported.length,
                skipped: result.skipped.length,
                missing: keys.filter((key) => !found.has(key)),
                projectId: result.projectId,
            };
        },
    };
}
