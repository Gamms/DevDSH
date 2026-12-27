/**
 * The Jira board: a read-mostly projection of the same MCP connection the
 * agent uses.
 *
 * It exists so the panel never needs a model turn to answer "what is on my
 * plate". Everything here is a thin, defensive read over the bridged tools:
 * MCP answers arrive as content blocks carrying JSON text, and a site's issue
 * data is arbitrary, so every field is narrowed rather than trusted.
 *
 * The one write is a status transition. It is deliberately explicit — the
 * panel shows the transitions the server currently offers and sends back one
 * exact id — because Jira workflows are per-project state machines that no
 * client can guess.
 *
 * @module
 */
/** Fragment patterns for the tools this module needs. */
const TOOL = {
    resources: /accessibleatlassianresources/i,
    search: /searchJiraIssuesUsingJql/i,
    issue: /^getJiraIssue$/i,
    transitions: /(?:getTransitionsForJiraIssue|listJiraIssueTransitions)/i,
    transition: /^transitionJiraIssue$/i,
    projects: /(?:getVisibleJiraProjects|listJiraProjects)/i,
    // R360: запись из общих задач DSH — комментарий с результатом и правка полей.
    comment: /^addCommentToJiraIssue$/i,
    edit: /^editJiraIssue$/i,
};
/** Compile every pattern once, so a fragment matches case-insensitively. */
const MATCHERS = {
    resources: new RegExp(TOOL.resources.source, 'i'),
    search: new RegExp(TOOL.search.source, 'i'),
    issue: new RegExp(TOOL.issue.source, 'i'),
    transitions: new RegExp(TOOL.transitions.source, 'i'),
    transition: new RegExp(TOOL.transition.source, 'i'),
    projects: new RegExp(TOOL.projects.source, 'i'),
    comment: new RegExp(TOOL.comment.source, 'i'),
    edit: new RegExp(TOOL.edit.source, 'i'),
};
/** Why a board read failed, in a form the panel can render. */
export class BoardError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.name = 'BoardError';
        this.code = code;
    }
}
/** Narrow an unknown to a plain record. */
function record(value) {
    return typeof value === 'object' && value !== null ? value : undefined;
}
/** A non-empty string, or undefined. */
function text(value) {
    return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}
/** Concatenate the text blocks of an MCP content array. */
function contentText(content) {
    const parts = [];
    for (const block of content) {
        const item = record(block);
        const value = item === undefined ? undefined : text(item['text']);
        if (value !== undefined)
            parts.push(value);
    }
    return parts.join('\n');
}
/**
 * Parse a tool answer that should be JSON.
 *
 * The MCP server answers these tools with a JSON document inside a text block.
 * Some deployments wrap it in a fenced code block, so a leading fence is
 * stripped before parsing; anything else is reported as a shape error rather
 * than silently yielding an empty board.
 */
function parseJson(content, what) {
    const raw = contentText(content).trim();
    if (raw === '')
        throw new BoardError('empty', `${what}: сервер вернул пустой ответ`);
    const unfenced = raw.startsWith('```')
        ? raw.replace(/^```[a-zA-Z]*\s*/, '').replace(/```\s*$/, '')
        : raw;
    try {
        return JSON.parse(unfenced);
    }
    catch {
        throw new BoardError('unparsable', `${what}: не удалось разобрать ответ сервера (первые 200 символов): ${raw.slice(0, 200)}`);
    }
}
/** Read a nested string field by path. */
function at(value, ...path) {
    let current = value;
    for (const step of path) {
        const item = record(current);
        if (item === undefined)
            return undefined;
        current = item[step];
    }
    return current;
}
/** Read a nested non-empty string by path. */
function textAt(value, ...path) {
    return text(at(value, ...path));
}
/**
 * Map a status object, defaulting the bucket when the server omits it.
 *
 * Every issue carries an embedded status, so the panel can group by status
 * name without a second request per issue.
 */
function statusOf(value) {
    const category = at(value, 'statusCategory');
    return {
        name: textAt(value, 'name') ?? 'Неизвестный статус',
        categoryKey: textAt(category, 'key') ?? 'undefined',
        categoryName: textAt(category, 'name') ?? 'Без категории',
        colorName: textAt(category, 'colorName') ?? 'blue-gray',
    };
}
/** Flatten one issue payload. Returns undefined when it carries no key. */
function issueOf(value, site) {
    const key = textAt(value, 'key');
    if (key === undefined)
        return undefined;
    const fields = at(value, 'fields');
    const projectKey = textAt(fields, 'project', 'key');
    return {
        key,
        id: textAt(value, 'id') ?? key,
        summary: textAt(fields, 'summary') ?? '(без названия)',
        status: statusOf(at(fields, 'status')),
        type: textAt(fields, 'issuetype', 'name') ?? '',
        priority: textAt(fields, 'priority', 'name'),
        assignee: textAt(fields, 'assignee', 'displayName'),
        reporter: textAt(fields, 'reporter', 'displayName'),
        updated: textAt(fields, 'updated'),
        created: textAt(fields, 'created'),
        projectKey,
        projectName: textAt(fields, 'project', 'name'),
        url: site === undefined
            ? undefined
            : `https://${site}/browse/${encodeURIComponent(key)}`,
    };
}
/**
 * Turn a JQL restriction failure into a hint the user can act on.
 *
 * Atlassian refuses wholly unconstrained queries, and the message is the only
 * signal that the query itself — not the connection — is the problem.
 */
