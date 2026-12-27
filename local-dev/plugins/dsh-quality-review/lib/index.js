/**
 * dsh-quality-review bundle entry.
 *
 * Exports the Cordis plugin contract consumed by the dsh loader:
 *  - `name`   display metadata
 *  - `inject` required services (llm — part of dsh-base)
 *  - `Config` validated Standard-Schema configuration
 *  - `apply(ctx, config)` the plugin body
 *
 * Behavior: on `agent/turn-stopping` — the moment a turn is about to close —
 * take the assistant's latest visible reply, audit it with an independent
 * reviewer model, and when the verdict is "fail" steer the agent with a
 * concrete fix request so the turn stays open and the model revises. Each
 * turn allows at most `maxRounds` steered follow-ups (default 2), which is
 * the hard loop guard.
 */
import Config from './config.js';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { Reviewer, renderFixRequest } from './reviewer.js';
export const name = 'quality-review';
export const inject = ['llm'];
export { Config };
/** Concatenate the visible text blocks of one derived message. */
function textOf(message) {
    if (!Array.isArray(message.content))
        return '';
    return message.content
        .filter((block) => block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join('\n');
}
// devdsh-quality-review-context-r370: служебные user-сообщения DSH не являются вопросом пользователя.
const CONTEXT_KINDS = new Set(['runtime-context', 'skill-catalog', 'agent-instructions', 'working-directory', 'time-context', 'tmux-context', 'system-reminder', 'plugin', 'fallback']);
const CONTEXT_FORMS = new Set(['notice', 'recall', 'context']);
const CONTEXT_LIMIT = 3000;
const CONTEXT_ITEM_LIMIT = 700;
const EXCHANGE_ITEM_LIMIT = 500;
const EXCHANGE_ITEMS = 6;
function sourceKind(message) {
    const kind = message?.source?.kind;
    return typeof kind === 'string' ? kind : '';
}
function isReviewNotice(message, text) {
    const kind = sourceKind(message);
    return kind === 'quality-review' || kind === 'plugin:quality-review' || text.startsWith('[Проверка качества]') || text.startsWith('[质量审核]');
}
function isServiceContext(message) {
    if (message.role === 'developer' || message.role === 'system')
        return true;
    if (message.role !== 'user')
        return false;
    const kind = sourceKind(message);
    if (kind === '' || kind === 'user')
        return false;
    return CONTEXT_KINDS.has(kind) || kind.startsWith('devdsh-') || kind.startsWith('plugin:') || CONTEXT_FORMS.has(message.source?.form);
}
function clip(text, limit) {
    const value = text.trim();
    return value.length <= limit ? value : `${value.slice(0, limit).trimEnd()}…`;
}
/**
 * Extract the review material from the derived history: the newest assistant
 * reply, the newest real user prompt before it, an excerpt of DSH service
 * context and of the previous turns.
 */
function extractReviewMaterial(session) {
    const messages = session.deriveMessages();
    let assistantReply = '';
    let replyIndex = -1;
    let userPrompt = '';
    let promptIndex = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i];
        if (assistantReply === '' && message.role === 'assistant') {
            assistantReply = textOf(message);
            replyIndex = i;
            continue;
        }
        if (assistantReply !== '' && message.role === 'user') {
            const text = textOf(message);
            // Skip steered fix requests and DSH service context when locating the prompt.
            if (text.trim() === '' || isReviewNotice(message, text) || isServiceContext(message))
                continue;
            userPrompt = text;
            promptIndex = i;
            break;
        }
    }
    const context = [];
    const kinds = new Set();
    let used = 0;
    for (let i = replyIndex - 1; i >= 0 && used < CONTEXT_LIMIT; i--) {
        const message = messages[i];
        if (!isServiceContext(message))
            continue;
        const kind = sourceKind(message) || message.role;
        const text = textOf(message);
        if (kinds.has(kind) || text.trim() === '' || isReviewNotice(message, text))
            continue;
        kinds.add(kind);
        const item = `(${kind}) ${clip(text, Math.min(CONTEXT_ITEM_LIMIT, CONTEXT_LIMIT - used))}`;
        used += item.length;
        context.push(item);
    }
    const exchange = [];
    for (let i = promptIndex - 1; i >= 0 && exchange.length < EXCHANGE_ITEMS; i--) {
        const message = messages[i];
        const text = textOf(message);
        if (text.trim() === '')
            continue;
        if (message.role === 'assistant')
            exchange.push(`Ассистент: ${clip(text, EXCHANGE_ITEM_LIMIT)}`);
        else if (message.role === 'user' && isReviewNotice(message, text))
            exchange.push(clip(text, 300));
        else if (message.role === 'user' && !isServiceContext(message))
            exchange.push(`Пользователь: ${clip(text, EXCHANGE_ITEM_LIMIT)}`);
    }
    return { userPrompt, assistantReply, sessionContext: context.reverse().join('\n\n'), previousExchange: exchange.reverse().join('\n\n') };
}
/**
 * Per-agent, per-turn review bookkeeping. The counter lives outside the agent
 * loop and is keyed by (agent id, turn), so a session reload or plugin HMR
 * starts fresh while the hard cap still blocks runaway steering inside a
 * process lifetime.
 */
