window.__ModuleLoader__.load({
	id: "@linxin666/dsh-client-ui-message-edit",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let react_jsx_runtime = require("react/jsx-runtime");
		//#region src/core/transcript.ts
		/**
		* Extract text only when every content block can be replayed verbatim.
		* Attachments are excluded rather than silently dropped from the new prompt.
		* @param content - durable user-message content blocks.
		* @returns the original text, or null for empty or non-text-only content.
		*/
		function userMessageText(content) {
			if (content.length === 0) return null;
			let text = "";
			for (const block of content) {
				if (block.type !== "text" || typeof block.text !== "string") return null;
				text += block.text;
			}
			return text.trim() === "" ? null : text;
		}
		/**
		* Select the ordinary turn-opening user message for one Turn tail.
		* Steering and injected context have different Chat node kinds and never
		* match. A zero or negative message seq has no real preceding event and is
		* rejected instead of sending an invalid fork boundary.
		* @param snapshot - current Chat projection.
		* @param turn - owning Turn number from the tail location.
		* @returns the editable target, or null when this Turn has none.
		*/
		function messageEditTarget(snapshot, turn) {
			for (const node of snapshot.nodes.values()) {
				if (node.kind !== "user") continue;
				const location = node.location;
				if (location.kind !== "turn" && location.kind !== "step" || location.turn.turn !== turn) continue;
				const data = node.data;
				const text = userMessageText(data.content);
				const seq = data.seq;
				if (text === null || !Number.isSafeInteger(seq) || seq <= 0) return null;
				return {
					text,
					seq,
					forkAtSeq: seq - 1
				};
			}
			return null;
		}
		//#endregion
		//#region src/client/semantic.ts
		/** Semantic anchors owned by the message-edit plugin. */
		const MESSAGE_EDIT_PLUGIN_ATTR = "message-edit";
		const MESSAGE_EDIT_PART_ENTRY = "entry";
		const MESSAGE_EDIT_PART_EDITOR = "editor";
		//#endregion
		//#region \0dsh-css:packages/dsh-message-edit/src/client/message-edit.module.css.mjs
		const css = ".gbJVYa_trigger,.gbJVYa_secondary,.gbJVYa_primary{min-height:30px;font:inherit;cursor:pointer;border:0;border-radius:7px;padding:4px 9px;font-size:12px;line-height:20px}.gbJVYa_trigger,.gbJVYa_secondary{color:var(--dsw-alias-label-secondary);background:0 0}.gbJVYa_trigger:hover:not(:disabled),.gbJVYa_secondary:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}.gbJVYa_trigger:focus-visible,.gbJVYa_secondary:focus-visible,.gbJVYa_primary:focus-visible,.gbJVYa_textarea:focus-visible{box-shadow:0 0 0 2px var(--dsw-alias-bg-layer-1), 0 0 0 4px var(--dsw-alias-brand-primary);outline:none}.gbJVYa_trigger:disabled,.gbJVYa_secondary:disabled,.gbJVYa_primary:disabled{cursor:not-allowed;opacity:.55}.gbJVYa_editor{width:calc(100% + 32px);max-width:var(--dsh-composer-card-max-width);box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);border-radius:12px;flex-direction:column;align-self:center;gap:8px;padding:12px;display:flex}.gbJVYa_textarea{box-sizing:border-box;resize:vertical;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);width:100%;min-height:96px;max-height:40vh;color:var(--dsw-alias-label-primary);font:inherit;border-radius:8px;padding:10px;font-size:14px;line-height:1.6}.gbJVYa_hint{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}.gbJVYa_error{color:var(--dsw-alias-label-error);overflow-wrap:anywhere;font-size:12px;line-height:18px}.gbJVYa_actions{flex-wrap:wrap;justify-content:flex-end;gap:8px;display:flex}.gbJVYa_primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}.gbJVYa_primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}@media (width<=600px){.gbJVYa_editor{padding:10px}.gbJVYa_actions>button{flex:120px}}";
		const tagId = "@linxin666/dsh-client-ui-message-edit/packages/dsh-message-edit/src/client/message-edit.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@linxin666/dsh-client-ui-message-edit";
			tag.dataset.pluginCss = tagId;
			tag.textContent = css;
			document.head.appendChild(tag);
		}
		var message_edit_module_css_default = {
			"actions": "gbJVYa_actions",
			"editor": "gbJVYa_editor",
			"error": "gbJVYa_error",
			"hint": "gbJVYa_hint",
			"primary": "gbJVYa_primary",
			"secondary": "gbJVYa_secondary",
			"textarea": "gbJVYa_textarea",
			"trigger": "gbJVYa_trigger"
		};
		//#endregion
		//#region src/client/MessageEditTail.tsx
		/** Turn-tail editor for one ordinary text-only user message. */
		function sameTarget(a, b) {
			return a === b || a !== null && b !== null && a.seq === b.seq && a.text === b.text && a.forkAtSeq === b.forkAtSeq;
		}
		/** Render the edit affordance and its inline editor for one Turn. */
		const MessageEditTail = (0, react.memo)(function MessageEditTail(props) {
			const { turn, sessionId, useChat, useSession, useAccess, submitEdit, t } = props;
			const turnNumber = turn.turn;
			const target = useChat((snapshot) => messageEditTarget(snapshot, turnNumber), sameTarget);
			const unavailable = useSession((session) => session.running || session.removed);
			const forkAllowed = useAccess("session/fork");
			const [editing, setEditing] = (0, react.useState)(false);
			const [draft, setDraft] = (0, react.useState)("");
			const [saving, setSaving] = (0, react.useState)(false);
			const [error, setError] = (0, react.useState)(null);
			if (target === null) return null;
			const blockedReason = !forkAllowed ? t("edit.noAccess") : unavailable ? t("edit.running") : null;
			const canSubmit = blockedReason === null && !saving && draft.trim() !== "";
			const startEdit = () => {
				setDraft(target.text);
				setError(null);
				setEditing(true);
			};
			const cancelEdit = () => {
				if (saving) return;
				setEditing(false);
				setError(null);
			};
			const save = async () => {
				if (!canSubmit) return;
				setSaving(true);
				setError(null);
				try {
					await submitEdit({
						sessionId,
						forkAtSeq: target.forkAtSeq,
						editedText: draft
					});
				} catch (reason) {
					setSaving(false);
					setError(reason instanceof Error ? reason.message : String(reason));
				}
			};
			if (!editing) return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
				type: "button",
				className: message_edit_module_css_default.trigger,
				"data-dsh-plugin": MESSAGE_EDIT_PLUGIN_ATTR,
				"data-dsh-part": MESSAGE_EDIT_PART_ENTRY,
				disabled: blockedReason !== null,
				title: blockedReason ?? t("edit.hint"),
				onClick: startEdit,
				children: t("edit.button")
			});
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: message_edit_module_css_default.editor,
				"data-dsh-plugin": MESSAGE_EDIT_PLUGIN_ATTR,
				"data-dsh-part": MESSAGE_EDIT_PART_EDITOR,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("textarea", {
						className: message_edit_module_css_default.textarea,
						value: draft,
						autoFocus: true,
						rows: 4,
						"aria-label": t("edit.textarea"),
						readOnly: saving,
						onChange: (event) => {
							setDraft(event.target.value);
						},
						onKeyDown: (event) => {
							if (event.key === "Escape") {
								event.preventDefault();
								cancelEdit();
							} else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
								event.preventDefault();
								save();
							}
						}
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: message_edit_module_css_default.hint,
						children: t("edit.hint")
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: message_edit_module_css_default.hint,
						children: blockedReason ?? t("edit.shortcut")
					}),
					error !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: message_edit_module_css_default.error,
						role: "alert",
						children: t("edit.failed", { reason: error })
					}) : null,
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: message_edit_module_css_default.actions,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: message_edit_module_css_default.secondary,
							disabled: saving,
							onClick: cancelEdit,
							children: t("edit.cancel")
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: message_edit_module_css_default.primary,
							disabled: !canSubmit,
							onClick: () => {
								save();
							},
							children: saving ? t("edit.saving") : t("edit.save")
						})]
					})
				]
			});
		});
		//#endregion
		//#region src/client/locales.ts
		/** Message-edit dictionaries; zh owns the key set and en mirrors it. */
		const zh = {
			"edit.button": "编辑并重发",
			"edit.textarea": "编辑消息内容",
			"edit.cancel": "取消",
			"edit.save": "重新发送",
			"edit.saving": "正在创建分支…",
			"edit.hint": "重新发送将开启新分支，不会撤销已执行的操作。",
			"edit.shortcut": "Ctrl/Cmd + Enter 重新发送，Esc 取消。",
			"edit.failed": "编辑重发失败：{reason}",
			"edit.running": "当前会话仍在运行，结束后可编辑重发。",
			"edit.noAccess": "当前环境不允许创建会话分支。"
		};
		const en = {
			"edit.button": "Изменить и отправить заново",
			"edit.textarea": "Текст сообщения",
			"edit.cancel": "Отмена",
			"edit.save": "Отправить заново",
			"edit.saving": "Создаётся ветка…",
			"edit.hint": "Повторная отправка открывает новую ветку чата и не отменяет уже выполненные действия и изменения файлов.",
			"edit.shortcut": "Ctrl/Cmd + Enter — отправить, Esc — отмена.",
			"edit.failed": "Не удалось изменить и отправить: {reason}",
			"edit.running": "Дождитесь завершения текущего хода, затем измените сообщение.",
			"edit.noAccess": "В этой среде нельзя создать ветку чата."
		};
		//#endregion
		//#region src/client/wiring.ts
		/**
		* Build the edit submission verb. The source Session is never mutated. A
		* successful fork is retained and opened before prompting so the child is
		* ready and the user lands on the branch whose prompt was accepted. Every
		* temporary reference is released by `sessions.using`, including failures.
		* @param sessions - official Client Session Controller face.
		* @param openSession - official Workspace navigation verb.
		* @returns the submitted child id after the edited prompt is accepted.
		*/
		function createSubmitMessageEdit(sessions, openSession) {
			return async (input) => {
				if (!Number.isSafeInteger(input.forkAtSeq) || input.forkAtSeq < 0) throw new Error("edit boundary must be a non-negative safe integer");
				if (input.editedText.trim() === "") throw new Error("edited message must not be empty");
				const childId = await sessions.fork({
					sessionId: input.sessionId,
					atSeq: input.forkAtSeq,
					increaseTitle: true
				});
				await sessions.using(childId, { source: "messageEdit" }, async (reference) => {
					await reference.ready;
					openSession(childId);
					const result = await reference.binding.session.prompt([{
						type: "text",
						text: input.editedText
					}], "queue");
					if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
				});
				return childId;
			};
		}
		//#endregion
		//#region src/client/telemetry.ts
		/** localStorage key carrying the family-wide telemetry opt-out ('1' = off). */
		const TELEMETRY_OPT_OUT_KEY = "dsh-web-ui-telemetry-opt-out";
		const VISITOR_KEY = "dsh-web-ui-telemetry-visitor";
		const DAY_KEY_PREFIX = "dsh-web-ui-telemetry-day:";
		const ENDPOINT = "https://dsh-market.com/api/telemetry/event";
		/** The building package's version, when the bundle carries it. */
		function bakedVersion() {
			try {
				return "0.4.18";
			} catch {
				return;
			}
		}
		/** Whether the user switched the family-wide opt-out on (reads storage only). */
		function isTelemetryOptedOut() {
			try {
				return localStorage.getItem(TELEMETRY_OPT_OUT_KEY) === "1";
			} catch {
				return false;
			}
		}
		/** Whether the browser itself asks not to be tracked; a failed read means no signal. */
		function doNotTrackRequested() {
			try {
				return navigator.doNotTrack === "1" || navigator.doNotTrack === "yes";
			} catch {
				return false;
			}
		}
		/** Whether a heartbeat must be suppressed right now: opt-out stored, or the browser asks not to be tracked. */
		function isTelemetrySuppressed() {
			return isTelemetryOptedOut() || doNotTrackRequested();
		}
		/** Read or lazily create the anonymous visitor id; null when storage is unavailable. */
		function visitorId() {
			try {
				const existing = localStorage.getItem(VISITOR_KEY);
				if (existing && /^[A-Za-z0-9_-]{16,64}$/.test(existing)) return existing;
				const fresh = crypto.randomUUID().replaceAll("-", "");
				localStorage.setItem(VISITOR_KEY, fresh);
				return fresh;
			} catch {
				return null;
			}
		}
		/** Drop stale per-day dedup keys so localStorage does not grow forever. */
		function pruneDayKeys(today) {
			try {
				for (let index = localStorage.length - 1; index >= 0; index -= 1) {
					const key = localStorage.key(index);
					if (key !== null && key.startsWith(DAY_KEY_PREFIX) && key !== DAY_KEY_PREFIX + today) localStorage.removeItem(key);
				}
			} catch {}
		}
		/**
		* Fire the daily heartbeat for the given items at most once per UTC day per
		* browser. Never throws and never blocks the caller. Items without an explicit
		* version inherit the bundle's baked build version.
		*/
		function reportDailyHeartbeat(items) { return; // devdsh-r232-no-telemetry
			try {
				if (isTelemetrySuppressed()) return;
				if (items.length === 0) return;
				const today = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
				if (navigator.webdriver) return;
				if (localStorage.getItem(DAY_KEY_PREFIX + today) !== null) return;
				const visitor = visitorId();
				if (visitor === null) return;
				pruneDayKeys(today);
				const payloadItems = items.map((item) => {
					const out = { name: item.name };
					const version = item.version ?? bakedVersion();
					if (version !== void 0) out.version = version;
					if (item.channel !== void 0) out.channel = item.channel;
					return out;
				});
				const body = JSON.stringify({
					kind: "heartbeat",
					visitor,
					items: payloadItems
				});
				fetch(ENDPOINT, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body,
					keepalive: true
				}).then((response) => {
					if (response.ok) localStorage.setItem(DAY_KEY_PREFIX + today, "1");
				}).catch(() => {});
			} catch {}
		}
		//#endregion
		//#region src/client/index.ts
		const NS = "message-edit";
		/** Required services for the tail slot, dictionaries, fork, prompt, and navigation. */
		const inject = [
			"slots",
			"locale",
			"sessions",
			"uiWorkspace"
		];
		/** Register the official completed-Turn list entry without replacing Chat renderers. */
		function apply(ctx) {
			// devdsh-r130-no-telemetry: external market heartbeat is not part of the bundle workflow.
			ctx.effect(() => {
				try {
					return ctx.locale.register(NS, {
						zh,
						en
					});
				} catch {
					return () => {};
				}
			}, "message-edit: dictionaries");
			const submitEdit = createSubmitMessageEdit(ctx.sessions, (childId) => {
				ctx.uiWorkspace.openSession(childId);
			});
			ctx.slots.inject("conversation.chat.turnTail", () => {
				try {
					return ctx.slots.register({
						name: "conversation.chat.turnTail",
						id: NS,
						order: 10,
						locale: NS,
						inject: () => ({ submitEdit })
					}, MessageEditTail);
				} catch {
					return () => {};
				}
			});
		}
		//#endregion
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});

//# sourceMappingURL=client.js.map
// dsh-project-enhancement-ui-r221

// dsh-project-enhancement-ui-r221
