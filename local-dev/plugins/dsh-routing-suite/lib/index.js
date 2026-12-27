import z from "@deepseek-ai/schemastery";
import { z as validator } from "zod";
//#region src/router.mjs
const ROUTING_SECTION = "routing-suite-guidance";
const INSPECT_INTENT_PATTERNS = [/(?:исправ|почин|отлад|диагност|проверь|проверить|проверк|причин|почему|ревью|аудит|мигр|рефактор|оптимиз|обнов|совместим|уязвим|регресс)/gi, /修复|排查|调试|报错|为什么|审查|检查|迁移|重构|优化|升级|兼容|漏洞|回归/gi, /\b(?:fix|debug|diagnos\w*|review|audit|inspect|migrat\w*|refactor\w*|optimi[sz]\w*|upgrade|compat\w*|regression)\b/gi];
const INSPECT_SYMPTOM_PATTERNS = [/(?:ошибк|сбо[йя]|слом|не работает|нерабоч)/gi, /错误|失败|损坏/gi, /\b(?:error|failing|failed|broken)\b/gi];
const DIRECT_PATTERNS = [/(?:созда[йтн]|создать|разработ|реализ|сгенер|напиши|написать|добав|постро)/gi, /新建|创建|开发|实现|生成|搭建|从零|写一个|新增|添加/gi, /\b(?:build|create|implement|generate|scaffold|develop|write|add|new)\b/gi];
const GUIDANCE = {
	"inspect-first": "Порядок работы: сначала изучи факты и причину. В рамках выбранного ASK / PLAN / BUILD выполни разрешённое действие; при реализации внеси минимальную правку и проверь её. Сохраняй действующие ограничения и Quality.",
	direct: "Порядок работы: переходи к результату задачи без лишних этапов. Сохраняй выбранный ASK / PLAN / BUILD, действующие ограничения и Quality; реализацию выполняй только когда режим её разрешает, затем проверь результат."
};
function score(text, patterns) {
	let total = 0;
	for (const pattern of patterns) total += text.match(pattern)?.length ?? 0;
	return total;
}
function extractText(data) {
	const message = data?.message ?? data;
	if (typeof message === "string") return message;
	return (Array.isArray(message?.content) ? message.content : []).filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("\n");
}
function firstUserText(session) {
	const events = Array.isArray(session?.events) ? session.events : [];
	for (const event of events) {
		if (event?.type !== "user/message") continue;
		const outer = event.data;
		const message = outer?.message ?? outer;
		const source = outer?.source ?? message?.source;
		if (source?.kind && source.kind !== "user") continue;
		const text = extractText(outer).trim();
		if (text) return text;
	}
	return "";
}
function classifyTask(text) {
	const input = typeof text === "string" ? text.trim() : "";
	if (!input) return "neutral";
	const inspectIntent = score(input, INSPECT_INTENT_PATTERNS);
	const inspectSymptom = score(input, INSPECT_SYMPTOM_PATTERNS);
	const direct = score(input, DIRECT_PATTERNS);
	if (inspectIntent > 0) return "inspect-first";
	if (direct > 0) return "direct";
	if (inspectSymptom > 0) return "inspect-first";
	return "neutral";
}
function resolveMode(strategy, session) {
	if (strategy === "inspect-first" || strategy === "direct") return strategy;
	return classifyTask(firstUserText(session));
}
function applyRoutingToAssembly(assembled, mode) {
	if (mode === "neutral" || !GUIDANCE[mode] || !Array.isArray(assembled?.sections)) return assembled;
	const sections = assembled.sections.filter((section) => section?.name !== ROUTING_SECTION);
	sections.push({
		name: ROUTING_SECTION,
		text: GUIDANCE[mode],
		order: 10
	});
	return {
		...assembled,
		sections
	};
}
//#endregion
//#region src/index.ts
const name = "dsh-routing-suite";
const inject = ["systemPrompt", "webServer", "sessionProjections"];
const routingPreset = "routing-suite";
function selectedPreset(session, projections) {
  return projections.stateOf(session, "agentPreset");
}
function isUserTask(data) {
  const message = data?.message ?? data;
  return (!message?.source?.kind || message.source.kind === "user") && !!extractText(data).trim();
}
const Config = z.object({
	enabled: z.boolean().default(true).volatile(),
	strategy: z.union([
		"auto",
		"inspect-first",
		"direct"
	]).default("auto").volatile()
});
function apply(ctx, config) {
	const settings = () => ({ enabled: config.enabled.get(), strategy: config.strategy.get() });
  const claimed = new WeakMap();
  ctx.sessionProjections.register({
    key: "routingSuiteFirstTask", stateSchema: validator.union([validator.null(), validator.enum(["neutral", "inspect-first", "direct"])]),
    init: () => null, stateVersion: 1,
    apply: (state, event) => state === null && event.type === "user/message" && isUserTask(event.data)
      ? classifyTask(extractText(event.data)) : state
  });
  ctx.on("agent/inbox/claimed", ({ agent, message }) => {
    if (ctx.get('projectPresets')?.featuresFor(agent).development === false) return;
    if (!claimed.has(agent.session) && isUserTask(message)) claimed.set(agent.session, classifyTask(extractText(message)));
  });
	ctx.on("system-prompt/assemble", async (_assembly, context, next) => {
		const assembled = await next();
		const { enabled, strategy } = settings();
		if (!enabled || ctx.get('projectPresets')?.featuresFor(context?.agent).development === false) return assembled;
		const session = context?.agent?.session;
		if (!session || selectedPreset(session, ctx.sessionProjections) !== "routing-suite" && !ctx.get('projectPresets')?.featuresForPreset?.(selectedPreset(session, ctx.sessionProjections))?.development) return assembled;
    const mode = strategy === "auto" ? ctx.sessionProjections.stateOf(session, "routingSuiteFirstTask") ?? claimed.get(session) ?? "neutral" : strategy;
    return applyRoutingToAssembly(assembled, mode);
	});
	ctx.effect(() => ctx.webServer.register({
		kind: "prefix",
		path: "/routing-suite/api",
		handler: async (req, res) => {
			const path = new URL(req.url ?? "/", "http://localhost").pathname.replace(/^\/routing-suite\/api/, "") || "/";
			res.setHeader("content-type", "application/json; charset=utf-8");
			if (req.method === "GET" && path === "/status") {
				const { enabled, strategy } = settings();
				res.statusCode = 200;
				res.end(JSON.stringify({
					ok: true,
					enabled,
					strategy,
					preset: routingPreset
				}));
				return;
			}
			res.statusCode = 404;
			res.end(JSON.stringify({
				ok: false,
				error: "not found"
			}));
		}
	}), "routing-suite: read-only status API");
}
//#endregion
export { Config, apply, inject, name, routingPreset, selectedPreset };

//# sourceMappingURL=index.js.map
// devdsh-routing-settings-r151

// dsh-project-presets-r211
