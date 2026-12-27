/**
 * dsh-skill-mcp-panel —— MCP 宿主服务（devPanelMcp）。
 */
import { TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { MCP_PLUGIN_NAME, extractManagedRows, listMcpPatchRows, readPatchFile, writeManagedRows } from "../patch-editor.js";
import { applyServerEdit, inputFromPatchRow, patchRowToView, serverNameFromRowId } from "./model.js";
import { mcpRemovePayloadSchema, mcpSavePayloadSchema, mcpSetEnabledPayloadSchema, mcpTestPayloadSchema } from "./wire.js";
import { COM115_BAD_URL, com115BadHttpForm, com115BadUrl, com115ConfigError, com115SafeProbe, com115SafeUrl, com115TemplateProbe, fiberPhaseOf, getLoaderEntry, mcpConnectionView, mcpToolCount, waitForLoaderState } from "./status.js";
// devdsh-com115-mcp-status-r4: адрес внешней строки — без учётных данных; некорректный адрес не показывается, вместо него — причина.
function com115ShownUrl(view) {
    if (view.url === undefined)
        return view;
    const { url, ...rest } = view;
    const safe = com115SafeUrl(url);
    return safe === undefined ? rest : { ...rest, url: safe };
}
function com115MarkBadUrl(view, config) {
    if (!com115BadUrl(config))
        return view;
    // Причина одна для списка и «Проверить»; советы про insert и про «Проверить» здесь не к месту.
    return { ...view, statusError: true, statusText: COM115_BAD_URL + " Исправьте url строки и перезапустите DSH." };
}
// devdsh-com115-mcp-status-r4: строка с недопустимой конфигурацией тоже видна в списке, с причиной; адрес — без учётных данных.
function com115InvalidRowView(row, entry) {
    const config = row.config !== null && typeof row.config === "object" && !Array.isArray(row.config) ? row.config : {};
    const transport = config.transport === "stdio" ? "stdio" : config.transport === "streamable-http" ? "streamable-http" : "unknown";
    const url = transport === "streamable-http" ? com115SafeUrl(config.url) : undefined;
    return {
        serverName: String(config.serverName ?? row.id ?? "?").slice(0, 80),
        transport,
        enabled: row.disabled !== true,
        ...(typeof row.id === "string" ? { entryId: row.id } : {}),
        ...(url !== undefined ? { url } : {}),
        envKeys: [],
        headerKeys: [],
        toolCallTimeoutMs: 60000,
        failOnStartupError: config.failOnStartupError === true,
        reconnect: { enabled: true, initialDelayMs: 500, maxDelayMs: 30000, maxAttempts: 10 },
        managed: false,
        fiberPhase: fiberPhaseOf(entry?.fiber?.state),
        toolCount: 0
    };
}
import { probeMcpServer } from "./probe.js";
function stripUndefined(value) {
    if (Array.isArray(value))
        return value.map((item) => stripUndefined(item));
    if (value !== null && typeof value === "object") {
        const out = {};
        for (const [key, item] of Object.entries(value)) {
            if (item === undefined)
                continue;
            out[key] = stripUndefined(item);
        }
        return out;
    }
    return value;
}
const MANAGED_ROW_IDS = new Set();
function isManagedRow(row) {
    return typeof row.id === "string" && row.id.startsWith("panel-mcp-");
}
export class McpManagerGateway extends TypertRemoteService {
    constructor(ctx) {
        super(ctx, "devPanelMcp");
    }
    get C() {
        return this.ctx;
    }
    patchPath() {
        const base = this.C.baseUrl;
        if (typeof base === "string" && base.length > 0) {
            try {
                const url = new URL(base);
                if (url.protocol === "file:")
                    return join(fileURLToPath(url), "cordis.patch.yml");
            }
            catch {
                // fall through to package-location fallback
            }
        }
        const packageDir = fileURLToPath(new URL("../../", import.meta.url));
        return join(resolve(packageDir, "../.."), "cordis.patch.yml");
    }
    async readRows() {
        const path = this.patchPath();
        const raw = await readPatchFile(path);
        const managed = extractManagedRows(raw);
        const allMcp = listMcpPatchRows(raw);
        const managedIds = new Set(managed.map((row) => row.id).filter((id) => typeof id === "string"));
        const external = allMcp.filter((row) => typeof row.id === "string" && !managedIds.has(row.id));
        return { path, raw, managed, external };
    }
    decorate(row, managed, entry, enabled) {
        const view = patchRowToView(row);
        if (view === undefined)
            return undefined;
        const fiberPhase = fiberPhaseOf(entry?.fiber?.state);
        return stripUndefined({
            ...view,
            enabled,
            managed,
            fiberPhase,
            toolCount: enabled ? mcpToolCount(this.C, view.serverName) : 0
        });
    }
    async list() {
        let patch = { path: this.patchPath(), ok: false, error: null };
        try {
            const { path, managed, external } = await this.readRows();
            patch = { path, ok: true, error: null };
            const servers = [];
            for (const row of managed) {
                const entry = typeof row.id === "string" ? getLoaderEntry(this.C, row.id) : undefined;
                const view = this.decorate(row, true, entry, row.disabled !== true);
                if (view !== undefined)
                    servers.push({ ...view, ...(await mcpConnectionView(entry, view.enabled, false, row.config)) });
            }
            const externalServers = [];
            for (const row of external) {
                const entry = typeof row.id === "string" ? getLoaderEntry(this.C, row.id) : undefined;
                const view = this.decorate(row, false, entry, row.disabled !== true);
                const shown = view === undefined ? com115InvalidRowView(row, entry) : com115ShownUrl(view);
                externalServers.push(com115MarkBadUrl({ ...shown, ...(await mcpConnectionView(entry, shown.enabled, view === undefined, row.config)) }, row.config));
            }
            return { servers, externalServers, patch };
        }
        catch (error) {
            return { servers: [], externalServers: [], patch: { ...patch, error: error instanceof Error ? error.message : String(error) } };
        }
    }
    findRowByServerName(rows, serverName) {
        return rows.find((row) => serverNameFromRowId(row.id) === serverName || (row.config?.serverName === serverName && isManagedRow(row)));
    }
    configInputFromRow(row) {
        return inputFromPatchRow(row);
    }
    async save(rawPayload) {
        const payload = mcpSavePayloadSchema.parse(rawPayload);
        const input = payload.input;
        const previousName = payload.previousServerName ?? input.serverName;
        const { managed, external } = await this.readRows();
        for (const row of external) {
            const name = row.config?.serverName;
            if (name === input.serverName)
                throw new Error('serverName "' + input.serverName + '" 已被 cordis.patch.yml 中的外部 MCP 行占用，请在文件中手动处理');
        }
        for (const row of managed) {
            const name = row.config?.serverName;
            if (name === input.serverName && serverNameFromRowId(row.id) !== previousName) {
                throw new Error('serverName "' + input.serverName + '" 已存在（受管行 ' + String(row.id) + "）");
            }
        }
        const previous = managed.find((row) => serverNameFromRowId(row.id) === previousName || row.config?.serverName === previousName);
        if (payload.previousServerName !== undefined && previous === undefined) {
            throw new Error('要编辑的 MCP 行不存在："' + previousName + '"');
        }
        const enabled = previous !== undefined ? previous.disabled !== true : payload.enabled;
        const nextRow = applyServerEdit(previous, input, enabled);
        const nextRows = managed.filter((row) => serverNameFromRowId(row.id) !== previousName && row.config?.serverName !== previousName);
        nextRows.push(nextRow);
        nextRows.sort((a, b) => String(a.config?.serverName ?? "").localeCompare(String(b.config?.serverName ?? "")));
        await writeManagedRows(this.patchPath(), nextRows);
        const reconciled = enabled
            ? await waitForLoaderState(this.C, nextRow.id, (entry) => entry !== undefined && entry.disabled !== true)
            : await waitForLoaderState(this.C, nextRow.id, (entry) => entry !== undefined && entry.disabled === true);
        const entry = getLoaderEntry(this.C, nextRow.id);
        const server = this.decorate(nextRow, true, entry, enabled);
        if (server === undefined)
            throw new Error("写入成功但生成的 MCP 行无效");
        return { server, reconciled };
    }
    async removeServer(rawPayload) {
        const payload = mcpRemovePayloadSchema.parse(rawPayload);
        const { managed } = await this.readRows();
        const row = managed.find((candidate) => serverNameFromRowId(candidate.id) === payload.serverName || candidate.config?.serverName === payload.serverName);
        if (row === undefined) {
            throw new Error('MCP 行 "' + payload.serverName + '" 不存在或不是面板受管行（外部行请在 cordis.patch.yml 中手动删除）');
        }
        const nextRows = managed.filter((candidate) => candidate !== row);
        await writeManagedRows(this.patchPath(), nextRows);
        const reconciled = await waitForLoaderState(this.C, row.id, (entry) => entry === undefined);
        return { ok: true, reconciled };
    }
    async setEnabled(rawPayload) {
        const payload = mcpSetEnabledPayloadSchema.parse(rawPayload);
        const { managed } = await this.readRows();
        const row = managed.find((candidate) => serverNameFromRowId(candidate.id) === payload.serverName || candidate.config?.serverName === payload.serverName);
        if (row === undefined)
            throw new Error('MCP 行 "' + payload.serverName + '" 不存在或不是面板受管行');
        row.disabled = !payload.enabled;
        await writeManagedRows(this.patchPath(), managed);
        const reconciled = payload.enabled
            ? await waitForLoaderState(this.C, row.id, (entry) => entry !== undefined && entry.disabled !== true)
            : await waitForLoaderState(this.C, row.id, (entry) => entry !== undefined && entry.disabled === true);
        const entry = getLoaderEntry(this.C, row.id);
        const server = this.decorate(row, true, entry, payload.enabled);
        if (server === undefined)
            throw new Error("写入成功但生成的 MCP 行无效");
        return { server, reconciled };
    }
    async test(rawPayload) {
        // devdsh-com115-mcp-status-r4: форма с некорректным адресом — до разбора схемой (она обрезает пробелы в url)
        // и до чтения строк: «Некорректный адрес», без запроса.
        if (com115BadHttpForm(rawPayload))
            return { ok: false, tools: [], error: COM115_BAD_URL };
        const payload = mcpTestPayloadSchema.parse(rawPayload);
        if (payload !== null && typeof payload === "object" && !("transport" in payload) && "serverName" in payload) {
            const { managed, external } = await this.readRows();
            // devdsh-com115-mcp-status-r4: строку выбирает entryId карточки; без него — только однозначное serverName.
            const rows = [...managed, ...external];
            let row;
            if (typeof payload.entryId === "string") {
                row = rows.find((candidate) => candidate.id === payload.entryId);
                if (row === undefined)
                    throw new Error('Строки MCP "' + payload.entryId + '" нет в cordis.patch.yml. Обновите список.');
            }
            else {
                const matches = rows.filter((candidate) => candidate.config?.serverName === payload.serverName || serverNameFromRowId(candidate.id) === payload.serverName);
                if (matches.length > 1)
                    throw new Error('Несколько строк MCP с serverName "' + String(payload.serverName) + '": проверка неоднозначна. Укажите entryId строки.');
                row = matches[0];
            }
            if (row === undefined)
                throw new Error('MCP 行 "' + String(payload.serverName) + '" 不存在');
            // devdsh-com115-mcp-status-r4: тот же критерий адреса, что и в списке, — до expandTemplates, без разбора строки
            // и без запроса; адрес-шаблон ${credential:…} при expandTemplates com115BadUrl не отклоняет.
            if (com115BadUrl(row.config))
                return { ok: false, tools: [], error: COM115_BAD_URL };
            // Шаблоны учётных данных подставляет только ядро — до сетевого запроса.
            if (row.config?.expandTemplates === true)
                return com115TemplateProbe();
            let input;
            try {
                input = this.configInputFromRow(row);
            }
            catch (error) {
                return { ok: false, tools: [], error: com115ConfigError(error, row.config) };
            }
            return com115SafeProbe(await probeMcpServer(input), row.config);
        }
        return com115SafeProbe(await probeMcpServer(payload), payload);
    }
    reload() {
        return this.list();
    }
}
// 供 CLI 复用：判断一个 patch 行是否由面板管理。
export { MANAGED_ROW_IDS, isManagedRow, MCP_PLUGIN_NAME };
