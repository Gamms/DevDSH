/**
 * dsh-skill-mcp-panel —— devPanelMcp Typert wire manifest。
 */
import { z } from "zod";
import { strictCodec } from "../codec.js";
import { mcpServerInputSchema } from "./model.js";
// devdsh-com115-mcp-status-r4: форма «Проверить» с некорректным адресом — без нормализации и без подмены строкой.
import { com115BadHttpForm, com115IsForm } from "./status.js";
const fiberPhaseSchema = z.enum(["pending", "loading", "active", "failed", "unloading"]).nullable();
const reconnectViewSchema = z.object({
    enabled: z.boolean(),
    initialDelayMs: z.number(),
    maxDelayMs: z.number(),
    maxAttempts: z.number()
});
export const mcpServerViewSchema = z.object({
    serverName: z.string(),
    transport: z.enum(["stdio", "streamable-http", "unknown"]),
    enabled: z.boolean(),
    entryId: z.string().optional(),
    command: z.string().optional(),
    args: z.array(z.string()).optional(),
    envKeys: z.array(z.string()),
    cwd: z.string().optional(),
    url: z.string().optional(),
    headerKeys: z.array(z.string()),
    toolCallTimeoutMs: z.number(),
    failOnStartupError: z.boolean(),
    reconnect: reconnectViewSchema,
    managed: z.boolean().default(true),
    fiberPhase: fiberPhaseSchema,
    toolCount: z.number().int().nonnegative(),
    // devdsh-com115-mcp-status-r4: состояние подключения и причина сбоя для карточки.
    connection: z.string().optional(),
    statusText: z.string().optional(),
    statusError: z.boolean().optional()
});
export const mcpListResultSchema = z.object({
    servers: z.array(mcpServerViewSchema),
    externalServers: z.array(mcpServerViewSchema),
    patch: z.object({
        path: z.string(),
        ok: z.boolean(),
        error: z.string().nullable()
    })
});
export const mcpSavePayloadSchema = z.object({
    input: mcpServerInputSchema,
    previousServerName: z.string().optional(),
    enabled: z.boolean().default(true)
});
export const mcpSaveResultSchema = z.object({
    server: mcpServerViewSchema,
    reconciled: z.boolean()
});
export const mcpRemovePayloadSchema = z.object({
    serverName: z.string()
});
export const mcpRemoveResultSchema = z.object({
    ok: z.boolean()
});
export const mcpSetEnabledPayloadSchema = z.object({
    serverName: z.string(),
    enabled: z.boolean()
});
export const mcpTestPayloadSchema = z.union([
    // devdsh-com115-mcp-status-r4: форма streamable-http с некорректным адресом проходит как есть — url не обрезается,
    // gateway ответит «Некорректный адрес» без чтения строк и без запроса.
    z.custom((value) => com115BadHttpForm(value)),
    mcpServerInputSchema,
    // Ссылка на строку — только без поля transport: форма не сводится к { serverName }.
    // entryId карточки выбирает конкретную строку.
    z.custom((value) => !com115IsForm(value)).pipe(z.object({ serverName: z.string(), entryId: z.string().optional() }))
]);
const mcpToolSchema = z.object({
    name: z.string(),
    description: z.string().optional()
});
export const mcpTestResultSchema = z.object({
    ok: z.boolean(),
    tools: z.array(mcpToolSchema),
    error: z.string().optional()
});
export const MCP_MANIFEST = {
    package: "dsh-skill-mcp-panel",
    face: "host",
    schemas: [],
    invocations: [
        {
            id: "dsh-skill-mcp-panel#devPanelMcp/list",
            service: "devPanelMcp",
            namespace: "devPanelMcp",
            method: "list",
            invocation: { kind: "direct" },
            parameters: [],
            result: strictCodec("dsh-skill-mcp-panel#McpListResult", mcpListResultSchema)
        },
        {
            id: "dsh-skill-mcp-panel#devPanelMcp/save",
            service: "devPanelMcp",
            namespace: "devPanelMcp",
            method: "save",
            invocation: { kind: "direct" },
            parameters: [
                { name: "payload", wire: "payload", source: "json", codec: strictCodec("dsh-skill-mcp-panel#McpSavePayload", mcpSavePayloadSchema) }
            ],
            result: strictCodec("dsh-skill-mcp-panel#McpSaveResult", mcpSaveResultSchema)
        },
        {
            id: "dsh-skill-mcp-panel#devPanelMcp/removeServer",
            service: "devPanelMcp",
            namespace: "devPanelMcp",
            method: "removeServer",
            invocation: { kind: "direct" },
            parameters: [
                { name: "payload", wire: "payload", source: "json", codec: strictCodec("dsh-skill-mcp-panel#McpRemovePayload", mcpRemovePayloadSchema) }
            ],
            result: strictCodec("dsh-skill-mcp-panel#McpRemoveResult", mcpRemoveResultSchema)
        },
        {
            id: "dsh-skill-mcp-panel#devPanelMcp/setEnabled",
            service: "devPanelMcp",
            namespace: "devPanelMcp",
            method: "setEnabled",
            invocation: { kind: "direct" },
            parameters: [
                { name: "payload", wire: "payload", source: "json", codec: strictCodec("dsh-skill-mcp-panel#McpSetEnabledPayload", mcpSetEnabledPayloadSchema) }
            ],
            result: strictCodec("dsh-skill-mcp-panel#McpSaveResult", mcpSaveResultSchema)
        },
        {
            id: "dsh-skill-mcp-panel#devPanelMcp/test",
            service: "devPanelMcp",
            namespace: "devPanelMcp",
            method: "test",
            invocation: { kind: "direct" },
            parameters: [
                { name: "payload", wire: "payload", source: "json", codec: strictCodec("dsh-skill-mcp-panel#McpTestPayload", mcpTestPayloadSchema) }
            ],
            result: strictCodec("dsh-skill-mcp-panel#McpTestResult", mcpTestResultSchema)
        },
        {
            id: "dsh-skill-mcp-panel#devPanelMcp/reload",
            service: "devPanelMcp",
            namespace: "devPanelMcp",
            method: "reload",
            invocation: { kind: "direct" },
            parameters: [],
            result: strictCodec("dsh-skill-mcp-panel#McpListResult", mcpListResultSchema)
        }
    ],
    model: { services: [], events: [], objects: [] }
};
