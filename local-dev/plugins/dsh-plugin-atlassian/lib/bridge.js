import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError, auth } from '@modelcontextprotocol/sdk/client/auth.js';
import { CallbackServer, AtlassianOAuthProvider } from './oauth.js';
import { openInBrowser } from './open-url.js';
/** Identity reported to the MCP server. */
const CLIENT_NAME = 'dsh-plugin-atlassian';
const CLIENT_VERSION = '0.1.0';
/**
 * DeepSeek function-name contract: at most 64 characters.
 *
 * Copied from `@deepseek-ai/dsh-mcp-client` on purpose — the two bridges must
 * derive identical names for the same `(serverName, rawName)`, or a tool
 * bridged by one and re-bridged by the other would change identity and
 * invalidate session history and permission rules.
 */
const MAX_PUBLIC_NAME_LENGTH = 64;
/** DeepSeek function-name contract: only `[A-Za-z0-9_-]` is allowed. */
const INVALID_NAME_CHARS = /[^A-Za-z0-9_-]/g;
/** Hex chars of the SHA-256 identity hash appended on lossy normalization. */
const HASH_LENGTH = 12;
/**
 * The model-facing name of one MCP tool.
 *
 * The clean case is `mcp__<serverName>__<rawName>` verbatim. When character
 * replacement or truncation is needed, a 12-hex-char SHA-256 of the identity is
 * appended so two distinct MCP tools can never collapse into one name.
 *
 * @param serverName - Deployment-owned namespace.
 * @param rawName - The MCP server's own tool name.
 */
export function publicToolName(serverName, rawName) {
    const joined = `mcp__${serverName}__${rawName}`;
    const normalized = joined.replace(INVALID_NAME_CHARS, '_');
    if (normalized === joined && normalized.length <= MAX_PUBLIC_NAME_LENGTH)
        return normalized;
    const hash = createHash('sha256').update(`${serverName}\0${rawName}`).digest('hex').slice(0, HASH_LENGTH);
    return `${normalized.slice(0, MAX_PUBLIC_NAME_LENGTH - HASH_LENGTH - 1)}_${hash}`;
}
/** Join MCP content blocks into the text the model reads. */
function extractText(content, rawName) {
    if (!Array.isArray(content))
        return `(${rawName} returned no content)`;
    const parts = [];
    for (const block of content) {
        if (typeof block !== 'object' || block === null) {
            parts.push(String(block));
            continue;
        }
        const record = block;
        if (record['type'] === 'text' && typeof record['text'] === 'string') {
            parts.push(record['text']);
            continue;
        }
        if (record['type'] === 'resource' && typeof record['resource'] === 'object' && record['resource'] !== null) {
            const resource = record['resource'];
            parts.push(`[resource ${String(resource['uri'] ?? '(no uri)')}]`);
            continue;
        }
        parts.push(`[${String(record['type'] ?? 'unknown')} content is not rendered by this bridge]`);
    }
    return parts.length === 0 ? `(${rawName} returned no content)` : parts.join('\n\n');
}
/**
 * Read the site host out of an `*AccessibleAtlassianResources` payload.
 *
 * The tool answers with a JSON array of `{ id, url, name, ... }`; the `url` is
 * the site the user granted, which is the only place the authorization server
 * tells us which site was chosen.
 */
function siteFromResources(content) {
    if (!Array.isArray(content))
        return undefined;
    for (const block of content) {
        if (typeof block !== 'object' || block === null)
            continue;
        const text = block['text'];
        if (typeof text !== 'string')
            continue;
        try {
            const parsed = JSON.parse(text);
            const entries = Array.isArray(parsed) ? parsed : [parsed];
            for (const entry of entries) {
                if (typeof entry !== 'object' || entry === null)
                    continue;
                // A remembered host or a Confluence-only grant is not a live Jira site.
                if (typeof entry['id'] !== 'string' || !entry['id'].trim())
                    continue;
                const scopes = entry['scopes'];
                if (Array.isArray(scopes) && !scopes.some(scope => typeof scope === 'string' && /(?:^|:)jira(?:$|[-:])/i.test(scope)))
                    continue;
                try {
                    const url = new URL(entry['url']);
                    if (url.protocol === 'https:' || url.protocol === 'http:')
                        return url.host;
                }
                catch { /* An invalid resource cannot enable the Jira panel. */ }
            }
        }
        catch {
            // A non-JSON answer simply yields no site.
        }
    }
    return undefined;
}
/**
 * Owns the MCP connection, the OAuth interaction, and the tool generation.
 *
 * One instance per composition row. Tool registration is generation-based:
 * discovery builds a complete next generation, and only a fully successful
 * build swaps it in, so a failed re-sync leaves the previous tools usable.
 */
