window.__ModuleLoader__.load({
  id: "dsh-routing-suite",
  factory: (require) => {
    const React = require("react");
    const h = React.createElement;
    const namespace = "dsh-routing-suite";
    const title = "Стратегия работы";
    const definitions = [
      ["auto", "Автоматически", "По первой задаче в чате выбирает проверку причины или реализацию. Если задача неясна, ничего не добавляет."],
      ["inspect-first", "Сначала разобраться", "Для исправлений и ревью: разобраться в фактах и причине, внести минимальную правку и проверить её."],
      ["direct", "Сразу выполнять", "Для создания и разработки: перейти к реализации, затем проверить готовый результат в рамках выбранного режима ASK / PLAN / BUILD."]
    ];
    const styles = `
      .drs-page{display:flex;flex-direction:column;gap:16px;max-width:760px;color:var(--dsw-alias-label-primary);font-size:14px;line-height:1.6}
      .drs-page h3,.drs-page p{margin:0}.drs-page h3{font-size:20px}.drs-page button,.drs-page input{font:inherit}
      .drs-note,.drs-status{padding:12px 14px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-3)}
      .drs-note{color:var(--dsw-alias-label-secondary)}.drs-options{display:flex;flex-direction:column;gap:10px;margin:0;padding:0;border:0}
      .drs-options legend{margin-bottom:8px;font-weight:600}.drs-card{display:flex;align-items:flex-start;gap:12px;padding:14px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;cursor:pointer}
      .drs-card.active{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2)}.drs-card input{margin:5px 0 0}.drs-card strong{display:block}.drs-card span span{display:block;color:var(--dsw-alias-label-secondary);font-size:13px}
      .drs-toggle{display:flex;align-items:center;gap:10px;font-weight:600}.drs-actions{display:flex;flex-wrap:wrap;align-items:center;gap:12px}
      .drs-page button{padding:9px 14px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:inherit;cursor:pointer}
      .drs-page button:disabled,.drs-options:disabled{opacity:.55;cursor:default}.drs-page :focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:3px}
      .drs-error{color:var(--dsw-alias-state-error-primary)}
    `;
    function RoutingSuiteSection({ remote }) {
      const [state, setState] = React.useState({ loading: true, writable: false, revision: undefined });
      const [draft, setDraft] = React.useState({ enabled: true, strategy: "auto" });
      const [saving, setSaving] = React.useState(false);
      const [message, setMessage] = React.useState("");
      const [error, setError] = React.useState("");
      async function load() {
        setError("");
        try {
          const settings = await remote.settings.describe();
          if (!settings.ok) throw new Error("settings unavailable");
          const row = settings.value.namespaces.find(item => item.ns === namespace);
          if (!row) throw new Error("namespace unavailable");
          const value = { enabled: row.value.enabled !== false, strategy: definitions.some(([id]) => id === row.value.strategy) ? row.value.strategy : "auto" };
          setDraft(value);
          setState({ loading: false, writable: settings.value.writable, revision: row.revision, value });
        } catch {
          setState(previous => ({ ...previous, loading: false, writable: false }));
          setError("Не удалось загрузить настройки. Повторите попытку; текущая стратегия не изменена.");
        }
      }
      React.useEffect(() => { void load(); }, [remote]);
      async function save(event) {
        event.preventDefault();
        if (saving || !state.writable) return;
        setSaving(true); setError(""); setMessage("");
        try {
          const response = await remote.settings.update(namespace, draft, state.revision);
          if (!response.ok) {
            setError("Не удалось сохранить. Настройки могли измениться в другом окне. Нажмите «Обновить» и повторите выбор.");
            return;
          }
          const value = { enabled: response.value.value.enabled !== false, strategy: response.value.value.strategy };
          setDraft(value);
          setState(previous => ({ ...previous, value, revision: response.value.revision }));
          setMessage("Сохранено. Изменение действует со следующего запроса в пресетах разработки.");
        } catch {
          setError("Связь прервалась при сохранении. Нажмите «Обновить», чтобы проверить сохранённое значение.");
        } finally { setSaving(false); }
      }
      const dirty = !!state.value && (draft.enabled !== state.value.enabled || draft.strategy !== state.value.strategy);
      const locked = state.loading || saving || !state.writable;
      const savedStrategy = definitions.find(([id]) => id === state.value?.strategy)?.[1];
      return h("form", { className: "drs-page", onSubmit: save },
        h("style", null, styles), h("h3", null, title),
        h("p", null, "Определяет порядок работы агента: сначала разобраться в причине или сразу перейти к реализации. Добавляет короткую инструкцию к запросу."),
        h("div", { className: "drs-note" }, h("p", null, "Короткая подсказка о порядке действий для профилей «Общий» и «Разработка». В режиме «Автоматически» выбор делается по первой задаче в чате."),
          h("p", null, "Правила проекта и выбранный процесс работы сохраняют приоритет. Стратегия не отменяет OpenSpec, режим ASK / PLAN / BUILD, подтверждения инструментов и настройку «Качество».")),
        h("div", { className: "drs-status", role: "status" }, state.loading ? "Загрузка настроек…" : state.value ? "Сохранено: " + (state.value.enabled ? "включено · " + savedStrategy : "выключено") : "Настройки недоступны"),
        h("label", { className: "drs-toggle" }, h("input", { type: "checkbox", checked: draft.enabled, disabled: locked, onChange: event => { setDraft(previous => ({ ...previous, enabled: event.target.checked })); setMessage(""); } }), "Добавлять инструкцию о порядке работы"),
        h("fieldset", { className: "drs-options", disabled: locked || !draft.enabled }, h("legend", null, "Порядок работы"),
          ...definitions.map(([id, label, help]) => h("label", { key: id, className: "drs-card" + (draft.strategy === id ? " active" : "") },
            h("input", { type: "radio", name: "routing-strategy", value: id, checked: draft.strategy === id, onChange: () => { setDraft(previous => ({ ...previous, strategy: id })); setMessage(""); } }),
            h("span", null, h("strong", null, label), h("span", null, help))))),
        h("p", { className: "drs-note" }, "Стратегия не переключает модель, не создаёт субагентов и не меняет доступные инструменты. Дополнительных запросов к модели нет."),
        h("div", { className: "drs-actions" }, h("button", { type: "submit", disabled: locked || !dirty }, saving ? "Сохранение…" : "Сохранить"),
          h("button", { type: "button", disabled: saving, onClick: () => { setMessage(""); void load(); } }, "Обновить"),
          h("span", { role: "status" }, message || (dirty ? "Есть несохранённые изменения" : ""))),
        !state.loading && !state.writable && !error ? h("p", null, "Этот профиль доступен только для чтения.") : null,
        error ? h("p", { className: "drs-error", role: "alert" }, error) : null);
    }
    let projectPresetUi;
    return {
      RoutingSuiteSection,
      // R155 (К2): ctx.remote читается в slot inject — нужен сам сервис "remote", не только "remote.settings".
      inject: ["slots", "remote", "remote:settings"],
      apply(ctx) {
        const mount = scope => {
        const ctx = scope;
        ctx.effect(() => ctx.slots.inject("settings.section", () => ctx.slots.register({
          name: "settings.section", id: "routing-suite-status", order: 50, label: () => title,
          inject: () => ({ remote: ctx.remote })
        }, projectPresetUi.withProjectFeature(RoutingSuiteSection, "development", true))), "routing-suite: editable Russian settings r151");
        };
        projectPresetUi = { withProjectFeature: component => component, projectFeatureEnabled: () => true };
        mount(ctx);
      }
    };
  }
});

// dsh-project-developer-ui-service-r211

// dsh-project-developer-ui-standalone-r211

// devdsh-routing-settings-r151

// devdsh-ui-locale: 5bf4f93d9b4d2e7b20b357a497f031d9393528e9274d8fab6c02fae540e96b12
