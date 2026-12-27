import { createScopedToolCatalog, requestProjectAccess } from './project-access.js';
import { AtlassianBridge } from './bridge.js';
import { createBoard } from './board.js';
import { createTaskboardImport } from './taskboard-import.js';
import { Config } from './config.js';
import { registerRoutes } from './routes.js';
import { SessionStore, sessionFileFor } from './store.js';
/** Cordis plugin name, used by loader diagnostics. */
export const name = 'atlassian';
/**
 * Only the tool registry is a hard dependency: without it there is nothing to
 * register into. The web server is read optionally (`ctx.get`) so the plugin
 * still works in a profile with no browser UI.
 */
export const inject = ['tools', 'agents'];
export { Config };
/**
 * Connect a DSH profile to Atlassian's official remote MCP server.
 *
 * Activation deliberately does not wait for the connection: the first run has
 * to send the user to a browser, and blocking startup on a human would make
 * the profile look hung. The row activates immediately; tools appear as soon
 * as the connection is usable.
 *
 * @param ctx - Plugin context carrying the tool registry.
 * @param config - Resolved row configuration.
 */
export function apply(ctx, config) {
    const scopedTools = createScopedToolCatalog(ctx);
    const store = new SessionStore(sessionFileFor(config.serverName, config.url));
    const bridge = new AtlassianBridge({
        register: (definition) => scopedTools.register(definition),
        logger: ctx.logger,
    }, {
        serverName: config.serverName,
        url: config.url,
        redirectPort: config.redirectPort,
        toolCallTimeoutMs: config.toolCallTimeoutMs,
        expectedSite: config.expectedSite,
        authorizationTimeoutMs: config.authorizationTimeoutMs,
        autoOpenBrowser: config.autoOpenBrowser,
        store,
    });
    const board = createBoard(bridge);
    // Ассистент DSH читает тикеты по источнику проекта тем же JQL-поиском, без модели.
    ctx.provide?.('atlassianBoard', board);
    // One object shared by the route handler (which enforces the defaults) and
    // the client registration (which labels its UI with them), so the two can
    // never disagree about which JQL or limit is in force.
    const boardOptions = {
        jql: config.board.jql,
        limit: config.board.limit,
        timeoutMs: config.board.timeoutMs,
        promptTemplate: config.board.promptTemplate,
    };
    // Everything the bridge owns — the callback server, the transport, every
    // registered tool — is released here, so HMR replaces the row cleanly.
    ctx.effect(() => () => {
        scopedTools.dispose();
        void bridge.dispose();
    }, 'atlassian:bridge');
    // R357: «В задачи» на доске Jira пишет в общий реестр через мост Desktop.
    bindRoutes(ctx, bridge, board, boardOptions, createTaskboardImport(ctx, board, config.serverName));
    void bridge.start().catch((error) => {
        ctx.logger.error(`atlassian: startup failed: ${String(error)}`);
    });
}
/**
 * Attach the Settings endpoints once a web server exists.
 *
 * The web server is provided by a sibling plugin row, and Cordis activates
 * rows concurrently — so at `apply` time it may simply not be there yet.
 * Reading it optionally and retrying on `internal/service` covers both orders;
 * a hard `inject` would instead keep this row dormant in every profile that
 * has no browser UI at all.
 */
function bindRoutes(ctx, bridge, board, options, taskboard) {
    const scope = ctx;
    ctx.effect(() => {
        let dispose;
        let fenced = false;
        const attempt = () => {
            const web = (scope.get('webServer') ?? scope.get('httpServer'));
            if (web === undefined)
                return;
            // Resolved on every attempt, never once at `apply`: `connection` is
            // provided by another row and is routinely absent this early. Reading it
            // eagerly is what silently produced unfenced routes.
            const fence = scope.get('connection');
            // Already registered — upgrade in place once the fence shows up, and
            // otherwise leave the working registration alone.
            if (dispose !== undefined && (fenced || fence === undefined))
                return;
            const wasFenced = fenced;
            dispose?.();
            dispose = registerRoutes(web, bridge, board, options, fence, sessionId => requestProjectAccess(ctx, sessionId), taskboard);
            fenced = fence !== undefined;
            if (!wasFenced || fenced) {
                ctx.logger.info(`atlassian: endpoints registered${fenced ? '' : ' — the connection request fence is not available yet'}`);
            }
        };
        attempt();
        if (dispose === undefined) {
            ctx.logger.warn('atlassian: no web server service yet — the Settings page will not appear until one is available');
        }
        const off = scope.on?.('internal/service', () => {
            attempt();
        });
        return () => {
            off?.();
            dispose?.();
            dispose = undefined;
        };
    }, 'atlassian:routes');
}
