/**
 * dsh-skill-mcp-panel —— MCP 行运行时状态读取（loader entry + 工具计数）。
 */
const FIBER_PHASE = {
    0: "pending",
    1: "loading",
    2: "active",
    3: "failed",
    4: null,
    5: "unloading"
};
export function fiberPhaseOf(state) {
    if (typeof state !== "number")
        return null;
    const phase = FIBER_PHASE[state];
    return phase === undefined ? null : phase;
}
export function getLoaderEntry(ctx, id) {
    const loader = ctx.loader;
    if (loader === undefined || typeof loader.entries !== "function")
        return undefined;
    // devdsh-com115-mcp-status-r4: сначала точный id; строки патча профиля загрузчик ядра 0.2.2 хранит
    // как include:<id> — строки с другими префиксами (группы, команды) этой строкой не считаются.
    const included = "include:" + id;
    let profileEntry;
    for (const entry of loader.entries()) {
        if (entry.id === id)
            return entry;
        if (profileEntry === undefined && entry.id === included)
            profileEntry = entry;
    }
    return profileEntry;
}
export function loaderEntries(ctx) {
    const loader = ctx.loader;
    if (loader === undefined || typeof loader.entries !== "function")
        return [];
    return [...loader.entries()];
}
export function mcpToolCount(ctx, serverName) {
    const tools = ctx.tools;
    if (tools === undefined || typeof tools.schemas !== "function")
        return 0;
    const prefix = `mcp__${serverName}__`;
    const schemas = tools.schemas();
    return Array.isArray(schemas) ? schemas.filter((schema) => typeof schema?.name === "string" && schema.name.startsWith(prefix)).length : 0;
}
// devdsh-com115-mcp-status-r4: состояние подключения профильной строки MCP и причина сбоя (COM-115).
const COM115_NAME_HINT = "Имя сервера допускает латиницу, цифры, _ и - (до 32 символов).";
// Поле с секретом в тексте ошибки или в теле ответа: «X-API-Key: …», "token":"…", password=….
const COM115_SECRET_FIELD = /((?:proxy-)?authorization|set-cookie|cookie|x-api-key|api[-_]?key|apikey|x-[a-z0-9-]*(?:key|token|secret|auth)[a-z0-9-]*|(?:access|refresh|id)[-_]?token|token|client[-_]?secret|secret|password|passwd)(["']?\s*[:=]\s*["']?)(?!\*\*\*)[^\s"',;&}<>]+/giu;
const COM115_SECRET_ARG = /^--?[\w-]*(?:token|key|secret|password|passwd|auth)[\w-]*$/iu;
// Значения строки, которые нельзя показывать: заголовки, env, секретные аргументы,
// учётные данные и параметры адреса.
export function com115Secrets(config) {
    const found = new Set();
    const add = (value) => {
        if (typeof value !== "string")
            return;
        const text = value.trim();
        if (text.length >= 4)
            found.add(text);
        const scheme = /^[A-Za-z][\w-]*\s+(\S{4,})$/u.exec(text);
        if (scheme !== null)
            found.add(scheme[1]);
        try {
            const decoded = decodeURIComponent(text).trim();
            if (decoded !== text && decoded.length >= 4)
                found.add(decoded);
        }
        catch {
            // не URL-кодировка
        }
    };
    if (config === null || typeof config !== "object" || Array.isArray(config))
        return [];
    for (const group of [config.headers, config.env]) {
        if (group !== null && typeof group === "object" && !Array.isArray(group))
            for (const value of Object.values(group))
                add(value);
    }
    if (Array.isArray(config.args)) {
        config.args.forEach((arg, index) => {
            if (typeof arg !== "string")
                return;
            const at = arg.indexOf("=");
            if (at > 0 && COM115_SECRET_ARG.test(arg.slice(0, at)))
                add(arg.slice(at + 1));
            else if (COM115_SECRET_ARG.test(arg))
                add(config.args[index + 1]);
        });
    }
    if (typeof config.url === "string" && config.url.trim() !== "") {
        const url = com115HttpUrl(config.url);
        if (url !== undefined) {
            add(url.username);
            add(url.password);
            for (const part of (url.search.slice(1) + "&" + url.hash.slice(1)).split("&")) {
                const at = part.indexOf("=");
                if (at >= 0)
                    add(part.slice(at + 1));
            }
        }
        else {
            // Некорректный адрес скрывается целиком, вместе с похожими на логин, пароль и фрагмент частями.
            const raw = config.url.trim();
            add(raw);
            const at = raw.lastIndexOf("@");
            if (at > 0) {
                add(raw.slice(0, at));
                for (const part of raw.slice(0, at).split(/[:/]/u))
                    add(part);
            }
            const hash = raw.indexOf("#");
            if (hash >= 0)
                add(raw.slice(hash + 1));
        }
    }
    return [...found].sort((left, right) => right.length - left.length);
}
// Адрес streamable-http: строка буквально начинается с http:// или https:// и имени сервера,
// без пробелов и обратных косых черт. Разбор URL сам исправляет «http:/host», «http:\\host»
// и пробелы по краям — такие адреса считаются некорректными, а не молча исправленными.
function com115HttpUrl(value) {
    if (typeof value !== "string" || !/^https?:\/\/[^\s\/\\?#]/iu.test(value) || /[\s\\]/u.test(value))
        return undefined;
    try {
        const url = new URL(value);
        return (url.protocol === "http:" || url.protocol === "https:") && url.hostname !== "" ? url : undefined;
    }
    catch {
        return undefined;
    }
}
// Строка streamable-http с некорректным, пустым или отсутствующим адресом. Адрес-шаблон
// ${credential:…} при expandTemplates подставляет ядро — его здесь не оцениваем.
export function com115BadUrl(config) {
    if (config === null || typeof config !== "object" || config.transport !== "streamable-http")
        return false;
    if (config.expandTemplates === true && typeof config.url === "string" && config.url.includes("$" + "{credential:"))
        return false;
    return com115HttpUrl(config.url) === undefined;
}
export const COM115_BAD_URL = "Некорректный адрес: нужен адрес http:// или https://.";
// Форма «Проверить» без сохранённой строки — объект с полем transport.
export function com115IsForm(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value) && "transport" in value;
}
// Форма streamable-http с некорректным, пустым или отсутствующим адресом — по исходной строке,
// до разбора схемой (zod обрезает пробелы в url). Шаблоны в форме не подставляются,
// поэтому expandTemplates здесь не учитывается.
export function com115BadHttpForm(value) {
    return com115IsForm(value) && value.transport === "streamable-http" && com115HttpUrl(value.url) === undefined;
}
// Безопасный текст для панели: известные значения строки, учётные данные в адресах,
// параметры адресов, схемы авторизации и поля-секреты заменяются на ***.
export function com115Text(value, secrets = []) {
    let text = String(value ?? "");
    for (const secret of secrets)
        text = text.split(secret).join("***");
    return text
        // SDK MCP вставляет в эту ошибку произвольное тело HTTP-ответа сервера — оно не показывается.
        .replace(/(Error POSTing to endpoint(?: \(HTTP \d+\))?):[\s\S]*$/u, "$1: (тело ответа сервера скрыто)")
        // Cookie: значение целиком, со всеми парами.
        .replace(/\b((?:set-)?cookie)(["']?\s*[:=]\s*)(?:"[^"\r\n]*"?|'[^'\r\n]*'?|[^\r\n]*)/giu, "$1$2***")
        .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s\/?#@]+@/giu, "$1***@")
        .replace(/([?&#][^\s=&#?]+=)(?!\*\*\*)[^&\s#"'<>]+/gu, "$1***")
        .replace(/\b(Bearer|Basic|Token|Digest|Negotiate)\s+(?!\*\*\*)[^\s"',;]+/giu, "$1 ***")
        .replace(COM115_SECRET_FIELD, "$1$2***")
        .replace(/[\u0000-\u001f\u007f]+/gu, " ")
        .replace(/\s+/gu, " ")
        .trim()
        .slice(0, 600);
}
// Адрес без учётных данных, значений параметров и фрагмента; некорректный адрес не показывается.
export function com115SafeUrl(value) {
    if (typeof value !== "string" || value === "")
        return undefined;
    const url = com115HttpUrl(value);
    if (url === undefined)
        return undefined;
    const keys = [...new Set(url.searchParams.keys())];
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.href + (keys.length > 0 ? "?" + keys.map((key) => encodeURIComponent(key) + "=***").join("&") : "");
}
// Результат «Проверить» без секретов (второй рубеж после com115ProbeError).
export function com115SafeProbe(result, config) {
    if (result === null || typeof result !== "object" || result.ok === true || result.error === undefined)
        return result;
    return { ...result, error: com115Text(result.error, com115Secrets(config)) };
}
// Строка с expandTemplates: шаблоны учётных данных подставляет только ядро DSH,
// ручная проверка отправила бы их буквально и получила бы ложную ошибку авторизации.
export function com115TemplateProbe() {
    return { ok: false, tools: [], error: "Ручная проверка недоступна: в строке включён expandTemplates, а шаблоны $" + "{credential:…} подставляет только ядро DSH при запуске. Состояние подключения показано в карточке; после изменения строки перезапустите DSH." };
}
// Некорректная конфигурация — без значений полей.
export function com115ConfigError(error, config) {
    if (com115BadUrl(config))
        return COM115_BAD_URL;
    const fields = Array.isArray(error?.issues) ? [...new Set(error.issues.map((issue) => Array.isArray(issue?.path) ? issue.path.join(".") : "").filter((path) => /^[\w.-]{1,60}$/u.test(path)))] : [];
    return "Некорректная конфигурация строки" + (fields.length > 0 ? " (поля: " + fields.join(", ") + ")" : "") + ".";
}
const COM115_NET = {
    ECONNREFUSED: "сервер не принимает подключения — проверьте адрес, порт и что сервер запущен",
    ENOTFOUND: "имя сервера не найдено — проверьте адрес",
    EAI_AGAIN: "имя сервера временно не разрешается",
    ETIMEDOUT: "сервер не ответил вовремя",
    UND_ERR_CONNECT_TIMEOUT: "сервер не ответил вовремя",
    ECONNRESET: "сервер разорвал соединение",
    UND_ERR_SOCKET: "сервер разорвал соединение",
    EHOSTUNREACH: "сервер недоступен по сети",
    ENETUNREACH: "сеть недоступна",
    ENOENT: "команда не найдена — проверьте command и PATH",
    EACCES: "нет прав на запуск команды",
    ERR_INVALID_URL: "некорректный адрес"
};
function com115HttpHint(code) {
    if (code === 401 || code === 403)
        return " Сервер требует авторизацию: проверьте headers (Authorization).";
    if (code === 404)
        return " Проверьте путь в адресе.";
    if (code === 405 || code === 406 || code === 415)
        return " По этому адресу сервер не принимает запросы MCP (Streamable HTTP).";
    if (code >= 500)
        return " Ошибка на стороне сервера MCP — смотрите его журнал.";
    return "";
}
// Ошибка «Проверить» без текста от сервера: этап запроса, HTTP-код или код ошибки и подсказка.
// SDK MCP вставляет в сообщение тело HTTP-ответа и текст ошибки сервера — их в карточку не передаём.
// devdsh-com562-tools-capability-r1: ядро DSH запрашивает tools/list только у сервера с capabilities.tools в ответе initialize.
export const COM562_ZERO_TOOLS = "Подключено, но сервер не передал ни одного инструмента. Частая причина — в ответе initialize нет capabilities.tools: тогда ядро DSH не запрашивает tools/list. Нажмите «Проверить», проверка назовёт причину.";
export function com562NoToolsCapability(count) {
    return "Этап initialize: в ответе сервера нет capabilities.tools. Ядро DSH по протоколу MCP запрашивает инструменты только у сервера с этой возможностью, поэтому в чате их не будет" + (count > 0 ? " (инструментов в tools/list: " + count + ")" : "") + ". Нужно, чтобы initialize возвращал \"capabilities\": {\"tools\": {}}; после исправления перезапустите DSH.";
}
export function com115ProbeError(error, stage, aborted, timeoutMs) {
    const where = "Этап " + stage + ": ";
    if (aborted)
        return where + "превышено время ожидания (" + timeoutMs + " мс).";
    const chain = [];
    for (let current = error; current !== undefined && current !== null && chain.length < 6 && !chain.includes(current); current = current instanceof Error ? current.cause : undefined)
        chain.push(current);
    const http = chain.find((item) => item instanceof Error && typeof item.code === "number" && item.message.startsWith("Streamable HTTP error:"));
    if (http !== undefined)
        return http.code > 0 ? where + "сервер ответил HTTP " + http.code + "." + com115HttpHint(http.code) : where + "сервер вернул ответ неподдерживаемого типа (нужен application/json или text/event-stream).";
    const rpc = chain.find((item) => item instanceof Error && item.name === "McpError" && Number.isInteger(item.code));
    if (rpc !== undefined)
        return where + "сервер вернул ошибку JSON-RPC " + rpc.code + (rpc.code === -32000 ? " (соединение закрыто)" : rpc.code === -32001 ? " (истекло время запроса)" : "") + ".";
    if (chain.some((item) => item?.constructor?.name === "UnauthorizedError"))
        return where + "сервер требует авторизацию." + com115HttpHint(401);
    const code = chain.map((item) => item?.code).find((value) => typeof value === "string" && /^[A-Z][A-Z0-9_]{2,40}$/u.test(value));
    if (code !== undefined)
        return where + (COM115_NET[code] ?? (/CERT|TLS|SSL|SIGNATURE/u.test(code) ? "ошибка TLS-сертификата" : "сетевая ошибка")) + " (" + code + ").";
    const name = error instanceof Error && /^[A-Za-z]{1,40}$/u.test(error.name) ? error.name : "Error";
    return where + "подключение не удалось (" + name + "). Подробности — в журнале сервера MCP.";
}
// Ошибка и её цепочка Error.cause: failOnStartupError оборачивает исходную причину.
function com115Chain(error) {
    const parts = [];
    const seen = new Set();
    for (let current = error; current !== undefined && current !== null && !seen.has(current) && parts.length < 6; current = current instanceof Error ? current.cause : undefined) {
        seen.add(current);
        const text = current instanceof Error ? current.message || (typeof current.code === "string" ? current.code : current.name) : String(current);
        if (text !== "" && !parts.includes(text))
            parts.push(text);
    }
    return parts.join(", причина: ");
}
// Частые причины — с подсказкой, что исправить на стороне сервера или в строке.
function com115Hint(reason, config) {
    if (/require a credentials provider/u.test(reason))
        return " Ядро DSH не нашло хранилище учётных данных при запуске строки, поэтому шаблоны $" + "{credential:…} не подставлены. Укажите значение в headers напрямую и уберите expandTemplates, затем перезапустите DSH.";
    if (config?.expandTemplates === true)
        return " Проверьте шаблоны $" + "{credential:…} и учётные данные строки, затем перезапустите DSH; ручная проверка для строки с expandTemplates недоступна.";
    if (/answered the probe with HTTP 5\d\d/u.test(reason))
        return " Сервер ответил ошибкой на служебный запрос server/discover, с которого ядро DSH начинает подключение; initialize при этом может работать, поэтому «Проверить» бывает успешной. Сервер должен отвечать на неизвестный метод ошибкой JSON-RPC -32601 либо HTTP 400/404. После исправления перезапустите DSH.";
    if (/HTTP 40[13]|requires authorization|denied access/u.test(reason))
        return " Сервер требует авторизацию: проверьте headers (Authorization). Переменные окружения в cordis.patch.yml не подставляются. После исправления перезапустите DSH.";
    return " Нажмите «Проверить», исправьте адрес или доступ и перезапустите DSH.";
}
export async function mcpConnectionView(entry, enabled, invalidName, config) {
    if (!enabled)
        return {};
    if (entry === undefined)
        return { connection: "not-loaded", statusError: true, statusText: (invalidName ? "Строка не запущена. " + COM115_NAME_HINT + " " : "Строка не загружена: её нет в работающей конфигурации DSH. ") + "Поставьте insert на верхний уровень profiles/desktop/cordis.patch.yml, без id группы, и перезапустите DSH." };
    const fiber = entry.fiber;
    if (fiber === undefined)
        return { connection: "not-loaded", statusError: true, statusText: "Плагин строки не запущен. Перезапустите DSH; если не поможет — откройте «Настройки → Плагины»." };
    const secrets = com115Secrets(config);
    if (fiber.state === 3) {
        let failure;
        try {
            await fiber.await();
        }
        catch (error) {
            failure = error;
        }
        const details = com115Text(com115Chain(failure), secrets);
        if (invalidName)
            return { connection: "failed", statusError: true, statusText: "Не запустился: недопустимое имя сервера. " + COM115_NAME_HINT + (details ? " Подробности: " + details : "") };
        return { connection: "failed", statusError: true, statusText: "Не запустился" + (details ? ": " + details : "") + "." + com115Hint(details, config) };
    }
    let status;
    try {
        const plugin = await entry.parent.tree.import(entry.options.name);
        status = plugin?.connectionStatusOf?.(fiber)?.current?.();
    }
    catch {
        status = undefined;
    }
    if (status === undefined || status === null)
        return {};
    const reason = status.lastError ? com115Text(typeof status.lastError === "string" ? status.lastError : com115Chain(status.lastError), secrets) : "";
    switch (status.state) {
        case "connected":
            // devdsh-com562-tools-capability-r1: подключение без единого инструмента — с подсказкой, а не просто «подключено».
            return status.toolCount === 0 ? { connection: "connected", statusError: true, statusText: COM562_ZERO_TOOLS } : { connection: "connected" };
        case "connecting":
            return { connection: "connecting", statusText: status.attempt > 0 ? "Повторное подключение…" : "Подключается…" };
        case "reconnecting":
            return { connection: "reconnecting", statusError: true, statusText: "Нет подключения" + (reason ? ": " + reason : "") + ". Повтор " + status.attempt + " из " + status.maxAttempts + "." + com115Hint(reason, config) };
        case "waiting-credentials":
            return { connection: "waiting-credentials", statusError: true, statusText: "Ожидает учётные данные" + (reason ? ": " + reason : "") + "." };
        case "failed":
            return { connection: "failed", statusError: true, statusText: (status.reason === "gave-up" ? "Подключение прекращено после всех попыток" : status.reason === "unclosed-generation" ? "Прежнее подключение не закрыто, перезапустите DSH" : "Подключение не удалось") + (reason ? ": " + reason : "") + "." + com115Hint(reason, config) };
        case "closed":
            return { connection: "closed", statusError: true, statusText: "Подключение закрыто." };
        default:
            return { connection: String(status.state ?? "") };
    }
}
const delay = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
/**
 * 写入 patch 后轮询 loader，直到 entry 满足 predicate 或超时。
 * 默认 3s；每 200ms 查一次。
 */
export async function waitForLoaderState(ctx, id, predicate, timeoutMs = 3000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
        const entry = getLoaderEntry(ctx, id);
        if (entry !== undefined && predicate(entry))
            return true;
        if (entry === undefined && predicate(undefined))
            return true;
        await delay(200);
    }
    return false;
}
