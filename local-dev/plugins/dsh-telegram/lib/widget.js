/**
 * The `telegram_widget` tool: lets the Agent send its own Bot API 10.4 widget
 * (`sendWidget`) into the bound private chat and later replace that widget's
 * chat state (`editMessageWidgetData`). Disabled by default in DevDSH
 * (`enableWidgetTool: false`), since Telegram refuses widgets for general bots.
 * @module telegram/widget
 */
import { deflateSync } from 'node:zlib';
import { WIDGET_TEMPLATES } from './widget-templates.js';
export const WIDGET_TOOL_NAME = 'telegram_widget';
/** Bot API 10.4 limits for one widget. */
export const MAX_WIDGET_HTML_BYTES = 32768;
export const MAX_WIDGET_COMPRESSED_BYTES = 4096;
export const MAX_WIDGET_DATA_BYTES = 1024;
export const MAX_WIDGET_CAPTION_LENGTH = 1024;
const MIN_WIDGET_WIDTH = 200;
const MIN_WIDGET_HEIGHT = 50;
const MAX_WIDGET_HEIGHT = 600;
const encoder = new TextEncoder();
function byteLength(text) {
    return encoder.encode(text).length;
}
/** Thrown for arguments the model can fix; the message is shown to it as the tool error. */
export class WidgetArgsError extends Error {
}
function optionalInteger(value, name, min, max) {
    if (value === undefined || value === null)
        return undefined;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || (max !== undefined && value > max)) {
        throw new WidgetArgsError(`${name} должно быть целым числом ${max === undefined ? `не меньше ${min}` : `от ${min} до ${max}`} (логические пиксели)`);
    }
    return value;
}
function checkData(data) {
    if (data === undefined || data === null)
        return undefined;
    if (typeof data !== 'string')
        throw new WidgetArgsError('data должна быть строкой (обычно JSON)');
    const bytes = byteLength(data);
    if (bytes > MAX_WIDGET_DATA_BYTES) {
        throw new WidgetArgsError(`Размер data (${bytes} байт) превышает лимит ${MAX_WIDGET_DATA_BYTES} байт`);
    }
    return data;
}
/** Validate one call against the Bot API 10.4 limits before anything is sent. */
export function parseWidgetArgs(args) {
    const input = (typeof args === 'object' && args !== null ? args : {});
    const action = input.action ?? 'send';
    if (action === 'update') {
        const messageId = input.message_id;
        if (typeof messageId !== 'number' || !Number.isSafeInteger(messageId) || messageId <= 0) {
            throw new WidgetArgsError('Для update нужен message_id, возвращённый ранее вызовом send');
        }
        const data = checkData(input.data);
        if (data === undefined)
            throw new WidgetArgsError('Для update нужна строка data (пустая строка очищает состояние)');
        return { action, messageId, data };
    }
    if (action !== 'send')
        throw new WidgetArgsError('action должен быть send или update');
    if (input.template !== undefined && input.template !== null)
        return parseTemplateSend(input);
    const html = input.html;
    if (typeof html !== 'string' || html.trim() === '')
        throw new WidgetArgsError('Для send нужен html или template');
    if (html.includes('\u0000'))
        throw new WidgetArgsError('html не должен содержать символ NUL');
    const htmlBytes = byteLength(html);
    if (htmlBytes > MAX_WIDGET_HTML_BYTES) {
        throw new WidgetArgsError(`Размер html (${htmlBytes} байт) превышает лимит ${MAX_WIDGET_HTML_BYTES} байт`);
    }
    const compressed = deflateSync(Buffer.from(html, 'utf8'), { level: 9 }).length;
    if (compressed > MAX_WIDGET_COMPRESSED_BYTES) {
        throw new WidgetArgsError(`Сжатый html (${compressed} байт) превышает лимит ${MAX_WIDGET_COMPRESSED_BYTES} байт; сократите код и вынесите данные в data`);
    }
    const caption = checkCaption(input.caption);
    const data = checkData(input.data);
    const width = optionalInteger(input.width, 'width', MIN_WIDGET_WIDTH);
    const height = optionalInteger(input.height, 'height', MIN_WIDGET_HEIGHT, MAX_WIDGET_HEIGHT);
    return {
        action,
        html,
        caption,
        ...(data === undefined || data === '' ? {} : { data }),
        ...(width === undefined ? {} : { width }),
        ...(height === undefined ? {} : { height }),
    };
}
function checkCaption(value) {
    const caption = typeof value === 'string' ? value.trim() : '';
    if (caption === '')
        throw new WidgetArgsError('Для send требуется непустой caption (текстовая подпись)');
    if ([...caption].length > MAX_WIDGET_CAPTION_LENGTH) {
        throw new WidgetArgsError(`caption превышает ${MAX_WIDGET_CAPTION_LENGTH} символов`);
    }
    return caption;
}
function parseTemplateSend(input) {
    const name = input.template;
    if (typeof name !== 'string' || !Object.hasOwn(WIDGET_TEMPLATES, name)) {
        throw new WidgetArgsError(`Неизвестный шаблон ${String(name)}; доступны: ${Object.keys(WIDGET_TEMPLATES).join(', ')}`);
    }
    if (input.html !== undefined && input.html !== null)
        throw new WidgetArgsError('Укажите либо template, либо html, но не оба сразу');
    const data = checkData(input.data);
    let parsed;
    try {
        parsed = data === undefined ? undefined : JSON.parse(data);
    }
    catch {
        parsed = undefined;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new WidgetArgsError(`Шаблон ${name} требует JSON-объект в поле data`);
    }
    const height = optionalInteger(input.height, 'height', MIN_WIDGET_HEIGHT, MAX_WIDGET_HEIGHT);
    return {
        action: 'send',
        html: WIDGET_TEMPLATES[name].html,
        caption: checkCaption(input.caption),
        data: data,
        ...(height === undefined ? {} : { height }),
    };
}
const TEMPLATE_FORMATS = Object.values(WIDGET_TEMPLATES).map(template => `- ${template.format}`);
const DESCRIPTION = [
    'Отправить HTML-виджет Telegram Bot API 10.4 в текущий личный чат или обновить его данные.',
    'action="send": обязателен caption. Можно передать template + data либо автономный html (до 32768 байт, до 4096 байт после сжатия zlib).',
    'Доступные шаблоны:',
    ...TEMPLATE_FORMATS,
    'action="update": обязательны message_id и data; заменяет состояние виджета целиком.',
].join('\n');
const PARAMETERS = {
    type: 'object',
    additionalProperties: false,
    properties: {
        action: { type: 'string', enum: ['send', 'update'], description: 'send — отправить виджет (по умолчанию); update — обновить data.' },
        template: {
            type: 'string',
            enum: Object.keys(WIDGET_TEMPLATES),
            description: 'Имя встроенного шаблона (вместо html).',
        },
        html: {
            type: 'string',
            description: `Автономный HTML-документ (до ${MAX_WIDGET_HTML_BYTES} байт, до ${MAX_WIDGET_COMPRESSED_BYTES} байт в zlib).`,
        },
        caption: {
            type: 'string',
            description: `Текстовая подпись под виджетом (до ${MAX_WIDGET_CAPTION_LENGTH} символов).`,
        },
        data: {
            type: 'string',
            description: `Состояние виджета (обычно JSON, до ${MAX_WIDGET_DATA_BYTES} байт).`,
        },
        message_id: { type: 'integer', description: 'Идентификатор сообщения для action="update".' },
        width: { type: 'integer', description: `Необязательно: ширина в логических пикселях (от ${MIN_WIDGET_WIDTH}).` },
        height: { type: 'integer', description: `Необязательно: высота в логических пикселях (${MIN_WIDGET_HEIGHT}–${MAX_WIDGET_HEIGHT}).` },
    },
};
const OUTPUT_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    properties: {
        action: { type: 'string', enum: ['send', 'update'] },
        messageId: { type: 'integer' },
    },
    required: ['action', 'messageId'],
};
export function widgetToolDefinition(handlers) {
    return {
        name: WIDGET_TOOL_NAME,
        description: DESCRIPTION,
        parameters: PARAMETERS,
        timeoutMs: 30000,
        output: {
            schema: OUTPUT_SCHEMA,
            render: (_args, value) => {
                const { action, messageId } = value;
                return [{
                        type: 'text',
                        text: action === 'send'
                            ? `Виджет отправлен, message_id=${messageId}. Для обновления передайте action="update" с этим message_id и новыми data.`
                            : `Данные виджета ${messageId} обновлены.`,
                    }];
            },
        },
        async execute(args, exec) {
            const request = parseWidgetArgs(args);
            if (request.action === 'send') {
                const messageId = await handlers.send(exec.agent, request, exec.signal);
                return { action: 'send', messageId };
            }
            await handlers.update(exec.agent, request, exec.signal);
            return { action: 'update', messageId: request.messageId };
        },
    };
}
export const WIDGET_PROMPT_LINES = [
    `- Виджеты (${WIDGET_TOOL_NAME}, Telegram Bot API 10.4): используй только когда нужен интерактивный локальный блок, недоступный в обычном Rich Markdown. Если Telegram отклоняет виджет для бота, отвечай обычным текстом.`,
    `- Лимиты виджета: HTML до ${MAX_WIDGET_HTML_BYTES} байт (zlib до ${MAX_WIDGET_COMPRESSED_BYTES} байт), data до ${MAX_WIDGET_DATA_BYTES} байт, caption до ${MAX_WIDGET_CAPTION_LENGTH} символов.`,
];
