/**
 * dsh-sleep-send — 浏览器端（client bundle）
 *
 * DSH web client 插件协议：
 *   - window.__ModuleLoader__.load({ id, factory }) 由 dsh-client-modules 加载；
 *   - factory 内 `require("react")` 获取 React；
 *   - 导出 `apply(ctx)`（client root context）与 `inject`（必需服务声明）；
 *   - 包级声明 dsh.client.platform: "web"（见 package.json）。
 *
 * 功能：在输入框右侧（conversation.input.right）注册「定时发送」按钮与配置面板，
 * 支持智能时段（12:00–14:00 / 18:00–次日 08:00 最近时间）、自定义日期时间、
 * 多任务、localStorage 持久化与刷新恢复。
 *
 * 主题：「晨光」清新天蓝 —— 天蓝渐变主色 + 雾蓝玻璃面板 + 白色高光。
 */
window.__ModuleLoader__.load({
  id: "dsh-sleep-send",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    let react = require("react");
    const { useState, useEffect } = react;
    const createElement = react.createElement;

    const MIN_MS = 60 * 1000;
    const LS_KEY = "dsh.sched-send.v1";
    const LS_GRACE = 15 * 60 * 1000; // 恢复时：早于该阈值过期的任务直接丢弃

    // ---- localStorage 助手（带守卫） ----
    function readLS(key) {
      try {
        const raw = typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
        return raw ? JSON.parse(raw) : null;
      } catch (err) {
        return null;
      }
    }
    function writeLS(key, value) {
      try {
        if (typeof localStorage !== "undefined") localStorage.setItem(key, JSON.stringify(value));
      } catch (err) {
        /* 配额 / 隐私模式 */
      }
    }

    // ---- 时间工具 ----
    const pad2 = (n) => String(n).padStart(2, "0");
    const fmtHM = (t) => { const d = new Date(t); return pad2(d.getHours()) + ":" + pad2(d.getMinutes()); };
    // 日期字符串必须补零（YYYY-MM-DD），同时满足原生 <input type=date> 与正则校验
    const toDateStr = (d) => d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
    const dayKey = (d) => toDateStr(d);
    const DAY_NAMES = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
    const fmtWhen = (t) => {
      const d = new Date(t);
      const now = new Date();
      const kd = dayKey(d), kt = dayKey(now), ktm = dayKey(new Date(now.getTime() + 86400000));
      const day = kd === kt ? "Сегодня" : kd === ktm ? "Завтра" : (d.getMonth() + 1) + "/" + d.getDate() + " " + DAY_NAMES[d.getDay()];
      return day + " " + fmtHM(t);
    };
    const fmtLeft = (ms) => {
      const s = Math.max(0, Math.ceil(ms / 1000));
      const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
      if (h > 0) return h + " ч " + m + " мин";
      if (m > 0) return m + " мин " + x + " с";
      return x + " с";
    };
    // 可用发送时段：12:00–14:00、18:00–次日 08:00（含端点）
    const inWindow = (m) => (m >= 12 * 60 && m <= 14 * 60) || (m >= 18 * 60 || m <= 8 * 60);
    const nextAutoTarget = (now) => {
      const floor = new Date(now + 2 * MIN_MS); // 至少 2 分钟后
      floor.setSeconds(0, 0);
      const m = floor.getHours() * 60 + floor.getMinutes();
      if (inWindow(m)) return floor.getTime();
      const d = new Date(floor);
      if (m < 12 * 60) d.setHours(12, 0, 0, 0);
      else if (m < 18 * 60) d.setHours(18, 0, 0, 0);
      else d.setHours(12, 0, 0, 0);
      return d.getTime();
    };
    const CUSTOM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
    const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
    const nextCustomTarget = (now, dateStr, hhmm) => {
      const parts = String(hhmm).split(":");
      let t;
      if (typeof dateStr === "string" && DATE_RE.test(dateStr)) {
        const ymd = dateStr.split("-").map(Number);
        t = new Date(ymd[0], ymd[1] - 1, ymd[2]);
      } else {
        t = new Date(now);
      }
      t.setHours(Number(parts[0]), Number(parts[1]), 0, 0);
      if (t.getTime() <= now) t.setDate(t.getDate() + 1);
      return t.getTime();
    };

    /** Required services: slots（布局挂载点）。timer 通过 ctx.get 获取。 */
    const inject = ["slots"];

    /**
     * Client plugin body。
     * @param ctx - client root context。
     */
    function apply(ctx) {
      const slots = ctx.get("slots");
      if (slots === undefined) return;
      // timer：优先使用 cordis timer 服务，缺失时降级到浏览器定时器（bundle 环境可用）
      const timer = ctx.get("timer") || {
        interval(cb, ms) { const id = window.setInterval(cb, ms); return () => window.clearInterval(id); },
        timeout(cb, ms) { const id = window.setTimeout(cb, ms); return () => window.clearTimeout(id); },
      };

      // ---- 共享内存 store（模块生命周期内） ----
      const store = {
        mode: "auto", // 'auto' | 'custom'
        custom: { time: "12:30", date: "" }, // date: 'YYYY-MM-DD' 或 ''（自动 → 今天，已过顺延明天）
        schedules: new Map(), // sessionId -> Array<{ text, target, mode }>
        actions: new Map(), // sessionId -> InputActions
        inputs: new Map(), // sessionId -> 最近一次 InputState 快照
        open: null, // 当前打开弹窗的 sessionId
        recent: new Map(), // sessionId -> { ok, text, at }
        persisted: {}, // 从 localStorage 恢复、等待各会话认领的任务
        listeners: new Set(),
        notify() { for (const fn of this.listeners) { try { fn(); } catch (err) { /* noop */ } } },
        subscribe(fn) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; },
      };

      // ---- 持久化 ----
      const persist = () => {
        const data = { mode: store.mode, custom: store.custom };
        const sched = { ...store.persisted };
        // Новые задания хранит хост. В localStorage остаются только ещё не перенесённые старые задания.
        data.schedules = sched;
        writeLS(LS_KEY, data);
      };
      const saved = readLS(LS_KEY);
      if (saved) {
        if (saved.mode === "auto" || saved.mode === "custom") store.mode = saved.mode;
        if (saved.custom && typeof saved.custom === "object" && typeof saved.custom.time === "string") {
          store.custom = { time: saved.custom.time, date: typeof saved.custom.date === "string" ? saved.custom.date : "" };
        }
        if (saved.schedules && typeof saved.schedules === "object") store.persisted = saved.schedules;
      }

      const listOf = (sid) => store.schedules.get(sid) || [];
      const nextTaskOf = (sid) => {
        const list = listOf(sid);
        if (list.length === 0) return null;
        return list.slice().sort((a, b) => a.target - b.target)[0];
      };

      // ---- 发送 ----
      const markRecent = (sid, ok, text) => {
        store.recent.set(sid, { ok, text, at: Date.now() });
        store.notify();
        timer.timeout(() => {
          const r = store.recent.get(sid);
          if (r && Date.now() - r.at >= 6000) { store.recent.delete(sid); store.notify(); }
        }, 6000);
      };
      /* R112: серверный R57 scheduler */
      let csrfToken;
      const refreshing = new Set();
      const saving = new Set();
      const accept = (sid, payload) => {
        if (!payload?.ok) throw new Error(payload?.message || "Отложенная отправка недоступна");
        csrfToken = payload.csrfToken;
        const old = listOf(sid);
        const rows = payload.schedules || [];
        if (rows.some((item) => item.sent && old.some((task) => task.id === item.id))) markRecent(sid, true, "Сообщение передано агенту");
        if (rows.some((item) => item.failed && old.some((task) => task.id === item.id))) markRecent(sid, false, "Не удалось отправить сообщение");
        store.schedules.set(sid, rows.filter((item) => !item.sent && !item.cancelled && !item.failed).map((item) => ({ ...item, target: item.at })));
        store.notify();
        return payload;
      };
      const readServer = async (sid) => {
        const response = await fetch("/plugins/dsh-sleep-send/schedules?sessionId=" + encodeURIComponent(sid));
        return accept(sid, await response.json());
      };
      const action = async (sid, body) => {
        if (!csrfToken) await readServer(sid);
        const response = await fetch("/plugins/dsh-sleep-send/schedules", { method: "POST", headers: { "content-type": "application/json", "x-dsh-csrf": csrfToken }, body: JSON.stringify({ ...body, sessionId: sid }) });
        if (response.status === 403) csrfToken = undefined;
        return accept(sid, await response.json());
      };
      const refresh = async (sid) => {
        if (!sid || refreshing.has(sid)) return;
        refreshing.add(sid);
        try {
          await readServer(sid);
          // Старая browser-очередь переносится без 15-минутного удаления просроченных.
          const pending = store.persisted[sid];
          if (Array.isArray(pending)) {
            for (const task of [...pending]) {
              if (!task || typeof task.text !== "string" || !Number.isFinite(task.target)) continue;
              task.id ||= crypto.randomUUID();
              persist();
              await action(sid, { action: "add", id: task.id, text: task.text, target: task.target });
              store.persisted[sid] = store.persisted[sid].filter((item) => item !== task);
              persist();
            }
          }
        } catch (error) { markRecent(sid, false, error.message); }
        finally { refreshing.delete(sid); }
      };
      let ticks = 0;
      const stopTimer = timer.interval(() => {
        if (++ticks % 5 === 0) for (const sid of store.actions.keys()) void refresh(sid);
        if ([...store.schedules.values()].some((list) => list.length)) store.notify();
      }, 1000);
      ctx.effect?.(() => stopTimer, "sleep-send: обновление состояния");

      // ---- 图标 ----
      const clockIcon = createElement("svg", { width: 13, height: 13, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round" },
        createElement("circle", { cx: 8, cy: 8, r: 6.25 }),
        createElement("path", { d: "M8 4.6V8l2.3 1.5" }));
      // ---- 工具行按钮 + 武装芯片 ----
      // 仅使用 owner props：input.right 槽位提供实时的 { session, input } 快照；
      // standard-kit 的 useInput hook 对动态条目不可用，故不调用。
      function SchedButton(props) {
        const sessionId = props.sessionId;
        const input = typeof props.useInput === "function" ? props.useInput(state => state) : props.input;
        const inputActions = props.inputActions;
        const [, force] = useState(0);
        useEffect(() => {
          if (inputActions && typeof inputActions.submit === "function") {
            store.actions.set(sessionId, inputActions);
          }
          const unsubscribe = store.subscribe(() => force((x) => x + 1));
          return () => { unsubscribe(); store.actions.delete(sessionId); store.inputs.delete(sessionId); };
        }, [sessionId, inputActions]);
        useEffect(() => {
          if (input) store.inputs.set(sessionId, input);
          store.notify();
        }, [sessionId, input]);
        useEffect(() => { void refresh(sessionId); }, [sessionId]);

        const draft = input ? input.draft : "";
        const list = listOf(sessionId);
        const next = nextTaskOf(sessionId);
        const rec = store.recent.get(sessionId);
        const armed = list.length > 0;
        const canArm = draft.trim() !== "";
        const actionsOk = !!inputActions && typeof inputActions.submit === "function";

        const open = () => { store.open = sessionId; store.notify(); };
        const cancelAll = async (e) => { e.stopPropagation(); try { for (const task of listOf(sessionId)) await action(sessionId, { action: "cancel", id: task.id }); } catch (error) { markRecent(sessionId, false, error.message); } };

        /* R114: один вход в отложенную отправку */
        const children = [];
        children.push(createElement("button", {
          key: "main", type: "button", "aria-haspopup": "dialog", "aria-expanded": store.open === sessionId,
          className: "ssx-pill" + (armed ? " ssx-armed" : "") + (!actionsOk ? " ssx-nosend" : ""),
          disabled: !actionsOk,
          onClick: open,
          title: !actionsOk ? "Канал отправки недоступен. Обновите страницу." : (armed ? "Запланировано: " + list.length + " · следующая отправка: " + fmtWhen(next.target) : (canArm ? "Отложенная отправка" : "Сначала введите сообщение")),
        }, [
          armed ? createElement("span", { key: "dot", className: "ssx-dot" }) : clockIcon,
          createElement("span", { key: "l", className: "ssx-pill-label" }, armed ? fmtHM(next.target) : "Отправить позже"),
          armed ? createElement("span", { key: "s", className: "ssx-pill-sub" }, fmtLeft(next.target - Date.now())) : null,
          armed && list.length > 1 ? createElement("span", { key: "c", className: "ssx-cnt" }, String(list.length)) : null,
        ]));
        if (armed) {
          children.push(createElement("button", { key: "x", className: "ssx-cancel", title: "Отменить все отложенные сообщения", onClick: cancelAll }, createElement("span", null, "✕")));
        }
        if (rec) {
          children.push(createElement("div", { key: "r", className: "ssx-recent" + (rec.ok ? " ssx-ok" : " ssx-fail"), title: rec.text },
            rec.ok ? "✓ Отправлено" : "✕ Не отправлено"));
        }
        return createElement("div", { className: "ssx-control" }, children);
      }

      // ---- 配置弹窗（overlay 槽位） ----
      function SchedPopover(props) {
        const sessionId = props.sessionId;
        const [, force] = useState(0);
        useEffect(() => store.subscribe(() => force((x) => x + 1)), [sessionId]);
        /* R155: окно в видимой области */
        const isOpen = sessionId !== undefined && store.open === sessionId;
        useEffect(() => {
          if (!isOpen) return undefined;
          // Esc закрывает только окно и не доходит до composer/агента.
          const onKey = (event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); store.open = null; store.notify(); } };
          window.addEventListener("keydown", onKey, true);
          return () => window.removeEventListener("keydown", onKey, true);
        }, [isOpen]);
        if (!isOpen) return null;

        const snapshot = store.inputs.get(sessionId);
        const draft = snapshot ? snapshot.draft : "";
        const empty = draft.trim() === "";
        const hasAttachments = (snapshot?.attachmentIds?.length || 0) > 0;
        const timeValid = CUSTOM_RE.test(store.custom.time);
        const todayStr = toDateStr(new Date());
        const pickedDate = store.custom.date || todayStr;
        const dateValid = DATE_RE.test(pickedDate) && pickedDate >= todayStr;
        const customValid = timeValid && dateValid;
        const target = store.mode === "auto" ? nextAutoTarget(Date.now()) : (customValid ? nextCustomTarget(Date.now(), store.custom.date, store.custom.time) : nextAutoTarget(Date.now()));
        const presets = ["12:00", "13:00", "18:00", "20:00", "22:00", "08:00"];
        const list = listOf(sessionId);

        const setMode = (m) => { store.mode = m; persist(); store.notify(); };
        const pickPreset = (p) => { store.custom.time = p; persist(); store.notify(); };
        const setTime = (v) => { store.custom.time = v; persist(); store.notify(); };
        const pickDate = (offset) => {
          const d = new Date();
          d.setDate(d.getDate() + offset);
          store.custom.date = toDateStr(d);
          persist();
          store.notify();
        };
        const setDateInput = (v) => { if (v) { store.custom.date = v; persist(); store.notify(); } };
        const confirm = async () => {
          if (empty || hasAttachments || saving.has(sessionId)) return;
          saving.add(sessionId); store.notify();
          try {
            const t = store.mode === "auto" ? nextAutoTarget(Date.now()) : nextCustomTarget(Date.now(), store.custom.date, store.custom.time);
            // Повтор после сетевой неопределённости использует тот же id.
            const previous = store.pendingAdd;
            const task = previous?.sid === sessionId && previous.text === draft && previous.target === t
              ? previous : { sid: sessionId, id: crypto.randomUUID(), text: draft, target: t };
            store.pendingAdd = task;
            await action(sessionId, { action: "add", id: task.id, text: task.text, target: task.target });
            store.pendingAdd = null;
            store.open = null;
            const current = store.inputs.get(sessionId);
            if (current?.draft === draft && !(current.attachmentIds?.length)) store.actions.get(sessionId)?.setDraft("");
          } catch (error) { markRecent(sessionId, false, error.message); }
          finally { saving.delete(sessionId); store.notify(); }
        };
        const close = () => { store.open = null; store.notify(); };
        const removeTask = async (idx) => {
          try { await action(sessionId, { action: "cancel", id: listOf(sessionId)[idx]?.id }); }
          catch (error) { markRecent(sessionId, false, error.message); }
        };
        const confirmDisabled = empty || hasAttachments || saving.has(sessionId) || (store.mode === "custom" && !customValid);

        const seg = createElement("div", { className: "ssx-seg" }, [
          createElement("button", { key: "auto", className: store.mode === "auto" ? "ssx-on" : "", onClick: () => setMode("auto") }, "Доступное время"),
          createElement("button", { key: "custom", className: store.mode === "custom" ? "ssx-on" : "", onClick: () => setMode("custom") }, "Указать время"),
        ]);

        const modeBody = store.mode === "auto"
          ? createElement("div", { key: "auto", className: "ssx-window" }, [
              createElement("div", { key: "t", className: "ssx-window-title" }, "Интервалы отправки по умолчанию"),
              createElement("div", { key: "w", className: "ssx-window-range" }, [
                createElement("span", { key: "a", className: "ssx-range" }, createElement("b", null, "12:00"), " – ", createElement("b", null, "14:00")),
                createElement("span", { key: "b", className: "ssx-range" }, createElement("b", null, "18:00"), " – завтра ", createElement("b", null, "08:00")),
              ]),
              createElement("div", { key: "h", className: "ssx-window-hint" }, "Сообщение уйдёт в ближайшее время из этих интервалов. Другое время задаётся во вкладке «Указать время»."),
            ])
          : createElement("div", { key: "custom", className: "ssx-custom" }, [
              createElement("input", { key: "i", className: "ssx-timeinput", type: "time", value: store.custom.time, onChange: (e) => setTime(e.target.value) }),
              createElement("div", { key: "d", className: "ssx-daterow" }, [
                createElement("button", { key: "d0", className: "ssx-preset" + (pickedDate === todayStr ? " ssx-on" : ""), onClick: () => pickDate(0) }, "Сегодня"),
                createElement("button", { key: "d1", className: "ssx-preset" + (pickedDate === toDateStr(new Date(Date.now() + 86400000)) ? " ssx-on" : ""), onClick: () => pickDate(1) }, "Завтра"),
                createElement("button", { key: "d2", className: "ssx-preset" + (pickedDate === toDateStr(new Date(Date.now() + 2 * 86400000)) ? " ssx-on" : ""), onClick: () => pickDate(2) }, "Послезавтра"),
                createElement("input", { key: "di", className: "ssx-dateinput", type: "date", min: todayStr, value: pickedDate, onChange: (e) => setDateInput(e.target.value) }),
              ]),
              createElement("div", { key: "p", className: "ssx-presets" }, presets.map((p) =>
                createElement("button", { key: p, className: "ssx-preset" + (store.custom.time === p ? " ssx-on" : ""), onClick: () => pickPreset(p) }, p))),
            ]);

        const timeBlock = createElement("div", { className: "ssx-time" }, [
          createElement("span", { key: "c", className: "ssx-time-cap" }, "Время отправки"),
          createElement("span", { key: "b", className: "ssx-time-big" }, fmtWhen(target)),
          createElement("span", { key: "l", className: "ssx-time-left" }, "Через " + fmtLeft(target - Date.now()) + ""),
        ]);

        const preview = createElement("div", { className: "ssx-preview" }, [
          createElement("span", { key: "c", className: "ssx-preview-cap" }, "Предпросмотр сообщения"),
          createElement("div", { key: "t", className: empty ? "ssx-preview-empty" : "ssx-preview-text" }, empty ? "Введите сообщение для отправки" : draft),
        ]);

        const taskList = list.length > 0
          ? createElement("div", { key: "tl", className: "ssx-list" }, [
              createElement("div", { key: "h", className: "ssx-list-head" }, "Запланировано: " + list.length + " сообщений"),
              list.map((t, i) => ({ t, i })).sort((a, b) => a.t.target - b.t.target).map((e) =>
                createElement("div", { key: e.i, className: "ssx-item" }, [
                  createElement("span", { key: "tm", className: "ssx-item-time" }, fmtWhen(e.t.target)),
                  createElement("span", { key: "tx", className: "ssx-item-text", title: e.t.text }, e.t.text),
                  createElement("button", { key: "d", className: "ssx-item-del", title: "Удалить отложенное сообщение", onClick: () => removeTask(e.i) }, "✕"),
                ])),
            ])
          : null;

        const foot = createElement("div", { className: "ssx-foot" }, [
          createElement("span", { key: "h", className: "ssx-hint" }, (hasAttachments ? "Отложенная отправка пока поддерживает только текст. Вложения и черновик сохранены." : "Задание сохраняется на сервере и восстановится после перезапуска DSH. Вкладку можно закрыть. Новый черновик не мешает отправке.")),
          createElement("button", { key: "c", className: "ssx-confirm", disabled: confirmDisabled, onClick: confirm }, "Запланировать на " + fmtHM(target) + " "),
        ]);

        return require("react-dom").createPortal(createElement("div", { className: "ssx-pop-wrap" }, [
          createElement("div", { key: "bk", className: "ssx-pop-backdrop", onClick: close }),
          createElement("div", { key: "panel", className: "ssx-pop", role: "dialog", "aria-modal": "true", "aria-label": "Отложенная отправка" }, [
            createElement("div", { key: "head", className: "ssx-pop-head" }, [
              createElement("span", { key: "t", className: "ssx-pop-title" }, "Отложенная отправка"),
              createElement("button", { key: "c", type: "button", className: "ssx-pop-close", "aria-label": "Закрыть", title: "Закрыть (Esc)", onClick: close }, "✕"),
            ]),
            seg,
            modeBody,
            timeBlock,
            preview,
            taskList,
            store.recent.get(sessionId)?.ok === false ? createElement("p", { role: "alert", style: { color: "#dc3545" } }, store.recent.get(sessionId).text) : null,
            foot,
          ]),
        ]), document.body);
      }

      // ---- 样式（「晨光」清新天蓝主题；含 :focus-visible / prefers-reduced-motion） ----
      const css = ":root{--ssx-sky-50:#f0f9ff;--ssx-sky-100:#e0f2fe;--ssx-sky-200:#bae6fd;--ssx-sky-300:#7dd3fc;--ssx-sky-400:#38bdf8;--ssx-sky-500:#0ea5e9;--ssx-sky-600:#0284c7;--ssx-sky-700:#0369a1;--ssx-sky-800:#075985;--ssx-sky-900:#0c4a6e;--ssx-ink:#155e75;--ssx-muted:#5b86a3;--ssx-panel:#f3faff;--ssx-glow:0 16px 44px rgba(14,165,233,.2),0 4px 14px rgba(14,165,233,.12);--ssx-ring:0 0 0 3px rgba(56,189,248,.25)}.ssx-control{display:flex;align-items:center;gap:6px}.ssx-pill{display:inline-flex;flex:none;align-items:center;gap:6px;height:28px;padding:0 11px;border-radius:999px;border:1px solid rgba(125,211,252,.55);background:rgba(255,255,255,.82);color:var(--ssx-sky-700);font-size:12px;cursor:pointer;user-select:none;backdrop-filter:blur(8px);box-shadow:0 2px 10px rgba(14,165,233,.14);transition:transform .12s ease,box-shadow .15s ease,background .15s ease,border-color .15s ease;white-space:nowrap}.ssx-pill:hover:not(:disabled){background:#fff;color:var(--ssx-sky-800);border-color:var(--ssx-sky-300);box-shadow:0 4px 14px rgba(14,165,233,.22);transform:translateY(-1px)}.ssx-pill:active:not(:disabled){transform:translateY(0) scale(.97)}.ssx-pill:disabled{opacity:.45;cursor:not-allowed;box-shadow:none}.ssx-pill svg{flex:none}.ssx-pill-label{font-family:ui-monospace,\"SF Mono\",\"Cascadia Mono\",Consolas,\"PingFang SC\",sans-serif;font-weight:600;letter-spacing:.03em}.ssx-pill-sub{font-size:11px;color:var(--ssx-sky-500);font-weight:500}.ssx-armed{background:linear-gradient(135deg,var(--ssx-sky-400),var(--ssx-sky-500));border-color:transparent;color:#fff;box-shadow:0 4px 16px rgba(14,165,233,.4)}.ssx-armed:hover:not(:disabled){background:linear-gradient(135deg,var(--ssx-sky-500),var(--ssx-sky-600));color:#fff;box-shadow:0 6px 20px rgba(14,165,233,.5)}.ssx-armed .ssx-pill-sub{color:#e0f2fe}.ssx-nosend{border-color:rgba(251,113,133,.55);color:#e11d48;background:rgba(255,255,255,.82)}.ssx-cnt{flex:none;display:inline-flex;align-items:center;justify-content:center;min-width:15px;height:14px;padding:0 4px;border-radius:999px;background:rgba(255,255,255,.3);color:#fff;font-size:10px;font-weight:700;line-height:1}.ssx-dot{position:relative;flex:none;width:6px;height:6px;border-radius:50%;background:#fff}.ssx-dot::after{content:\"\";position:absolute;inset:-4px;border-radius:50%;background:#fff;opacity:.55;animation:ssx-pulse 1.5s ease-in-out infinite}@keyframes ssx-pulse{0%,100%{transform:scale(.6);opacity:.7}50%{transform:scale(1.25);opacity:0}}.ssx-cfg{display:inline-flex;flex:none;align-items:center;justify-content:center;width:26px;height:26px;border:none;border-radius:999px;background:rgba(255,255,255,.75);color:var(--ssx-sky-600);cursor:pointer;box-shadow:0 2px 8px rgba(14,165,233,.14);transition:background .15s ease,color .15s ease,transform .12s ease}.ssx-cfg:hover:not(:disabled){background:#fff;color:var(--ssx-sky-700);transform:translateY(-1px)}.ssx-cfg:active:not(:disabled){transform:scale(.94)}.ssx-cfg:disabled{opacity:.45;cursor:not-allowed}.ssx-cancel{display:inline-flex;flex:none;align-items:center;justify-content:center;width:24px;height:24px;border:none;border-radius:999px;background:rgba(255,255,255,.75);color:#fb7185;font-size:11px;cursor:pointer;box-shadow:0 2px 8px rgba(14,165,233,.12);transition:background .15s ease,transform .12s ease}.ssx-cancel:hover{background:#fff1f2;transform:translateY(-1px)}.ssx-cancel:active{transform:scale(.94)}.ssx-recent{display:inline-flex;align-items:center;height:24px;padding:0 9px;border-radius:999px;background:rgba(255,255,255,.8);font-size:11px;font-weight:600;box-shadow:0 2px 8px rgba(14,165,233,.1);animation:ssx-in .25s ease}.ssx-ok{color:#059669}.ssx-fail{color:#e11d48}.ssx-pop-wrap{position:absolute;bottom:calc(100% + 12px);right:10px;width:352px;max-width:calc(100vw - 40px)}.ssx-pop-backdrop{position:fixed;inset:-60px;z-index:1198}.ssx-pop{position:relative;z-index:1199;box-sizing:border-box;width:100%;background:var(--ssx-panel);border:1px solid rgba(255,255,255,.95);border-radius:18px;box-shadow:var(--ssx-glow);padding:16px;color:var(--ssx-ink);color-scheme:light;backdrop-filter:blur(14px);animation:ssx-in .18s cubic-bezier(.2,.85,.25,1)}.ssx-pop::before{content:\"\";position:absolute;inset:0;border-radius:18px;background:linear-gradient(160deg,rgba(255,255,255,.92),rgba(224,242,254,.4) 55%,rgba(186,230,253,.6));pointer-events:none}.ssx-pop>*{position:relative}.ssx-pop::after{content:\"\";position:absolute;bottom:-6px;right:36px;width:11px;height:11px;background:#eaf6ff;border-right:1px solid rgba(255,255,255,.9);border-bottom:1px solid rgba(255,255,255,.9);transform:rotate(45deg)}@keyframes ssx-in{from{opacity:0;transform:translateY(6px) scale(.98)}to{opacity:1;transform:none}}.ssx-pop-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:14px}.ssx-pop-title{font-size:14px;font-weight:700;letter-spacing:.02em;color:var(--ssx-sky-800)}.ssx-pop-close{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border:none;border-radius:999px;background:rgba(255,255,255,.8);color:var(--ssx-sky-600);font-size:13px;cursor:pointer;transition:background .15s ease,color .15s ease}.ssx-pop-close:hover{background:#fff;color:var(--ssx-sky-800)}.ssx-seg{display:flex;gap:3px;padding:3px;background:var(--ssx-sky-100);border:1px solid rgba(125,211,252,.55);border-radius:999px}.ssx-seg button{flex:1;height:30px;border:none;border-radius:999px;background:transparent;color:var(--ssx-sky-800);font-size:12.5px;cursor:pointer;transition:background .15s ease,color .15s ease,box-shadow .15s ease}.ssx-seg button:hover{color:var(--ssx-sky-900)}.ssx-seg button.ssx-on{background:#fff;color:var(--ssx-sky-700);box-shadow:0 2px 8px rgba(14,165,233,.2);font-weight:600}.ssx-window{margin-top:12px;padding:12px 14px;background:rgba(255,255,255,.85);border:1px solid rgba(125,211,252,.4);border-radius:12px}.ssx-window-title{font-size:11px;color:var(--ssx-muted);margin-bottom:8px;letter-spacing:.08em}.ssx-window-range{display:flex;gap:16px;align-items:center}.ssx-range{font-size:12.5px;color:var(--ssx-muted)}.ssx-range b{color:var(--ssx-sky-700);font-family:ui-monospace,\"SF Mono\",\"Cascadia Mono\",Consolas,monospace;font-weight:600}.ssx-window-hint{margin-top:9px;font-size:11px;color:var(--ssx-muted)}.ssx-custom{margin-top:12px;display:flex;flex-direction:column;gap:9px}.ssx-timeinput{color-scheme:light;height:38px;padding:0 12px;border-radius:12px;border:1px solid #bae6fd;background:#fff;color:var(--ssx-sky-900);font-family:ui-monospace,\"SF Mono\",\"Cascadia Mono\",Consolas,monospace;font-size:15px;outline:none;box-shadow:inset 0 1px 3px rgba(14,165,233,.06)}.ssx-timeinput:focus{border-color:var(--ssx-sky-400);box-shadow:var(--ssx-ring)}.ssx-timeinput:focus-visible{border-color:var(--ssx-sky-400);outline:none}.ssx-daterow{display:flex;gap:6px;align-items:center}.ssx-daterow .ssx-preset{flex:none}.ssx-dateinput{color-scheme:light;flex:1;min-width:0;height:25px;padding:0 8px;border-radius:9px;border:1px solid #bae6fd;background:#fff;color:var(--ssx-sky-900);font-family:ui-monospace,\"SF Mono\",\"Cascadia Mono\",Consolas,monospace;font-size:12px;outline:none}.ssx-dateinput:focus-visible{border-color:var(--ssx-sky-400);box-shadow:var(--ssx-ring)}.ssx-presets{display:flex;flex-wrap:wrap;gap:6px}.ssx-preset{height:25px;padding:0 10px;border:1px solid #bae6fd;border-radius:999px;background:#fff;color:var(--ssx-sky-600);font-family:ui-monospace,\"SF Mono\",\"Cascadia Mono\",Consolas,monospace;font-size:12px;cursor:pointer;transition:all .15s ease}.ssx-preset:hover{color:var(--ssx-sky-800);border-color:var(--ssx-sky-300);box-shadow:0 2px 8px rgba(14,165,233,.12)}.ssx-preset.ssx-on{background:linear-gradient(135deg,var(--ssx-sky-400),var(--ssx-sky-500));border-color:transparent;color:#fff;box-shadow:0 3px 10px rgba(14,165,233,.32);font-weight:600}.ssx-time{display:flex;align-items:baseline;gap:10px;margin:14px 0 12px}.ssx-time-cap{font-size:11px;color:var(--ssx-muted);letter-spacing:.08em}.ssx-time-big{font-family:ui-monospace,\"SF Mono\",\"Cascadia Mono\",Consolas,monospace;font-size:26px;font-weight:700;letter-spacing:.01em;line-height:1.1;background:linear-gradient(120deg,var(--ssx-sky-500),var(--ssx-sky-400));-webkit-background-clip:text;background-clip:text;color:transparent}.ssx-time-left{font-size:12px;color:var(--ssx-sky-500);font-weight:500}.ssx-preview{border-top:1px dashed rgba(125,211,252,.6);padding-top:12px}.ssx-preview-cap{font-size:11px;color:var(--ssx-muted);letter-spacing:.08em}.ssx-preview-text{margin-top:7px;font-size:13px;line-height:20px;color:var(--ssx-ink);max-height:40px;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;word-break:break-word;white-space:pre-wrap}.ssx-preview-empty{margin-top:7px;font-size:12.5px;color:var(--ssx-sky-500)}.ssx-list{margin-top:12px;border-top:1px dashed rgba(125,211,252,.6);padding-top:10px;display:flex;flex-direction:column;gap:6px;max-height:132px;overflow:auto}.ssx-list-head{font-size:11px;color:var(--ssx-muted);letter-spacing:.08em}.ssx-item{display:flex;align-items:center;gap:8px;background:rgba(255,255,255,.85);border:1px solid rgba(125,211,252,.4);border-radius:11px;padding:6px 9px;box-shadow:0 2px 6px rgba(14,165,233,.08)}.ssx-item-time{flex:none;font-family:ui-monospace,\"SF Mono\",\"Cascadia Mono\",Consolas,monospace;font-size:12px;font-weight:600;color:var(--ssx-sky-700)}.ssx-item-text{flex:1;min-width:0;font-size:12px;color:var(--ssx-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.ssx-item-del{flex:none;display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border:none;border-radius:999px;background:transparent;color:#fb7185;font-size:11px;cursor:pointer;transition:background .15s ease}.ssx-item-del:hover{background:#fff1f2}.ssx-foot{display:flex;align-items:center;gap:12px;margin-top:15px}.ssx-hint{flex:1;font-size:11px;line-height:15px;color:var(--ssx-muted)}.ssx-confirm{flex:none;height:32px;padding:0 15px;border:none;border-radius:999px;background:linear-gradient(135deg,var(--ssx-sky-400),var(--ssx-sky-500));color:#fff;font-size:12.5px;font-weight:600;letter-spacing:.02em;cursor:pointer;box-shadow:0 4px 14px rgba(14,165,233,.38);transition:filter .15s ease,transform .08s ease,box-shadow .15s ease}.ssx-confirm:hover:not(:disabled){filter:brightness(1.06);box-shadow:0 6px 18px rgba(14,165,233,.46)}.ssx-confirm:active:not(:disabled){transform:scale(.97)}.ssx-confirm:disabled{opacity:.5;cursor:not-allowed;box-shadow:none}.ssx-pill:focus-visible,.ssx-cfg:focus-visible,.ssx-cancel:focus-visible,.ssx-pop-close:focus-visible,.ssx-seg button:focus-visible,.ssx-preset:focus-visible,.ssx-confirm:focus-visible,.ssx-item-del:focus-visible{outline:2px solid var(--ssx-sky-400);outline-offset:2px}.ssx-dateinput:focus-visible{border-color:var(--ssx-sky-400);outline:none}@media (prefers-reduced-motion: reduce){.ssx-pop,.ssx-recent,.ssx-dot::after{animation:none}.ssx-pill,.ssx-cfg,.ssx-cancel,.ssx-pop-close,.ssx-seg button,.ssx-preset,.ssx-confirm,.ssx-item-del{transition:none}}";
      const styleEl = document.createElement("style");
      styleEl.id = "dsh-sleep-send-styles";
      styleEl.textContent = css + ".ssx-pill{height:28px;padding:0 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;box-shadow:none;backdrop-filter:none}.ssx-pill:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2);box-shadow:none;transform:none}.ssx-pill-label{font-family:inherit;font-weight:400;letter-spacing:normal}.ssx-pill-sub{color:var(--dsw-alias-label-secondary)}.ssx-armed,.ssx-armed:hover:not(:disabled){background:var(--dsw-alias-bg-layer-1);border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary);box-shadow:none}.ssx-armed .ssx-pill-sub{color:var(--dsw-alias-label-secondary)}.ssx-dot,.ssx-dot::after{background:var(--dsw-alias-brand-primary)}.ssx-cnt{background:var(--dsw-alias-brand-primary);color:#fff}.ssx-cfg,.ssx-cancel,.ssx-recent{box-shadow:none;background:transparent}.ssx-nosend{background:var(--dsw-alias-bg-layer-1)}.ssx-pop-wrap{position:fixed;inset:0;z-index:1199;width:auto;max-width:none;display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box}.ssx-pop-backdrop{position:fixed;inset:0;z-index:0;background:var(--dsw-alias-bg-mask-1,rgba(0,0,0,.3))}.ssx-pop{z-index:1;width:min(400px,100%);max-height:calc(100vh - 32px);overflow:auto;padding:20px;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2);border-radius:16px;box-shadow:var(--dsw-shadow-lv3,0 12px 40px rgba(0,0,0,.18));color:var(--dsw-alias-label-primary);color-scheme:normal;backdrop-filter:none;font-size:13px}.ssx-pop::before,.ssx-pop::after{display:none}.ssx-pop-title{font-size:15px;font-weight:600;letter-spacing:normal;color:var(--dsw-alias-label-primary)}.ssx-pop-close{width:28px;height:28px;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:14px}.ssx-pop-close:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}.ssx-seg{border-radius:10px;background:var(--dsw-alias-bg-layer-3);border:1px solid var(--dsw-alias-border-l2)}.ssx-seg button{border-radius:8px;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px}.ssx-seg button:hover{color:var(--dsw-alias-label-primary)}.ssx-seg button.ssx-on{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);box-shadow:0 1px 2px rgba(0,0,0,.08);font-weight:500}.ssx-window,.ssx-item{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:10px;box-shadow:none}.ssx-window-title,.ssx-time-cap,.ssx-preview-cap,.ssx-list-head{font-size:12px;letter-spacing:normal;color:var(--dsw-alias-label-secondary)}.ssx-range,.ssx-window-hint,.ssx-hint,.ssx-time-left,.ssx-item-text{color:var(--dsw-alias-label-secondary)}.ssx-preview-empty{color:var(--dsw-alias-label-tertiary)}.ssx-preview-text{color:var(--dsw-alias-label-primary)}.ssx-range b,.ssx-item-time{font-family:inherit;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary)}.ssx-time-big{font-family:inherit;font-variant-numeric:tabular-nums;font-size:22px;font-weight:600;letter-spacing:normal;background:none;-webkit-background-clip:border-box;background-clip:border-box;color:var(--dsw-alias-label-primary)}.ssx-preview,.ssx-list{border-top:1px solid var(--dsw-alias-border-l2)}.ssx-timeinput,.ssx-dateinput,.ssx-preset{font-family:inherit;color-scheme:normal;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);border-radius:8px;box-shadow:none}.ssx-timeinput:focus,.ssx-dateinput:focus-visible{border-color:var(--dsw-alias-brand-primary);box-shadow:none}.ssx-preset:hover{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l3);box-shadow:none}.ssx-preset.ssx-on{background:var(--dsw-alias-button-primary-fill);border-color:transparent;color:var(--dsw-alias-label-primary-foreground,#fff);box-shadow:none}.ssx-confirm{border-radius:8px;background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground,#fff);font-weight:500;letter-spacing:normal;box-shadow:none}.ssx-confirm:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,var(--dsw-alias-button-primary-fill));filter:none;box-shadow:none}.ssx-pill:focus-visible,.ssx-cfg:focus-visible,.ssx-cancel:focus-visible,.ssx-pop-close:focus-visible,.ssx-seg button:focus-visible,.ssx-preset:focus-visible,.ssx-confirm:focus-visible,.ssx-item-del:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}";
      ctx.effect(() => {
        document.head.appendChild(styleEl);
        return () => styleEl.remove();
      });

      slots.inject("conversation.input.right", () => slots.register(
        { name: "conversation.input.right", id: "sched-send", order: 50, label: () => "Отложенная отправка" },
        SchedButton,
      ));
      slots.inject("conversation.input.overlay", () => slots.register(
        { name: "conversation.input.overlay", id: "sched-send-pop", order: 3, label: () => "Настроить время отправки" },
        SchedPopover,
      ));
    }

    exports.apply = apply;
    exports.inject = inject;
    return module.exports;
  },
});

// devdsh-ui-locale: 2503590d51caaf47eb2096da47656d2a808aedeaeecc5ffd1ea569118140a9ad

// dsh-project-enhancement-ui-r221

// devdsh-ui-locale: 5f5661496893da4f61e35782f3d2f9cf05ac232d748bef69cd98dd3104196280