function looksUnconstrained(message) {
    return /unbounded|unrestricted|不允许使用无限制|add a search restriction|至少/i.test(message);
}
/**
 * One board over one bridge.
 *
 * The authorized site and its registry id are resolved once and cached, since
 * every Jira tool on this server requires the id explicitly and re-resolving it
 * per request would double the round-trips of every refresh.
 */
export class JiraBoard {
    #bridge;
    #cloudId;
    #resolving;
    constructor(bridge) {
        this.#bridge = bridge;
    }
    /** Whether the panel can be served at all right now. */
    available() {
        return this.#bridge.rawNameMatching(MATCHERS.search) !== undefined;
    }
    /** The cached authorized site host, once known. */
    get site() {
        return this.#site;
    }
    #site;
    /**
     * Call one tool by fragment, failing with the fragment when it is absent.
     *
     * @param pattern - Fragment identifying the tool.
     * @param args - Tool arguments.
     * @param timeoutMs - Optional deadline override.
     * @returns The MCP content blocks.
     */
    async #call(pattern, args, timeoutMs) {
        const rawName = this.#bridge.rawNameMatching(pattern);
        if (rawName === undefined) {
            // An unconnected bridge has discovered no tools at all, and calling that
            // "the server did not provide this tool" sends the user hunting for a
            // permission problem instead of connecting.
            const health = this.#bridge.snapshot?.();
            if (health !== undefined && health.status !== 'ready') {
                throw new BoardError('not-connected', health.error ?? `Подключение Atlassian не готово (статус: ${health.status}). Откройте «Настройки → Atlassian» и выполните вход.`);
            }
            throw new BoardError('missing-tool', `Сервер не предоставил инструмент ${String(pattern)}. Возможно, для Jira нет разрешения.`);
        }
        try {
            return await this.#bridge.callTool(rawName, args, timeoutMs);
        }
        catch (error) {
            throw new BoardError('tool-failed', error instanceof Error ? error.message : String(error));
        }
    }
    /**
     * The registry id (UUID or host) every Jira tool requires.
     *
     * The first authorized resource is the site the token is scoped to — this
     * authorization covers exactly one, so "first" is not a guess.
     */
    async cloudId() {
        if (this.#cloudId !== undefined)
            return this.#cloudId;
        if (this.#resolving === undefined) {
            this.#resolving = (async () => {
                const content = await this.#call(MATCHERS.resources, {}, 20_000);
                const parsed = parseJson(content, 'Чтение доступных сайтов');
                const list = Array.isArray(parsed) ? parsed : [parsed];
                for (const entry of list) {
                    const id = textAt(entry, 'id');
                    if (id === undefined)
                        continue;
                    const url = textAt(entry, 'url');
                    if (url !== undefined) {
                        try {
                            this.#site = new URL(url).host;
                        }
                        catch {
                            this.#site = url;
                        }
                    }
                    this.#cloudId = id;
                    return id;
                }
                throw new BoardError('no-site', 'В авторизации нет доступного сайта Jira.');
            })().finally(() => {
                this.#resolving = undefined;
            });
        }
        return this.#resolving;
    }
    /**
     * Load the board.
     *
     * Two query attempts at most: a JQL the deployment or the user supplied, and
     * — only when the server refused it as unconstrained — a bounded fallback.
     * Any other failure is reported as-is rather than retried, because a bad JQL
     * should be visible, not silently replaced.
     */
    async load(query) {
        const requested = query.jql?.trim() ?? '';
        const fallback = 'statusCategory != Done ORDER BY updated DESC';
        let jql = requested === '' ? fallback : requested;
        // Tracks whether the FALLBACK is already in force, which is what bounds the
        // loop to one retry. It is not "the user supplied something": a user JQL
        // that the server rejects as unconstrained is exactly the case the fallback
        // exists for.
        let usedFallback = requested === '';
        for (;;) {
            const cloudId = await this.cloudId();
            let parsed;
            try {
                const content = await this.#call(MATCHERS.search, {
                    cloudId,
                    jql,
                    fields: ['summary', 'status', 'issuetype', 'priority', 'assignee', 'reporter', 'updated', 'created', 'project'],
                    maxResults: query.limit,
                }, query.timeoutMs);
                parsed = parseJson(content, 'Поиск тикетов');
            }
            catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                // R202: show the original JQL error; never silently hide older open issues.
                throw error;
            }
            const source = at(parsed, 'issues');
            const rawIssues = Array.isArray(source) ? source : [];
            const issues = [];
            for (const raw of rawIssues) {
                const issue = issueOf(raw, this.#site);
                if (issue !== undefined)
                    issues.push(issue);
            }
            return {
                issues,
                constrained: jql === fallback && requested !== fallback,
                jql,
                site: this.#site,
                cloudId,
                truncated: at(parsed, 'isLast') === false,
                limit: query.limit,
            };
        }
    }
    /** One issue with its description, for the drawer. */
    async detail(key, timeoutMs) {
        const cloudId = await this.cloudId();
        const content = await this.#call(MATCHERS.issue, { cloudId, issueIdOrKey: key, responseContentFormat: 'markdown' }, timeoutMs);
        const parsed = parseJson(content, `Чтение ${key}`);
        // `getJiraIssue` may answer with the issue directly or inside `issues`.
        const candidate = at(parsed, 'issues', '0') ?? parsed;
        const issue = issueOf(candidate, this.#site);
        if (issue === undefined)
            throw new BoardError('not-found', `Не удалось прочитать ${key}: содержимое`);
        return {
            issue,
            description: (textAt(candidate, 'fields', 'description') ?? '').trim(),
        };
    }
    /** The transitions the server currently offers on one issue. */
    async transitions(key, timeoutMs) {
        const cloudId = await this.cloudId();
        const content = await this.#call(MATCHERS.transitions, { cloudId, issueIdOrKey: key }, timeoutMs);
        const parsed = parseJson(content, `Чтение ${key}: доступные переходы`);
        const source = at(parsed, 'transitions');
        const list = Array.isArray(source) ? source : [];
        const out = [];
        for (const raw of list) {
            const id = textAt(raw, 'id');
            const name = textAt(raw, 'name');
            if (id === undefined || name === undefined)
                continue;
            out.push({
                id,
                name,
                toName: textAt(raw, 'to', 'name') ?? name,
                toCategoryKey: textAt(raw, 'to', 'statusCategory', 'key') ?? 'undefined',
            });
        }
        return out;
    }
    /**
     * Apply one transition.
     *
     * The id must have come from {@link transitions} for this same issue: the
     * panel never constructs one, because a transition id is only meaningful
     * inside the workflow state it was read from.
     */
    async transition(key, transitionId, timeoutMs) {
        const cloudId = await this.cloudId();
        await this.#call(MATCHERS.transition, { cloudId, issueIdOrKey: key, transition: { id: transitionId } }, timeoutMs);
    }
    /** Parameter names of one tool, from the schema the server listed. */
    #properties(pattern) {
        const rawName = this.#bridge.rawNameMatching(pattern);
        return rawName === undefined || typeof this.#bridge.inputPropertiesOf !== 'function'
            ? new Set()
            : this.#bridge.inputPropertiesOf(rawName);
    }
    /**
     * R360: add one Markdown comment (the task result) under the user's authorization.
     * The body field name follows the server schema; `commentBody` is the official one.
     */
    async comment(key, body, timeoutMs) {
        const cloudId = await this.cloudId();
        const properties = this.#properties(MATCHERS.comment);
        const field = ['commentBody', 'body', 'comment'].find((name) => properties.has(name)) ?? 'commentBody';
        const args = { cloudId, issueIdOrKey: key, [field]: body };
        if (properties.has('contentFormat'))
            args.contentFormat = 'markdown';
        await this.#call(MATCHERS.comment, args, timeoutMs);
    }
    /** R360: update summary and/or description; Markdown when the server accepts a format. */
    async edit(key, fields, timeoutMs) {
        const cloudId = await this.cloudId();
        const args = { cloudId, issueIdOrKey: key, fields };
        if (this.#properties(MATCHERS.edit).has('contentFormat'))
            args.contentFormat = 'markdown';
        await this.#call(MATCHERS.edit, args, timeoutMs);
    }
    /** Projects this authorization can see. */
    async projects(timeoutMs) {
        const cloudId = await this.cloudId();
        // Deliberately no `maxResults`: this tool caps it at 50, and the server's
        // own default is the page size it is willing to serve.
        const content = await this.#call(MATCHERS.projects, { cloudId }, timeoutMs);
        const parsed = parseJson(content, 'Чтение проектов');
        const source = at(parsed, 'values') ?? parsed;
        const list = Array.isArray(source) ? source : [];
        const out = [];
        for (const raw of list) {
            const key = textAt(raw, 'key');
            if (key === undefined)
                continue;
            out.push({ key, name: textAt(raw, 'name') ?? key });
        }
        return out.sort((a, b) => a.key.localeCompare(b.key));
    }
}
/** Build a board over the live bridge. */
export function createBoard(bridge) {
    return new JiraBoard(bridge);
}
