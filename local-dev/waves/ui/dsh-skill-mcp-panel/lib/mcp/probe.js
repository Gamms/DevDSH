/**
 * dsh-skill-mcp-panel —— MCP 临时连接探针。
 *
 * 不写 patch、不注册 DSH 工具；Web“测试连接”与 `dsh-panel mcp test` 共用。
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { scrubbedParentEnv } from "@deepseek-ai/dsh-subprocess";
import { mcpServerInputSchema } from "./model.js";
// devdsh-com115-mcp-status-r4: текст ошибки «Проверить» — этап запроса и HTTP-код, без тела ответа и текста сервера.
import { COM115_BAD_URL, com115BadHttpForm, com115ConfigError, com115ProbeError } from "./status.js";
// devdsh-com562-tools-capability-r1: результат «Проверить» совпадает с ядром DSH для сервера без capabilities.tools.
import { com562NoToolsCapability } from "./status.js";
const PROBE_TIMEOUT_MS = 15000;
function stringMap(value) {
    const out = {};
    for (const [key, item] of Object.entries(value ?? {}))
        if (typeof item === "string")
            out[key] = item;
    return out;
}
function createTransport(input) {
    if (input.transport === "stdio") {
        return new StdioClientTransport({
            command: input.command,
            args: input.args,
            env: {
                ...scrubbedParentEnv(),
                ...stringMap(input.env)
            },
            cwd: input.cwd === "" ? undefined : input.cwd
        });
    }
    return new StreamableHTTPClientTransport(new URL(input.url), {
        requestInit: { headers: stringMap(input.headers) }
    });
}
export async function probeMcpServer(raw, timeoutMs = PROBE_TIMEOUT_MS) {
    // Адрес кроме http:// и https:// — по исходной строке, до разбора схемой (она обрезает пробелы):
    // без запроса и без исходной строки в ответе.
    if (com115BadHttpForm(raw))
        return { ok: false, tools: [], error: COM115_BAD_URL };
    let input;
    try {
        input = mcpServerInputSchema.parse(raw);
    }
    catch (error) {
        return { ok: false, tools: [], error: com115ConfigError(error, raw) };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const client = new Client({ name: "dsh-skill-mcp-panel", version: "2.0.0" });
    let transport;
    let stage = "initialize";
    let declaresTools = true;
    try {
        transport = createTransport(input);
        await raceWithAbort(client.connect(transport), controller.signal);
        // SDK 1.x отправляет tools/list и без capabilities.tools, ядро DSH (SDK 2.x) — нет.
        declaresTools = client.getServerCapabilities()?.tools !== undefined;
        stage = "tools/list";
        const tools = [];
        let cursor;
        do {
            const page = await client.listTools(cursor === undefined ? undefined : { cursor }, { signal: controller.signal });
            for (const tool of page.tools) {
                tools.push({
                    name: typeof tool.name === "string" ? tool.name : String(tool.name),
                    ...(typeof tool.description === "string" ? { description: tool.description } : {})
                });
            }
            cursor = page.nextCursor;
        } while (cursor !== undefined && cursor !== "");
        if (!declaresTools)
            return { ok: false, tools: [], error: com562NoToolsCapability(tools.length) };
        return { ok: true, tools };
    }
    catch (error) {
        if (stage === "tools/list" && !declaresTools && !controller.signal.aborted)
            return { ok: false, tools: [], error: com562NoToolsCapability(0) };
        return { ok: false, tools: [], error: com115ProbeError(error, stage, controller.signal.aborted, timeoutMs) };
    }
    finally {
        clearTimeout(timer);
        await Promise.allSettled([client.close().catch(() => { }), transport?.close().catch(() => { })]);
    }
}
async function raceWithAbort(promise, signal) {
    if (signal.aborted)
        return Promise.reject(new Error("aborted"));
    return new Promise((resolvePromise, rejectPromise) => {
        const onAbort = () => rejectPromise(new Error("aborted"));
        signal.addEventListener("abort", onAbort, { once: true });
        promise.then((value) => {
            signal.removeEventListener("abort", onAbort);
            resolvePromise(value);
        }, (error) => {
            signal.removeEventListener("abort", onAbort);
            rejectPromise(error);
        });
    });
}
