export class ReviewError extends Error {
}
const SYSTEM_PROMPT = `Ты — строгий и придирчивый, но справедливый проверяющий качества ответов ИИ. Твоя задача — проверить итоговый ответ другого ИИ-ассистента на вопрос пользователя.

Оценивай только по включённым ниже критериям; выключенные критерии не комментируй.

Правила оценки:
- Ставь «не пройдено», только если в ответе есть **явная, существенная** проблема. Стилистические предпочтения и необязательные улучшения причиной не являются.
- Если не уверен, верно ли утверждение, считай проверку пройденной: лучше пропустить, чем придраться ошибочно.
- Ассистент видит всю историю диалога и служебный контекст сессии DSH (проект, режим доступа, правила, уроки проекта); тебе дана только выдержка. Сведения о проекте, сессии или прошлых ходах, которых нет в выдержке, не считай выдумкой, если выдержка им явно не противоречит.
- Твой ответ разбирает программа: выведи только один JSON-объект, без другого текста, пояснений и ограждений Markdown.

Формат вывода (строго):
{"pass": true}
или
{"pass": false, "issues": [{"aspect": "<критерий>", "problem": "<в чём конкретно проблема>", "suggestion": "<как исправить>"}]}

В issues включай только существенные проблемы, каждую настолько конкретно, чтобы по ней можно было сразу исправить ответ. Поля problem и suggestion пиши по-русски.`;
function enabledAspects(config) {
    const labels = [
        ['factualAccuracy', 'Фактическая точность', 'нет ли в ответе явных фактических ошибок, выдуманных ссылок, данных или понятий'],
        ['completeness', 'Полнота', 'ответил ли ассистент на все вопросы пользователя, не упущено ли главное'],
        ['logicalConsistency', 'Логическая согласованность', 'нет ли противоречий в рассуждении, следуют ли выводы из доводов'],
        ['instructionFollowing', 'Следование указаниям', 'не нарушены ли явные требования пользователя к формату, языку, объёму и другим ограничениям'],
    ];
    return labels
        .filter(([key]) => config.aspects[key])
        .map(([, name, desc]) => `- ${name}: ${desc}`);
}
// devdsh-quality-review-context-r370
function renderSessionContext(request) {
    const blocks = [];
    if (typeof request.sessionContext === 'string' && request.sessionContext.trim() !== '')
        blocks.push(`[Контекст сессии — выдержка из служебных сообщений DSH]\n${request.sessionContext}`);
    if (typeof request.previousExchange === 'string' && request.previousExchange.trim() !== '')
        blocks.push(`[Предыдущие ходы — выдержка]\n${request.previousExchange}`);
    blocks.push('[Важно] Ассистент видит всю историю диалога и служебный контекст сессии, здесь только выдержка. Если сведений нет в вопросе пользователя или в выдержке, это не доказывает, что ассистент их выдумал.');
    return `${blocks.join('\n\n')}\n\n`;
}
export function renderReviewPrompt(request, config) {
    // devdsh-quality-review-r291
    const aspects = enabledAspects(config);
    const aspectBlock = aspects.length > 0 ? aspects.join('\n') : '- Общее качество: разумен ли ответ, достоверен и полезен';
    return `Проверь качество ответа ИИ-ассистента.

[Включённые критерии]
${aspectBlock}

${renderSessionContext(request)}[Вопрос пользователя]
${request.userPrompt.trim() === '' ? '(исходный текст недоступен — оценивай по самому ответу)' : request.userPrompt}

[Ответ ИИ-ассистента]
${request.assistantReply}

[Раунд проверки] ${request.round} из ${request.maxRounds}${request.round > 1 ? ' (ответ уже исправлен по замечаниям прошлого раунда — в первую очередь проверь, устранены ли они)' : ''}

Дай итог проверки (только JSON):`;
}
/** Accumulate a dsh-llm stream into plain text. */
async function collectText(stream, signal) {
    let text = '';
    for await (const chunk of stream) {
        signal.throwIfAborted();
        const c = chunk;
        if (c.type === 'text-delta' && typeof c.text === 'string')
            text += c.text;
        else if (c.type === 'finish' && c.reason && (c.reason.kind === 'error' || c.reason.kind === 'aborted')) {
            throw new ReviewError(`reviewer call failed: ${c.reason.kind}: ${c.reason.failure?.message ?? 'unknown'}`);
        }
    }
    return text;
}
/** Extract the first balanced JSON object from arbitrary text. */
export function extractJsonObject(text) {
    const start = text.indexOf('{');
    if (start < 0)
        return undefined;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
        const ch = text[i];
        if (inString) {
            if (escaped)
                escaped = false;
            else if (ch === '\\')
                escaped = true;
            else if (ch === '"')
                inString = false;
            continue;
        }
        if (ch === '"')
            inString = true;
        else if (ch === '{')
            depth++;
        else if (ch === '}') {
            depth--;
            if (depth === 0)
                return text.slice(start, i + 1);
        }
    }
    return undefined;
}
function normalizeIssue(value) {
    if (typeof value !== 'object' || value === null)
        return undefined;
    const v = value;
    const problem = typeof v.problem === 'string' ? v.problem.trim() : '';
    if (problem === '')
        return undefined;
    return {
        aspect: typeof v.aspect === 'string' && v.aspect.trim() !== '' ? v.aspect.trim() : 'Общее',
        problem,
        suggestion: typeof v.suggestion === 'string' ? v.suggestion.trim() : '',
    };
}
export function parseVerdict(raw) {
    const json = extractJsonObject(raw);
    if (json === undefined)
        return { pass: true, issues: [], raw };
    try {
        const parsed = JSON.parse(json);
        if (parsed.pass !== false)
            return { pass: true, issues: [], raw };
        const issues = Array.isArray(parsed.issues)
            ? parsed.issues.map(normalizeIssue).filter((i) => i !== undefined)
            : [];
        // A fail verdict without any actionable issue cannot be fixed — treat as pass.
        if (issues.length === 0)
            return { pass: true, issues: [], raw };
        return { pass: false, issues, raw };
    }
    catch {
        return { pass: true, issues: [], raw };
    }
}
export class Reviewer {
    llm;
    route;
    config;
    constructor(llm, route, config) {
        this.llm = llm;
        this.route = route;
        this.config = config;
    }
    async review(request, signal) {
        const timeout = AbortSignal.timeout(this.config.review.timeoutMs);
        const combined = signal !== undefined ? AbortSignal.any([signal, timeout]) : timeout;
        const stream = this.llm.stream({
            provider: this.route.provider,
            model: this.route.model,
            messages: [
                {
                    role: 'user',
                    content: [{ type: 'text', text: renderReviewPrompt(request, this.config) }],
                },
            ],
            system: SYSTEM_PROMPT,
            maxTokens: this.config.review.maxTokens,
            temperature: this.config.review.temperature,
            signal: combined,
        });
        const raw = await collectText(stream, combined);
        return parseVerdict(raw);
    }
}
/** Render the steered follow-up message sent back to the agent. */
export function renderFixRequest(verdict, round, maxRounds) {
    // devdsh-quality-review-r291
    const items = verdict.issues
        .map((issue, index) => {
        const suggestion = issue.suggestion === '' ? '' : `\n   Как исправить: ${issue.suggestion}`;
        return `${index + 1}. [${issue.aspect}] ${issue.problem}${suggestion}`;
    })
        .join('\n');
    const tail = round >= maxRounds ? '\n\nЭто последняя попытка исправления: исправь всё, что возможно.' : '';
    return `[Проверка качества] Предыдущий ответ не прошёл проверку (раунд ${round} из ${maxRounds}), замечаний: ${verdict.issues.length}.\n\n${items}\n\nИсправь ответ по этим замечаниям: дай полный исправленный ответ без пересказа замечаний и начни его строкой «_Уточнённый ответ после проверки качества_». Если замечание неверно или его нельзя исправить (например, сведения взяты из контекста сессии или прошлых ходов), не меняй это место и в конце ответа коротко объясни почему.${tail}`;
}
//# sourceMappingURL=reviewer.js.map