export class AtlassianBridge {
    #host;
    #options;
    #callback = new CallbackServer();
    #provider;
    #client;
    #disposers = new Map();
    /** public tool name → the raw MCP name `tools/call` must carry. */
    #rawNames = new Map();
    /** R360: raw MCP name → input schema, чтобы запись в Jira брала поля из схемы сервера. */
    #schemas = new Map();
    #status = 'idle';
    #jiraSiteAvailable = false;
    #authorizationUrl;
    #error;
    #running;
    #disposed = false;
    #waiters = [];
    constructor(host, options) {
        this.#host = host;
        this.#options = options;
        this.#provider = new AtlassianOAuthProvider({
            // Resolved lazily: the callback server binds its port in `start()`, after
            // this constructor runs.
            redirectUri: () => this.#callback.redirectUri,
            store: options.store,
            logger: host.logger,
            onAuthorizationUrl: (url) => {
                this.#authorizationUrl = url;
                this.#notify();
            },
        });
    }
    /**
     * Every raw MCP tool name currently discovered, in registration order.
     *
     * Diagnostics only: the Jira panel's tool lookup is pattern-based, and when a
     * pattern misses, this is the one thing that says whether the server renamed
     * a tool or authorized none at all.
     */
    rawNames() {
        return [...this.#rawNames.values()];
    }
    /**
     * The raw MCP name of a discovered tool, found by pattern over the raw names.
     *
     * The Jira panel reaches the same server the model does, but by capability
     * rather than by a hardcoded tool name: names carry a product prefix
     * (`searchJiraIssues…`) and could be renamed server-side, so matching a
     * fragment keeps the panel working while a literal name would silently rot.
     *
     * @param pattern - Case-insensitive fragment of the MCP tool name.
     * @returns The raw name to pass to `tools/call`, or undefined when absent.
     */
    rawNameMatching(pattern) {
        for (const raw of this.#rawNames.values()) {
            if (pattern.test(raw))
                return raw;
        }
        return undefined;
    }
    /**
     * Call one discovered tool directly, without going through a model turn.
     *
     * Same connection, same authorization, same timeout, same error mapping the
     * model already gets. An MCP-level error rejects rather than resolving, so a
     * panel caller can never mistake a failure for data.
     *
     * @param rawName - Exact MCP tool name.
     * @param args - Tool arguments.
     * @param timeoutMs - Optional deadline override for a slow call.
     * @returns The MCP content blocks.
     */
    async callTool(rawName, args, timeoutMs) {
        const client = this.#client;
        if (client === undefined || this.#status !== 'ready') {
            throw new Error('Atlassian не подключён. Откройте «Настройки → Atlassian» и выполните вход.');
        }
        const result = (await client.callTool({ name: rawName, arguments: args }, undefined, {
            timeout: timeoutMs ?? this.#options.toolCallTimeoutMs,
        }));
        if (result.isError === true)
            throw new Error(extractText(result.content, rawName));
        return result.content;
    }
    /** A view for the Settings page. */
    snapshot() {
        const site = this.#options.store.current.site;
        const expected = this.#options.expectedSite.trim().toLowerCase();
        return {
            status: this.#status,
            jiraAvailable: this.#status === 'ready' && this.#jiraSiteAvailable && this.rawNameMatching(/searchJiraIssuesUsingJql/i) !== undefined,
            authorizationUrl: this.#authorizationUrl,
            site,
            siteMismatch: expected !== '' && site !== undefined && !site.toLowerCase().endsWith(expected.replace(/^https?:\/\//, '')),
            toolCount: this.#disposers.size,
            error: this.#error,
        };
    }
    /**
     * Bring the connection up, starting the OAuth flow if the server demands it.
     *
     * Never rejects for an authorization requirement: that is an ordinary state
     * (`authorizing`), not a failure — the user has to click something.
     *
     * No browser is opened here. Activation is a background event the user did
     * not ask for, and stealing focus with an authorization tab on every profile
     * start is worse than showing a link: the Settings page publishes the URL
     * and turns it into a click.
     */
    async start() {
        if (this.#disposed)
            return;
        await this.#options.store.load();
        await this.#callback.listen(this.#options.redirectPort);
        await this.#reconcileRedirectUri();
        // R202/R198: an unconfigured plugin stays idle; OAuth starts on explicit Connect.
        if (!this.#options.store.current.tokens?.access_token) {
            this.#status = 'idle';
            this.#notify();
            return;
        }
        this.#running = this.#run(false)
            .catch((error) => {
            this.#fail(error);
        })
            .finally(() => {
            this.#running = undefined;
            this.#notify();
        });
        await this.#waitUntil(() => this.#status !== 'connecting', 15_000);
    }
    /**
     * User-triggered connect. Idempotent while a flow is already in flight, so a
     * double click cannot start two authorizations.
     */
    async authorize() {
        if (this.#disposed)
            return this.snapshot();
        if (this.#status === 'ready')
            return this.snapshot();
        if (this.#status === 'authorizing' && this.#authorizationUrl !== undefined) {
            // The startup flow is already waiting on the callback; the click only
            // has to put the page in front of the user. Restarting the flow here
            // would discard a valid in-flight state and code verifier.
            await this.#openAuthorizationPage();
            return this.snapshot();
        }
        if (this.#running === undefined) {
            this.#error = undefined;
            this.#authorizationUrl = undefined;
            this.#running = this.#run(true)
                .catch((error) => {
                this.#fail(error);
            })
                .finally(() => {
                this.#running = undefined;
                this.#notify();
            });
        }
        // The authorization URL is published from inside `connect()`; a short wait
        // lets the button response carry it instead of forcing a poll.
        await this.#waitUntil(() => this.#authorizationUrl !== undefined || this.#status !== 'connecting', 20_000);
        return this.snapshot();
    }
    /** Forget the tokens and drop every bridged tool. */
    async disconnect() {
        await this.#teardownClient();
        for (const dispose of this.#disposers.values())
            dispose();
        this.#disposers = new Map();
        this.#rawNames = new Map();
        this.#authorizationUrl = undefined;
        this.#error = undefined;
        await this.#options.store.destroy();
        this.#status = 'idle';
        this.#notify();
        return this.snapshot();
    }
    /** Stop the callback server, close the transport, unregister every tool. */
    async dispose() {
        if (this.#disposed)
            return;
        this.#disposed = true;
        this.#callback.cancelWait();
        await this.#teardownClient();
        for (const dispose of this.#disposers.values())
            dispose();
        this.#disposers = new Map();
        this.#rawNames = new Map();
        await this.#callback.close();
    }
    /**
     * One connection lifecycle: connect, and — if the server demands
     * authorization — wait for the browser, exchange the code, and connect once
     * more with a fresh client.
     *
     * A second `UnauthorizedError` is not retried: at that point the code
     * exchange succeeded but the token was still refused, which no amount of
     * waiting will fix.
     */
    async #run(openBrowser) {
        for (let attempt = 0; attempt < 2; attempt += 1) {
            this.#status = 'connecting';
            this.#jiraSiteAvailable = false;
            this.#error = undefined;
            this.#notify();
            const client = new Client({ name: CLIENT_NAME, version: CLIENT_VERSION });
            const transport = new StreamableHTTPClientTransport(new URL(this.#options.url), {
                authProvider: this.#provider,
            });
            try {
                await client.connect(transport);
            }
            catch (error) {
                await transport.close().catch(() => undefined);
                if (error instanceof UnauthorizedError && attempt === 0) {
                    this.#status = 'authorizing';
                    this.#notify();
                    if (openBrowser)
                        await this.#openAuthorizationPage();
                    const code = await this.#awaitAuthorizationCode();
                    await auth(this.#provider, {
                        serverUrl: this.#options.url,
                        authorizationCode: code,
                    });
                    // The verifier is single-use; leaving it around would let a stale
                    // value be replayed against a later authorization.
                    await this.#options.store.clear('codeVerifier');
                    continue;
                }
                throw error;
            }
            this.#client = client;
            client.onclose = () => {
                if (this.#client === client && !this.#disposed)
                    this.#fail(new Error('Соединение Atlassian закрыто. Выполните подключение заново.'));
            };
            await this.#syncTools(client);
            await this.#detectSite(client);
            this.#authorizationUrl = undefined;
            this.#status = 'ready';
            this.#notify();
            this.#host.logger.info(`atlassian: connected to ${this.#options.url} — ${String(this.#disposers.size)} tool(s) registered`);
            return;
        }
        throw new Error('atlassian: authorization produced no usable connection');
    }
    /**
     * Keep the stored client registration consistent with the bound port.
     *
     * Dynamic client registration pins the exact redirect URI, so if the port
     * moved — the preferred one was busy and the callback server fell back to an
     * ephemeral port — the stored `client_id` is bound to a URI this process can
     * no longer answer. Reusing it would fail at the redirect with an opaque
     * `redirect_uri` mismatch, so the registration is discarded up front and
     * re-created against the URI actually in use.
     */
    async #reconcileRedirectUri() {
        const redirectUri = this.#callback.redirectUri;
        const previous = this.#options.store.current.redirectUri;
        if (previous !== undefined && previous !== redirectUri) {
            this.#host.logger.warn(`atlassian: OAuth redirect URI moved from ${previous} to ${redirectUri} — discarding the client registration and tokens bound to the old URI`);
            await this.#options.store.clear('clientInformation', 'tokens', 'codeVerifier');
        }
        await this.#options.store.patch({ redirectUri });
    }
    /**
     * Put the authorization page in front of the user.
     *
     * Best-effort by design: the URL is always also published to the Settings
     * page and the log, so a host with no opener (a headless box, a locked-down
     * desktop) degrades to "click the link" instead of failing the flow.
     */
    async #openAuthorizationPage() {
        const url = this.#authorizationUrl;
        if (url === undefined || !this.#options.autoOpenBrowser)
            return;
        const opened = await openInBrowser(url);
        if (!opened) {
            this.#host.logger.warn(`atlassian: could not open a browser automatically — open this URL manually: ${url}`);
        }
    }
    /** Block until the loopback callback delivers an authorization code. */
    async #awaitAuthorizationCode() {
        const url = this.#authorizationUrl;
        // The state travels in the authorization URL; validating the redirect
        // against it here is what makes the code exchange CSRF-safe.
        const expectedState = url === undefined ? undefined : (new URL(url).searchParams.get('state') ?? undefined);
        const callback = await this.#callback.waitForCode(this.#options.authorizationTimeoutMs, expectedState);
        return callback.code;
    }
    /** Rebuild the tool generation and swap it in atomically. */
    async #syncTools(client) {
        const definitions = new Map();
        const rawNames = new Map();
        const schemas = new Map();
        const seenCursors = new Set();
        let cursor;
        do {
            const response = await client.listTools(cursor === undefined ? {} : { cursor });
            for (const tool of response.tools) {
                const publicName = publicToolName(this.#options.serverName, tool.name);
                if (definitions.has(publicName)) {
                    throw new Error(`atlassian: server listed tool "${tool.name}" more than once — refusing an invalid tool list`);
                }
                definitions.set(publicName, this.#makeDefinition(client, publicName, tool.name, tool.description ?? '', tool.inputSchema));
                rawNames.set(publicName, tool.name);
                schemas.set(tool.name, tool.inputSchema);
            }
            cursor = response.nextCursor;
            if (cursor !== undefined) {
                if (seenCursors.has(cursor)) {
                    throw new Error('atlassian: server repeated a tools/list continuation cursor — refusing an invalid tool list');
                }
                seenCursors.add(cursor);
            }
        } while (cursor !== undefined);
        for (const dispose of this.#disposers.values())
            dispose();
        const next = new Map();
        try {
            for (const [publicName, definition] of definitions) {
                next.set(publicName, this.#host.register(definition));
            }
        }
        catch (error) {
            for (const dispose of next.values())
                dispose();
            throw new Error(`atlassian: tool registration failed, no tools registered: ${String(error)}`, {
                cause: error,
            });
        }
        this.#disposers = next;
        this.#rawNames = rawNames;
        this.#schemas = schemas;
    }
    /** Названия параметров инструмента по его схеме; пусто, если схема неизвестна. */
    inputPropertiesOf(rawName) {
        const properties = this.#schemas.get(rawName)?.properties;
        return new Set(properties !== null && typeof properties === 'object' ? Object.keys(properties) : []);
    }
    /** Build one tool definition over the live client. */
    #makeDefinition(client, publicName, rawName, description, parameters) {
        const options = this.#options;
        const definition = {
            name: publicName,
            description,
            parameters: parameters,
            output: {
                schema: {
                    type: 'object',
                    properties: {
                        content: { type: 'array', items: {} },
                    },
                    required: ['content'],
                    additionalProperties: false,
                },
                render: (_args, value) => {
                    const content = value?.content;
                    return [{ type: 'text', text: extractText(content, rawName) }];
                },
            },
            execute: async (args, exec) => {
                const result = (await client.callTool({
                    name: rawName,
                    arguments: (typeof args === 'object' && args !== null ? args : {}),
                }, undefined, { timeout: options.toolCallTimeoutMs, signal: exec.signal }));
                // An MCP-level error must surface as a failed tool call: returning it
                // as a successful value would tell the model the call worked.
                if (result.isError === true)
                    throw new Error(extractText(result.content, rawName));
                return { content: result.content };
            },
        };
        return definition;
    }
    /**
     * Best-effort: ask the server which site was authorized.
     *
     * The authorization server never states the chosen site in the token, so the
     * only way to show it (and to catch a wrong-site authorization) is to call
     * the resources tool. This is intentionally non-fatal: a failure here costs
     * a site label, never the connection.
     */
    async #detectSite(client) {
        this.#jiraSiteAvailable = false;
        const entry = [...this.#rawNames.entries()].find(([, raw]) => /accessibleatlassianresources/i.test(raw));
        if (entry === undefined)
            return;
        const [publicName, rawName] = entry;
        try {
            const result = (await client.callTool({ name: rawName, arguments: {} }, undefined, { timeout: 20_000 }));
            if (result.isError === true)
                return;
            const site = siteFromResources(result.content);
            if (site === undefined)
                return;
            this.#jiraSiteAvailable = true;
            await this.#options.store.patch({ site });
            const expected = this.#options.expectedSite.trim();
            if (expected !== '' && !site.toLowerCase().endsWith(expected.toLowerCase().replace(/^https?:\/\//, ''))) {
                this.#host.logger.warn(`atlassian: authorized site "${site}" does not match the configured expectedSite "${expected}"`);
            }
            this.#host.logger.info(`atlassian: authorized site ${site} (via ${publicName})`);
        }
        catch {
            // Site detection is cosmetic; the connection stands without it.
        }
    }
    async #teardownClient() {
        this.#jiraSiteAvailable = false;
        const client = this.#client;
        this.#client = undefined;
        if (client === undefined)
            return;
        try {
            await client.close();
        }
        catch {
            // Closing a dead transport is not an error worth surfacing.
        }
    }
    #fail(error) {
        this.#jiraSiteAvailable = false;
        this.#error = error instanceof Error ? error.message : String(error);
        this.#status = 'error';
        this.#host.logger.error(`atlassian: ${this.#error}`);
        this.#notify();
    }
    #notify() {
        const remaining = [];
        for (const waiter of this.#waiters) {
            if (waiter.predicate())
                waiter.settle();
            else
                remaining.push(waiter);
        }
        this.#waiters = remaining;
    }
    #waitUntil(predicate, timeoutMs) {
        if (predicate())
            return Promise.resolve();
        return new Promise((resolve) => {
            let timer;
            const waiter = {
                predicate,
                settle: () => {
                    if (timer !== undefined)
                        clearTimeout(timer);
                    resolve();
                },
            };
            timer = setTimeout(() => {
                this.#waiters = this.#waiters.filter((candidate) => candidate !== waiter);
                resolve();
            }, timeoutMs);
            timer.unref();
            this.#waiters.push(waiter);
        });
    }
}
