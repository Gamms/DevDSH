/**
 * Telegram→DSH bridge: owns the long-polling loop, the chat→session binding,
 * slash commands and menus, and delivery of each turn back to Telegram.
 * Sessions are created, resumed and configured through the Session
 * Controller, so Telegram and Web share sessions, models and presets.
 *
 * Based on IgnatAi401/dsh-telegram v0.5.0. DevDSH limits private chats to
 * the configured Telegram IDs and leaves cross-chat notifications off.
 * @module telegram/bridge
 */
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { randomInt, randomUUID } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { mkdir, open, realpath, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { TelegramBindingStore, targetKey, topicSettingsOf } from './bindings.js';
import { targetChatId, targetThreadId, TelegramClient } from './client.js';
import { escapeHtml } from './format.js';
import { localMediaKind, localMediaPath, mediaLink, mediaPlaceholder, rewriteMarkdownImages } from './media.js';
import { encodePanel, PANEL_HTML } from './panel.js';
import { renderKeyboardPanel } from './panel-keyboard.js';
import { DRAFT_INTERVAL_MS, TelegramProgress } from './progress.js';
import { TelegramResultCache } from './result-cache.js';
import { contextOccupancy, formatExactTokens, formatSessionStats, formatTokens } from './stats.js';
import { richBlocksPlain, richTextPlain } from './rich-text.js';
import { isProcessSummary, richBody } from './transcript.js';
import { WIDGET_PROMPT_LINES, WIDGET_TOOL_NAME, widgetToolDefinition } from './widget.js';
const COLLECTION_ACTIONS = '/send — отправить; /followup — в очередь; /discard — отменить сбор.';
const FOLLOWUP_HELP = '/followup <текст> ставит сообщение после текущей задачи. В режиме /collect команда без текста отправляет собранные сообщения.';
const SYNC_DAYS = 3;
const HELP_TEXT = [
    'DSH Telegram',
    '',
    '/menu — рабочие области, сессии, модели; /status — состояние; /stop — остановить ход; /disconnect — отвязать сессию.',
    '/stats — статистика сессии (время, токены, контекст); /compact — сжать контекст текущей сессии.',
    'Текст отправляется выбранной сессии DSH. /followup ставит сообщение в очередь.',
    'Подтверждения и вопросы приходят кнопками: Разрешить один раз / Отклонить.',
    '/new — новая сессия; /archive — архив; /collect, /send, /discard — сбор сообщений; /resend — повтор ответа.',
    '/notify on|off — уведомления о других чатах: закончил, ждёт подтверждения или ответа, ошибка.',
    `/sync [дни|all] — в режиме топиков синхронизирует топики с сессиями DSH (по умолчанию за ${SYNC_DAYS} дн.).`,
    'Файлы из инструмента present и локальные медиа доставляются в чат (до 50 МБ на файл).',
].join('\n');
/** Slash-command list registered with Telegram via setMyCommands. */
const MY_COMMANDS = [
    { command: 'status', description: 'Состояние подключения' },
    { command: 'stop', description: 'Остановить текущую задачу' },
    { command: 'disconnect', description: 'Отвязать сессию от Telegram' },
    { command: 'menu', description: 'Открыть меню' },
    { command: 'start', description: 'Проверить подключение' },
    { command: 'new', description: 'Создать сессию в выбранной рабочей области' },
    { command: 'archive', description: 'Архивировать сессию, сохранив историю' },
    { command: 'stats', description: 'Статистика текущей сессии' },
    { command: 'compact', description: 'Сжать контекст текущей сессии' },
    { command: 'collect', description: 'Собрать текст, изображения и файлы' },
    { command: 'send', description: 'Отправить собранные сообщения' },
    { command: 'discard', description: 'Отменить сбор' },
    { command: 'followup', description: 'Поставить сообщение после текущей задачи' },
    { command: 'resend', description: 'Повторить последний полный ответ' },
    { command: 'notify', description: 'Уведомления о других чатах: on или off' },
    { command: 'sync', description: 'Топики: синхронизировать с DSH' },
    { command: 'help', description: 'Справка' },
];
const POLL_CADENCE_MS = 50;
const MENU_PAGE_SIZE = 6;
const WIDGET_ANSWER_DEADLINE_MS = 10000;
const WIDGET_RETRY_MS = 6 * 60 * 60 * 1000;
const MAX_KEYBOARD_PANELS = 500;
const EXPIRED_PANEL = { closed: { kind: 'neutral', title: 'Меню устарело', text: 'Отправьте /menu для нового меню' } };
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const TOPIC_MODE_SETTINGS = { has_topics_enabled: true, allows_users_to_create_topics: false, has_topic_sidebar: true };
const MAX_TOPIC_NAME_LENGTH = 128;
const DEFAULT_TOPIC_NAME = 'Новая сессия';
const ARCHIVED_TOPIC_MARK = '📦 ';
const SYNC_USAGE = [
    'ℹ️ **Использование /sync**',
    '',
    `- \`/sync\` — создать недостающие топики за последние ${SYNC_DAYS} дн.`,
    '- `/sync 7` — за последние 7 дней (любое положительное целое)',
    '- `/sync all` — за всё время',
    '',
    'Топики архивированных, удалённых и пустых сессий удаляются независимо от периода.',
].join('\n');
function syncDaysOf(argsText) {
    const value = argsText.trim().toLowerCase();
    if (value === '')
        return SYNC_DAYS;
    if (value === 'all' || value === 'все')
        return Number.POSITIVE_INFINITY;
    return /^[1-9]\d{0,4}$/.test(value) ? Number(value) : undefined;
}
const LOBBY_HINT = [
    'ℹ️ **Основной чат не привязан к сессии**',
    '',
    'В режиме топиков каждая сессия DSH открывается в отдельном топике. Откройте нужный топик в боковой панели и повторите команду там.',
    '',
    'Отправьте /new или обычное сообщение, чтобы создать новую сессию.',
].join('\n');
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const MAX_EMBEDDED_FILES = 50;
const MAX_EMBEDDED_BYTES = 50 * 1024 * 1024;
const MAX_CAPTION_LENGTH = 1024;
const DOWNLOAD_DIRECTORY = 'telegram-downloads';
const MAX_QUOTED_TEXT_LENGTH = 4096;
const APPROVE_ONCE = 'Разрешить один раз';
const REJECT = 'Отклонить';
// п.418: уведомления о чатах, не привязанных к Telegram. Короткие ходы и ответы,
// данные в течение минуты, не уведомляются: человек, скорее всего, у компьютера.
const NOTIFY_MIN_TURN_MS = 60000;
const NOTIFY_WAIT_MS = 60000;
const NOTIFY_TURN_TEXT = {
    completed: '✅ **Закончил**',
    error: '⚠️ **Ошибка**',
    blocked: '⚠️ **Не может продолжить**',
    'max-tokens': '⚠️ **Достигнут предел длины ответа**',
};
const MAX_NOTIFY_BUTTONS = 100;
const MAX_TRACKED_TURNS = 500;
// COM-2709: ответ исполнителя на поручение из Telegram (через ассистента) приходит в тот же чат Telegram.
const REPLY_TURN_TEXT = {
    completed: '📨 **Ответ на поручение**',
    error: '⚠️ **Ошибка при выполнении поручения**',
    aborted: '⏹ **Поручение остановлено**',
    interrupted: '⏹ **Поручение остановлено**',
    blocked: '⚠️ **Поручение не может продолжаться**',
    'max-tokens': '⚠️ **Достигнут предел длины ответа**',
};
const REPLY_PART_CHARS = 3500;
const REPLY_MAX_PARTS = 5;
const FENCE_MARKER = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const TELEGRAM_CHANNEL_PROMPT_BASE = [
    'Пользователь работает через Telegram в той же сессии DSH. Отвечай по-русски. Сохраняй ASK/PLAN/BUILD и штатные подтверждения. Для вопросов используй штатный ask_user_question.',
    'Формат ответа — Telegram Rich Markdown. Используй краткие абзацы. Локальные пути доступны в проекте.',
    '- Пользователь может управлять сессией командами /menu, /status, /stop, /disconnect, /stats, /compact, /resend, /notify.',
].join('\n');
const COMPACTION_FAILURES = {
    busy: 'Сессия занята: выполняется задача или уже идёт сжатие. Повторите позже.',
    cancelled: 'Сжатие контекста отменено.',
    changed: 'Во время сжатия история изменилась, замена не выполнена.',
    summary: 'Не удалось сформировать корректную сводку сжатия.',
    commit: 'Сжатие завершилось некорректно. Проверьте состояние сессии и повторите.',
    persistence: 'Сжатие выполнено, но не удалось сохранить сессию.',
};
const MAX_COMPACTION_SUMMARY_LENGTH = 30000;
const COMPACTION_DRAFT_INTERVAL_MS = 5000;
const IMAGE_EXTENSIONS = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/webp': '.webp',
    'image/gif': '.gif',
};
function messageOf(error) {
    return error instanceof Error ? error.message : String(error);
}
function userQuestionError(message, code, cause) {
    const error = new Error(message, cause === undefined ? undefined : { cause });
    error.name = 'UserQuestionError';
    error.code = code;
    return error;
}
function errorCode(error) {
    const code = error?.code;
    return typeof code === 'string' ? code : undefined;
}
function isNotModified(error) {
    return /not modified/i.test(messageOf(error));
}
function isWidgetRefused(error) {
    return /INPUT_MEDIA_WIDGET_NOT_ALLOWED/i.test(messageOf(error));
}
function isTopicMissing(error) {
    return /message thread not found|TOPIC_DELETED|TOPIC_ID_INVALID/i.test(messageOf(error));
}
function isMissingMessage(error) {
    return /message to (?:edit|delete) not found|message can't be (?:edited|deleted)/i.test(messageOf(error));
}
function truncateText(text, maxLength) {
    if (text.length <= maxLength)
        return text;
    let end = Math.max(0, maxLength - 1);
    if (end > 0 && /[\uD800-\uDBFF]/.test(text[end - 1]) && /[\uDC00-\uDFFF]/.test(text[end]))
        end -= 1;
    return `${text.slice(0, end)}…`;
}
function richLiteral(value) {
    return `<code>${escapeHtml(value)}</code>`;
}
function inlineCode(value) {
    const delimiter = '`'.repeat(Math.max(0, ...(value.match(/`+/g) ?? []).map(run => run.length)) + 1);
    return `${delimiter} ${value.replace(/[\r\n]+/g, ' ')} ${delimiter}`;
}
function richCodeBlock(value) {
    return `<pre><code class="language-text">${escapeHtml(value)}</code></pre>`;
}
function chatTarget(chatId, threadId) {
    return threadId === undefined ? chatId : { chatId, threadId };
}
function telegramText(message) {
    return message.text ?? message.caption;
}
function explicitReply(message) {
    const reply = message.reply_to_message;
    if (reply === undefined || reply.forum_topic_created !== undefined)
        return undefined;
    return message.is_topic_message === true && reply.message_id === message.message_thread_id ? undefined : reply;
}
function isTopicServiceMessage(message) {
    return message.forum_topic_created !== undefined || message.forum_topic_edited !== undefined
        || message.forum_topic_closed !== undefined || message.forum_topic_reopened !== undefined;
}
function telegramCommand(text) {
    if (text === undefined || !text.trimStart().startsWith('/'))
        return undefined;
    const trimmed = text.trim();
    const separator = trimmed.search(/\s/);
    const raw = separator < 0 ? trimmed : trimmed.slice(0, separator);
    return {
        command: (raw.split('@')[0] ?? '').toLowerCase(),
        argsText: separator < 0 ? '' : trimmed.slice(separator).trim(),
    };
}
function detectImageMediaType(data) {
    const ascii = (start, end) => String.fromCharCode(...data.slice(start, end));
    if (data.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, index) => data[index] === byte)) {
        return 'image/png';
    }
    if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff)
        return 'image/jpeg';
    if (data.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP')
        return 'image/webp';
    if (data.length >= 6 && (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a'))
        return 'image/gif';
    return undefined;
}
function largestPhoto(photo) {
    return [...photo].sort((left, right) => (right.file_size ?? 0) - (left.file_size ?? 0) || right.width * right.height - left.width * left.height)[0];
}
function safeFileStem(name) {
    const leaf = basename(name.replaceAll('\\', '/')).normalize('NFC');
    const safe = leaf.slice(0, Math.max(0, leaf.length - extname(leaf).length))
        .replace(/[\u0000-\u001f\u007f]/g, '')
        .replace(/[^\p{L}\p{N}._-]+/gu, '-')
        .replace(/^[-_.]+|[-_.]+$/g, '')
        .slice(0, 96);
    return safe || 'image';
}
function presentedFiles(event) {
    const { type, data } = event;
    if (type !== 'deliverables/presented' || !Array.isArray(data?.files))
        return undefined;
    return data.files.flatMap((file) => typeof file?.path === 'string' && file.path !== ''
        ? [{ path: file.path, description: typeof file.description === 'string' ? file.description.trim() || undefined : undefined }]
        : []);
}
function embeddedId(index) {
    return `file${index + 1}`;
}
function withEmbeddedDocuments(markdown, files) {
    const blocks = files.map((file) => {
        const document = `<tg-document src="tg://document?id=${file.id}"></tg-document>`;
        return file.description === undefined ? document
            : `<figure>${document}<figcaption>${escapeHtml(truncateText(file.description, MAX_CAPTION_LENGTH))}</figcaption></figure>`;
    });
    return [markdown, ...blocks].join('\n\n');
}
function embeddable(files) {
    return files.length <= MAX_EMBEDDED_FILES
        && files.reduce((total, file) => total + file.size, 0) <= MAX_EMBEDDED_BYTES;
}
function formatMegabytes(bytes) {
    return `${(bytes / 1024 / 1024).toFixed(1)} МБ`;
}
function safeId(value) {
    return value.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'file';
}
function pathInside(root, candidate) {
    const path = relative(root, candidate);
    return path === '' || (path !== '..' && !path.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(path));
}
function repliedText(message) {
    const plain = telegramText(message);
    if (plain !== undefined && plain.trim() !== '')
        return plain;
    let blocks = message.rich_message?.blocks;
    if (!Array.isArray(blocks))
        return plain;
    const first = blocks[0];
    if (first?.type === 'details' && isProcessSummary(richTextPlain(first.summary)))
        blocks = blocks.slice(1);
    return richBlocksPlain(blocks);
}
function selectedQuote(quote) {
    if (quote?.is_manual !== true)
        return '';
    const rich = Array.isArray(quote.rich_texts) ? quote.rich_texts.map(richTextPlain).join('\n') : '';
    return (rich.trim() !== '' ? rich : typeof quote.text === 'string' ? quote.text : '').trim();
}
function quotedTextBlock(message, hasImage, quote) {
    const author = message.from?.username !== undefined ? `@${message.from.username}` : message.from?.first_name;
    const selected = selectedQuote(quote);
    const header = `[Цитата Telegram #${message.message_id}${author === undefined ? '' : ` от ${author}`}; далее ${selected === '' ? 'только цитата' : 'выделенный фрагмент цитаты'}]`;
    const original = selected === '' ? repliedText(message)?.trim() : selected;
    const body = original === undefined || original === ''
        ? hasImage ? '(изображение из цитаты)' : '(в цитате нет доступного текста)'
        : truncateText(original, MAX_QUOTED_TEXT_LENGTH).split('\n').map(line => `> ${line}`).join('\n');
    return `${header}\n${body}`;
}
/** COM-2709: открытый в конце части блок кода — строка, которой его открыть в следующей части. */
function openFence(text) {
    let fence;
    for (const line of text.split('\n')) {
        const marker = FENCE_MARKER.exec(line);
        if (!marker)
            continue;
        if (fence === undefined)
            fence = { char: marker[1][0], length: marker[1].length, line };
        else if (marker[1][0] === fence.char && marker[1].length >= fence.length && marker[2].trim() === '')
            fence = undefined;
    }
    if (fence === undefined)
        return '';
    return `${fence.line.length > 200 ? fence.char.repeat(fence.length) : fence.line}\n`;
}
/** COM-2709: ответ частями до REPLY_PART_CHARS по абзацам и строкам; больше REPLY_MAX_PARTS частей — обрезается. */
function splitReply(text) {
    const parts = [];
    let rest = text;
    let reopen = '';
    while (rest.trim() !== '') {
        if (parts.length === REPLY_MAX_PARTS)
            return { parts, truncated: true };
        const piece = reopen + rest;
        if (piece.length <= REPLY_PART_CHARS) {
            parts.push(piece);
            break;
        }
        const floor = Math.max(reopen.length + 1, REPLY_PART_CHARS / 2);
        let cut = piece.lastIndexOf('\n\n', REPLY_PART_CHARS);
        if (cut < floor)
            cut = piece.lastIndexOf('\n', REPLY_PART_CHARS);
        if (cut < floor) {
            cut = REPLY_PART_CHARS;
            const code = piece.charCodeAt(cut - 1);
            if (code >= 0xd800 && code <= 0xdbff)
                cut--;
        }
        const part = piece.slice(0, cut);
        parts.push(part);
        rest = piece.slice(cut).replace(/^\n+/, '');
        reopen = openFence(part);
    }
    return { parts, truncated: false };
}
function callbackToken() {
    return randomUUID().replaceAll('-', '').slice(0, 12);
}
function displayTitle(value) {
    return typeof value === 'string' && value.trim() !== '' ? value.replace(/\s+/g, ' ').trim() : undefined;
}
/** п.418: заголовок уведомления о вопросе непривязанного чата. */
function questionHeadline(request) {
    const item = request.questions?.[0];
    const intent = item?.intent;
    const kind = intent?.kind;
    if (kind === 'plan-review')
        return '📋 **Ждёт проверки плана**';
    const text = kind === 'approval' ? intent?.display?.question?.ru ?? intent?.display?.question?.en ?? item?.question : item?.question;
    const headline = kind === 'approval' ? '⏳ **Ждёт подтверждения**' : '❓ **Ждёт ответа**';
    return typeof text === 'string' && text.trim() ? `${headline}\n\n${richLiteral(truncateText(text.trim(), 300))}` : headline;
}
function foldedCompactionSummary(summary) {
    const text = summary.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n\n')
        .replace(/<\/?compacted-summary>/g, '').trim();
    if (text === '')
        return '';
    const long = text.length > MAX_COMPACTION_SUMMARY_LENGTH;
    const body = richBody(long ? truncateText(text, MAX_COMPACTION_SUMMARY_LENGTH) : text);
    const note = long ? '\n\n---\n\n*Сводка сокращена; полный текст сохранён в истории сессии DSH.*' : '';
    return `<details><summary>Сводка сжатия</summary>\n\n${body}${note}\n\n</details>`;
}
function topicNameOf(text) {
    const line = text?.replace(/\s+/g, ' ').trim() ?? '';
    return line === '' ? DEFAULT_TOPIC_NAME : truncateText(line, MAX_TOPIC_NAME_LENGTH);
}
function sessionLabel(sessionId, title) {
    return title === undefined ? inlineCode(sessionId) : `${richLiteral(title)} (${inlineCode(sessionId)})`;
}
/**
 * Bridge between Telegram private chats and DSH sessions. One session per
 * chat (or per topic when `privateTopics` is enabled); incoming content becomes
 * a user message, and each turn is delivered back as one native rich Telegram
 * message with optional `present` files and local media.
 */
export class TelegramBridge {
    onBindingChanged;
    onConnectionState;
    ctx;
    client;
    allowedUserIds;
    allowFiles;
    preset;
    sleep;
    now;
    panelMode;
    privateTopics;
    enableWidgetTool;
    botUsername;
    sourceTopics = new Map();
    widgetsRefusedAt;
    keyboardPanels = new Set();
    panelTargets = new Map();
    resultCache;
    bindingStore;
    chats = new Map();
    chatsBySession = new Map();
    collections = new Map();
    pendingQuestions = new Map();
    menus = new Map();
    menuUpdates = new Map();
    taps = new Map();
    compacting = new Map();
    lostTopics = new Set();
    staleTopics = [];
    topicSync = Promise.resolve();
    lostTopicOf = new Map();
    floodHolds = new Map();
    backgroundTasks = new Set();
    /** п.418: уведомления о непривязанных чатах владельцу. */
    notifyEnabled;
    notifyMinTurnMs;
    notifyWaitMs;
    notifyFilter;
    onNotifyChanged;
    turnStarts = new Map();
    notifyButtons = new Map();
    /** COM-2709: requestId поручения → чат/топик Telegram, откуда оно пришло; sessionId исполнителя → ответ его хода. */
    telegramReplies = new Map();
    replyTurns = new Map();
    abortController = new AbortController();
    disposers = [];
    widgetTools = new Map();
    offset;
    started = false;
    startupPrepared = false;
    stopped = false;
    pollTask;
    commandTask;
    stopTask;
    constructor(ctx, options) {
        if (options.pollingTimeoutSec !== undefined
            && (!Number.isSafeInteger(options.pollingTimeoutSec) || options.pollingTimeoutSec < 1)) {
            throw new RangeError('telegram: pollingTimeoutSec must be a positive integer');
        }
        const allowedUserIds = options.allowedUserIds ?? [];
        if (allowedUserIds.some(id => !Number.isSafeInteger(id) || id <= 0)) {
            throw new RangeError('telegram: allowedUserIds must contain only positive safe integers');
        }
        this.onBindingChanged = options.onBindingChanged;
        this.onConnectionState = options.onConnectionState;
        this.ctx = ctx;
        this.client = options.client ?? new TelegramClient(options.token, {
            ...(options.pollingTimeoutSec === undefined ? {} : { pollingTimeoutSec: options.pollingTimeoutSec }),
            ...(options.apiBaseUrl === undefined ? {} : { baseUrl: options.apiBaseUrl }),
            ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
            ...(options.env === undefined ? {} : { env: options.env }),
            ...(options.loadUndici === undefined ? {} : { loadUndici: options.loadUndici }),
        });
        this.allowedUserIds = new Set(allowedUserIds);
        this.allowFiles = options.allowFiles === true;
        this.preset = options.preset?.trim() || undefined;
        this.now = options.now ?? Date.now;
        this.panelMode = options.panelMode ?? 'keyboard';
        this.privateTopics = options.privateTopics ?? false;
        this.enableWidgetTool = options.enableWidgetTool === true;
        const notify = options.notify ?? {};
        this.notifyEnabled = notify.enabled === true;
        this.notifyMinTurnMs = notify.minTurnMs !== undefined && Number.isSafeInteger(notify.minTurnMs) && notify.minTurnMs >= 0
            ? notify.minTurnMs : NOTIFY_MIN_TURN_MS;
        this.notifyWaitMs = notify.waitMs !== undefined && Number.isSafeInteger(notify.waitMs) && notify.waitMs >= 0
            ? notify.waitMs : NOTIFY_WAIT_MS;
        this.notifyFilter = notify.filter;
        this.onNotifyChanged = notify.onChanged;
        this.resultCache = new TelegramResultCache(options.token, options.resultCacheDirectory);
        const defaultBindingsPath = options.bindingsFile
            ?? (options.resultCacheDirectory === undefined ? undefined : join(options.resultCacheDirectory, 'bindings.json'));
        this.bindingStore = new TelegramBindingStore(options.token, defaultBindingsPath, options.bindingScope);
        this.sleep = options.sleep ?? ((ms, signal) => new Promise((resolve) => {
            const timer = setTimeout(resolve, ms);
            signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
        }));
    }
    channelPrompt() {
        const files = this.allowFiles
            ? 'По запросу пользователя передавай готовые файлы проекта через present, изображения проекта через ![описание](путь).'
            : 'Отправка локальных файлов в Telegram отключена.';
        return this.enableWidgetTool
            ? `${TELEGRAM_CHANNEL_PROMPT_BASE}\n${files}\n${WIDGET_PROMPT_LINES.join('\n')}`
            : `${TELEGRAM_CHANNEL_PROMPT_BASE}\n${files}`;
    }
    /** Restore stored bindings and apply/restore topic settings before polling starts. */
    async prepareStartup() {
        if (this.startupPrepared || this.stopped)
            return;
        this.startupPrepared = true;
        await this.restoreBindings();
        await this.syncTopicSettings();
        await this.syncTopics();
    }
    /** Register DSH listeners, publish the command list, and start polling. */
    start() {
        if (this.started || this.stopped || !this.allowedUserIds.size)
            return;
        this.started = true;
        const ctx = this.ctx;
        // global: события всех чатов нужны для уведомлений п.418 и ответов на поручения COM-2709.
        this.disposers.push(ctx.on('session/event', (session, event) => this.handleSessionEvent(session, event), { global: true }), ctx.on('agent/assistant-stream', ({ agent, frame }) => this.boundChat(agent)?.progress?.stream(frame)), ctx.on('user-questions/request', (request, next) => {
            const chat = request.agent === undefined ? undefined : this.telegramTurn(request.agent);
            return chat === undefined
                ? this.watchWaiting(request.agent, request, next(), () => questionHeadline(request))
                : this.askThroughTelegram(chat, request);
        }, { prepend: true }), ctx.on('approval/request', (request, next) => {
            const chat = this.telegramTurn(request.agent);
            return chat === undefined
                ? this.watchWaiting(request.agent, request, next(), () => `⏳ **Ждёт подтверждения**\n\nИнструмент: ${richLiteral(request.toolName ?? 'не указан')}`)
                : this.approveThroughTelegram(chat, request);
        }, { prepend: true }), ctx.systemPrompt.context({
            name: 'telegram:channel',
            order: 900,
            required: true,
            interpolate: false,
            text: ({ agent }) => agent !== undefined && this.boundChat(agent) !== undefined ? this.channelPrompt() : '',
        }));
        if (this.enableWidgetTool) {
            this.disposers.push(ctx.on('agent/created', ({ agent }) => {
                if (this.boundChat(agent) !== undefined)
                    this.ensureWidgetTool(agent);
                return undefined;
            }), ctx.on('agent/disposed', ({ agent }) => { this.widgetTools.delete(agent); }));
        }
        this.commandTask = this.registerCommands();
        this.pollTask = this.startupPrepared
            ? this.pollLoop()
            : this.prepareStartup().then(() => this.pollLoop());
    }
    /** Stop polling and release Telegram state; DSH sessions and Agents keep running. */
    stop() {
        this.stopTask ??= this.stopImpl();
        return this.stopTask;
    }
    async stopImpl() {
        this.stopped = true;
        for (const pending of [...this.pendingQuestions.values()]) {
            this.rejectPendingQuestion(pending, userQuestionError('ask_user_question was aborted because the Telegram bridge stopped', 'ASK_ABORTED'));
        }
        this.abortController.abort();
        for (const dispose of this.disposers.splice(0))
            dispose();
        for (const dispose of this.widgetTools.values())
            dispose();
        this.widgetTools.clear();
        const entries = [...this.chatsBySession.values()];
        for (const entry of entries) {
            this.stopTyping(entry);
            entry.progress?.dispose();
        }
        await Promise.allSettled([this.pollTask, this.commandTask, this.topicSync, ...entries.map(entry => entry.queue), ...this.menuUpdates.values(), ...this.backgroundTasks]);
        await this.bindingStore.flush().catch(() => { });
        await this.client.close?.().catch(() => { });
        this.chats.clear();
        this.chatsBySession.clear();
        this.collections.clear();
        this.menus.clear();
        this.turnStarts.clear();
        this.notifyButtons.clear();
        this.telegramReplies.clear();
        this.replyTurns.clear();
    }
    /** Publish the slash-command list so Telegram's `/` menu matches the bot. */
    async registerCommands() {
        try {
            await this.client.setMyCommands(MY_COMMANDS, this.abortController.signal);
        }
        catch (error) {
            if (!this.stopped)
                this.ctx.logger?.warn?.('[telegram] setMyCommands failed: %s', messageOf(error));
        }
    }
    /**
     * Topic mode on: remember the bot's topic settings (first time only), then
     * switch topics, the sidebar, and bot-only topic creation on. Topic mode off
     * after it was on: restore the remembered settings. Failures only warn.
     */
    async syncTopicSettings() {
        const signal = this.abortController.signal;
        const saved = this.bindingStore.topicSettings;
        try {
            if (this.privateTopics) {
                const me = await this.client.getMe?.(signal);
                this.botUsername = typeof me?.username === 'string' ? me.username : undefined;
                if (saved === undefined)
                    await this.bindingStore.setTopicSettings({ has_topics_enabled: false, has_topic_sidebar: false, ...topicSettingsOf(me) });
                await this.requireClient('setMySettings')({ ...TOPIC_MODE_SETTINGS }, signal);
                this.ctx.logger?.info?.('[telegram] private-chat topic mode is on');
            }
            else if (saved !== undefined) {
                await this.requireClient('setMySettings')(saved, signal);
                await this.bindingStore.setTopicSettings(undefined);
                this.ctx.logger?.info?.('[telegram] private-chat topic mode is off; the earlier topic settings are restored');
            }
        }
        catch (error) {
            if (!this.stopped)
                this.ctx.logger?.warn?.('[telegram] changing the topic settings failed: %s', messageOf(error));
        }
    }
    requireClient(name) {
        const method = this.client[name];
        if (method === undefined)
            throw new Error(`the Telegram client has no ${name}`);
        return method.bind(this.client);
    }
    async pollLoop() {
        let errorCount = 0;
        while (!this.stopped) {
            let updates;
            try {
                updates = await this.client.getUpdates(this.offset, this.abortController.signal);
                errorCount = 0;
                if (!this.stopped)
                    this.onConnectionState?.('running');
            }
            catch (error) {
                if (this.stopped)
                    return;
                errorCount += 1;
                const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'number'
                    ? error.code : undefined;
                this.onConnectionState?.('error', code);
                this.ctx.logger?.warn?.('[telegram] polling error (attempt %d): %s', errorCount, messageOf(error));
                await this.sleep(Math.min(1000 * errorCount, 10000), this.abortController.signal);
                continue;
            }
            for (const update of updates) {
                if (this.stopped)
                    return;
                this.offset = update.update_id + 1;
                try {
                    await this.handleUpdate(update);
                }
                catch (error) {
                    if (!this.stopped)
                        this.ctx.logger?.error?.('[telegram] update %d failed: %s', update.update_id, messageOf(error));
                }
            }
            if (updates.length === 0 && !this.stopped)
                await this.sleep(POLL_CADENCE_MS, this.abortController.signal);
        }
    }
    messageTarget(message) {
        const topic = this.privateTopics ? message.is_topic_message === true : true;
        return chatTarget(message.chat.id, topic ? message.message_thread_id : undefined);
    }
    sessionGone(sessionId) {
        return !this.ctx.workspaceRegistry.list().some(workspace => workspace.sessionIds.includes(sessionId));
    }
    isLobby(target) {
        return this.privateTopics && targetThreadId(target) === undefined;
    }
    authorizedUser(user) {
        return this.allowedUserIds.has(user?.id);
    }
    /** Bundle adapter: verify bot token via getMe before polling. */
    verifyBot() {
        if (this.client.getMe === undefined)
            return Promise.reject(new Error('the Telegram client has no getMe'));
        return this.client.getMe(this.abortController.signal);
    }
    /** Bundle adapter: bind the exact current Desktop session; no new runtime. */
    async connectCurrent(chatId, sessionId) {
        const workspace = this.ctx.workspaceRegistry.list().find(item => item.sessionIds.includes(sessionId));
        if (!workspace)
            throw new Error('Сессия должна принадлежать рабочей области DSH.');
        await this.restoreBinding(chatId, { workspaceId: workspace.id, sessionId });
    }
    /** Restore only the saved pair, before polling; never pick or unarchive a session. */
    async restoreBinding(chatId, binding) {
        if (!this.allowedUserIds.has(chatId))
            throw Error('Telegram ID не входит в список разрешённых.');
        const workspace = this.ctx.workspaceRegistry.list().find(item => item.id === binding.workspaceId);
        if (!workspace || !workspace.sessionIds.includes(binding.sessionId)
            || this.ctx.workspaceRegistry.archivedSessionIds.includes(binding.sessionId)
            || await workspace.status() !== 'ok')
            throw new Error('Saved Telegram session is unavailable');
        await this.resolveAgent(binding.sessionId);
        await this.bind(chatId, workspace, binding.sessionId);
    }
    async disconnectCurrent(target) {
        if (targetThreadId(target) === undefined)
            await this.onBindingChanged?.(targetChatId(target), null);
        await this.releaseActive(this.stateFor(target));
        this.menus.delete(targetKey(target));
    }
    connectionStatus(target) {
        const active = this.chats.get(targetKey(target))?.active;
        return active
            ? `Сессия: ${active.sessionId}. ${this.ctx.agents.get(active.sessionId)?.status === 'running' ? 'Выполняется.' : 'Ожидание.'}`
            : 'Сессия не привязана. Выберите её через /menu.';
    }
    /**
     * COM-2709: поручение из хода, начатого сообщением Telegram, вернёт ответ исполнителя в тот же чат.
     * @returns true, когда ответ хода с этим requestId будет переслан в Telegram.
     */
    expectReply(originSessionId, requestId) {
        const chat = this.chatsBySession.get(originSessionId);
        if (this.stopped || chat === undefined || chat.telegramTurn !== true || typeof requestId !== 'string' || requestId === '')
            return false;
        this.telegramReplies.set(requestId, chat.target);
        while (this.telegramReplies.size > MAX_TRACKED_TURNS)
            this.telegramReplies.delete(this.telegramReplies.keys().next().value);
        return true;
    }
    async handleUpdate(update) {
        if (this.stopped)
            return;
        const stopped = update.stopped_message_generation;
        if (stopped !== undefined) {
            if (stopped.chat.type === 'private' && this.allowedUserIds.has(stopped.chat.id)) {
                const target = this.stopTarget(stopped.chat.id, stopped.draft_id, stopped.message_thread_id);
                if (target !== undefined)
                    await this.stopCurrentTask(target);
            }
            return;
        }
        if (update.callback_query !== undefined) {
            await this.handleCallbackQuery(update.callback_query);
            return;
        }
        if (update.widget_query !== undefined) {
            await this.handleWidgetQuery(update.widget_query);
            return;
        }
        const message = update.message;
        if (message === undefined || message.chat.type !== 'private')
            return;
        if (isTopicServiceMessage(message) || message.from?.is_bot === true)
            return;
        if (!this.authorizedUser(message.from) || message.from?.id !== message.chat.id)
            return;
        const target = this.messageTarget(message);
        const parsed = telegramCommand(telegramText(message));
        if (this.isLobby(target)) {
            await this.handleLobbyMessage(target, message, parsed?.command, parsed?.argsText ?? '');
            return;
        }
        const pending = this.pendingQuestions.get(targetKey(target));
        if (pending !== undefined && await this.handleQuestionInput(pending, message, parsed?.command))
            return;
        if (parsed !== undefined && parsed.command !== '/followup') {
            await this.handleCommand(target, parsed.command, parsed.argsText);
            return;
        }
        let active = this.chats.get(targetKey(target))?.active;
        if (active !== undefined && this.isTopic(target) && this.sessionGone(active.sessionId)) {
            const state = this.stateFor(target);
            await this.releaseActive(state);
            state.missingSessionId = active.sessionId;
            active = undefined;
        }
        if (active === undefined && this.chats.get(targetKey(target))?.missingSessionId !== undefined) {
            await this.safeSend(target, '⚠️ **Сессия этого топика больше не существует**\n\nВозможно, она удалена в DSH. Создайте новую сессию в меню ниже, чтобы продолжить работу в этом топике.');
            await this.showMenu(target);
            return;
        }
        if (active === undefined) {
            await this.safeSend(target, this.privateTopics
                ? '⚠️ **К этому топику не привязана сессия**\n\nОтправьте /new, чтобы выбрать рабочую область и создать сессию.'
                : '⚠️ **Сессия не выбрана**\n\nОтправьте /menu и выберите рабочую область и существующую сессию.');
            return;
        }
        if (parsed?.command === '/followup') {
            await this.handleFollowupMessage(active, message, parsed.argsText);
            return;
        }
        const collection = this.collectionFor(active);
        if (collection !== undefined) {
            await this.addToCollection(active, collection, message);
            return;
        }
        if (message.text === undefined && message.document === undefined && message.photo === undefined
            && explicitReply(message) === undefined)
            return;
        await this.submitTelegramMessage(active, message, 'default');
    }
    async handleLobbyMessage(target, message, command, argsText = '') {
        if (command === '/new') {
            await this.showMenu(target, 'create');
        }
        else if (command === '/start' || command === '/help' || command === '/menu' || command === '/resend'
            || command === '/sync' || command === '/status' || command === '/notify') {
            await this.handleCommand(target, command, command === '/sync' || command === '/notify' ? argsText : '');
        }
        else if (command !== undefined) {
            await this.safeSend(target, LOBBY_HINT);
        }
        else if (message.text !== undefined || message.document !== undefined || message.photo !== undefined) {
            await this.showMenu(target, 'create', 0, undefined, undefined, undefined, message);
        }
    }
    async handleQuestionInput(pending, message, command) {
        const target = this.messageTarget(message);
        if (command === '/skip') {
            this.trackQuestionMessage(pending, message.message_id);
            await this.submitQuestionAnswer(pending, { id: this.currentQuestion(pending).id, selected: [] });
            return true;
        }
        if (command === '/cancel') {
            this.trackQuestionMessage(pending, message.message_id);
            const noticeId = await this.safeSend(target, pending.approval ? '🚫 **Запрос разрешения отменён**' : '🚫 **Вопрос отменён**');
            if (noticeId !== undefined)
                this.trackQuestionMessage(pending, noticeId);
            this.rejectPendingQuestion(pending, userQuestionError('ask_user_question was cancelled by the Telegram user', 'ASK_CANCELLED'));
            return true;
        }
        if (command !== undefined)
            return false;
        if (pending.approval) {
            await this.safeSend(target, `🔐 **Ожидается подтверждение**\n\nНажмите «${APPROVE_ONCE}» или «${REJECT}». /cancel отменяет запрос.`);
            return true;
        }
        if (message.text === undefined) {
            await this.safeSend(target, '❓ **Ожидается ответ**\n\nИспользуйте кнопки или отправьте текст. Изображения и файлы не подходят для этого ответа.');
            return true;
        }
        this.trackQuestionMessage(pending, message.message_id);
        await this.submitQuestionAnswer(pending, {
            id: this.currentQuestion(pending).id,
            selected: this.selectedLabels(pending),
            custom: message.text,
        });
        return true;
    }
    async handleCommand(target, command, argsText) {
        switch (command) {
            case '/start':
                await this.safeSend(target, 'DSH подключён. /menu — выбрать существующую сессию; /status — состояние; /help — помощь. Токен в этот чат не отправляйте.');
                return;
            case '/status':
                await this.safeSend(target, this.connectionStatus(target));
                return;
            case '/stop':
                await this.stopCurrentTask(target);
                return;
            case '/disconnect':
                await this.disconnectCurrent(target);
                await this.safeSend(target, 'Сессия отвязана от Telegram и сохранена в DSH. /menu — выбрать снова.');
                return;
            case '/help':
                await this.safeSend(target, HELP_TEXT);
                return;
            case '/menu':
                await this.showMenu(target);
                return;
            case '/notify': {
                const arg = argsText.trim().toLowerCase();
                if (arg === 'on' || arg === 'off') {
                    try {
                        await this.setNotify(arg === 'on');
                    }
                    catch (error) {
                        this.ctx.logger?.warn?.('[telegram] notify setting failed: %s', messageOf(error));
                        await this.safeSend(target, '⚠️ **Не удалось сохранить настройку уведомлений**\n\nПовторите /notify позже.');
                        return;
                    }
                }
                await this.safeSend(target, this.notifyEnabled
                    ? '🔔 **Уведомления о других чатах включены**\n\nПришлю, когда чат закончит долгую задачу, получит ошибку или больше минуты ждёт подтверждения или ответа. /notify off — выключить.'
                    : '🔕 **Уведомления о других чатах выключены**\n\nПривязанный чат работает как прежде. /notify on — включить.');
                return;
            }
            case '/sync': {
                if (!this.privateTopics) {
                    await this.safeSend(target, 'ℹ️ **/sync работает только в режиме топиков**\n\nВключите «Режим топиков в личном чате» в Настройки → Telegram в DSH Desktop.');
                    return;
                }
                const days = syncDaysOf(argsText);
                if (days === undefined) {
                    await this.safeSend(target, SYNC_USAGE);
                    return;
                }
                void this.syncTopics(target, days);
                return;
            }
            case '/resend':
                try {
                    const sent = await this.resultCache.resend(target, text => this.client.sendRichMessage(target, text, this.abortController.signal));
                    if (!sent)
                        await this.safeSend(target, 'ℹ️ **Нет сохранённого ответа**\n\nПолный ответ ещё не сохранён.');
                }
                catch (error) {
                    this.ctx.logger?.error?.('[telegram] cached result delivery failed: %s', messageOf(error));
                    await this.safeSend(target, '⚠️ **Не удалось повторить ответ**\n\nОтвет сохранён. Повторите /resend позже.');
                }
                return;
            case '/new': {
                const workspace = this.chats.get(targetKey(target))?.workspace;
                if (this.privateTopics) {
                    if (workspace === undefined) {
                        await this.showMenu(target, 'create');
                        return;
                    }
                    try {
                        await this.sendTopicLink(target, await this.createTopicSession(targetChatId(target), workspace));
                    }
                    catch (error) {
                        await this.safeSend(target, `⚠️ **Не удалось создать сессию**\n\n${richCodeBlock(messageOf(error))}`);
                    }
                    return;
                }
                if (workspace === undefined) {
                    await this.safeSend(target, '⚠️ **Рабочая область не выбрана**\n\nСначала выберите рабочую область и сессию через /menu.');
                    return;
                }
                try {
                    const active = await this.createSession(target, workspace);
                    await this.safeSend(target, `✅ **Новая сессия создана**\n\n**Рабочая область**: ${richLiteral(workspace.title)}\n\n**ID сессии**\n\n${richCodeBlock(active.sessionId)}`);
                }
                catch (error) {
                    await this.safeSend(target, `⚠️ **Не удалось создать сессию**\n\n${richCodeBlock(messageOf(error))}`);
                }
                return;
            }
            case '/archive':
                if (this.isTopic(target)) {
                    try {
                        await this.deleteTopic(target);
                    }
                    catch (error) {
                        await this.safeSend(target, `⚠️ **Не удалось архивировать сессию**\n\n${richCodeBlock(messageOf(error))}`);
                    }
                    return;
                }
                try {
                    const archived = await this.archiveCurrent(target);
                    await this.safeSend(target, archived === undefined
                        ? 'ℹ️ **Нет сессии для архивации**'
                        : `📦 **Сессия архивирована**\n\n${richCodeBlock(archived)}\n\n---\n\nИстория сохранена. /new создаёт новую сессию, /menu позволяет открыть существующую.`);
                }
                catch (error) {
                    await this.safeSend(target, `⚠️ **Не удалось архивировать сессию**\n\n${richCodeBlock(messageOf(error))}`);
                }
                return;
            case '/collect': {
                const active = this.chats.get(targetKey(target))?.active;
                if (active === undefined) {
                    await this.safeSend(target, '⚠️ **Сессия не выбрана**\n\nСначала выберите сессию через /menu.');
                    return;
                }
                const existing = this.collectionFor(active);
                if (existing !== undefined) {
                    await this.sendCollectionStatus(existing, this.collectionStatus(existing, 'Сбор сообщений уже включён'));
                    return;
                }
                const collection = { target, sessionId: active.sessionId, parts: [] };
                this.collections.set(targetKey(target), collection);
                await this.sendCollectionStatus(collection, `📥 **Сбор сообщений включён**\n\nОтправляйте текст, изображения и файлы в нужном порядке.\n\n---\n\n${COLLECTION_ACTIONS}`);
                return;
            }
            case '/send': {
                const active = this.chats.get(targetKey(target))?.active;
                const collection = active === undefined ? undefined : this.collectionFor(active);
                if (active === undefined || collection === undefined) {
                    await this.safeSend(target, 'ℹ️ **Нет собранных сообщений**\n\nНачните сбор командой /collect.');
                    return;
                }
                if (argsText !== '')
                    collection.parts.push({ type: 'text', text: argsText });
                await this.submitCollection(active, collection, 'default');
                return;
            }
            case '/discard': {
                const collection = this.collections.get(targetKey(target));
                if (collection === undefined) {
                    await this.safeSend(target, 'ℹ️ **Нет собранных сообщений**');
                    return;
                }
                this.collections.delete(targetKey(target));
                await this.sendCollectionStatus(collection, `🗑 **Сбор отменён**\n\nСкачанные изображения остаются в каталоге \`${DOWNLOAD_DIRECTORY}\` рабочей области.`);
                return;
            }
            case '/followup':
                await this.safeSend(target, FOLLOWUP_HELP);
                return;
            case '/stats':
                await this.sendStats(target);
                return;
            case '/compact':
                await this.startCompaction(target);
                return;
            default:
                await this.safeSend(target, `❔ **Неизвестная команда**\n\n${richLiteral(command)}\n\n/help — список команд.`);
        }
    }
    stopTarget(chatId, draftId, threadId) {
        for (const chat of this.chatsBySession.values()) {
            if (targetChatId(chat.target) === chatId && chat.progress?.hasDraft(draftId) === true)
                return chat.target;
        }
        for (const compaction of this.compacting.values()) {
            if (targetChatId(compaction.target) === chatId && compaction.draftId === draftId)
                return compaction.target;
        }
        const target = chatTarget(chatId, threadId);
        return this.chats.get(targetKey(target))?.active?.progress?.live === true ? undefined : target;
    }
    async stopCurrentTask(target) {
        const compaction = this.compacting.get(targetKey(target));
        if (compaction !== undefined) {
            compaction.controller.abort();
            return;
        }
        const active = this.chats.get(targetKey(target))?.active;
        const pending = this.pendingQuestions.get(targetKey(target));
        const agent = active === undefined ? undefined : this.ctx.agents.get(active.sessionId);
        const running = agent?.status === 'running';
        if (active === undefined || (!running && pending === undefined)) {
            await this.safeSend(target, 'ℹ️ **Сейчас нет выполняющейся задачи**');
            return;
        }
        this.stopTyping(active);
        active.progress?.stopByUser();
        if (pending !== undefined) {
            this.rejectPendingQuestion(pending, userQuestionError('ask_user_question was aborted by the Telegram user', 'ASK_ABORTED'));
        }
        if (running)
            agent.cancel({ kind: 'user' });
        await this.enqueue(active, async () => { await this.safeSend(target, '⏹ **Текущая задача остановлена**'); });
    }
    // --- Statistics and compaction ---------------------------------------------
    async sendStats(target) {
        const active = this.chats.get(targetKey(target))?.active;
        if (active === undefined) {
            await this.safeSend(target, '⚠️ **Сессия не выбрана**\n\nСначала выберите сессию через /menu.');
            return;
        }
        try {
            const values = (await this.ctx.sessionController.projections({ sessionId: active.sessionId }, this.abortController.signal))?.values ?? {};
            await this.safeSend(target, formatSessionStats(values, sessionLabel(active.sessionId, displayTitle(values.title))));
        }
        catch (error) {
            await this.safeSend(target, `⚠️ **Не удалось получить статистику сессии**\n\n${richCodeBlock(messageOf(error))}`);
        }
    }
    async startCompaction(target) {
        const active = this.chats.get(targetKey(target))?.active;
        if (active === undefined) {
            await this.safeSend(target, '⚠️ **Сессия не выбрана**\n\nСначала выберите сессию через /menu.');
            return;
        }
        const compaction = this.ctx.get('compaction');
        if (compaction === undefined) {
            await this.safeSend(target, 'ℹ️ **Сжатие контекста недоступно**\n\nВ текущем профиле DSH не подключена служба сжатия контекста.');
            return;
        }
        if (this.compacting.has(targetKey(target))) {
            await this.safeSend(target, '🗜 **Сжатие контекста уже выполняется**\n\nДождитесь завершения или отправьте /stop.');
            return;
        }
        if (this.ctx.workspaceRegistry.archivedSessionIds.includes(active.sessionId)) {
            await this.safeSend(target, '⚠️ **Сессия архивирована**\n\nОткройте её в /menu перед сжатием контекста.');
            return;
        }
        if (this.ctx.agents.get(active.sessionId)?.status === 'running') {
            await this.safeSend(target, '⚠️ **Задача ещё выполняется**\n\nДождитесь завершения или отправьте /stop перед сжатием.');
            return;
        }
        const controller = new AbortController();
        const draftId = randomInt(1, 2 ** 31);
        this.compacting.set(targetKey(target), { controller, target, draftId });
        const task = this.runCompaction(active, compaction, controller.signal, draftId).finally(() => {
            this.compacting.delete(targetKey(target));
            this.backgroundTasks.delete(task);
        });
        this.backgroundTasks.add(task);
    }
    async runCompaction(active, compaction, stop, draftId) {
        const target = active.target;
        const signal = AbortSignal.any([this.abortController.signal, stop]);
        const started = Date.now();
        let drafts = Promise.resolve();
        const draft = () => {
            drafts = drafts.then(async () => {
                if (signal.aborted)
                    return;
                const status = `Сжатие контекста · ${Math.floor((Date.now() - started) / 1000)} с`;
                try {
                    await this.client.sendRichMessageDraft(target, draftId, `<tg-thinking>${escapeHtml(status)}</tg-thinking>\n\nМодель формирует сводку ранней истории; отправленные сейчас сообщения будут обработаны после завершения.`, signal);
                }
                catch (error) {
                    if (!signal.aborted)
                        this.ctx.logger?.warn?.('[telegram] compaction preview failed: %s', messageOf(error));
                }
            });
        };
        draft();
        const timer = setInterval(draft, COMPACTION_DRAFT_INTERVAL_MS);
        let text;
        let folded = '';
        try {
            const agent = await this.resolveAgent(active.sessionId);
            const result = await compaction.compactNow(agent, signal);
            if (result === null) {
                text = 'ℹ️ **Нет истории для сжатия**\n\nТекущая сессия слишком короткая или не содержит частей для безопасного сжатия.';
            }
            else {
                const lines = [
                    '✅ **Контекст сжат**',
                    `Свёрнуто записей истории: ${result.shadowedSeqs.length}, освобождено ≈ ${formatExactTokens(result.shadowedTokenCount)} токенов.`,
                ];
                const occupancy = await this.contextOccupancyOf(active.sessionId);
                if (occupancy !== undefined) {
                    lines.push(`**Контекст занят**: ${occupancy.percent}% (≈ ${formatTokens(occupancy.usedTokens)} / ${formatTokens(occupancy.contextWindow)})`);
                }
                text = lines.join('\n\n');
                folded = foldedCompactionSummary(result.summary);
            }
        }
        catch (error) {
            if (this.stopped)
                return;
            if (stop.aborted) {
                text = '⏹ **Сжатие контекста отменено**';
            }
            else {
                const known = error?.name === 'ManualCompactionError'
                    ? COMPACTION_FAILURES[errorCode(error) ?? ''] : undefined;
                if (known === undefined)
                    this.ctx.logger?.error?.('[telegram] compaction failed: %s', messageOf(error));
                text = `⚠️ **Не удалось сжать контекст**\n\n${known ?? richCodeBlock(messageOf(error))}`;
            }
        }
        finally {
            clearInterval(timer);
        }
        await drafts;
        if (folded === '' || await this.safeSend(target, `${text}\n\n${folded}`) === undefined)
            await this.safeSend(target, text);
    }
    async contextOccupancyOf(sessionId) {
        try {
            const values = (await this.ctx.sessionController.projections({ sessionId }, this.abortController.signal))?.values;
            return values === undefined ? undefined : contextOccupancy(values);
        }
        catch {
            return undefined;
        }
    }
    // --- Menu ------------------------------------------------------------------
    menuFingerprint(target) {
        const state = this.chats.get(targetKey(target));
        return JSON.stringify([state?.workspace?.id, state?.active?.sessionId]);
    }
    async handleMenuTap(interaction) {
        const { target, messageId } = interaction;
        const match = /^menu:([a-f0-9]{12}):(\d+)$/.exec(interaction.data);
        const menu = this.menus.get(targetKey(target));
        if (menu === undefined || menu.messageId !== messageId) {
            await interaction.answer('Меню устарело. Повторите /menu.');
            return;
        }
        const action = match !== null && menu.token === match[1] ? menu.actions[Number(match[2])] : undefined;
        if (action === undefined) {
            await interaction.answer('Меню обновилось, нажмите ещё раз.');
            return;
        }
        this.menus.delete(targetKey(target));
        try {
            if (menu.fingerprint !== this.menuFingerprint(target)) {
                await this.showMenu(target, 'home', 0, undefined, { kind: 'info', text: 'Выбор изменился. Меню обновлено.' }, messageId);
                return;
            }
            await action();
        }
        catch (error) {
            await this.showMenu(target, 'home', 0, undefined, { kind: 'error', text: messageOf(error) }, messageId);
        }
    }
    async showMenu(target, view = 'home', page = 0, workspaceId, notice, messageId, source) {
        try {
            await this.updateMenu(target, () => this.renderMenu(target, view, page, workspaceId, notice, messageId, true, source));
        }
        catch (error) {
            await this.safeSend(target, `⚠️ **Меню временно недоступно**\n\n${richLiteral(messageOf(error))}\n\nПовторите /menu.`);
        }
    }
    async refreshMenu(target) {
        await this.updateMenu(target, async () => {
            const menu = this.menus.get(targetKey(target));
            if (menu === undefined)
                return;
            try {
                await this.renderMenu(target, menu.view, menu.page, menu.ref, undefined, menu.messageId, false, menu.source);
            }
            catch (error) {
                if (isMissingMessage(error))
                    this.menus.delete(targetKey(target));
                else if (!this.stopped && !isNotModified(error))
                    this.ctx.logger?.warn?.('[telegram] menu refresh failed: %s', messageOf(error));
            }
        });
    }
    async updateMenu(target, task) {
        const previous = this.menuUpdates.get(targetKey(target)) ?? Promise.resolve();
        const next = previous.catch(() => { }).then(async () => { if (!this.stopped)
            await task(); });
        this.menuUpdates.set(targetKey(target), next);
        try {
            await next;
        }
        finally {
            if (this.menuUpdates.get(targetKey(target)) === next)
                this.menuUpdates.delete(targetKey(target));
        }
    }
    async renderMenu(target, view, page, workspaceId, notice, messageId, resend, source) {
        const state = this.stateFor(target);
        const active = state.active;
        const loadStarted = performance.now();
        const modelCatalog = this.ctx.modelController.catalog();
        const [catalog, models, status] = await Promise.all([
            this.loadCatalog(active?.sessionId),
            modelCatalog,
            active === undefined ? undefined : this.sessionStatus(active.sessionId, modelCatalog),
        ]);
        this.tapPhase(target, 'load', loadStarted);
        const selection = status?.selection ?? models.default;
        const token = callbackToken();
        const actions = [];
        const act = (action) => String(actions.push(action) - 1);
        const navigate = (next, nextPage = 0, id, message) => this.showMenu(target, next, nextPage, id, message, messageId, next === 'create' ? source : undefined);
        const go = (next, nextPage = 0, id) => act(() => navigate(next, nextPage, id));
        const running = active !== undefined && this.ctx.agents.get(active.sessionId)?.status === 'running';
        const idle = () => {
            if (active !== undefined && this.ctx.agents.get(active.sessionId)?.status === 'running') {
                throw new Error('Задача выполняется. Дождитесь завершения или отправьте /stop.');
            }
        };
        const model = this.findModel(models, selection);
        const modelName = model?.name ?? (selection.model ? `${selection.provider}/${selection.model}` : 'Не выбрана');
        const effort = selection.reasoningEffort ?? model?.reasoning?.defaultEffort;
        const effortName = model?.reasoning?.efforts.find(candidate => candidate.id === effort)?.name ?? effort
            ?? (model?.reasoning === undefined ? 'Не поддерживается' : 'По умолчанию');
        const paged = (items) => {
            const pages = Math.max(1, Math.ceil(items.length / MENU_PAGE_SIZE));
            page = Math.max(0, Math.min(page, pages - 1));
            return {
                items: items.slice(page * MENU_PAGE_SIZE, (page + 1) * MENU_PAGE_SIZE),
                pager: {
                    page,
                    pages,
                    ...(page > 0 ? { prev: go(view, page - 1, workspaceId) } : {}),
                    ...(page + 1 < pages ? { next: go(view, page + 1, workspaceId) } : {}),
                },
            };
        };
        const changeModel = async (next, message = 'Модель переключена') => {
            if (active === undefined)
                throw new Error('Сначала выберите или создайте сессию.');
            idle();
            await this.ctx.sessionController.selectModel({ sessionId: active.sessionId, ...next });
            await navigate('home', 0, undefined, { kind: 'ok', text: message });
        };
        const startTopic = async (workspace) => {
            if (source !== undefined && this.sourceTopics.has(`${targetChatId(target)}:${source.message_id}`)) {
                await this.editWidget(target, messageId, { closed: { kind: 'neutral', title: 'По этому сообщению уже создана сессия' } });
                return;
            }
            const created = await this.createTopicSession(targetChatId(target), workspace, source);
            if (this.isLobby(target)) {
                await this.editWidget(target, messageId, { closed: { kind: 'success', title: 'Сессия создана', text: `${workspace.title} · ${created.topicName ?? DEFAULT_TOPIC_NAME}` } });
            }
            else {
                await navigate('home', 0, undefined, { kind: 'ok', text: `Создана сессия в ${workspace.title}` });
            }
            await this.sendTopicLink(target, created);
        };
        const showTopic = async (workspace, sessionId) => {
            const { active: opened, existed } = await this.openTopicSession(targetChatId(target), workspace, sessionId);
            await this.editWidget(target, messageId, {
                closed: { kind: 'success', title: existed ? 'У сессии уже есть топик' : 'Топик для сессии открыт', text: `${workspace.title} · ${opened.topicName ?? DEFAULT_TOPIC_NAME}` },
            });
            await this.sendTopicLink(target, opened, existed ? '↪️ **У этой сессии уже есть топик**' : '✅ **Сессия открыта**');
        };
        const archived = active !== undefined && this.ctx.workspaceRegistry.archivedSessionIds.includes(active.sessionId);
        let panel;
        if (view === 'home' && this.isLobby(target)) {
            panel = {
                header: { icon: 'panel', title: 'Управление DSH' },
                status: { kind: 'idle', text: 'Режим топиков · один топик на сессию' },
                text: 'Откройте нужный топик в боковой панели или создайте новую сессию кнопкой ниже (либо просто отправьте сообщение).',
                actions: [
                    [{ text: '➕ Новая сессия', style: 'primary', data: go('create') }, { text: 'Открыть существующую', data: go('workspaces') }],
                    [{ text: 'Синхронизировать топики', data: act(async () => {
                                void this.syncTopics(target);
                                await navigate('home', 0, undefined, { kind: 'ok', text: 'Синхронизация запущена, итог придёт сообщением' });
                            }) }, { text: '🔄 Обновить', data: go('home') }],
                ],
            };
        }
        else if (view === 'recover') {
            const sessionId = workspaceId;
            const workspace = sessionId === undefined ? undefined
                : this.ctx.workspaceRegistry.list().find(candidate => candidate.sessionIds.includes(sessionId));
            if (sessionId === undefined || workspace === undefined)
                throw new Error('Эта сессия больше не существует');
            const title = (await this.sessionStatus(sessionId).catch(() => undefined))?.title;
            panel = {
                header: { icon: 'chat', title: 'Топик удалён', subtitle: title ?? sessionId },
                text: `Рабочая область: ${workspace.title}. Можно создать новый топик для этой сессии — последний сохранённый ответ перенесётся туда.`,
                actions: [[{ text: 'Пересоздать топик', style: 'primary', data: act(() => showTopic(workspace, sessionId)) }, { text: 'Не нужно', data: go('home') }]],
            };
        }
        else if (view === 'home') {
            const topicMode = this.privateTopics;
            const collection = this.collections.get(targetKey(target));
            const occupancy = status?.occupancy;
            panel = {
                header: { icon: 'panel', title: 'Управление DSH' },
                status: this.pendingQuestions.has(targetKey(target)) ? { kind: 'wait', text: 'Ожидается ваш ответ' }
                    : archived ? { kind: 'idle', text: 'В архиве' }
                        : running ? { kind: 'live', text: 'Выполняется', ...(active.turnStartedAt === undefined ? {} : { since: active.turnStartedAt }) }
                            : collection !== undefined ? { kind: 'wait', text: `Сбор сообщений · ${collection.parts.length}` }
                                : { kind: 'idle', text: active === undefined ? 'Сессия не подключена' : 'Ожидание' },
                tiles: [
                    { icon: 'folder', label: topicMode ? 'Рабочая область' : 'Рабочие области и сессии', value: state.workspace?.title ?? 'Не выбрано', ...(topicMode ? {} : { data: go('workspaces') }) },
                    {
                        icon: 'chat',
                        label: 'Сессия',
                        value: active === undefined ? state.missingSessionId === undefined ? 'Не выбрано' : 'Не найдена' : status?.title ?? active.sessionId,
                        ...(topicMode ? {} : { data: state.workspace === undefined ? go('workspaces') : go('sessions', 0, state.workspace.id) }),
                    },
                    { icon: 'model', label: 'Модель', value: modelName, data: go('models') },
                    { icon: 'spark', label: 'Глубина рассуждения', value: effortName, data: go('reasoning') },
                ],
                ...(occupancy === undefined ? {} : {
                    meter: {
                        percent: occupancy.percent,
                        caption: 'Контекст',
                        label: `${formatTokens(occupancy.usedTokens)} / ${formatTokens(occupancy.contextWindow)} · ${occupancy.percent}%`,
                    },
                }),
                actions: topicMode ? [
                    ...(active !== undefined || state.workspace === undefined ? [] : [[{
                                text: `➕ Новая сессия в топике (${state.workspace.title})`,
                                style: 'primary',
                                data: act(async () => {
                                    const created = await this.createSession(target, state.workspace);
                                    await this.renameTopic(created);
                                    await navigate('home', 0, undefined, { kind: 'ok', text: 'Новая сессия создана' });
                                }),
                            }]]),
                    [
                        ...(state.workspace === undefined ? [] : [{
                                text: `➕ Новая в ${state.workspace.title}`,
                                style: 'primary',
                                data: act(() => startTopic(state.workspace)),
                            }]),
                        { text: 'В другой области', data: go('create') },
                    ],
                    [
                        { text: active === undefined ? 'Удалить топик' : 'Архивировать и удалить топик', style: 'danger', data: go('delete') },
                        { text: '🔄 Обновить', data: go('home') },
                    ],
                ] : [[
                        {
                            text: '➕ Новая сессия',
                            style: 'primary',
                            data: act(async () => {
                                idle();
                                if (state.workspace === undefined)
                                    return navigate('workspaces', 0, undefined, { kind: 'info', text: 'Сначала выберите рабочую область' });
                                await this.createSession(target, state.workspace);
                                await navigate('home', 0, undefined, { kind: 'ok', text: 'Новая сессия создана' });
                            }),
                        },
                        ...(active === undefined ? [] : [{
                                text: '📦 Архивировать',
                                style: 'danger',
                                data: act(async () => {
                                    await this.archiveCurrent(target);
                                    await navigate('home', 0, undefined, { kind: 'ok', text: 'Сессия архивирована' });
                                }),
                            }]),
                        { text: '🔄 Обновить', data: go('home') },
                    ]],
            };
        }
        else if (view === 'workspaces') {
            const { items, pager } = paged(catalog);
            panel = {
                header: { icon: 'folder', title: 'Рабочие области', subtitle: `Всего: ${catalog.length}`, back: go('home') },
                plainRows: true,
                rows: items.map(entry => ({
                    title: entry.workspace.title,
                    subtitle: `сессий: ${entry.sessions.length}`,
                    data: go('sessions', 0, entry.workspace.id),
                    mark: state.workspace?.id === entry.workspace.id ? 'current' : 'none',
                })),
                ...(catalog.length > 0 ? {} : { empty: { icon: 'folder', text: 'Сначала добавьте рабочую область в DSH Desktop' } }),
                pager,
            };
        }
        else if (view === 'sessions') {
            const entry = catalog.find(item => item.workspace.id === workspaceId);
            if (entry === undefined)
                throw new Error('Рабочая область удалена. Обновите меню.');
            const { items, pager } = paged(entry.sessions);
            panel = {
                header: { icon: 'chat', title: entry.workspace.title, subtitle: `сессий: ${entry.sessions.length}`, back: go('workspaces') },
                plainRows: true,
                rows: items.map((session) => {
                    const current = active?.sessionId === session.id;
                    const topic = this.isLobby(target) && this.chatsBySession.has(session.id);
                    const badges = [current ? 'Текущая' : '', topic ? 'Есть топик' : '', session.running ? 'Выполняется' : '', session.archived ? 'В архиве' : ''].filter(Boolean);
                    return {
                        title: session.title ?? session.id,
                        ...(badges.length > 0 ? { subtitle: badges.join(' · ') } : {}),
                        mark: current ? 'current' : 'none',
                        data: act(async () => {
                            if (this.isLobby(target))
                                return showTopic(entry.workspace, session.id);
                            idle();
                            const result = await this.openSession(target, entry.workspace, session.id);
                            await navigate('home', 0, undefined, { kind: 'ok', text: result });
                        }),
                    };
                }),
                ...(entry.sessions.length > 0 ? {} : { empty: { icon: 'chat', text: 'Сессий пока нет' } }),
                pager,
                actions: [[{
                            text: '➕ Новая сессия в этой области',
                            style: 'primary',
                            data: act(async () => {
                                if (this.isLobby(target))
                                    return startTopic(entry.workspace);
                                idle();
                                await this.createSession(target, entry.workspace);
                                await navigate('home', 0, undefined, { kind: 'ok', text: 'Новая сессия создана' });
                            }),
                        }]],
            };
        }
        else if (view === 'create') {
            const sorted = [...catalog].sort((left, right) => right.updatedAt - left.updatedAt);
            const { items, pager } = paged(sorted);
            const first = source === undefined ? undefined : telegramText(source)?.replace(/\s+/g, ' ').trim();
            panel = {
                header: {
                    icon: 'folder',
                    title: source === undefined ? 'Новая сессия' : 'Создать сессию из сообщения',
                    subtitle: first ? truncateText(first, 40) : 'Выберите рабочую область — бот откроет топик',
                    ...(source === undefined ? { back: go('home') } : {}),
                },
                plainRows: true,
                rows: items.map(entry => ({
                    title: entry.workspace.title,
                    subtitle: `сессий: ${entry.sessions.length}`,
                    data: act(() => startTopic(entry.workspace)),
                })),
                ...(catalog.length > 0 ? {} : { empty: { icon: 'folder', text: 'Сначала добавьте рабочую область в DSH Desktop' } }),
                pager,
            };
        }
        else if (view === 'delete') {
            panel = {
                header: { icon: 'shield', title: active === undefined ? 'Удалить топик?' : 'Архивировать и удалить топик?', back: go('home') },
                text: active === undefined ? 'Топик и все сообщения в нём будут удалены.'
                    : 'Топик и сообщения в нём будут удалены; сессия DSH сохранится в архиве и её можно открыть снова.',
                actions: [[{ text: 'Подтвердить удаление', style: 'danger', data: act(() => this.deleteTopic(target)) }, { text: 'Отмена', data: go('home') }]],
            };
        }
        else if (view === 'models') {
            const choices = models.groups.flatMap(group => group.models.map(item => ({ ...item, provider: group.id, group: group.name })));
            const { items, pager } = paged(choices);
            const failed = models.failures.map(failure => failure.name).join(', ');
            notice ??= active === undefined ? { kind: 'info', text: 'Сначала выберите или создайте сессию' }
                : failed !== '' ? { kind: 'error', text: `Не удалось получить модели: ${failed}` } : undefined;
            panel = {
                header: { icon: 'model', title: 'Модели', subtitle: modelName, back: go('home') },
                plainRows: true,
                rows: items.map((choice) => {
                    const selected = choice.provider === selection.provider && choice.id === selection.model;
                    return {
                        title: choice.name,
                        subtitle: choice.group,
                        mark: selected ? 'current' : 'none',
                        data: act(() => changeModel({ provider: choice.provider, model: choice.id })),
                    };
                }),
                ...(choices.length > 0 ? {} : { empty: { icon: 'model', text: 'Нет доступных моделей' } }),
                pager,
                footer: 'После смены модели применяется её глубина рассуждения по умолчанию',
            };
        }
        else {
            const efforts = model?.reasoning?.efforts ?? [];
            const { items, pager } = paged(efforts);
            if (active === undefined)
                notice ??= { kind: 'info', text: 'Сначала выберите или создайте сессию' };
            panel = {
                header: { icon: 'spark', title: 'Глубина рассуждения', subtitle: modelName, back: go('home') },
                plainRows: true,
                rows: items.map(choice => ({
                    title: choice.name,
                    ...(choice.description ? { subtitle: choice.description } : {}),
                    mark: effort === choice.id ? 'current' : 'none',
                    data: act(() => changeModel({ provider: selection.provider, model: selection.model, reasoningEffort: choice.id }, 'Глубина рассуждения изменена')),
                })),
                ...(efforts.length > 0 ? {} : { empty: { icon: 'spark', text: 'Модель не поддерживает выбор глубины рассуждения' } }),
                pager,
            };
        }
        const shown = { ...panel, prefix: `menu:${token}:`, ...(notice === undefined ? {} : { notice }) };
        const old = this.menus.get(targetKey(target));
        const send = async () => {
            const started = performance.now();
            const sent = await this.sendPanel(target, shown);
            this.tapPhase(target, 'send', started);
            return sent;
        };
        if (messageId === undefined) {
            messageId = await send();
        }
        else {
            try {
                await this.writePanel(target, messageId, shown);
            }
            catch (error) {
                if (!resend || !isMissingMessage(error))
                    throw error;
                messageId = await send();
            }
        }
        this.menus.set(targetKey(target), { token, messageId, view, page, ref: workspaceId, source, fingerprint: this.menuFingerprint(target), actions });
        if (old !== undefined && old.messageId !== messageId)
            await this.editWidget(target, old.messageId, EXPIRED_PANEL);
    }
    async editWidget(target, messageId, panel) {
        try {
            await this.writePanel(target, messageId, panel);
        }
        catch (error) {
            if (!this.stopped && !isNotModified(error) && !isMissingMessage(error)) {
                this.ctx.logger?.warn?.('[telegram] panel update failed: %s', messageOf(error));
            }
        }
    }
    async sendPanel(target, panel, signal = this.abortController.signal) {
        if (this.widgetsWanted()) {
            try {
                const sent = await this.client.sendWidget(target, { html: PANEL_HTML, chatData: encodePanel(panel) }, signal);
                this.noteWidgetAccepted();
                this.notePanelTarget(target, sent.message_id);
                return sent.message_id;
            }
            catch (error) {
                if (this.panelMode !== 'auto' || !isWidgetRefused(error))
                    throw error;
                this.noteWidgetRefused(error);
            }
        }
        const { markdown, keyboard } = renderKeyboardPanel(panel);
        const sent = await this.client.sendRichMessage(target, markdown, signal, keyboard);
        this.keyboardPanels.add(`${targetChatId(target)}:${sent.message_id}`);
        if (this.keyboardPanels.size > MAX_KEYBOARD_PANELS)
            this.keyboardPanels.delete(this.keyboardPanels.values().next().value);
        this.notePanelTarget(target, sent.message_id);
        return sent.message_id;
    }
    notePanelTarget(target, messageId) {
        if (typeof target === 'number')
            return;
        this.panelTargets.set(`${target.chatId}:${messageId}`, target);
        if (this.panelTargets.size > MAX_KEYBOARD_PANELS)
            this.panelTargets.delete(this.panelTargets.keys().next().value);
    }
    panelTarget(chatId, messageId, threadId) {
        return this.panelTargets.get(`${chatId}:${messageId}`) ?? chatTarget(chatId, threadId);
    }
    widgetsWanted() {
        if (this.panelMode !== 'auto')
            return this.panelMode === 'widget';
        return this.widgetsRefusedAt === undefined || this.now() - this.widgetsRefusedAt >= WIDGET_RETRY_MS;
    }
    noteWidgetRefused(error) {
        if (this.panelMode !== 'auto')
            return;
        if (this.widgetsRefusedAt === undefined) {
            this.ctx.logger?.warn?.('[telegram] Telegram refused a widget (%s); panels use inline buttons and widgets are retried every %d hours', messageOf(error), WIDGET_RETRY_MS / 3600000);
        }
        this.widgetsRefusedAt = this.now();
    }
    noteWidgetAccepted() {
        if (this.widgetsRefusedAt === undefined)
            return;
        this.widgetsRefusedAt = undefined;
        this.ctx.logger?.info?.('[telegram] Telegram accepts widgets again; panels are widgets again');
    }
    async writePanel(target, messageId, panel) {
        const tap = this.taps.get(targetKey(target));
        if (tap?.messageId === messageId)
            tap.answerEarly();
        const started = performance.now();
        const key = `${targetChatId(target)}:${messageId}`;
        try {
            if (this.keyboardPanels.has(key) || this.panelMode === 'keyboard') {
                const { markdown, keyboard } = renderKeyboardPanel(panel);
                await this.client.editRichMessage(target, messageId, markdown, this.abortController.signal, keyboard);
            }
            else {
                await this.client.editMessageWidgetData(target, messageId, encodePanel(panel), this.abortController.signal);
            }
        }
        finally {
            this.tapPhase(target, 'edit', started);
        }
    }
    tapPhase(target, label, started) {
        this.taps.get(targetKey(target))?.phases.push(`${label} ${Math.round(performance.now() - started)}ms`);
    }
    findModel(catalog, selection) {
        return catalog.groups.find(group => group.id === selection.provider)?.models
            .find(model => model.id === selection.model);
    }
    async loadCatalog(current) {
        const { items } = await this.ctx.sessionController.list({}, this.abortController.signal);
        const summaries = new Map(items.map(item => [item.sessionId, item]));
        const archived = new Set(this.ctx.workspaceRegistry.archivedSessionIds);
        return this.ctx.workspaceRegistry.list().map(workspace => ({
            workspace,
            updatedAt: Math.max(0, ...workspace.sessionIds.map(id => summaries.get(id)?.updatedAt ?? 0)),
            sessions: workspace.sessionIds.filter(id => id === current || summaries.get(id)?.blank !== true).map((id) => {
                const summary = summaries.get(id);
                return {
                    id,
                    title: displayTitle(summary?.projections?.values.title),
                    archived: archived.has(id),
                    running: summary?.running === true,
                };
            }),
        }));
    }
    async sessionStatus(sessionId, models) {
        const baseline = await this.ctx.sessionController.projections({ sessionId }, this.abortController.signal);
        const selection = baseline?.values.modelSelection?.next
            ?? (await (models ?? this.ctx.modelController.catalog())).default;
        return {
            selection,
            title: displayTitle(baseline?.values.title),
            occupancy: baseline === undefined || baseline === null ? undefined : contextOccupancy(baseline.values),
        };
    }
    // --- Session binding -------------------------------------------------------
    stateFor(target) {
        let state = this.chats.get(targetKey(target));
        if (state === undefined) {
            state = { target, workspace: undefined, active: undefined };
            this.chats.set(targetKey(target), state);
        }
        return state;
    }
    boundChat(agent) {
        return this.chatsBySession.get(agent.session.id);
    }
    /**
     * In topic mode, questions and approvals of turns started in Desktop UI stay
     * in Desktop UI (and trigger п.418 after waitMs). In single-chat mode, the
     * bound session always routes its prompts to Telegram.
     */
    telegramTurn(agent) {
        const chat = this.boundChat(agent);
        if (chat === undefined)
            return undefined;
        return this.privateTopics && chat.turnOrigin === 'other' ? undefined : chat;
    }
    async resolveAgent(sessionId) {
        const found = await this.ctx.sessionController.resolveAgent(sessionId);
        if ('error' in found)
            throw found.error;
        return found.agent;
    }
    async createSession(target, workspace) {
        if (await workspace.status() !== 'ok')
            throw new Error(`Каталог рабочей области отсутствует: ${workspace.path}`);
        const { sessionId } = await this.ctx.sessionController.create({
            workspaceId: workspace.id,
            ...(this.preset === undefined ? {} : { agentPreset: this.preset }),
        });
        return this.bind(target, workspace, sessionId);
    }
    async openSession(target, workspace, sessionId) {
        const state = this.stateFor(target);
        if (state.active?.sessionId === sessionId) {
            state.workspace = workspace;
            return 'Эта сессия уже выбрана.';
        }
        const owner = this.chatsBySession.get(sessionId);
        if (owner !== undefined && targetKey(owner.target) !== targetKey(target)) {
            throw new Error('Эта сессия уже связана с другим личным чатом Telegram');
        }
        const archived = this.ctx.workspaceRegistry.archivedSessionIds.includes(sessionId);
        if (archived)
            await this.ctx.workspaceRegistry.unarchiveSession(sessionId);
        await this.resolveAgent(sessionId);
        await this.bind(target, workspace, sessionId);
        return archived ? 'Сессия восстановлена из архива и выбрана.' : 'Сессия выбрана.';
    }
    async bind(target, workspace, sessionId, persist = true) {
        if (!this.allowedUserIds.has(targetChatId(target)))
            throw Error('Telegram ID не входит в список разрешённых.');
        if (this.stopped)
            throw new Error('telegram bridge stopped during session binding');
        const state = this.stateFor(target);
        await this.releaseActive(state);
        if (persist && targetThreadId(target) === undefined) {
            await this.onBindingChanged?.(targetChatId(target), { workspaceId: workspace.id, workspaceTitle: workspace.title, sessionId });
        }
        if (this.stopped)
            throw new Error('telegram bridge stopped during session binding');
        const active = {
            target,
            workspace,
            sessionId,
            transientMessageIds: new Set(),
            presentedFiles: new Map(),
            widgetMessageIds: new Set(),
            queue: Promise.resolve(),
            typingTimer: undefined,
            progress: undefined,
            turnStartedAt: undefined,
            topicName: undefined,
            topicBase: undefined,
            telegramInputs: new Set(),
            telegramTurn: false,
            turnOrigin: undefined,
        };
        state.workspace = workspace;
        state.active = active;
        state.missingSessionId = undefined;
        this.chatsBySession.set(sessionId, active);
        // COM-2709: привязанный чат получает ответы сам, без пересылки ответа на поручение.
        this.replyTurns.delete(sessionId);
        if (this.enableWidgetTool) {
            const agent = this.ctx.agents.get(sessionId);
            if (agent !== undefined)
                this.ensureWidgetTool(agent);
        }
        if (persist)
            await this.storeBinding(() => this.bindingStore.set(target, sessionId, this.workspaceHint(target, workspace)));
        return active;
    }
    workspaceHint(target, workspace) {
        return targetThreadId(target) === undefined ? undefined : workspace.id;
    }
    async storeBinding(write) {
        try {
            await write();
        }
        catch (error) {
            if (!this.stopped)
                this.ctx.logger?.warn?.('[telegram] saving the chat binding failed: %s', messageOf(error));
        }
    }
    async restoreBindings() {
        let stored;
        try {
            stored = await this.bindingStore.load();
        }
        catch (error) {
            this.ctx.logger?.warn?.('[telegram] reading the chat bindings failed: %s', messageOf(error));
            return;
        }
        try {
            await this.rebind(stored);
        }
        catch (error) {
            if (!this.stopped)
                this.ctx.logger?.warn?.('[telegram] restoring the chat bindings failed: %s', messageOf(error));
        }
    }
    async rebind(stored) {
        const archived = new Set(this.ctx.workspaceRegistry.archivedSessionIds);
        const workspaces = this.ctx.workspaceRegistry.list();
        for (const binding of stored) {
            if (this.stopped)
                return;
            // Личную сессию Desktop уже восстановил из настроек владельца.
            // Файл топиков не может вернуть отвязанную сессию или прежнего адресата.
            if (!this.authorizedUser({ id: binding.chatId }))
                continue;
            if (this.onBindingChanged && binding.threadId === undefined)
                continue;
            if (this.privateTopics && binding.threadId === undefined)
                continue;
            if (!this.privateTopics && binding.threadId !== undefined)
                continue;
            const target = chatTarget(binding.chatId, binding.threadId);
            const sessionId = binding.sessionId;
            const workspace = archived.has(sessionId) ? undefined
                : workspaces.find(candidate => candidate.sessionIds.includes(sessionId));
            if (workspace === undefined) {
                if (this.privateTopics && binding.threadId !== undefined) {
                    if (workspaces.length === 0)
                        continue;
                    this.staleTopics.push({ target, sessionId });
                    continue;
                }
                await this.storeBinding(() => this.bindingStore.delete(target, sessionId));
                continue;
            }
            if (this.chats.get(targetKey(target))?.active !== undefined || this.chatsBySession.has(sessionId))
                continue;
            try {
                await this.bind(target, workspace, sessionId, false);
            }
            catch (error) {
                if (!this.stopped)
                    this.ctx.logger?.warn?.('[telegram] restoring the chat binding failed: %s', messageOf(error));
            }
        }
    }
    syncTopics(report, days = SYNC_DAYS) {
        const run = this.topicSync.then(() => this.syncTopicsOnce(report, days)).catch((error) => {
            if (!this.stopped)
                this.ctx.logger?.warn?.('[telegram] topic sync failed: %s', messageOf(error));
        });
        this.topicSync = run;
        return run;
    }
    async syncTopicsOnce(report, days) {
        const manual = report !== undefined;
        if (!this.privateTopics || this.stopped)
            return;
        const signal = this.abortController.signal;
        let deleted = 0;
        let emptied = 0;
        const emptiedSessions = new Set();
        let created = 0;
        const deletedKeys = new Set();
        let items;
        try {
            items = (await this.ctx.sessionController.list({}, signal)).items;
        }
        catch (error) {
            if (!this.stopped)
                this.ctx.logger?.warn?.('[telegram] listing the sessions for the topic sync failed: %s', messageOf(error));
        }
        const blank = new Set(items?.filter(item => item.blank === true).map(item => item.sessionId));
        const chats = new Set(this.allowedUserIds);
        const archivedNow = new Set(this.ctx.workspaceRegistry.archivedSessionIds);
        if (this.ctx.workspaceRegistry.list().length > 0) {
            for (const chat of [...this.chatsBySession.values()]) {
                if (!this.isTopic(chat.target) || this.ctx.agents.get(chat.sessionId)?.status === 'running')
                    continue;
                const key = targetKey(chat.target);
                const empty = manual && blank.has(chat.sessionId) && chat.telegramInputs.size === 0
                    && !this.collections.has(key) && !this.pendingQuestions.has(key);
                if (!empty && !archivedNow.has(chat.sessionId) && !this.sessionGone(chat.sessionId))
                    continue;
                if (empty && !archivedNow.has(chat.sessionId)) {
                    try {
                        await this.ctx.workspaceRegistry.archiveSession(chat.sessionId);
                    }
                    catch (error) {
                        this.ctx.logger?.warn?.('[telegram] archiving an empty session failed: %s', messageOf(error));
                        continue;
                    }
                }
                if (empty)
                    emptiedSessions.add(chat.sessionId);
                const state = this.chats.get(targetKey(chat.target));
                if (state !== undefined) {
                    await this.releaseActive(state);
                    this.chats.delete(targetKey(chat.target));
                }
                this.menus.delete(targetKey(chat.target));
                await this.storeBinding(() => this.bindingStore.set(chat.target, chat.sessionId, chat.workspace.id));
                this.staleTopics.push({ target: chat.target, sessionId: chat.sessionId });
            }
        }
        let failed = 0;
        for (const stale of this.staleTopics.splice(0)) {
            if (this.stopped)
                return;
            const { target, sessionId } = stale;
            if (!chats.has(targetChatId(target)))
                continue;
            try {
                await this.requireClient('deleteForumTopic')(targetChatId(target), targetThreadId(target), signal);
                deletedKeys.add(targetKey(target));
                deleted += 1;
                if (emptiedSessions.has(sessionId))
                    emptied += 1;
            }
            catch (error) {
                if (this.stopped)
                    return;
                if (!isTopicMissing(error)) {
                    this.ctx.logger?.warn?.('[telegram] deleting a stale topic failed: %s', messageOf(error));
                    this.staleTopics.push(stale);
                    failed += 1;
                    continue;
                }
            }
            await this.storeBinding(() => this.bindingStore.delete(target, sessionId));
        }
        const chatId = chats.size === 1 ? [...chats][0] : undefined;
        if (chatId === undefined) {
            if (chats.size > 1)
                this.ctx.logger?.warn?.('[telegram] topic sync skipped creating topics: more than one private chat');
        }
        else if (items !== undefined) {
            try {
                const since = Date.now() - days * 24 * 60 * 60 * 1000;
                const archived = new Set(this.ctx.workspaceRegistry.archivedSessionIds);
                const workspaces = this.ctx.workspaceRegistry.list();
                const missing = items
                    .filter(item => item.blank !== true && !archived.has(item.sessionId) && !this.chatsBySession.has(item.sessionId)
                    && (days === Number.POSITIVE_INFINITY || item.updatedAt >= since))
                    .flatMap(item => {
                    const workspace = workspaces.find(candidate => candidate.sessionIds.includes(item.sessionId));
                    return workspace === undefined ? [] : [{ item, workspace }];
                })
                    .sort((a, b) => a.item.updatedAt - b.item.updatedAt);
                for (const { item, workspace } of missing) {
                    if (this.stopped)
                        return;
                    if (this.ctx.workspaceRegistry.archivedSessionIds.includes(item.sessionId) || this.chatsBySession.has(item.sessionId))
                        continue;
                    try {
                        await this.createTopicSession(chatId, workspace, undefined, { sessionId: item.sessionId, title: displayTitle(item.projections?.values.title) }, true);
                        created += 1;
                    }
                    catch (error) {
                        if (this.stopped)
                            return;
                        this.ctx.logger?.warn?.('[telegram] creating a topic for session %s failed: %s', item.sessionId, messageOf(error));
                    }
                }
            }
            catch (error) {
                if (!this.stopped)
                    this.ctx.logger?.warn?.('[telegram] creating the missing topics failed: %s', messageOf(error));
            }
        }
        const changed = created + deleted + failed;
        if (changed > 0)
            this.ctx.logger?.info?.('[telegram] topic sync: %d created, %d deleted, %d failed', created, deleted, failed);
        const notice = report ?? (changed > 0 ? chatId : undefined);
        if (notice === undefined || this.stopped)
            return;
        const to = deletedKeys.has(targetKey(notice)) ? targetChatId(notice) : notice;
        const scope = days === Number.POSITIVE_INFINITY ? 'все сессии' : `сессии за последние ${days} дн.`;
        await this.safeSend(to, changed === 0 ? `🔄 **Топики актуальны**\n\nВсе ${scope} уже имеют топики, удалять нечего.`
            : `🔄 **Топики синхронизированы с DSH** (${scope})\n\n${[
                created > 0 ? `создано топиков: ${created}` : '',
                emptied > 0 ? `удалено пустых топиков (сессии архивированы): ${emptied}` : '',
                failed > 0 ? `не удалось удалить (повторим при следующей синхронизации): ${failed}` : '',
                deleted > emptied ? `удалено устаревших топиков: ${deleted - emptied}` : '',
            ].filter(Boolean).join('; ')}`);
    }
    // --- Topic mode ------------------------------------------------------------
    async createTopicSession(chatId, workspace, source, existing, synced = false) {
        if (await workspace.status() !== 'ok')
            throw new Error(`Каталог рабочей области отсутствует: ${workspace.path}`);
        const signal = this.abortController.signal;
        const name = existing === undefined ? topicNameOf(source === undefined ? undefined : telegramText(source)) : topicNameOf(existing.title);
        const topic = await this.requireClient('createForumTopic')(chatId, name, signal);
        const target = { chatId, threadId: topic.message_thread_id };
        let created;
        try {
            let sessionId;
            if (existing === undefined) {
                sessionId = created = (await this.ctx.sessionController.create({
                    workspaceId: workspace.id,
                    ...(this.preset === undefined ? {} : { agentPreset: this.preset }),
                })).sessionId;
            }
            else {
                sessionId = existing.sessionId;
                if (this.ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)) {
                    if (synced)
                        throw new Error('Сессия была архивирована во время синхронизации');
                    await this.ctx.workspaceRegistry.unarchiveSession(sessionId);
                }
                if (!synced)
                    await this.resolveAgent(sessionId);
            }
            const active = await this.bind(target, workspace, sessionId, false);
            active.topicName = name;
            active.topicBase = existing === undefined || existing.title === undefined ? undefined : name;
            await this.bindingStore.set(target, sessionId, workspace.id);
        }
        catch (error) {
            await this.undoTopicSession(target, created);
            throw error;
        }
        const active = this.chats.get(targetKey(target)).active;
        await this.safeSend(target, `🗂 **Рабочая область**: ${richLiteral(workspace.title)}\n\n${richCodeBlock(workspace.path)}\n\n---\n\n${existing === undefined
            ? 'Отправьте сообщение, чтобы начать задачу; /menu — сменить модель, архивировать или создать новую сессию.'
            : `Открыта сессия ${sessionLabel(existing.sessionId, existing.title)}. Отправьте сообщение для продолжения.`}`);
        if (source !== undefined) {
            this.sourceTopics.set(`${chatId}:${source.message_id}`, target);
            if (this.sourceTopics.size > MAX_KEYBOARD_PANELS)
                this.sourceTopics.delete(this.sourceTopics.keys().next().value);
            await this.submitTelegramMessage(active, source, 'default', undefined, target);
        }
        return active;
    }
    async openTopicSession(chatId, workspace, sessionId) {
        const owner = this.chatsBySession.get(sessionId);
        if (owner !== undefined) {
            if (targetChatId(owner.target) !== chatId)
                throw new Error('Эта сессия уже связана с другим личным чатом Telegram');
            if (targetThreadId(owner.target) !== undefined)
                return { active: owner, existed: true };
        }
        const { title } = await this.sessionStatus(sessionId);
        const active = await this.createTopicSession(chatId, workspace, undefined, { sessionId, title });
        const lost = this.lostTopicOf.get(sessionId);
        if (lost !== undefined) {
            this.lostTopicOf.delete(sessionId);
            try {
                await this.resultCache.resend(lost, text => this.resultCache.deliver(active.target, text, markdown => this.client.sendRichMessage(active.target, markdown, this.abortController.signal)));
            }
            catch (error) {
                this.ctx.logger?.warn?.('[telegram] moving the cached result to the rebuilt topic failed: %s', messageOf(error));
            }
        }
        return { active, existed: false };
    }
    async undoTopicSession(target, sessionId) {
        const state = this.chats.get(targetKey(target));
        const bound = state?.active?.sessionId;
        if (state !== undefined) {
            await this.releaseActive(state).catch(() => { });
            this.chats.delete(targetKey(target));
        }
        await this.bindingStore.delete(target, bound).catch(() => { });
        const undo = async (label, task) => {
            try {
                await task();
            }
            catch (error) {
                this.ctx.logger?.warn?.('[telegram] undoing the new topic: %s failed: %s', label, messageOf(error));
            }
        };
        if (sessionId !== undefined)
            await undo('archiving the session', () => this.ctx.workspaceRegistry.archiveSession(sessionId));
        await undo('deleting the topic', () => this.requireClient('deleteForumTopic')(targetChatId(target), targetThreadId(target)));
    }
    async sendTopicLink(target, active, heading = '✅ **Новая сессия создана**') {
        const threadId = targetThreadId(active.target);
        const link = this.botUsername === undefined || threadId === undefined ? undefined
            : `https://t.me/${this.botUsername}/${threadId}/${threadId}`;
        await this.safeSend(target, [
            heading,
            `**Рабочая область**: ${richLiteral(active.workspace.title)}`,
            link === undefined ? 'Откройте этот топик в боковой панели для продолжения.'
                : `<tg-button-row><tg-button type="url" url="${escapeHtml(link)}" style="primary">Открыть топик</tg-button></tg-button-row>`,
        ].join('\n\n'));
    }
    async renameTopic(chat, title) {
        const threadId = targetThreadId(chat.target);
        if (!this.privateTopics || threadId === undefined)
            return;
        const named = displayTitle(title);
        if (named !== undefined)
            chat.topicBase = named;
        chat.topicBase ??= (await this.sessionStatus(chat.sessionId).catch(() => undefined))?.title;
        const base = chat.topicBase ?? chat.topicName?.replace(ARCHIVED_TOPIC_MARK, '') ?? DEFAULT_TOPIC_NAME;
        const archived = this.ctx.workspaceRegistry.archivedSessionIds.includes(chat.sessionId);
        const next = truncateText(`${archived ? ARCHIVED_TOPIC_MARK : ''}${base}`, MAX_TOPIC_NAME_LENGTH);
        if (next === chat.topicName)
            return;
        try {
            await this.requireClient('editForumTopic')(targetChatId(chat.target), threadId, next, this.abortController.signal);
            chat.topicName = next;
        }
        catch (error) {
            if (!this.stopped && !isNotModified(error))
                this.ctx.logger?.warn?.('[telegram] renaming the topic failed: %s', messageOf(error));
        }
    }
    isTopic(target) {
        return this.privateTopics && targetThreadId(target) !== undefined;
    }
    async deleteTopic(target) {
        const state = this.chats.get(targetKey(target));
        const active = state?.active;
        if (active !== undefined && this.ctx.agents.get(active.sessionId)?.status === 'running') {
            throw new Error('Сначала дождитесь завершения задачи или отправьте /stop, затем удаляйте топик.');
        }
        await this.requireClient('deleteForumTopic')(targetChatId(target), targetThreadId(target), this.abortController.signal);
        this.menus.delete(targetKey(target));
        let archiveError;
        if (state !== undefined) {
            try {
                if (active !== undefined && !this.ctx.workspaceRegistry.archivedSessionIds.includes(active.sessionId)) {
                    await this.ctx.workspaceRegistry.archiveSession(active.sessionId);
                }
            }
            catch (error) {
                archiveError = error;
                this.ctx.logger?.warn?.('[telegram] archiving the deleted topic\'s session failed: %s', messageOf(error));
            }
            await this.releaseActive(state);
            this.chats.delete(targetKey(target));
        }
        await this.safeSend(targetChatId(target), active === undefined ? '🗑 **Топик удалён**'
            : archiveError !== undefined
                ? `🗑 **Топик удалён**\n\nНо сессию ${sessionLabel(active.sessionId, active.topicBase)} не удалось архивировать: ${richLiteral(messageOf(archiveError))}. Архивируйте её вручную в DSH.`
                : `🗑 **Топик удалён**\n\nСессия ${sessionLabel(active.sessionId, active.topicBase)} сохранена в архиве. Её можно снова открыть через /menu → «Открыть существующую».`);
    }
    noteSendFailure(target, error) {
        if (!this.isTopic(target) || !isTopicMissing(error) || this.lostTopics.has(targetKey(target)))
            return;
        this.lostTopics.add(targetKey(target));
        const task = (async () => {
            const state = this.chats.get(targetKey(target));
            const active = state?.active;
            if (state !== undefined) {
                await this.releaseActive(state);
                this.chats.delete(targetKey(target));
            }
            this.menus.delete(targetKey(target));
            if (active === undefined)
                return;
            this.lostTopicOf.set(active.sessionId, target);
            this.ctx.logger?.warn?.('[telegram] the topic of session %s is gone; its binding is dropped', active.sessionId);
            await this.safeSend(targetChatId(target), `⚠️ **Топик удалён**\n\nСообщения для сессии ${sessionLabel(active.sessionId, active.topicBase)} не доставлены; сама сессия сохранена в DSH.`);
            await this.showMenu(targetChatId(target), 'recover', 0, active.sessionId);
        })().catch((failure) => {
            if (!this.stopped)
                this.ctx.logger?.warn?.('[telegram] handling the lost topic failed: %s', messageOf(failure));
        }).finally(() => { this.backgroundTasks.delete(task); });
        this.backgroundTasks.add(task);
    }
    draftPacing(chatId) {
        return {
            interval: () => DRAFT_INTERVAL_MS * Math.max(1, [...this.chatsBySession.values()]
                .filter(chat => targetChatId(chat.target) === chatId && chat.progress?.live === true).length),
            holdUntil: () => this.floodHolds.get(chatId) ?? 0,
            flood: (until) => { this.floodHolds.set(chatId, Math.max(until, this.floodHolds.get(chatId) ?? 0)); },
        };
    }
    // --- Agent widgets (disabled by default via `enableWidgetTool: false`) -----
    ensureWidgetTool(agent) {
        if (!this.enableWidgetTool || this.stopped || this.widgetTools.has(agent))
            return;
        const register = agent.ctx?.tools?.register;
        if (typeof register !== 'function')
            return;
        try {
            this.widgetTools.set(agent, register(widgetToolDefinition({
                send: (caller, request, signal) => this.sendAgentWidget(caller, request, signal),
                update: (caller, request, signal) => this.updateAgentWidget(caller, request, signal),
            })));
        }
        catch (error) {
            this.ctx.logger?.warn?.('[telegram] %s registration failed: %s', WIDGET_TOOL_NAME, messageOf(error));
        }
    }
    dropWidgetTools(sessionId) {
        for (const [agent, dispose] of this.widgetTools) {
            if (agent.session.id !== sessionId)
                continue;
            this.widgetTools.delete(agent);
            try {
                dispose();
            }
            catch (error) {
                this.ctx.logger?.warn?.('[telegram] %s removal failed: %s', WIDGET_TOOL_NAME, messageOf(error));
            }
        }
    }
    widgetChat(caller) {
        const chat = caller === undefined ? undefined : this.boundChat(caller);
        if (chat === undefined || this.stopped)
            throw new Error('Текущая сессия не привязана к Telegram, отправить виджет невозможно');
        return chat;
    }
    async inChatOrder(chat, task) {
        let outcome;
        await this.enqueue(chat, async () => {
            try {
                outcome = { ok: true, value: await task() };
            }
            catch (error) {
                outcome = { ok: false, error };
            }
        });
        if (outcome === undefined)
            throw new Error('Очередь отправки Telegram остановлена');
        if (!outcome.ok)
            throw outcome.error;
        return outcome.value;
    }
    async sendAgentWidget(caller, request, signal) {
        const chat = this.widgetChat(caller);
        chat.progress?.interrupt();
        const sendSignal = AbortSignal.any([signal, this.abortController.signal]);
        let message;
        try {
            message = await this.inChatOrder(chat, () => this.client.sendWidget(chat.target, {
                html: request.html,
                chatData: request.data ?? '',
                caption: request.caption,
                allowQueries: false,
                ...(request.width === undefined ? {} : { width: request.width }),
                ...(request.height === undefined ? {} : { height: request.height }),
            }, sendSignal));
        }
        catch (error) {
            if (!isWidgetRefused(error))
                throw error;
            this.noteWidgetRefused(error);
            throw new Error(`Telegram не разрешает этому боту отправлять виджеты (${messageOf(error)}). Ответьте обычным текстом и не вызывайте ${WIDGET_TOOL_NAME} повторно в этом ходе.`);
        }
        this.noteWidgetAccepted();
        chat.widgetMessageIds.add(message.message_id);
        return message.message_id;
    }
    async updateAgentWidget(caller, request, signal) {
        const chat = this.widgetChat(caller);
        if (!chat.widgetMessageIds.has(request.messageId)) {
            throw new Error(`message_id ${request.messageId} не принадлежит виджету, отправленному этой сессией через ${WIDGET_TOOL_NAME}`);
        }
        const sendSignal = AbortSignal.any([signal, this.abortController.signal]);
        await this.inChatOrder(chat, async () => {
            try {
                await this.client.editMessageWidgetData(chat.target, request.messageId, request.data, sendSignal);
            }
            catch (error) {
                if (!isNotModified(error))
                    throw error;
            }
        });
    }
    async releaseActive(state) {
        const active = state.active;
        if (active === undefined)
            return;
        this.collections.delete(targetKey(state.target));
        const pending = this.pendingQuestions.get(targetKey(state.target));
        if (pending?.sessionId === active.sessionId) {
            this.rejectPendingQuestion(pending, userQuestionError('ask_user_question was aborted because the Telegram session changed', 'ASK_ABORTED'));
        }
        state.active = undefined;
        this.chatsBySession.delete(active.sessionId);
        void this.storeBinding(() => this.bindingStore.delete(state.target, active.sessionId));
        this.dropWidgetTools(active.sessionId);
        this.stopTyping(active);
        active.progress?.dispose();
        await active.queue;
        await this.deleteMessageIds(active.target, [...active.transientMessageIds]);
    }
    async archiveCurrent(target) {
        const state = this.chats.get(targetKey(target));
        const active = state?.active;
        if (state === undefined || active === undefined)
            return undefined;
        if (this.ctx.agents.get(active.sessionId)?.status === 'running') {
            throw new Error('Сначала дождитесь завершения задачи или отправьте /stop, затем архивируйте сессию.');
        }
        await this.ctx.workspaceRegistry.archiveSession(active.sessionId);
        await this.disconnectCurrent(target);
        return active.sessionId;
    }
    // --- Input collection and submission ---------------------------------------
    collectionFor(active) {
        const collection = this.collections.get(targetKey(active.target));
        if (collection === undefined || collection.sessionId === active.sessionId)
            return collection;
        this.collections.delete(targetKey(active.target));
        return undefined;
    }
    async sendCollectionStatus(collection, text) {
        const messageId = await this.safeSend(collection.target, text);
        if (messageId === undefined)
            return;
        const previousId = collection.statusMessageId;
        collection.statusMessageId = messageId;
        if (previousId !== undefined && previousId !== messageId)
            await this.deleteMessageIds(collection.target, [previousId]);
    }
    collectionStatus(collection, prefix = 'Добавлено в сбор') {
        const count = (type) => collection.parts.filter(part => part.type === type).length;
        return `📥 **${prefix}**\n\n| Содержимое | Количество |\n| :--- | ---: |\n| Текст | ${count('text')} |\n| Изображения | ${count('image')} |\n| Файлы | ${count('file')} |\n\n---\n\n${COLLECTION_ACTIONS}`;
    }
    async handleFollowupMessage(active, message, argsText) {
        const hasContent = argsText !== '' || message.document !== undefined || message.photo !== undefined
            || explicitReply(message) !== undefined;
        const collection = this.collectionFor(active);
        if (collection !== undefined) {
            if (hasContent && !await this.addToCollection(active, collection, message, argsText, false))
                return;
            await this.submitCollection(active, collection, 'followup');
        }
        else if (hasContent) {
            await this.submitTelegramMessage(active, message, 'followup', argsText);
        }
        else {
            await this.safeSend(this.messageTarget(message), FOLLOWUP_HELP);
        }
    }
    async addToCollection(active, collection, message, overrideText, announce = true) {
        try {
            const parts = await this.telegramMessageParts(active, message, overrideText);
            if (parts.length === 0) {
                await this.safeSend(this.messageTarget(message), 'ℹ️ **Нет содержимого для сбора**\n\nВ сообщении нет текста, изображений или файлов.');
                return false;
            }
            const images = [...collection.parts, ...parts].flatMap(part => part.type === 'image' ? [part.image] : []);
            const limits = this.ctx.attachments.imageLimits;
            if (images.length > limits.maxImagesPerMessage) {
                await this.safeSend(this.messageTarget(message), `⚠️ **Слишком много изображений**\n\nМаксимум ${limits.maxImagesPerMessage}.`);
                return false;
            }
            if (images.reduce((sum, image) => sum + image.data.byteLength, 0) > limits.maxMessageImageBytes) {
                await this.safeSend(this.messageTarget(message), '⚠️ **Общий размер изображений превышает ограничение DSH**');
                return false;
            }
            collection.parts.push(...parts);
            if (announce)
                await this.sendCollectionStatus(collection, this.collectionStatus(collection));
            return true;
        }
        catch (error) {
            await this.safeSend(this.messageTarget(message), `⚠️ **Ошибка сбора**\n\n${richCodeBlock(messageOf(error))}`);
            return false;
        }
    }
    async submitCollection(active, collection, mode) {
        if (collection.parts.length === 0) {
            await this.safeSend(active.target, 'ℹ️ **Сбор пуст**\n\nСначала отправьте текст, изображение или файл.');
            return;
        }
        try {
            await this.submitParts(active, collection.parts, mode);
            this.collections.delete(targetKey(active.target));
            await this.sendCollectionStatus(collection, mode === 'followup' ? '🕒 **Добавлено в очередь следующей задачи**' : '✅ **Сообщения отправлены**');
        }
        catch (error) {
            await this.safeSend(active.target, `⚠️ **Не удалось отправить собранные сообщения**\n\n${richCodeBlock(messageOf(error))}\n\nСобранные сообщения сохранены.`);
        }
    }
    async submitTelegramMessage(active, message, mode, overrideText, noticeTarget = this.messageTarget(message)) {
        try {
            const parts = await this.telegramMessageParts(active, message, overrideText);
            if (parts.length > 0)
                await this.submitParts(active, parts, mode);
        }
        catch (error) {
            await this.safeSend(noticeTarget, `⚠️ **Не удалось обработать сообщение**\n\n${richCodeBlock(messageOf(error))}`);
        }
    }
    async telegramMessageParts(active, message, overrideText) {
        const parts = [];
        const reply = explicitReply(message);
        if (reply !== undefined) {
            parts.push({ type: 'text', text: quotedTextBlock(reply, this.imageCandidate(reply) !== undefined, message.quote) });
            parts.push(...await this.mediaParts(active, reply, '[Telegram Изображение из цитаты сохранено в рабочую область: '));
        }
        parts.push(...await this.mediaParts(active, message, '[Telegram Изображение сохранено в рабочую область: '));
        const text = (overrideText ?? telegramText(message) ?? '').trim();
        if (text !== '')
            parts.push({ type: 'text', text });
        else if (reply !== undefined && this.imageCandidate(message) === undefined) {
            parts.push({ type: 'text', text: 'Продолжите работу с процитированным в Telegram содержимым.' });
        }
        return parts;
    }
    async mediaParts(active, message, imageLabel) {
        const candidate = this.imageCandidate(message);
        if (candidate !== undefined) {
            const image = await this.downloadWorkspaceImage(active, candidate);
            return [{ type: 'text', text: `${imageLabel}${image.path}]` }, { type: 'image', image }];
        }
        const document = message.document;
        if (document === undefined)
            return [];
        const downloaded = await this.client.downloadFile(document.file_id, MAX_FILE_BYTES, this.abortController.signal);
        const attachment = await this.ctx.attachments.saveFile({
            data: downloaded.data,
            name: document.file_name ?? `telegram-file-${message.message_id}`,
        });
        return [{ type: 'file', attachment }];
    }
    imageCandidate(message) {
        const photo = message.photo === undefined ? undefined : largestPhoto(message.photo);
        if (photo !== undefined) {
            return {
                fileId: photo.file_id,
                fileUniqueId: photo.file_unique_id,
                fileSize: photo.file_size,
                suggestedName: `telegram-photo-${message.message_id}.jpg`,
                telegramMessageId: message.message_id,
            };
        }
        const document = message.document;
        if (document === undefined)
            return undefined;
        const mime = document.mime_type?.toLowerCase() ?? '';
        const extension = extname(document.file_name ?? '').toLowerCase();
        if (!(mime in IMAGE_EXTENSIONS) && !['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(extension))
            return undefined;
        return {
            fileId: document.file_id,
            fileUniqueId: document.file_unique_id,
            fileSize: document.file_size,
            suggestedName: document.file_name ?? `telegram-image-${message.message_id}`,
            telegramMessageId: message.message_id,
        };
    }
    async downloadWorkspaceImage(active, candidate) {
        const limits = this.ctx.attachments.imageLimits;
        if (candidate.fileSize !== undefined && candidate.fileSize > limits.maxImageBytes) {
            throw new Error(`Изображение превышает лимит размера (${limits.maxImageBytes} байт)`);
        }
        const { data } = await this.client.downloadFile(candidate.fileId, limits.maxImageBytes, this.abortController.signal);
        const mediaType = detectImageMediaType(data);
        if (mediaType === undefined || !limits.mediaTypes.includes(mediaType)) {
            throw new Error('Файл не является поддерживаемым изображением PNG, JPEG, WebP или GIF');
        }
        const name = `${safeFileStem(candidate.suggestedName)}${IMAGE_EXTENSIONS[mediaType]}`;
        await this.ctx.attachments.validateImage({ data, mediaType, name });
        const path = await this.saveWorkspaceFile(active.workspace, candidate, name, data);
        return { data, mediaType, name, path };
    }
    async saveWorkspaceFile(workspace, candidate, name, data) {
        const workspaceRoot = await realpath(workspace.path);
        const requestedRoot = join(workspaceRoot, DOWNLOAD_DIRECTORY);
        await mkdir(requestedRoot, { recursive: true });
        const root = await realpath(requestedRoot);
        if (!pathInside(workspaceRoot, root))
            throw new Error(`Каталог загрузки находится за пределами рабочей области: ${requestedRoot}`);
        const stem = safeFileStem(name);
        const identity = `${safeId(candidate.fileUniqueId)}-${candidate.telegramMessageId}`;
        for (let attempt = 0; attempt < 100; attempt += 1) {
            const absolutePath = join(root, `${identity}-${stem}${attempt === 0 ? '' : `-${attempt + 1}`}${extname(name)}`);
            let file;
            try {
                file = await open(absolutePath, 'wx', 0o600);
            }
            catch (error) {
                if (error.code === 'EEXIST')
                    continue;
                throw error;
            }
            try {
                await file.writeFile(data);
            }
            finally {
                await file.close();
            }
            return absolutePath;
        }
        throw new Error('Не удалось создать уникальное имя для загрузки');
    }
    async submitParts(active, parts, mode) {
        if (this.ctx.workspaceRegistry.archivedSessionIds.includes(active.sessionId)) {
            throw new Error(this.isTopic(active.target)
                ? 'Эта сессия архивирована в DSH; при следующем запуске топик будет удалён. Откройте её через /menu в основном чате.'
                : 'Сессия архивирована. Откройте её через /menu или создайте новую через /new.');
        }
        const agent = await this.resolveAgent(active.sessionId);
        if (this.enableWidgetTool)
            this.ensureWidgetTool(agent);
        const images = parts.flatMap(part => part.type === 'image' ? [part.image] : []);
        if (images.length > 0) {
            const { selection } = await this.sessionStatus(active.sessionId);
            const info = await this.ctx.llm.resolveModelInfo(selection.provider, selection.model, this.abortController.signal);
            if (info.inputModalities !== undefined && !info.inputModalities.includes('image')) {
                throw new Error(`Текущая модель ${info.name} не поддерживает изображения. Выберите подходящую модель через /menu.`);
            }
        }
        const refs = images.length === 0 ? [] : await this.ctx.attachments.saveImages(images.map(image => ({
            data: image.data,
            mediaType: image.mediaType,
            name: image.name,
        })));
        let imageIndex = 0;
        const content = parts.flatMap((part) => {
            if (part.type === 'text')
                return part.text.trim() === '' ? [] : [{ type: 'text', text: part.text }];
            if (part.type === 'file')
                return [{ type: 'file', attachment: part.attachment }];
            const attachment = refs[imageIndex++];
            return attachment === undefined ? [] : [{ type: 'image', attachment }];
        });
        if (content.length === 0)
            throw new Error('В сообщении нет содержимого для отправки');
        const input = createUserMessage({ content, source: { kind: 'user' } });
        // COM-2709: ход с этим сообщением начат из Telegram — поручения из него вернут ответ сюда.
        active.telegramInputs.add(input.id);
        while (active.telegramInputs.size > MAX_TRACKED_TURNS)
            active.telegramInputs.delete(active.telegramInputs.values().next().value);
        if (mode === 'followup' || agent.status !== 'running')
            agent.followup(input);
        else
            agent.steer(input);
    }
    // --- Questions and approvals -----------------------------------------------
    async approveThroughTelegram(chat, request) {
        const displayReason = request.displayReason;
        const reason = displayReason?.ru ?? displayReason?.en ?? displayReason?.zh ?? request.reason ?? 'Не указана';
        try {
            const answer = await this.askThroughTelegram(chat, {
                questions: [{
                        id: 'approval',
                        header: 'Подтверждение операции',
                        question: `Инструмент: ${richLiteral(request.toolName)}`,
                        detail: [
                            ...(request.callId === undefined ? [] : [`Вызов: ${richLiteral(request.callId)}`]),
                            `**Причина запроса**\n\n${richCodeBlock(reason)}`,
                            'Подтверждение действует только для этой операции. Права рабочей области не меняются.',
                        ].join('\n\n'),
                        options: [{ label: APPROVE_ONCE }, { label: REJECT }],
                    }],
                agent: request.agent,
                ...(request.signal === undefined ? {} : { signal: request.signal }),
            }, request.toolName);
            const selected = answer.answers[0]?.selected[0];
            return selected === APPROVE_ONCE ? 'allowed-once' : selected === REJECT ? 'rejected' : 'cancelled';
        }
        catch (error) {
            const code = errorCode(error);
            return code === 'ASK_ABORTED' || code === 'ASK_CANCELLED' ? 'cancelled' : 'unavailable';
        }
    }
    askThroughTelegram(chat, request, approvalTool) {
        if (request.signal?.aborted === true || this.stopped) {
            return Promise.reject(userQuestionError('ask_user_question was aborted before the Telegram user answered', 'ASK_ABORTED'));
        }
        if (this.pendingQuestions.has(targetKey(chat.target))) {
            return Promise.reject(userQuestionError('another ask_user_question request is already waiting in this Telegram chat', 'ASK_BUSY'));
        }
        return new Promise((resolve, reject) => {
            const pending = {
                approval: approvalTool !== undefined,
                tool: approvalTool,
                target: chat.target,
                sessionId: chat.sessionId,
                token: callbackToken(),
                questions: request.questions,
                answers: [],
                resolve,
                reject,
                signal: request.signal,
                timedCallId: request.wait?.timed === true ? request.wait.callId : undefined,
                messageIds: new Set(),
                index: 0,
                selectedIndices: new Set(),
                panelMessageId: undefined,
                awaitingCustom: false,
                onAbort: undefined,
                continued: false,
                settled: false,
            };
            pending.onAbort = () => {
                const reason = request.signal?.reason;
                if (pending.timedCallId !== undefined && errorCode(reason) === 'ASK_TIMED_OUT')
                    this.continueTimedQuestion(pending, reason);
                else
                    this.rejectPendingQuestion(pending, userQuestionError('ask_user_question was aborted before the Telegram user answered', 'ASK_ABORTED'));
            };
            request.signal?.addEventListener('abort', pending.onAbort, { once: true });
            this.pendingQuestions.set(targetKey(chat.target), pending);
            chat.progress?.suspend();
            void chat.queue.then(() => this.presentQuestion(pending)).catch((error) => {
                const aborted = request.signal?.aborted === true || this.stopped;
                this.rejectPendingQuestion(pending, userQuestionError(aborted ? 'ask_user_question was aborted before the Telegram user answered'
                    : `could not deliver ask_user_question to Telegram: ${messageOf(error)}`, aborted ? 'ASK_ABORTED' : 'ASK_DELIVERY_FAILED', error));
            });
        });
    }
    continueTimedQuestion(pending, reason) {
        if (pending.settled || pending.continued)
            return;
        pending.continued = true;
        if (pending.onAbort !== undefined)
            pending.signal?.removeEventListener('abort', pending.onAbort);
        const active = this.chats.get(targetKey(pending.target))?.active;
        if (active?.sessionId === pending.sessionId) {
            for (const id of pending.messageIds)
                active.transientMessageIds.delete(id);
            active.progress?.resume();
        }
        pending.reject(reason);
        void this.safeSend(pending.target, '⏳ **Время ожидания ответа истекло**\n\nАгент продолжил работу. Ответ будет отправлен как новое сообщение. /cancel отменяет ответ.');
    }
    async handleCallbackQuery(callback) {
        const message = callback.message;
        if (message === undefined || message.chat.type !== 'private' || callback.data === undefined) {
            await this.safeAnswerCallback(callback.id, 'Кнопка недоступна.', true);
            return;
        }
        if (!this.authorizedUser(callback.from) || callback.from?.id !== message.chat.id) {
            await this.safeAnswerCallback(callback.id, '⛔ Доступ запрещён', true);
            return;
        }
        if (callback.data.startsWith('note:')) {
            await this.handleNotifyCallback(callback, message.chat.id);
            return;
        }
        await this.handlePanelTap({
            kind: 'button',
            target: this.panelTarget(message.chat.id, message.message_id, message.message_thread_id),
            messageId: message.message_id,
            from: callback.from,
            data: callback.data,
        }, text => this.client.answerCallbackQuery(callback.id, text, undefined, this.abortController.signal));
    }
    async handleWidgetQuery(query) {
        await this.handlePanelTap({
            kind: 'widget',
            target: query.chat?.type === 'private' && query.message_id !== undefined
                ? this.panelTarget(query.chat.id, query.message_id, query.message_thread_id) : undefined,
            messageId: query.message_id,
            from: query.from,
            data: query.data,
        }, text => this.client.answerWidgetQuery(query.id, text, this.abortController.signal));
    }
    async handlePanelTap(tap, send) {
        const started = performance.now();
        const phases = [];
        let text;
        let answering;
        const flush = () => answering ??= (async () => {
            clearTimeout(timer);
            const answerStarted = performance.now();
            try {
                await send(text === undefined ? undefined : truncateText(text, 200));
            }
            catch (error) {
                if (!this.stopped)
                    this.ctx.logger?.warn?.('[telegram] %s acknowledgement failed: %s', tap.kind, messageOf(error));
            }
            phases.push(`answer ${Math.round(performance.now() - answerStarted)}ms`);
        })();
        const timer = setTimeout(() => { void flush(); }, WIDGET_ANSWER_DEADLINE_MS);
        const { target, messageId } = tap;
        try {
            if (messageId === undefined || target === undefined)
                text = 'Кнопка недоступна.';
            else if (!this.authorizedUser(tap.from) || tap.from?.id !== targetChatId(target))
                text = '⛔ Доступ запрещён';
            else {
                this.taps.set(targetKey(target), { messageId, phases, answerEarly: () => { void flush(); } });
                await this.handleInteraction({
                    target,
                    messageId,
                    data: tap.data,
                    answer: async (message) => { text = message ?? text; },
                });
            }
        }
        finally {
            if (target !== undefined)
                this.taps.delete(targetKey(target));
            await flush();
            this.ctx.logger?.info?.('[telegram] panel %s tap %s: %dms (%s)', tap.kind, tap.data.split(':', 1)[0], Math.round(performance.now() - started), phases.join(', ') || 'no Bot API calls');
        }
    }
    async handleInteraction(interaction) {
        if (interaction.data.startsWith('menu:')) {
            await this.handleMenuTap(interaction);
            return;
        }
        const match = /^uq:([a-f0-9]{12}):(\d+):(o\d+|d|u|b|s|c)$/.exec(interaction.data);
        const pending = this.pendingQuestions.get(targetKey(interaction.target));
        if (match === null || pending === undefined || match[1] !== pending.token
            || Number(match[2]) !== pending.index || interaction.messageId !== pending.panelMessageId) {
            await interaction.answer('Вопрос уже недействителен.');
            return;
        }
        const question = this.currentQuestion(pending);
        const action = match[3];
        if (pending.approval && action !== 'o0' && action !== 'o1') {
            await interaction.answer('Используйте кнопки подтверждения.');
            return;
        }
        if (action.startsWith('o')) {
            const optionIndex = Number(action.slice(1));
            const option = question.options?.[optionIndex];
            if (option === undefined) {
                await interaction.answer('Вариант уже недействителен.');
            }
            else if (question.multiSelect === true) {
                if (!pending.selectedIndices.delete(optionIndex))
                    pending.selectedIndices.add(optionIndex);
                await this.refreshQuestionPanel(pending);
            }
            else {
                await interaction.answer(`Выбрано: ${option.label}`);
                await this.submitQuestionAnswer(pending, { id: question.id, selected: [option.label] });
            }
        }
        else if (action === 'd') {
            const selected = this.selectedLabels(pending);
            if (question.multiSelect !== true)
                await interaction.answer('Кнопка устарела.');
            else if (selected.length === 0)
                await interaction.answer('Выберите хотя бы один вариант или нажмите «Пропустить».');
            else {
                await interaction.answer('Выбор отправлен.');
                await this.submitQuestionAnswer(pending, { id: question.id, selected });
            }
        }
        else if (action === 'u' || action === 'b') {
            pending.awaitingCustom = action === 'u';
            await this.refreshQuestionPanel(pending);
        }
        else if (action === 's') {
            await interaction.answer('Пропущено.');
            await this.submitQuestionAnswer(pending, { id: question.id, selected: [] });
        }
        else {
            await interaction.answer('Вопрос отменён.');
            this.rejectPendingQuestion(pending, userQuestionError('ask_user_question was cancelled by the Telegram user', 'ASK_CANCELLED'));
        }
    }
    async presentQuestion(pending) {
        if (pending.settled)
            return;
        const active = this.chats.get(targetKey(pending.target))?.active;
        if (active?.sessionId !== pending.sessionId) {
            throw userQuestionError('the Telegram session changed before the question was shown', 'ASK_ABORTED');
        }
        this.stopTyping(active);
        const signal = this.questionSignal(pending);
        const question = await this.client.sendRichMessage(pending.target, this.formatQuestion(pending), signal);
        this.trackQuestionMessage(pending, question.message_id);
        const sent = await this.sendPanel(pending.target, this.questionPanel(pending), signal);
        this.trackQuestionMessage(pending, sent);
        pending.panelMessageId = sent;
        if (pending.settled)
            await this.closeQuestionPanel(pending, { kind: 'neutral', title: 'Вопрос завершён' });
    }
    questionPanel(pending) {
        const question = this.currentQuestion(pending);
        const prefix = `uq:${pending.token}:${pending.index}:`;
        if (pending.approval) {
            return {
                prefix,
                header: { icon: 'shield', title: 'Подтверждение операции' },
                status: { kind: 'wait', text: `${pending.tool ?? 'Инструмент'} · только один раз` },
                actions: [[{ text: APPROVE_ONCE, data: 'o0', style: 'success' }, { text: REJECT, data: 'o1', style: 'danger' }]],
            };
        }
        const options = question.options ?? [];
        const total = pending.questions.length;
        const steps = { index: pending.index, total };
        const position = total > 1 ? `Вопрос ${pending.index + 1} из ${total}` : undefined;
        const leave = [{ text: 'Пропустить', data: 's' }, { text: 'Отменить', data: 'c', style: 'danger' }];
        const selected = pending.selectedIndices.size;
        if (pending.awaitingCustom || options.length === 0) {
            return {
                prefix,
                steps,
                header: {
                    icon: 'chat',
                    title: 'Введите свой ответ',
                    subtitle: selected > 0 ? `Будет отправлен вместе с выбранными (${selected})` : 'Отправьте ответ текстовым сообщением',
                },
                listening: true,
                actions: [[...(options.length > 0 ? [{ text: '⬅️ К вариантам', data: 'b' }] : []), ...leave]],
            };
        }
        const multi = question.multiSelect === true;
        return {
            prefix,
            steps,
            header: {
                icon: 'ask',
                title: multi ? 'Выберите варианты' : 'Выберите вариант',
                subtitle: position ?? (multi ? 'После выбора нажмите «Готово»' : 'Или введите ответ сообщением'),
            },
            rows: options.map((option, index) => ({
                title: option.label,
                ...(option.description ? { subtitle: option.description } : {}),
                data: `o${index}`,
                mark: !multi ? 'number' : pending.selectedIndices.has(index) ? 'checked' : 'unchecked',
            })),
            actions: [
                ...(multi ? [[{ text: selected > 0 ? `Готово (${selected})` : 'Готово', data: 'd', style: 'primary' }]] : []),
                [{ text: '✍️ Свой ответ', data: 'u' }, ...leave],
            ],
        };
    }
    formatQuestion(pending) {
        const question = this.currentQuestion(pending);
        const heading = question.header?.trim() || (question.intent?.kind === 'plan-review' ? 'Подтверждение плана' : 'Агенту нужен ваш ответ');
        const lines = [`### ${pending.approval ? '🛡' : '❓'} ${heading}`, question.question];
        if (question.detail?.trim())
            lines.push(question.detail);
        const options = question.options ?? [];
        if (!pending.approval && options.some(option => option.description !== undefined)) {
            lines.push(options.map((option, index) => `${index + 1}. **${option.label}**${option.description === undefined ? '' : ` — ${option.description}`}`).join('\n'));
        }
        return lines.join('\n\n');
    }
    async submitQuestionAnswer(pending, answer) {
        if (pending.settled || answer.id !== this.currentQuestion(pending).id)
            return;
        const summary = [answer.selected.join(', '), answer.custom ?? ''].filter(Boolean).join(' · ');
        const closing = this.closeQuestionPanel(pending, summary === '' ? { kind: 'neutral', title: 'Пропущено' }
            : !pending.approval ? { kind: 'success', title: 'Ответ принят', text: summary }
                : answer.selected[0] === APPROVE_ONCE ? { kind: 'success', title: 'Разрешено один раз' }
                    : { kind: 'cancelled', title: 'Отклонено' });
        try {
            pending.answers.push(answer);
            pending.index += 1;
            pending.selectedIndices = new Set();
            pending.awaitingCustom = false;
            if (pending.index >= pending.questions.length) {
                await this.resolvePendingQuestion(pending);
                return;
            }
            try {
                await this.presentQuestion(pending);
            }
            catch (error) {
                this.rejectPendingQuestion(pending, userQuestionError(`could not deliver ask_user_question to Telegram: ${messageOf(error)}`, pending.signal?.aborted === true ? 'ASK_ABORTED' : 'ASK_DELIVERY_FAILED', error));
            }
        }
        finally {
            await closing;
        }
    }
    currentQuestion(pending) {
        const question = pending.questions[pending.index];
        if (question === undefined)
            throw new Error('telegram: pending question index is out of bounds');
        return question;
    }
    questionSignal(pending) {
        return pending.signal === undefined || pending.continued
            ? this.abortController.signal
            : AbortSignal.any([this.abortController.signal, pending.signal]);
    }
    selectedLabels(pending) {
        const options = this.currentQuestion(pending).options ?? [];
        return [...pending.selectedIndices].sort((left, right) => left - right)
            .flatMap(index => options[index] === undefined ? [] : [options[index].label]);
    }
    async refreshQuestionPanel(pending) {
        if (pending.panelMessageId === undefined || pending.settled)
            return;
        await this.editWidget(pending.target, pending.panelMessageId, this.questionPanel(pending));
    }
    async closeQuestionPanel(pending, closed) {
        const messageId = pending.panelMessageId;
        pending.panelMessageId = undefined;
        if (messageId !== undefined)
            await this.editWidget(pending.target, messageId, { closed });
    }
    async resolvePendingQuestion(pending) {
        if (!this.settlePendingQuestion(pending))
            return;
        const answer = { answers: pending.answers };
        if (!pending.continued) {
            const active = this.chats.get(targetKey(pending.target))?.active;
            if (active?.sessionId === pending.sessionId && this.ctx.agents.get(active.sessionId)?.status === 'running') {
                void this.safeAction(pending.target, 'typing');
                this.startTyping(active);
                active.progress?.resume();
            }
            pending.resolve(answer);
            return;
        }
        try {
            const agent = await this.resolveAgent(pending.sessionId);
            const accepted = this.ctx.get('userQuestions')?.answer(agent, pending.timedCallId, answer) ?? false;
            await this.safeSend(pending.target, accepted ? '✅ **Ответ отправлен агенту**' : 'ℹ️ **На вопрос уже ответили в другом интерфейсе или он устарел**');
        }
        catch (error) {
            await this.safeSend(pending.target, `⚠️ **Не удалось отправить ответ**\n\n${richCodeBlock(messageOf(error))}`);
        }
    }
    rejectPendingQuestion(pending, error) {
        if (!this.settlePendingQuestion(pending))
            return;
        void this.closeQuestionPanel(pending, errorCode(error) === 'ASK_CANCELLED'
            ? { kind: 'cancelled', title: pending.approval ? 'Запрос отменён' : 'Вопрос отменён' }
            : { kind: 'neutral', title: pending.approval ? 'Запрос завершён' : 'Вопрос завершён' });
        if (pending.continued)
            return;
        const active = this.chats.get(targetKey(pending.target))?.active;
        if (active?.sessionId === pending.sessionId)
            active.progress?.resume();
        pending.reject(error);
    }
    settlePendingQuestion(pending) {
        if (pending.settled)
            return false;
        pending.settled = true;
        if (this.pendingQuestions.get(targetKey(pending.target)) === pending)
            this.pendingQuestions.delete(targetKey(pending.target));
        if (pending.onAbort !== undefined)
            pending.signal?.removeEventListener('abort', pending.onAbort);
        return true;
    }
    trackQuestionMessage(pending, messageId) {
        pending.messageIds.add(messageId);
        const active = this.chats.get(targetKey(pending.target))?.active;
        if (!pending.continued && active?.sessionId === pending.sessionId)
            active.transientMessageIds.add(messageId);
    }
    // --- п.418: уведомления о непривязанных чатах ------------------------------
    ownerChatId() {
        if (this.allowedUserIds.size !== 1)
            return undefined;
        return [...this.allowedUserIds][0];
    }
    async setNotify(enabled) {
        await this.onNotifyChanged?.(enabled);
        this.notifyEnabled = enabled;
        if (!enabled)
            this.turnStarts.clear();
    }
    notifyWorkspace(session) {
        const registry = this.ctx.workspaceRegistry;
        const workspace = registry.list().find(item => item.sessionIds.includes(session.id));
        if (workspace === undefined || registry.archivedSessionIds.includes(session.id))
            return undefined;
        try {
            if (this.notifyFilter !== undefined && this.notifyFilter(session, workspace) === false)
                return undefined;
        }
        catch {
            return undefined;
        }
        return workspace;
    }
    observeOtherSession(session, event) {
        if (!this.notifyEnabled || this.ownerChatId() === undefined)
            return;
        if (event.type === 'turn/start') {
            this.turnStarts.set(session.id, Date.now());
            while (this.turnStarts.size > MAX_TRACKED_TURNS)
                this.turnStarts.delete(this.turnStarts.keys().next().value);
        }
        else if (event.type === 'turn/end') {
            const started = this.turnStarts.get(session.id);
            this.turnStarts.delete(session.id);
            const headline = NOTIFY_TURN_TEXT[event.data?.reason?.kind];
            if (headline === undefined || started === undefined || Date.now() - started < this.notifyMinTurnMs)
                return;
            void this.notifyOther(session, headline);
        }
    }
    watchWaiting(agent, request, result, headline) {
        const session = agent?.session;
        if (!this.notifyEnabled || session === undefined || this.ownerChatId() === undefined)
            return result;
        let done = false;
        const timer = setTimeout(() => {
            if (!done && request.signal?.aborted !== true && !this.chatsBySession.has(session.id)) {
                void this.notifyOther(session, headline());
            }
        }, this.notifyWaitMs);
        timer.unref?.();
        const settle = () => { done = true; clearTimeout(timer); };
        Promise.resolve(result).then(settle, settle);
        request.signal?.addEventListener('abort', settle, { once: true });
        return result;
    }
    async sessionTitle(sessionId) {
        try {
            const baseline = await this.ctx.sessionController.projections({ sessionId }, this.abortController.signal);
            return displayTitle(baseline?.values.title);
        }
        catch {
            return undefined;
        }
    }
    async notifyOther(session, headline) {
        const chatId = this.ownerChatId();
        if (!this.notifyEnabled || this.stopped || chatId === undefined || this.chatsBySession.has(session.id))
            return;
        try {
            const workspace = this.notifyWorkspace(session);
            if (workspace === undefined)
                return;
            const title = await this.sessionTitle(session.id) ?? 'Без названия';
            const token = callbackToken();
            this.notifyButtons.set(token, { workspaceId: workspace.id, sessionId: session.id });
            while (this.notifyButtons.size > MAX_NOTIFY_BUTTONS)
                this.notifyButtons.delete(this.notifyButtons.keys().next().value);
            const text = `${headline}\n\n**Чат**: ${richLiteral(title)}\n\n**Проект**: ${richLiteral(workspace.title)}`;
            await this.client.sendRichMessage(chatId, text, this.abortController.signal, {
                inline_keyboard: [[{ text: '💬 Переключиться на этот чат', callback_data: `note:${token}` }]],
            });
        }
        catch (error) {
            if (!this.stopped)
                this.ctx.logger?.warn?.('[telegram] notification failed: %s', messageOf(error));
        }
    }
    async handleNotifyCallback(callback, chatId) {
        const target = this.notifyButtons.get((callback.data ?? '').slice('note:'.length));
        if (target === undefined) {
            await this.safeAnswerCallback(callback.id, 'Уведомление устарело. Откройте /menu.');
            return;
        }
        const workspace = this.ctx.workspaceRegistry.list().find(item => item.id === target.workspaceId && item.sessionIds.includes(target.sessionId));
        if (workspace === undefined) {
            await this.safeAnswerCallback(callback.id, 'Чат удалён или перенесён. Откройте /menu.', true);
            return;
        }
        if (this.privateTopics) {
            await this.safeAnswerCallback(callback.id);
            try {
                const { active: opened, existed } = await this.openTopicSession(chatId, workspace, target.sessionId);
                await this.sendTopicLink(chatId, opened, existed ? '↪️ **У этой сессии уже есть топик**' : '✅ **Сессия открыта**');
            }
            catch (error) {
                await this.safeSend(chatId, `⚠️ **Не удалось переключиться**\n\n${richLiteral(messageOf(error))}`);
            }
            return;
        }
        const state = this.stateFor(chatId);
        if (state.active?.sessionId === target.sessionId) {
            await this.safeAnswerCallback(callback.id, 'Этот чат уже выбран.');
            return;
        }
        if (state.active !== undefined && this.ctx.agents.get(state.active.sessionId)?.status === 'running') {
            await this.safeAnswerCallback(callback.id, 'Текущий чат Telegram ещё выполняет задачу. Дождитесь завершения или отправьте /stop.', true);
            return;
        }
        await this.safeAnswerCallback(callback.id);
        try {
            const result = await this.openSession(chatId, workspace, target.sessionId);
            await this.safeSend(chatId, `💬 **${richLiteral(result)}**\n\nНовые ответы, подтверждения и вопросы этого чата придут сюда. То, что уже ждёт, ответьте в DSH или в веб-доступе с телефона.`);
        }
        catch (error) {
            await this.safeSend(chatId, `⚠️ **Не удалось переключиться**\n\n${richLiteral(messageOf(error))}`);
        }
    }
    // --- COM-2709: ответ исполнителя на поручение из Telegram ------------------
    trackReply(session, event) {
        if (event.type === 'user/message') {
            const rpcId = event.data?.source?.rpcId;
            const target = typeof rpcId === 'string' ? this.telegramReplies.get(rpcId) : undefined;
            if (target !== undefined) {
                this.telegramReplies.delete(rpcId);
                this.replyTurns.set(session.id, { target, answer: '' });
                while (this.replyTurns.size > MAX_TRACKED_TURNS)
                    this.replyTurns.delete(this.replyTurns.keys().next().value);
            }
            return false;
        }
        const reply = this.replyTurns.get(session.id);
        if (reply === undefined)
            return false;
        if (event.type === 'assistant/message') {
            if (event.surfaceOp === undefined || event.surfaceOp === 'append') {
                const text = (event.data?.message?.content ?? []).filter(block => block.type === 'text').map(block => block.text).join('');
                if (text.trim())
                    reply.answer = text;
            }
            return false;
        }
        if (event.type !== 'turn/end')
            return false;
        this.replyTurns.delete(session.id);
        this.turnStarts.delete(session.id);
        void this.deliverReply(session, reply, event.data?.reason?.kind);
        return true;
    }
    async deliverReply(session, reply, reason) {
        const send = async () => {
            try {
                const registry = this.ctx.workspaceRegistry;
                const workspace = registry.list().find(item => item.sessionIds.includes(session.id));
                const title = await this.sessionTitle(session.id) ?? 'Без названия';
                const header = [REPLY_TURN_TEXT[reason ?? ''] ?? 'ℹ️ **Поручение завершено**', `**Чат**: ${richLiteral(title)}`];
                if (workspace !== undefined)
                    header.push(`**Проект**: ${richLiteral(workspace.title)}`);
                const answer = reason === 'aborted' || reason === 'interrupted' ? '' : reply.answer.trim();
                const { parts, truncated } = splitReply(answer);
                const messages = parts.length === 0
                    ? [[...header, ...(reason === 'completed' ? ['Исполнитель закончил без текстового ответа.'] : [])].join('\n\n')]
                    : parts.map((part, index) => [
                        ...(index > 0 ? [`📨 **Продолжение ответа** (${index + 1}/${parts.length})`]
                            : parts.length > 1 ? [`${header[0]} (1/${parts.length})`, ...header.slice(1)] : header),
                        richBody(part),
                    ].join('\n\n'));
                if (truncated)
                    messages[messages.length - 1] += `\n\n✂️ Ответ длиннее ${REPLY_MAX_PARTS} сообщений — полностью он в чате DSH.`;
                let markup;
                if (workspace !== undefined && !registry.archivedSessionIds.includes(session.id)) {
                    const token = callbackToken();
                    this.notifyButtons.set(token, { workspaceId: workspace.id, sessionId: session.id });
                    while (this.notifyButtons.size > MAX_NOTIFY_BUTTONS)
                        this.notifyButtons.delete(this.notifyButtons.keys().next().value);
                    markup = { inline_keyboard: [[{ text: '💬 Переключиться на этот чат', callback_data: `note:${token}` }]] };
                }
                for (const [index, text] of messages.entries()) {
                    await this.client.sendRichMessage(reply.target, text, this.abortController.signal, index === messages.length - 1 ? markup : undefined);
                }
            }
            catch (error) {
                if (!this.stopped)
                    this.ctx.logger?.warn?.('[telegram] order reply failed: %s', messageOf(error));
            }
        };
        if (this.stopped)
            return;
        const bound = this.chats.get(targetKey(reply.target))?.active;
        await (bound === undefined ? send() : this.enqueue(bound, send));
    }
    // --- Turn delivery ---------------------------------------------------------
    handleSessionEvent(session, event) {
        const chat = this.chatsBySession.get(session.id);
        if (chat === undefined) {
            if (!this.trackReply(session, event))
                this.observeOtherSession(session, event);
            return;
        }
        this.turnStarts.delete(session.id);
        if (event.type === 'session/title') {
            void this.enqueue(chat, () => this.renameTopic(chat, event.data?.title));
            return;
        }
        if (event.type === 'user/message') {
            const message = event.data;
            const ours = typeof message.id === 'string' && chat.telegramInputs.delete(message.id);
            // COM-2709: сообщение из Telegram дошло до хода — поручения этого хода вернут ответ в Telegram.
            if (ours)
                chat.telegramTurn = true;
            if (chat.turnOrigin === undefined && (ours || message.source?.kind === 'user'))
                chat.turnOrigin = ours ? 'telegram' : 'other';
        }
        const presented = this.allowFiles ? presentedFiles(event) : undefined;
        if (presented !== undefined) {
            const cwd = session.header?.cwd ?? chat.workspace.path;
            for (const file of presented) {
                const path = resolve(cwd, file.path);
                chat.presentedFiles.delete(path);
                chat.presentedFiles.set(path, file.description);
            }
        }
        else if (event.type === 'turn/start') {
            chat.presentedFiles.clear();
            chat.progress?.dispose();
            chat.turnStartedAt = Math.floor(Date.now() / 1000);
            chat.telegramTurn = false;
            chat.turnOrigin = undefined;
            void this.refreshMenu(chat.target);
            void this.safeAction(chat.target, 'typing');
            this.startTyping(chat);
            chat.progress = new TelegramProgress(this.client, chat.target, this.abortController.signal, task => this.enqueue(chat, task), (error) => {
                this.noteSendFailure(chat.target, error);
                this.ctx.logger?.warn?.('[telegram] preview failed: %s', messageOf(error));
            }, messageId => chat.transientMessageIds.add(messageId), this.draftPacing(targetChatId(chat.target)));
        }
        else if (event.type === 'turn/end') {
            const cwd = session.header?.cwd ?? chat.workspace.path;
            const progress = chat.progress;
            chat.progress = undefined;
            chat.turnStartedAt = undefined;
            chat.telegramTurn = false;
            chat.turnOrigin = undefined;
            const reason = event.data.reason.kind;
            const notice = progress?.terminalNotice(reason);
            const final = reason === 'aborted' ? notice : progress?.finalMessage(notice) ?? notice;
            const files = new Map(chat.presentedFiles);
            chat.presentedFiles.clear();
            progress?.dispose();
            void this.enqueue(chat, async () => {
                this.stopTyping(chat);
                const { ready, failures } = await this.checkFiles(files, chat.workspace.path);
                let separate = ready;
                let delivered = true;
                if (final !== undefined) {
                    const inline = await this.inlineMedia(final, cwd, failures, chat.workspace.path);
                    const documents = ready.map((file, index) => ({ ...file, id: embeddedId(index), kind: 'document' }));
                    const all = [...inline.media, ...documents];
                    const media = embeddable(all) ? all : embeddable(inline.media) ? inline.media : [];
                    const result = await this.deliverResult(chat, inline.plain, media.length === 0 ? undefined
                        : { text: withEmbeddedDocuments(inline.text, media === all ? documents : []), media });
                    delivered = result !== 'failed';
                    separate = result !== 'embedded' ? [...inline.media, ...ready] : media === all ? [] : ready;
                }
                await this.sendDocuments(chat, separate, failures);
                if (!delivered)
                    return;
                const messageIds = [...chat.transientMessageIds];
                chat.transientMessageIds.clear();
                await this.deleteMessageIds(chat.target, messageIds);
            });
            void this.enqueue(chat, () => this.refreshMenu(chat.target));
        }
        else {
            chat.progress?.event(event);
        }
    }
    async deliverResult(chat, markdown, embedded) {
        const signal = this.abortController.signal;
        let uploaded = false;
        try {
            await this.resultCache.deliver(chat.target, markdown, async (text) => {
                if (embedded !== undefined) {
                    try {
                        const media = await Promise.all(embedded.media.map(async (file) => ({ id: file.id, type: file.kind, file: await openAsBlob(file.verifiedPath), fileName: basename(file.path) })));
                        await this.client.sendRichMessageWithMedia(chat.target, embedded.text, media, signal);
                        uploaded = true;
                        return;
                    }
                    catch (error) {
                        if (this.stopped)
                            throw error;
                        this.ctx.logger?.warn?.('[telegram] embedding media in the result failed, sending them separately: %s', messageOf(error));
                    }
                }
                await this.client.sendRichMessage(chat.target, text, signal);
            });
            return uploaded ? 'embedded' : 'plain';
        }
        catch (error) {
            if (this.stopped)
                return 'failed';
            this.ctx.logger?.error?.('[telegram] result delivery failed: %s', messageOf(error));
            if (this.isTopic(chat.target) && isTopicMissing(error)) {
                this.noteSendFailure(chat.target, error);
                return 'failed';
            }
            await this.safeSend(chat.target, '⚠️ **Не удалось отправить результат**\n\nПолный ответ сохранён. Повторите /resend; подробности в журнале DSH.');
            return 'failed';
        }
    }
    async inlineMedia(markdown, cwd, failures, root = cwd) {
        const found = new Map();
        rewriteMarkdownImages(markdown, image => {
            const path = localMediaPath(image.source, cwd);
            if (path !== undefined && !found.has(path))
                found.set(path, image);
            return undefined;
        });
        if (found.size === 0)
            return { text: markdown, plain: markdown, media: [] };
        const checked = await this.checkFiles(new Map([...found].map(([path, image]) => [path, image.title?.trim() || image.alt.trim() || undefined])), root);
        failures.push(...checked.failures);
        const media = checked.ready.map((file, index) => ({ ...file, id: `media${index + 1}`, kind: localMediaKind(file.path, file.size) }));
        const byPath = new Map(media.map(file => [file.path, file]));
        const text = rewriteMarkdownImages(markdown, image => {
            const path = localMediaPath(image.source, cwd);
            if (path === undefined)
                return undefined;
            const file = byPath.get(path);
            return file === undefined ? mediaPlaceholder(image)
                : `![${image.alt}](${mediaLink(file.kind, file.id)}${image.title === undefined ? '' : ` "${image.title}"`})`;
        });
        const plain = rewriteMarkdownImages(markdown, image => localMediaPath(image.source, cwd) === undefined ? undefined : mediaPlaceholder(image));
        return { text, plain, media };
    }
    async checkFiles(files, root) {
        const ready = [];
        const failures = [];
        if (!this.allowFiles || !files.size)
            return { ready, failures };
        const workspace = await realpath(root);
        for (const [path, description] of files) {
            try {
                if (!pathInside(root, path))
                    throw Error('Файл за пределами проекта.');
                const verifiedPath = await realpath(path);
                if (!pathInside(workspace, verifiedPath))
                    throw Error('Файл за пределами проекта.');
                const info = await stat(verifiedPath);
                if (!info.isFile() || info.nlink !== 1)
                    failures.push(`- ${richLiteral(path)}: не является обычным файлом`);
                else if (info.size === 0)
                    failures.push(`- ${richLiteral(path)}: файл пуст, Telegram не принимает пустые файлы`);
                else if (info.size > MAX_UPLOAD_BYTES)
                    failures.push(`- ${richLiteral(path)}: ${formatMegabytes(info.size)}, превышает лимит Telegram 50 МБ на файл`);
                else
                    ready.push({ path, verifiedPath, size: info.size, description });
            }
            catch (error) {
                this.ctx.logger?.error?.('[telegram] file check failed: %s: %s', path, messageOf(error));
                failures.push(`- ${richLiteral(path)}: не удалось прочитать, подробности в журнале DSH`);
            }
        }
        return { ready, failures };
    }
    async sendDocuments(chat, files, failures) {
        for (const file of files) {
            if (this.stopped)
                return;
            try {
                await this.client.sendDocument(chat.target, await openAsBlob(file.verifiedPath), basename(file.path), file.description === undefined ? undefined : truncateText(file.description, MAX_CAPTION_LENGTH), this.abortController.signal);
            }
            catch (error) {
                if (this.stopped)
                    return;
                this.ctx.logger?.error?.('[telegram] file delivery failed: %s: %s', file.path, messageOf(error));
                this.noteSendFailure(chat.target, error);
                failures.push(`- ${richLiteral(file.path)}: ошибка отправки, подробности в журнале DSH`);
            }
        }
        if (this.stopped)
            return;
        if (failures.length > 0) {
            await this.safeSend(chat.target, ['⚠️ **Часть файлов не отправлена**', '', ...failures, '', 'Файлы доступны в рабочей области DSH.'].join('\n'));
        }
    }
    enqueue(chat, task) {
        chat.queue = chat.queue.then(task).catch((error) => {
            if (!this.stopped)
                this.ctx.logger?.error?.('[telegram] chat task failed: %s', messageOf(error));
        });
        return chat.queue;
    }
    async deleteMessageIds(target, messageIds) {
        const unique = [...new Set(messageIds)];
        for (let offset = 0; offset < unique.length; offset += 100) {
            try {
                await this.client.deleteMessages(target, unique.slice(offset, offset + 100), this.abortController.signal);
            }
            catch (error) {
                if (this.stopped)
                    return;
                if (!isMissingMessage(error))
                    this.ctx.logger?.warn?.('[telegram] message cleanup failed: %s', messageOf(error));
            }
        }
    }
    startTyping(chat) {
        this.stopTyping(chat);
        chat.typingTimer = setInterval(() => { void this.safeAction(chat.target, 'typing'); }, 4000);
    }
    stopTyping(chat) {
        clearInterval(chat.typingTimer);
        chat.typingTimer = undefined;
    }
    async safeAnswerCallback(callbackId, text, showAlert) {
        try {
            await this.client.answerCallbackQuery(callbackId, text === undefined ? undefined : truncateText(text, 200), showAlert, this.abortController.signal);
        }
        catch (error) {
            if (!this.stopped)
                this.ctx.logger?.warn?.('[telegram] callback acknowledgement failed: %s', messageOf(error));
        }
    }
    /** Fixed notices use the same native Rich Markdown transport as assistant replies. */
    async safeSend(target, text) {
        try {
            return (await this.client.sendRichMessage(target, text, this.abortController.signal)).message_id;
        }
        catch (error) {
            if (!this.stopped)
                this.ctx.logger?.error?.('[telegram] delivery failed: %s', messageOf(error));
            this.noteSendFailure(target, error);
            return undefined;
        }
    }
    async safeAction(target, action) {
        try {
            await this.client.sendChatAction(target, action, this.abortController.signal);
        }
        catch (error) {
            if (!this.stopped)
                this.ctx.logger?.warn?.('[telegram] chat action %s failed: %s', action, messageOf(error));
        }
    }
}
