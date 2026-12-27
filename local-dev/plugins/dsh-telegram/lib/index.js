/**
 * Telegram bridge plugin: relays Telegram private chats to DSH sessions
 * through Bot API long polling. Sessions are created, resumed, and switched
 * between models through the Session Controller, so they behave exactly like
 * Web-created sessions and remain visible in the Web UI.
 *
 * @module telegram
 */
import Schema from '@deepseek-ai/schemastery';
import { TelegramBridge } from './bridge.js';
export * from './bridge.js';
export * from './client.js';
export const name = 'telegram';
export const inject = ['agents', 'attachments', 'llm', 'modelController', 'sessionController', 'systemPrompt', 'workspaceRegistry'];
export const Config = Schema.object({
    token: Schema.string().role('secret').default(''),
    allowedUserIds: Schema.array(Schema.natural().min(1)).default([]),
    allowAllUsers: Schema.boolean(),
    preset: Schema.string().min(1),
    pollingTimeoutSec: Schema.natural().min(1).default(30),
    panelMode: Schema.union(['auto', 'widget', 'keyboard']).default('keyboard'),
    privateTopics: Schema.boolean().default(false),
    enableWidgetTool: Schema.boolean().default(false),
    apiBaseUrl: Schema.string().pattern(/^https?:\/\//),
    resultCacheDirectory: Schema.string().min(1),
});
const ALLOWED_USER_IDS_ENV = 'DSH_TELEGRAM_ALLOWED_USER_IDS';
/** Parse the comma-separated allowlist env var; empty when unset. */
function envAllowedUserIds() {
    const raw = process.env[ALLOWED_USER_IDS_ENV]?.trim();
    if (raw === undefined || raw === '')
        return [];
    const values = raw.split(',').map(value => value.trim());
    if (values.some(value => !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)))) {
        throw new Error(`${ALLOWED_USER_IDS_ENV} must contain comma-separated positive integer user ids`);
    }
    return [...new Set(values.map(Number))];
}
/**
 * Start polling only with a token and a non-empty allowlist. Digest delivery
 * shares this bot's lifetime and rechecks access at the moment of sending.
 * @param ctx - Cordis context with the services named by {@link inject}.
 * @param config - deployment config.
 */
export function apply(ctx, config = {}) {
    const token = config.token?.trim() || process.env.DSH_TELEGRAM_TOKEN?.trim();
    if (!token)
        return;
    const allowedUserIds = config.allowedUserIds?.length ? config.allowedUserIds : envAllowedUserIds();
    if (!allowedUserIds.length)
        return;
    let connected = false;
    const bridge = new TelegramBridge(ctx, {
        ...config, token, allowedUserIds, allowAllUsers: false,
        allowFiles: process.env.DEVDSH_TELEGRAM_FILES === 'on',
        onConnectionState(state) { connected = state === 'running'; },
    });
    if (process.env.DEVDSH_TELEGRAM_DIGEST === 'on') {
        const recipient = process.env.DEVDSH_TELEGRAM_DIGEST_USER_ID?.trim();
        const allows = id => String(id) === recipient && bridge.allowedUserIds.has(id);
        ctx.provide('devTelegram', {
            get ready() { return connected && !bridge.stopped; },
            allows,
            async sendDigest(id, text) {
                if (!allows(id))
                    throw Error('Telegram ID не выбран для сводки.');
                if (!connected || bridge.stopped)
                    throw Error('Telegram не подключён.');
                await bridge.client.sendRichMessage(id, text, bridge.abortController.signal);
            },
        });
    }
    ctx.effect(() => {
        bridge.start();
        return () => bridge.stop();
    }, 'telegram.serve');
}