class RoundLedger {
    counts = new Map();
    key(agentId, turn) {
        return `${agentId}#${turn}`;
    }
    /** Current review round for this turn (0 = not yet reviewed). */
    get(agentId, turn) {
        return this.counts.get(this.key(agentId, turn)) ?? 0;
    }
    /** Record one more steered review round; returns the new count. */
    bump(agentId, turn) {
        const key = this.key(agentId, turn);
        const next = (this.counts.get(key) ?? 0) + 1;
        this.counts.set(key, next);
        return next;
    }
    /** Bound memory: drop everything except the newest N turns per agent. */
    prune(maxEntries = 500) {
        if (this.counts.size <= maxEntries)
            return;
        const keys = [...this.counts.keys()];
        for (const key of keys.slice(0, keys.length - maxEntries))
            this.counts.delete(key);
    }
}
function resolveRoute(agent, config) {
    // devdsh-quality-review-r291: DSH 0.2 keeps the agent route in agent.options.
    const provider = config.reviewer.provider !== '' ? config.reviewer.provider : agent.options?.provider ?? agent.provider;
    const model = config.reviewer.model !== '' ? config.reviewer.model : agent.options?.model ?? agent.model;
    if (provider === undefined || provider === '' || model === undefined || model === '')
        return undefined;
    return { provider, model };
}
export function apply(ctx, config) {
    const log = ctx.logger('quality-review');
    const ledger = new RoundLedger();
    ctx.on('agent/turn-stopping', async ({ agent, turn, signal }) => {
        if (ctx.get('projectPresets')?.featuresFor(agent).review === false) return;
        if (!config.enabled)
            return;
        if (config.maxRounds === 0)
            return;
        const round = ledger.get(agent.id, turn);
        if (round >= config.maxRounds) {
            if (round > 0) {
                log.info(`agent "${agent.id}" turn ${turn}: review budget exhausted (${round}/${config.maxRounds}), letting the turn close`);
            }
            return;
        }
        const { userPrompt, assistantReply, sessionContext, previousExchange } = extractReviewMaterial(agent.session);
        if (assistantReply.trim() === '')
            return;
        if (assistantReply.length < config.minReplyChars && round === 0)
            return;
        const route = resolveRoute(agent, config);
        if (route === undefined) {
            log.warn(`agent "${agent.id}" turn ${turn}: no reviewer route available (agent route unknown and reviewer not configured); skipping review`);
            return;
        }
        log.info(`agent "${agent.id}" turn ${turn}: reviewing reply (${assistantReply.length} chars, round ${round + 1}/${config.maxRounds}) via ${route.provider}/${route.model}`);
        let verdict;
        try {
            const reviewer = new Reviewer(ctx.llm, route, config);
            verdict = await reviewer.review({ userPrompt, assistantReply, sessionContext, previousExchange, round: round + 1, maxRounds: config.maxRounds }, signal);
        }
        catch (error) {
            if (signal.aborted)
                return;
            log.warn(`agent "${agent.id}" turn ${turn}: reviewer call failed, letting the turn close: ${String(error)}`);
            return;
        }
        if (signal.aborted)
            return;
        if (verdict.pass) {
            log.info(`agent "${agent.id}" turn ${turn}: review passed`);
            return;
        }
        const nextRound = ledger.bump(agent.id, turn);
        ledger.prune();
        log.info(`agent "${agent.id}" turn ${turn}: review failed with ${verdict.issues.length} issue(s); steering fix request (round ${nextRound}/${config.maxRounds})`);
        // devdsh-quality-review-message-id: событие сессии требует message.id.
        agent.steer(createUserMessage({
            content: [{ type: 'text', text: renderFixRequest(verdict, nextRound, config.maxRounds) }],
            source: { kind: 'quality-review', form: 'notice', summary: 'Проверка качества: доработка ответа' },
        }));
    });
    log.info('quality-review ready: auditing assistant turns on turn-stopping');
}
//# sourceMappingURL=index.js.map
// dsh-project-presets-r211
