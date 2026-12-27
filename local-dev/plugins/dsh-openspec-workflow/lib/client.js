window.__ModuleLoader__.load({
  id: "dsh-openspec-workflow",
  factory: (require) => {
    const React = require("react");
    const h = React.createElement;
    const OPENSPEC_API = "/devdsh/openspec", OPENSPEC_READ_API = "/devdsh/openspec/read", OPENSPEC_ACTION_API = "/devdsh/openspec/action", OPENSPEC_REFRESH_MS = 5000;
    let workspacePanelsContext = null;
    let nativeWorkspaceSidebar = null;
    function useWorkspaceSessionId() {
      const sessions = workspacePanelsContext?.get?.("sessions") || workspacePanelsContext?.sessions;
      // DSH 0.1.6 moved the selected (also blank) session from .current to
      // source-labelled ownership. Match the native workspace list selection.
      return React.useSyncExternalStore((listener) => sessions?.list?.subscribe(listener) || (() => {}), () => {
        const list = sessions?.list?.getSnapshot();
        return Object.values(list?.byId || {}).find((session) => (session.retainedBy?.mainView ?? 0) > 0)?.id ?? list?.current ?? null;
      });
    }

    const openSpecTicketRequests = new Map();
    function queueOpenSpecTicket(event) {
      const { ticket, sessionId } = event.detail || {};
      if (typeof sessionId !== 'string' || !sessionId || typeof ticket !== 'string' || ticket.length > 2048 || !/^(?:https?:\/\/|[A-Za-z][A-Za-z0-9_]*-\d+$)/u.test(ticket)) return;
      openSpecTicketRequests.set(sessionId, /^https?:/u.test(ticket) ? ticket : ticket.toUpperCase());
      openOpenSpecWorkspace();
      globalThis.dispatchEvent?.(new CustomEvent('devdsh:openspec-ticket-ready', { detail: { sessionId } }));
    }
    function openOpenSpecWorkspace() {
      return openWorkspacePanel("devdsh-openspec", "Изменения OpenSpec");
    }

    function openWorkspacePanel(kind) {
      if (!nativeWorkspaceSidebar) return false;
      nativeWorkspaceSidebar.openTab(kind);
      return true;
    }

    function WorkspaceIcon({ kind, size = 16 }) {
      const paths = kind === "mcp" ? ["M8 3v4m8-4v4M6 7h12v4a6 6 0 0 1-12 0V7Zm6 10v4"]
        : kind === "import" ? ["M14 3h6v18H4V3h6", "M12 2v12m-4-4 4 4 4-4"]
          : kind === "settings" ? ["M21 4h-7M10 4H3m18 8h-9m-4 0H3m18 8h-5m-4 0H3", "M14 2v4M8 10v4m8 4v4"]
          : ["M6 3h12v18H6z", "M9 7h6m-6 5h6m-6 5h4"];
      return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, ...paths.map((d, index) => h("path", { d, key: index })));
    }
    const OpenSpecIcon = (props) => h(WorkspaceIcon, { ...props, kind: "openspec" });
    function useOpenSpecWorkspace(requestedSessionId) {
      const currentSessionId = useWorkspaceSessionId();
      const sessionId = requestedSessionId ?? currentSessionId;
      const [received, setSnapshot] = React.useState(null);
      const snapshot = received?.sessionId === sessionId ? received : null;
      const [error, setError] = React.useState(null);
      const [loading, setLoading] = React.useState(true);
      const csrf = React.useRef("");
      const generation = React.useRef(0);
      const snapshotRequest = React.useRef(0);
      const pendingActions = React.useRef(0);
      const load = React.useCallback(async (options = {}) => {
        if (options.silent && pendingActions.current > 0) return null;
        const id = generation.current, requestId = ++snapshotRequest.current;
        if (!sessionId) { setLoading(false); setError("Выберите рабочую область и откройте её сеанс."); return null; }
        if (!options.silent) { setLoading(true); setError(null); }
        try {
          const response = await fetch(`${OPENSPEC_API}?sessionId=${encodeURIComponent(sessionId)}`, { headers: { accept: "application/json" } });
          const body = await response.json();
          if (id !== generation.current || requestId !== snapshotRequest.current) return null;
          if (!response.ok || !body.ok) throw new Error(openSpecErrorMessage(body.message || body.error ? body : `HTTP ${response.status}`));
          csrf.current = body.csrfToken || csrf.current;
          setSnapshot({ ...body, sessionId });
          return body;
        } catch (reason) {
          if (id === generation.current && requestId === snapshotRequest.current) setError(openSpecErrorMessage(reason));
          return null;
        } finally { if (id === generation.current && requestId === snapshotRequest.current && !options.silent) setLoading(false); }
      }, [sessionId]);
      const action = React.useCallback(async (input) => {
        snapshotRequest.current += 1; pendingActions.current += 1;
        setError(null);
        try {
        const response = await fetch(OPENSPEC_ACTION_API, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json", "x-dsh-csrf": csrf.current },
          body: JSON.stringify({ ...input, sessionId: sessionId || "" })
        });
        const body = await response.json();
        if (!response.ok || !body.ok) {
          const failure = new Error(openSpecErrorMessage(body.message || body.error ? body : `HTTP ${response.status}`));
          failure.code = body.error;
          if (body.revision) failure.revision = body.revision;
          throw failure;
        }
        return body;
        } finally { pendingActions.current -= 1; }
      }, [sessionId]);
      React.useEffect(() => {
        load();
        const changed = () => load();
        globalThis.document?.addEventListener?.("dsh-project-presets-changed", changed);
        const timer = setInterval(() => { load({ silent: true }); }, OPENSPEC_REFRESH_MS);
        return () => { clearInterval(timer); globalThis.document?.removeEventListener?.("dsh-project-presets-changed", changed); generation.current += 1; };
      }, [load]);
      return { snapshot, error, setError, loading, load, action };
    }

    function TicketSystemSettingsSection({ sessionId: requestedSessionId } = {}) {
      const currentSessionId = useWorkspaceSessionId();
      const sessionId = requestedSessionId ?? currentSessionId;
      return h(TicketSystemSettingsEditor, { key: sessionId || 'no-project', sessionId });
    }
    function TicketSystemSettingsEditor({ sessionId }) {
      const state = useOpenSpecWorkspace(sessionId);
      const [draft, setDraft] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [message, setMessage] = React.useState('');
      const source = draft || state.snapshot?.ticketSource || { url: '', revision: null };
      if (!sessionId) return h('section', { className: 'devdsh-panel' }, h('h3', null, 'Система учета задач'), h('p', null, 'Выберите проект и откройте его чат. Источник сохраняется для этого проекта.'));
      const edit = patch => setDraft(current => ({ ...(current || state.snapshot?.ticketSource || { version: 1, revision: null }), ...patch }));
      const save = async event => {
        event.preventDefault(); setBusy(true); setMessage('');
        try {
          await state.action({ action: 'ticket-source', url: source.url || '', provider: source.provider || 'jira', server: source.server || '', cloudId: source.cloudId || '', expectedRevision: source.revision ?? null });
          setDraft(null); await state.load({ silent: true }); setMessage('Общий источник сохранён. OpenSpec использует эту же настройку.');
        } catch (error) { setMessage(openSpecErrorMessage(error)); }
        finally { setBusy(false); }
      };
      return h('section', { className: 'devdsh-panel devdsh-field' }, h('h3', null, 'Система учета задач'),
        h('p', { className: 'devdsh-status' }, 'Общая настройка выбранного проекта. Тикеты можно импортировать в задачи или связать со спецификациями.'),
        h('form', { onSubmit: save, className: 'devdsh-field' },
          h('label', null, 'Тикет-система', h('select', { value: source.provider || 'jira', onChange: event => edit({ provider: event.target.value, server: '', cloudId: '' }) }, ...TICKET_PROVIDERS.map(([value, label]) => h('option', { key: value, value }, label)))),
          h('label', null, 'Ссылка на список открытых тикетов', h('input', { type: 'url', value: source.url || '', maxLength: 2048, placeholder: TRACKER_EXAMPLES[source.provider] || (source.provider === 'bitrix24' ? 'https://company.bitrix24.ru/' : source.provider === 'youtrack' ? YOUTRACK_PLACEHOLDER : 'https://tracker.example/issues?state=open'), onChange: event => edit({ url: event.target.value }), 'aria-label': 'Ссылка на список открытых тикетов' })),
          h('p', { className: 'devdsh-status' }, TRACKER_HINTS[source.provider] || (source.provider === 'bitrix24' ? 'Обычный адрес портала, без секретного вебхука. Подключение: Bitrix24 MCP либо BITRIX24_WEBHOOK_URL в настройках выбранного проекта DSH с разрешением «Задачи».' : source.provider === 'youtrack' ? YOUTRACK_SOURCE_HINT : source.provider === 'url' ? 'Только ссылка. Список прочитает текущая модель; схема API и токен не нужны.' : 'Для Jira доступен подключённый Atlassian MCP; ссылка также читается моделью.')),
          h('div', { className: 'devdsh-actions' }, h('button', { type: 'submit', className: 'devdsh-button', disabled: busy || state.loading || !!state.snapshot?.ticketSource?.invalid }, 'Сохранить источник'),
            h('button', { type: 'button', className: 'devdsh-button', onClick: () => { setDraft(null); void state.load(); } }, 'Перечитать'))),
        state.error || message ? h('p', { role: 'status' }, state.error || message) : null,
        h(TicketSourceAccess, { key: source.provider + ':' + source.revision, provider: source.provider || 'jira', state, pending: !!draft }));
    }

    // R358: где хранится доступ к тикет-системе. Jira — вход в Atlassian через браузер (OAuth),
    // токен вводить не нужно; Bitrix24 — Bitrix24 MCP или входящий вебхук в настройках проекта.
    // R362: YouTrack — YouTrack MCP или постоянный токен в настройках проекта.
    const TICKET_PROVIDERS = [['jira', 'Jira'], ['bitrix24', 'Bitrix24'], ['youtrack', 'YouTrack'], ['redmine', 'Redmine'], ['yandex', 'Яндекс Трекер'], ['url', 'Другая система по ссылке']];
    const YOUTRACK_PLACEHOLDER = 'https://company.youtrack.cloud/issues?q=%23Unresolved';
    const YOUTRACK_SOURCE_HINT = 'Ссылка на список или сайт YouTrack, без токена. Запрос берётся из q= ссылки, иначе #Unresolved. Подключение: YouTrack MCP либо YOUTRACK_TOKEN в настройках выбранного проекта DSH.';
    const TRACKER_HINTS = {
      redmine: 'Укажите HTTPS-ссылку на список задач Redmine. Настройте ключ в разделе «Система учета задач». Загрузка выполняется по кнопке.',
      yandex: 'Укажите очередь в формате https://tracker.yandex.ru/DEV. Настройте организацию и токен в разделе «Система учета задач».',
    };
    const TRACKER_EXAMPLES = { redmine: 'https://redmine.example/projects/demo/issues', yandex: 'https://tracker.yandex.ru/DEV' };
    const READ_LABELS = { bitrix24: 'Загрузить из Bitrix24', youtrack: 'Загрузить из YouTrack', redmine: 'Загрузить из Redmine', yandex: 'Загрузить из Яндекс Трекера' };
    const TICKET_ACCESS = {
      redmine: { title: 'Доступ к Redmine', noun: 'Ключ', save: 'Сохранить ключ', label: 'Ключ API Redmine', placeholder: 'Ключ API',
        intro: 'Используйте ключ с правом чтения задач. Ключ хранится в локальном профиле и используется только для выбранного сайта и пути Redmine.' },
      yandex: { title: 'Доступ к Яндекс Трекеру', noun: 'Токен', save: 'Сохранить токен', label: 'Токен Яндекс Трекера', placeholder: 'OAuth или IAM',
        intro: 'Для чтения задач и обсуждений выберите организацию. Токен хранится в локальном профиле и отправляется только API Яндекс Трекера.' },
      bitrix24: { key: 'BITRIX24_WEBHOOK_URL', title: 'Доступ к Bitrix24', noun: 'Вебхук', save: 'Сохранить вебхук', label: 'Входящий вебхук Bitrix24', placeholder: 'https://company.bitrix24.ru/rest/1/…/',
        intro: 'Подключите Bitrix24 MCP или укажите входящий вебхук портала с правом «Задачи» (Разработчикам → Другое → Входящий вебхук). Вебхук — секрет: он хранится только в настройках выбранного проекта и не показывается.' },
      youtrack: { key: 'YOUTRACK_TOKEN', title: 'Доступ к YouTrack', noun: 'Токен', save: 'Сохранить токен', label: 'Постоянный токен YouTrack', placeholder: 'perm:…',
        intro: 'Подключите YouTrack MCP (адрес сайта + /mcp) или укажите постоянный токен YouTrack: Профиль → Аккаунт → Токены → «Новый токен», область YouTrack. Токен — секрет: он хранится только в настройках выбранного проекта, уходит только на сайт YouTrack по HTTPS и не показывается. Этот же токен нужен для двусторонней связи задач с YouTrack.' },
    };
    function TicketSourceAccess({ provider, state, pending }) {
      const access = TICKET_ACCESS[provider];
      const [organizationId, setOrg] = React.useState('');
      const [organizationType, setType] = React.useState('cloud');
      const [authType, setAuth] = React.useState('oauth');
      const [value, setValue] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [message, setMessage] = React.useState('');
      if (provider === 'jira') return h('p', null, 'Подключите Jira через «Настройки → Atlassian» (OAuth).');
      if (!access) return null;
      const source = state.snapshot?.ticketSource;
      if (pending || !source?.url || source.invalid) return h('p', null, 'Сначала сохраните адрес источника для этого проекта.');
      const info = state.snapshot.ticketAccess;
      const save = async event => {
        event.preventDefault();
        if (busy || !info || !value.trim()) return;
        setBusy(true);
        setMessage('');
        try {
          await state.action({ action: 'ticket-access', provider, ...(provider === 'yandex' ? { organizationId: organizationId.trim(), organizationType, authType } : {}), value: value.trim(), sourceRevision: source.revision, revision: info.revision });
          setValue('');
          setMessage(access.noun + ' сохранён для этого проекта.');
          await state.load({silent: true});
        } catch (error) { setMessage(error.message); }
        finally { setBusy(false); }
      };
      return h('form', { className: 'devdsh-card devdsh-field', 'data-ticket-access': provider, onSubmit: save },
        h('h4', null, access.title),
        h('p', null, access.intro),
        h('p', { className: 'devdsh-status', role: 'status' }, info ? (info.configured ? access.noun + ' задан. Новое значение заменит прежнее.' : access.noun + ' не задан.') : 'Читаю настройки проекта…'),
        provider === 'yandex' && h(React.Fragment, null,
          h('label', null, 'Идентификатор организации', h('input', { name: 'organizationId', required: true, pattern: '[a-zA-Z0-9_\\-]{1,128}', value: organizationId, onChange: event => setOrg(event.target.value) })),
          h('label', null, 'Организация', h('select', { value: organizationType, onChange: event => { setType(event.target.value); setAuth('oauth'); } },
            h('option', { value: 'cloud' }, 'Yandex Cloud'), h('option', { value: '360' }, 'Яндекс 360'))),
          h('label', null, 'Тип токена', h('select', { value: authType, onChange: event => setAuth(event.target.value) },
            h('option', { value: 'oauth' }, 'OAuth'), organizationType === 'cloud' && h('option', { value: 'iam' }, 'IAM')))),
        h('label', null, access.label, h('input', { type: 'password', autoComplete: 'new-password', value, placeholder: access.placeholder, onChange: event => setValue(event.target.value) })),
        h('div', { className: 'devdsh-actions' }, h('button', { type: 'submit', className: 'devdsh-button', disabled: busy || !info || !value.trim() }, busy ? 'Сохраняю…' : access.save)),
        message ? h('p', { role: 'status' }, message) : null);
    }

    function openSpecErrorMessage(reason) {
      const message = String(reason?.message || reason?.error || reason || '').trim();
      const detail = (reason?.code || reason?.error || '') + ' ' + message;
      if (/OPENSPEC_ACTION_REJECTED|(?:inspect|action)[^\n]{0,40}rejected/i.test(detail)) return 'Обработчик OpenSpec в запущенной версии не поддерживает это действие. Обновите поставку и перезапустите DSH Desktop; перед закрытием скопируйте несохранённые правки.';
      if (/REVISION_CONFLICT|VERSION_CONFLICT/.test(detail)) return 'Файл изменился на диске. Ваш черновик остаётся в панели; перечитайте файл и сравните изменения перед сохранением.';
      if (/CSRF|HTTP 401|HTTP 403/.test(detail)) return 'Сеанс панели устарел. Скопируйте несохранённые правки и заново откройте панель OpenSpec.';
      if (/Failed to fetch|fetch failed|NetworkError|ECONN|HTTP 50[0234]/i.test(detail)) return 'Не удалось связаться с DSH Desktop. Убедитесь, что приложение запущено, и повторите действие.';
      if (message.length <= 400 && /[А-Яа-яЁё]/.test(message) && !/[{}]|\n\s*at |[A-Z][A-Z0-9]+_[A-Z0-9_]+/.test(message)) return message;
      return 'Не удалось выполнить действие OpenSpec. Повторите попытку; если ошибка сохраняется, обновите поставку и перезапустите DSH Desktop, предварительно скопировав несохранённые правки.';
    }

    function OpenSpecActionIcon({ kind, size = 16 }) {
      const paths = {
        play: 'M8 5l11 7-11 7z', archive: 'M3 4h18v4H3z M5 8v12h14V8 M9 12h6',
        plus: 'M12 5v14 M5 12h14', more: 'M5 12h.01 M12 12h.01 M19 12h.01',
        check: 'M5 12l4 4L19 6', refresh: 'M20 7v5h-5 M4 17v-5h5 M6 7a7 7 0 0 1 12-1l2 3 M4 15l2 3a7 7 0 0 0 12-1',
        file: 'M6 3h8l4 4v14H6z M14 3v5h4 M9 12h6 M9 16h6',
        save: 'M4 3h14l3 3v15H3V3z M7 3v6h10V3 M7 21v-8h10v8',
        chat: 'M4 4h16v12H9l-5 4z M8 8h8 M8 12h5', search: 'M15 15l6 6 M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0',
        notice: 'M12 8v5 M12 17h.01 M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18', arrow: 'M9 5l7 7-7 7', close: 'M6 6l12 12 M6 18L18 6', list: 'M9 6h12 M9 12h12 M9 18h12 M3 6h1 M3 12h1 M3 18h1'
      };
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false }, h('path', { d: paths[kind] || paths.file }));
    }

    // R197 OS-3: черновики документов и ИИ-правки переживают переход в другой чат и обратно.
    const openSpecPanelDrafts = new Map();
    function OpenSpecPanel({ compact = false, sessionId }) {
      const state = useOpenSpecWorkspace(sessionId);
      const [artifactPath, setArtifactPath] = React.useState('');
      const [page, setPage] = React.useState(null);
      const [drafts, setDrafts] = React.useState(openSpecPanelDrafts.get(sessionId)?.drafts || {});
      const [selection, setSelection] = React.useState('');
      const selectionRef = React.useRef(null);
      const editorRef = React.useRef(null);
      const aiTrigger = React.useRef(null);
      const previousChange = React.useRef('');
      const [documentTab, setDocumentTab] = React.useState('proposal');
      const [focusedDocumentTab, setFocusedDocumentTab] = React.useState('proposal');
      const [requirementsPath, setRequirementsPath] = React.useState('');
      const [aiDrafts, setAiDrafts] = React.useState(openSpecPanelDrafts.get(sessionId)?.aiDrafts || {});
      const [aiOpenPath, setAiOpenPath] = React.useState('');
      const [transition, setTransition] = React.useState(null);
      const transitionRef = React.useRef(null);
      const transitionTrigger = React.useRef(null);
      const [stage, setStage] = React.useState('requirements');
      const [taskView, setTaskView] = React.useState('list');
      const [notice, setNotice] = React.useState('');
      const [creating, setCreating] = React.useState(false);
      const [description, setDescription] = React.useState('');
      const [newTicket, setNewTicket] = React.useState('');
      const [readDescription, setReadDescription] = React.useState(true);
      const [pane, setPane] = React.useState('specs');
      const [sourceDraft, setSourceDraft] = React.useState(null);
      React.useEffect(() => {
        const receive = () => {
          const ticket = typeof openSpecTicketRequests !== 'undefined' ? openSpecTicketRequests.get(sessionId) : null;
          if (!ticket) return;
          openSpecTicketRequests.delete(sessionId);
          previousChange.current = state.snapshot?.selectedChange || previousChange.current;
          setNewTicket(ticket); setReadDescription(true); setDescription(''); setPane('specs'); setCreating(true); setExplored(false); setResearchFirst(false);
        };
        receive(); globalThis.addEventListener?.('devdsh:openspec-ticket-ready', receive);
        return () => globalThis.removeEventListener?.('devdsh:openspec-ticket-ready', receive);
      }, [sessionId, state.snapshot?.selectedChange]);
      const [ticketTarget, setTicketTarget] = React.useState('');
      const [ticketEdits, setTicketEdits] = React.useState({});
      const [ticketList, setTicketList] = React.useState(null);
      const [ticketSelected, setTicketSelected] = React.useState([]);
      const [ticketListBusy, setTicketListBusy] = React.useState(false);
      const [ticketListError, setTicketListError] = React.useState('');
      const [explored, setExplored] = React.useState(false);
      const [researchFirst, setResearchFirst] = React.useState(false);
      const [exploreTopic, setExploreTopic] = React.useState('');
      const [exploreOpen, setExploreOpen] = React.useState(false);
      const [busy, setBusy] = React.useState(false);
      const snapshot = state.snapshot;
      const sourceConfig = sourceDraft || snapshot?.ticketSource || { url: '' };
      const editSource = patch => setSourceDraft(current => ({ ...(current || snapshot?.ticketSource || { version: 1, url: '', revision: null }), ...patch }));
      const ticketServer = sourceConfig.server || '', ticketSite = sourceConfig.cloudId || '';
      const ticketProvider = sourceConfig.provider || 'jira';
      const loadedTicketSource = ticketList?.source || (ticketList?.server ? { server: ticketList.server, ...(ticketList.cloudId ? { cloudId: ticketList.cloudId } : {}) } : null);
      const ticketRequest = React.useRef(null);
      ticketRequest.current = ticketList?.status === 'loading' ? ticketList.requestId : null;
      React.useEffect(() => {
        if (!sourceDraft && snapshot && Object.hasOwn(snapshot, 'ticketList')) setTicketList(snapshot.ticketList);
      }, [snapshot?.ticketList, sourceDraft]);
      React.useEffect(() => () => {
        if (ticketRequest.current) void state.action({ action: 'tickets-cancel', requestId: ticketRequest.current }).catch(() => {});
      }, [sessionId]);
      const listPending = ticketListBusy || ticketList?.status === 'loading';

      const changes = snapshot?.changes || [];
      const change = !creating && changes.find(({ id }) => id === snapshot?.selectedChange);
      const ticketChoices = [...changes.map(item => ({ target: 'changes/' + item.id, label: item.id === change?.id ? 'Текущее изменение' : 'Изменение · ' + item.id })), ...(snapshot?.specs || []).map(item => ({ target: item.path, label: 'Основная спецификация · ' + item.id }))];
      const linkTarget = ticketChoices.some(item => item.target === ticketTarget) ? ticketTarget : change ? 'changes/' + change.id : '';
      const linkDraft = ticketEdits[linkTarget];
      const linkedTicket = snapshot?.tickets?.links?.[linkTarget] || '';
      // Derive row markers from the fresh snapshot after link/unlink, without another MCP read.
      const ticketRows = (ticketList?.issues || []).map(issue => ({ ...issue,
        linkedTargets: Object.entries(snapshot?.tickets?.links || {}).filter(([, saved]) => saved === issue.ticket).map(([target]) => target)
      }));
      const activeTarget = React.useRef('');
      activeTarget.current = `${snapshot?.sessionId || ''}:${change?.id || ''}`;
      const readGeneration = React.useRef(0);
      const reviewed = React.useRef(new Set());
      const workflow = snapshot?.workflow || change?.workflow || {};
      const audit = workflow.audit || {};
      const exploreEnabled = snapshot?.exploreEnabled === true || snapshot?.settings?.OPENSPEC_EXPLORE === 'true';
      const artifactChoices = change ? [
        { id: 'proposal', label: 'Постановка', stage: 'requirements', path: `changes/${change.id}/proposal.md`, available: change.artifacts?.some(item => item.id === 'proposal' && item.status === 'done') },
        ...(change.specArtifacts || []).map(entry => ({ id: `spec-${entry.id}`, label: entry.id, stage: 'requirements', path: entry.path, available: true })),
        { id: 'design', label: 'Технические детали', stage: 'design', path: `changes/${change.id}/design.md`, available: change.artifacts?.some(item => item.id === 'design' && item.status === 'done') },
        { id: 'tasks', label: 'Текст tasks.md', stage: 'development', path: `changes/${change.id}/tasks.md`, available: change.artifacts?.some(item => item.id === 'tasks' && item.status === 'done') }
      ] : [];
      const stageDocuments = artifactChoices.filter(item => item.stage === stage);
      const requirementDocuments = artifactChoices.filter(item => item.id.startsWith('spec-'));
      const defaultArtifact = stage === 'requirements'
        ? documentTab === 'requirements' ? (requirementDocuments.find(item => item.path === requirementsPath) || requirementDocuments[0])?.path || '' : stageDocuments.find(item => item.id === 'proposal' && item.available)?.path || ''
        : stageDocuments.find(item => item.available)?.path || '';
      const draft = drafts[artifactPath];
      const dirty = !!page && !!draft && draft.text !== page.text;
      const unsavedChange = change && Object.keys(drafts).some(path => path.startsWith(`changes/${change.id}/`));
      const editable = page && !page.missing && page.nextOffsetBytes == null;
      const documentText = draft?.text ?? page?.text ?? '';
      const aiDraft = aiDrafts[artifactPath];
      const icon = kind => h(OpenSpecActionIcon, { kind });
      const button = (label, kind, onClick, props = {}) => h('button', { type: 'button', className: 'devdsh-button devdsh-secondary', disabled: busy, onClick, ...props }, icon(kind), label);

      const readArtifact = React.useCallback(async (path, append = false) => {
        if (!path) { setArtifactPath(''); setPage(null); return; }
        const target = activeTarget.current, request = ++readGeneration.current;
        setBusy(true); state.setError(null); setArtifactPath(path); setSelection(''); selectionRef.current = null;
        if (!append) setPage(null);
        try {
          const offset = append && page?.path === path ? page.nextOffsetBytes : 0;
          const response = await fetch(`${OPENSPEC_READ_API}?sessionId=${encodeURIComponent(snapshot?.sessionId || '')}&path=${encodeURIComponent(path)}&offset=${offset || 0}&limit=32768`, { headers: { accept: 'application/json' } });
          const body = await response.json();
          if (target !== activeTarget.current || request !== readGeneration.current) return;
          if (!response.ok || !body.ok) throw new Error(openSpecErrorMessage(body.message || body.error ? body : `HTTP ${response.status}`));
          if (append && page?.path === path && body.version !== page.version) throw new Error('Документ изменился во время чтения. Перечитайте файл.');
          setPage(append && page?.path === path ? { ...body, text: `${page.text}${body.text}` } : body);
        } catch (reason) {
          if (target === activeTarget.current && request === readGeneration.current) state.setError(openSpecErrorMessage(reason));
        } finally { if (request === readGeneration.current) setBusy(false); }
      }, [page, snapshot?.sessionId]);

      React.useEffect(() => {
        readGeneration.current += 1;
        setArtifactPath(''); setPage(null); setSelection(''); selectionRef.current = null; setTaskView('list'); setTransition(null); setExploreOpen(false);
        setStage(['requirements', 'design', 'development', 'archive'].includes(workflow.stage) ? workflow.stage : 'requirements');
      }, [snapshot?.sessionId, change?.id, workflow.stage]);
      React.useEffect(() => {
        if (!snapshot?.sessionId) return;
        const kept = openSpecPanelDrafts.get(snapshot.sessionId);
        setDrafts(kept?.drafts || {}); setAiDrafts(kept?.aiDrafts || {}); setAiOpenPath(''); setCreating(false); setDescription(''); setExplored(false); setExploreTopic(''); setExploreOpen(false);
      }, [snapshot?.sessionId]);
      React.useEffect(() => {
        if (!snapshot?.sessionId) return;
        if (Object.keys(drafts).length || Object.keys(aiDrafts).length) openSpecPanelDrafts.set(snapshot.sessionId, { drafts, aiDrafts });
        else openSpecPanelDrafts.delete(snapshot.sessionId);
      }, [drafts, aiDrafts]);
      React.useEffect(() => {
        if (!change || workflow.stage !== 'requirements') return;
        const requirement = requirementDocuments.find(item => item.path === workflow.path);
        setDocumentTab(requirement ? 'requirements' : 'proposal');
        if (requirement) setRequirementsPath(requirement.path);
      }, [snapshot?.sessionId, change?.id, workflow.path, workflow.stage]);
      React.useEffect(() => { setFocusedDocumentTab(documentTab); }, [documentTab, change?.id]);
      React.useEffect(() => {
        const dialog = transitionRef.current;
        if (!transition || !dialog) return;
        if (!dialog.open) dialog.showModal?.();
        // R197 OS-18: showModal ставит фокус на «Закрыть»; начальный фокус — на основное безопасное действие.
        dialog.querySelector?.('[data-initial-focus]')?.focus?.();
        return () => { dialog.close?.(); transitionTrigger.current?.focus?.(); };
      }, [!!transition]);
      React.useEffect(() => {
        // R197 OS-9: меню «Ещё» и меню задач закрываются кликом вне меню и по Escape.
        const doc = globalThis.document;
        if (!doc?.addEventListener) return;
        const openMenus = () => Array.from(doc.querySelectorAll('.devdsh-openspec-panel details.devdsh-spec-menu[open]'));
        const onPointer = event => { for (const menu of openMenus()) if (!menu.contains(event.target)) menu.removeAttribute('open'); };
        const onKey = event => {
          if (event.key !== 'Escape') return;
          const menus = openMenus();
          if (!menus.length) return;
          event.preventDefault(); event.stopPropagation();
          for (const menu of menus) { const focused = menu.contains(doc.activeElement); menu.removeAttribute('open'); if (focused) menu.querySelector('summary')?.focus?.(); }
        };
        doc.addEventListener('pointerdown', onPointer, true); doc.addEventListener('keydown', onKey, true);
        return () => { doc.removeEventListener('pointerdown', onPointer, true); doc.removeEventListener('keydown', onKey, true); };
      }, []);
      React.useEffect(() => {
        if (!change || compact || (workflow.stage && workflow.stage !== stage && workflow.stage !== 'explore')) return;
        if (defaultArtifact) void readArtifact(defaultArtifact);
        else { setArtifactPath(''); setPage(null); }
      }, [snapshot?.sessionId, change?.id, stage, defaultArtifact, compact]);
      React.useEffect(() => {
        if (!change || change.workflow?.invalid || !['requirements', 'design'].includes(stage) || !defaultArtifact || (workflow.stage && workflow.stage !== stage && workflow.stage !== 'explore')) return;
        const key = `${snapshot.sessionId}:${change.id}:${stage}`;
        if (reviewed.current.has(key) || audit[stage]?.reviewedAt) return;
        reviewed.current.add(key);
        state.action({ action: 'review', change: change.id, stage }).then(() => state.load({ silent: true })).catch(reason => {
          reviewed.current.delete(key); state.setError(openSpecErrorMessage(reason));
        });
      }, [snapshot?.sessionId, change?.id, stage, defaultArtifact]);

      const runAction = async (input, successText = result => result.statusRu) => {
        const target = activeTarget.current;
        setBusy(true); state.setError(null); setNotice('');
        try {
          const result = await state.action(input);
          if (target !== activeTarget.current) return result;
          setNotice(successText(result) ?? 'Сохранено.');
          await state.load({ silent: true });
          if (input.action === 'workflow') {
            globalThis.document?.dispatchEvent?.(new Event('devdsh-quality-changed'));
            if (input.workflow === 'propose') {
              if (result.workflow === 'explore') setExplored(true);
              else { setCreating(false); setDescription(''); setExplored(false); }
            }
          }
          if (input.action === 'task' && artifactPath.endsWith('/tasks.md') && !dirty) await readArtifact(artifactPath);
          return result;
        } catch (reason) {
          const conflict = /REVISION_CONFLICT|VERSION_CONFLICT/.test(`${reason?.code || ''} ${reason?.message || ''}`);
          const message = conflict && input.action === 'ticket' ? 'Связь изменилась после чтения. Ваш ввод сохранён. Перечитайте связь и согласуйте правку.' : conflict ? 'Файл изменился на диске. Ваш черновик сохранён в панели; сравните изменения или перечитайте файл перед повторным сохранением.' : openSpecErrorMessage(reason);
          if (target === activeTarget.current) state.setError(message);
          // R197 OS-8: после конфликта сохранения блок «сравнить» появляется сразу, без «Перечитать файлы».
          if (target === activeTarget.current && conflict && input.action === 'write' && input.path === artifactPath) void readArtifact(artifactPath).then(() => state.setError(message));
          return null;
        } finally { setBusy(false); }
      };
      const loadTickets = async (mode = 'url', start = 0) => {
        setTicketListBusy(true); setTicketListError('');
        try {
          let persistedSource = sourceConfig;
          if (sourceDraft) {
            persistedSource = await state.action({ action: 'ticket-source', provider: ticketProvider, url: sourceConfig.url || '', jql: sourceConfig.jql || '', server: ticketServer, cloudId: ticketSite, expectedRevision: sourceConfig.revision ?? null });
          }
          const result = await state.action({ action: 'tickets-list', mode, provider: ticketProvider, start, url: sourceConfig.url || '', jql: sourceConfig.jql || '', server: ticketServer || undefined, cloudId: ticketSite || undefined });
          setTicketList(result); setTicketSelected([]);
          if (result.server && result.server !== ticketServer || result.cloudId && result.cloudId !== ticketSite) setSourceDraft({ ...persistedSource, ...(result.server ? { server: result.server } : {}), ...(result.cloudId ? { cloudId: result.cloudId } : {}) });
          else setSourceDraft(null);
          await state.load({ silent: true });
        } catch (reason) { setTicketListError(openSpecErrorMessage(reason)); }
        finally { setTicketListBusy(false); }
      };
      const createTickets = async (tickets, source, allLoaded = false) => {
        const result = await runAction({ action: 'tickets-create', tickets, ...(source ? { source } : {}), ...(allLoaded ? { allLoaded: true } : {}) });
        if (result?.sent) setTicketSelected([]);
      };
      const linkTicket = ticket => runAction({ action: 'ticket', target: linkTarget, ticket, expectedRevision: snapshot?.tickets?.revision ?? null });
      const navigate = async (nextStage, path, nextTab) => {
        // An absent requirements document is an empty tab, not a request for proposal.md.
        if (nextStage === 'requirements' && nextTab === 'requirements' && !path) {
          readGeneration.current += 1; setDocumentTab('requirements'); setArtifactPath(''); setPage(null); setSelection(''); selectionRef.current = null; return;
        }
        const nextPath = path || artifactChoices.find(item => item.stage === nextStage && item.available)?.path || null;
        const result = await runAction({ action: 'stage', change: change.id, stage: nextStage, path: nextPath, selection: '' }, () => '');
        if (!result) return;
        setStage(nextStage); setTaskView('list'); setSelection('');
        selectionRef.current = null;
        if (nextStage === 'requirements') {
          const requirement = requirementDocuments.find(item => item.path === nextPath);
          setDocumentTab(requirement ? 'requirements' : 'proposal');
          if (requirement) setRequirementsPath(requirement.path);
        }
      };
      const requestStage = (nextStage, event) => {
        const order = ['requirements', 'design', 'development', 'archive'];
        const missing = order.indexOf(nextStage) > order.indexOf(stage)
          ? ['requirements', 'design'].filter(key => order.indexOf(key) < order.indexOf(nextStage) && !audit[key]?.approvedAt) : [];
        if (!missing.length) { void navigate(nextStage); return; }
        transitionTrigger.current = event?.currentTarget || globalThis.document?.activeElement;
        setTransition({ stage: nextStage, missing }); state.setError(null);
      };
      const keepTransitionFocus = event => {
        if (event.key !== 'Tab') return;
        const dialog = event.currentTarget;
        const controls = Array.from(dialog.querySelectorAll('button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'))
          .filter(element => !element.disabled && element.tabIndex >= 0 && element.getClientRects().length > 0);
        const active = dialog.ownerDocument.activeElement;
        if (!controls.length) { event.preventDefault(); dialog.focus(); return; }
        if (event.shiftKey ? active === controls[0] || !controls.includes(active) : active === controls[controls.length - 1] || !controls.includes(active)) {
          event.preventDefault(); (event.shiftKey ? controls[controls.length - 1] : controls[0]).focus();
        }
      };
      const saveChangeDrafts = async () => {
        for (const [path, value] of Object.entries(drafts).filter(([path]) => path.startsWith(`changes/${change.id}/`))) {
          const result = await runAction({ action: 'write', path, content: value.text, expectedVersion: value.version }, () => 'Документ сохранён.');
          if (!result) return false;
          setDrafts(current => { const next = { ...current }; delete next[path]; return next; });
          if (path === artifactPath) setPage(result);
        }
        return true;
      };
      const approveTransition = async () => {
        if (!await saveChangeDrafts()) return;
        const result = await runAction({ action: 'approve', change: change.id, stage: transition.missing.length > 1 ? 'all' : transition.missing[0] });
        if (result) { const nextStage = transition.stage; setTransition(null); await navigate(nextStage); }
      };
      const approveAndNext = async () => {
        if (!await saveChangeDrafts()) return;
        const result = await runAction({ action: 'approve', change: change.id, stage });
        if (result) await navigate(stage === 'requirements' ? 'design' : 'development');
      };
      // R197 OS-4/OS-11: подтверждения во внутреннем диалоге панели (тот же dialog, что и переход этапов).
      const askConfirm = confirm => {
        const active = globalThis.document?.activeElement;
        transitionTrigger.current = active?.closest?.('details')?.querySelector?.('summary') || active;
        setTransition({ confirm }); state.setError(null);
      };
      const confirmTransition = async () => { const run = transition.confirm.run; setTransition(null); await run(); };
      const confirmArchive = () => askConfirm({ title: 'Архивировать спецификацию?', text: `Агент текущего чата проверит готовность «${change.id}» и перенесёт её в архив командой /opsx-archive. Тип задачи — «Полный цикл»; режим доступа сохранится.`, label: 'Перенести в архив', icon: 'archive', run: () => runAction({ action: 'workflow', workflow: 'archive', change: change.id }) });
      const beginNew = async () => {
        const previous = change?.id || '';
        const result = await runAction({ action: 'select', change: null }, () => '');
        if (!result) return;
        previousChange.current = previous;
        readGeneration.current += 1; setCreating(true); setDescription(''); setNewTicket(''); setReadDescription(true); setPane('specs'); setExplored(false); setResearchFirst(exploreEnabled); setExploreTopic(''); setExploreOpen(false);
        setArtifactPath(''); setPage(null); setSelection(''); selectionRef.current = null; setAiOpenPath(''); setTransition(null); setDocumentTab('proposal'); setRequirementsPath(''); setNotice(''); setStage('requirements'); setTaskView('list');
        // Черновики отбрасываются только после подтверждения; поле ввода чата не очищается.
        if (previous) { setDrafts({}); setAiDrafts({}); }
      };
      const startNew = async () => {
        setPane('specs');
        // Повторный клик при открытой форме не стирает введённое описание.
        if (creating) { globalThis.document?.getElementById?.('devdsh-openspec-description')?.focus?.(); return; }
        const pending = [...Object.keys(drafts), ...Object.entries(aiDrafts).filter(([, item]) => item?.instruction?.trim() && !item.delivered).map(([path]) => `неотправленная ИИ-правка ${path.replace(/^changes\//, '')}`)];
        if (change && pending.length) {
          askConfirm({ title: 'Отбросить несохранённые правки?', text: `Не сохранено: ${pending.map(path => path.replace(/^changes\//, '')).join(', ')}. Новая спецификация очистит выбор и эти черновики. Файлы на диске, текущий чат и поле ввода не изменятся.`, label: 'Отбросить и создать', icon: 'plus', run: beginNew });
          return;
        }
        await beginNew();
      };
      // «Закрыть» формы создания возвращает прежнюю выбранную спецификацию.
      const closeNew = async () => {
        const previous = previousChange.current;
        previousChange.current = ''; setCreating(false);
        if (previous && changes.some(item => item.id === previous)) await runAction({ action: 'select', change: previous }, () => '');
      };
      const closeAiEdit = () => {
        setAiOpenPath('');
        // R197 OS-18: фокус возвращается к кнопке «ИИ-правка», а не на <body>.
        const target = aiTrigger.current && !aiTrigger.current.disabled ? aiTrigger.current : editorRef.current;
        target?.focus?.();
      };
      const refresh = async () => {
        await state.load({ silent: true });
        if (artifactPath) await readArtifact(artifactPath);
        if (dirty) setNotice('Файл перечитан. Несохранённый черновик оставлен в редакторе; сохранение проверит исходную версию.');
      };
      const saveDocument = async (useCurrentVersion = false) => {
        const result = await runAction({ action: 'write', path: artifactPath, content: documentText, expectedVersion: useCurrentVersion ? page?.version ?? page?.revision : draft?.version ?? page?.version ?? page?.revision }, () => 'Документ сохранён.');
        if (result) { setDrafts(current => { const next = { ...current }; delete next[artifactPath]; return next; }); await readArtifact(artifactPath); }
        return result;
      };
      const captureSelection = (event, allowEmpty = true) => {
        const editor = event?.currentTarget;
        if (!editor || typeof editor.value !== 'string') return;
        const start = editor.selectionStart, end = editor.selectionEnd;
        if (!Number.isInteger(start) || !Number.isInteger(end)) return;
        if (end > start || allowEmpty || selectionRef.current?.path !== artifactPath) {
          const text = editor.value.slice(start, end);
          selectionRef.current = { path: artifactPath, start, end, text }; setSelection(text);
        }
      };
      const openAiEdit = () => {
        const position = selectionRef.current?.path === artifactPath ? selectionRef.current : null;
        const fragment = position?.text ? position : null;
        const cursorOffset = position?.start ?? 0;
        const line = documentText.replace(/\r\n?/g, '\n').slice(0, cursorOffset).split('\n').length;
        setAiDrafts(current => ({ ...current, [artifactPath]: { ...current[artifactPath], scope: fragment ? 'selection' : 'file', fragment, cursorOffset, line, instruction: current[artifactPath]?.instruction || '', error: '', delivered: false } }));
        setAiOpenPath(artifactPath);
      };
      const updateAiDraft = patch => setAiDrafts(current => ({ ...current, [artifactPath]: { ...current[artifactPath], ...patch } }));
      const sendAiEdit = async event => {
        event.preventDefault();
        const request = aiDrafts[artifactPath];
        if (!request?.instruction?.trim()) return;
        const normalizedText = documentText.replace(/\r\n?/g, '\n');
        if (request.scope === 'selection' && (!request.fragment || request.fragment.text.length > 8192 || normalizedText.slice(request.fragment.start, request.fragment.end) !== request.fragment.text)) {
          updateAiDraft({ error: 'Фрагмент изменился или превышает 8192 символа. Выделите нужный текст заново и откройте ИИ-правку.' }); return;
        }
        setBusy(true); updateAiDraft({ error: '', delivered: false });
        try {
          let version = draft?.version ?? page?.version ?? page?.revision;
          if (dirty) {
            const saved = await state.action({ action: 'write', path: artifactPath, content: documentText, expectedVersion: version });
            version = saved.version ?? saved.revision;
            setDrafts(current => { const next = { ...current }; delete next[artifactPath]; return next; });
            setPage(saved);
          }
          const result = await state.action({ action: 'ai-edit', change: change.id, path: artifactPath, expectedVersion: version, instruction: request.instruction.trim(), scope: request.scope, cursorOffset: request.cursorOffset,
            ...(request.scope === 'selection' ? { selectionStart: request.fragment.start, selectionEnd: request.fragment.end } : {}) });
          if (!result.sent) throw new Error(result.statusRu || 'Не удалось передать правку в текущий чат.');
          // R197 OS-14: одно уведомление панели; отправленная форма закрывается.
          updateAiDraft({ delivered: true, instruction: '' }); closeAiEdit();
          setNotice(result.statusRu || 'Запрос на правку передан в текущий чат. Дождитесь ответа агента.');
        } catch (reason) {
          updateAiDraft({ error: /REVISION_CONFLICT|VERSION_CONFLICT/.test(`${reason?.code || ''} ${reason?.message || ''}`) ? 'Документ изменился на диске. Правка не отправлена; ваш текст сохранён. Перечитайте документ и выберите актуальный фрагмент.' : openSpecErrorMessage(reason) });
        } finally { setBusy(false); }
      };
      const renderError = message => h('div', { className: 'devdsh-spec-feedback', role: 'alert' }, icon('notice'), h('span', null, openSpecErrorMessage(message)));
      const messages = h(React.Fragment, null,
        state.error ? renderError(state.error) : null,
        notice ? h('p', { className: 'devdsh-status', role: 'status' }, notice) : null);
      if (state.loading && !snapshot) return h('section', { className: 'devdsh-panel', 'aria-busy': true }, h('p', null, 'Читаю спецификации проекта…'));
      if (snapshot?.enabled === false) return h('section', { className: 'devdsh-panel' }, h('h2', null, 'OpenSpec'), h('p', null, 'Плагин OpenSpec отключён для этого чата. Включите его в настройках проекта и начните новый чат.'));
      if (!snapshot) return h('section', { className: 'devdsh-panel' }, messages, button('Повторить загрузку', 'refresh', () => state.load()));
      const stageLabels = [['requirements', 'Постановка'], ['design', 'Технические детали'], ['development', 'Разработка'], ['archive', 'Архив']];
      const tasks = change?.taskItems || Object.values(change?.board?.columns || {}).flat().sort((a, b) => String(a.id).localeCompare(String(b.id), 'ru', { numeric: true }));
      const statusLabels = { pending: 'Ожидает', 'in-progress': 'В работе', done: 'Выполнено', blocked: 'Заблокировано', cancelled: 'Отменено' };
      const setTaskStatus = (task, status) => runAction({ action: 'task', change: change.id, taskId: task.id, status, revision: change.tasksRevision, manual: true });
      const closeMenu = action => event => { event.currentTarget.closest?.('details')?.removeAttribute('open'); void action(); };
      const renderTask = task => h('li', { className: 'devdsh-spec-task', 'data-status': task.status, key: task.id },
        h('span', { className: 'devdsh-spec-task-mark', 'aria-hidden': true }, icon(task.status === 'done' ? 'check' : task.status === 'cancelled' ? 'close' : task.status === 'in-progress' ? 'play' : 'file')),
        h('div', { className: 'devdsh-spec-task-content' }, h('span', { className: 'devdsh-spec-task-title' }, `${task.id} ${task.title}`),
          h('span', { className: 'devdsh-status' }, statusLabels[task.status] || task.status, task.manual ? ' · вручную' : ''),
          task.evidence ? h('p', { className: 'devdsh-status' }, `Проверка: ${task.evidence}`) : null),
        h('details', { className: 'devdsh-spec-menu' }, h('summary', { 'aria-label': `Действия задачи ${task.id}`, title: 'Изменить статус вручную' }, icon('more')),
          h('div', { className: 'devdsh-spec-menu-items' },
            task.status !== 'done' ? button('Выполнено вручную', 'check', closeMenu(() => setTaskStatus(task, 'done'))) : null,
            task.status !== 'cancelled' ? button('Отменить задачу', 'close', closeMenu(() => setTaskStatus(task, 'cancelled'))) : null,
            task.status !== 'pending' ? button('Вернуть в ожидание', 'refresh', closeMenu(() => setTaskStatus(task, 'pending'))) : null,
            task.requirement?.path ? button('Открыть требование', 'file', closeMenu(() => navigate('requirements', task.requirement.path))) : null)));
      const showEditor = change && !compact && stage !== 'archive' && (stage !== 'development' || taskView === 'text');
      const auditLine = (key, label) => {
        const item = audit[key];
        if (!item?.reviewedAt && !item?.approvedAt) return h('p', { key, className: 'devdsh-status' }, `${label}: ещё не утверждено`);
        const stamp = (who, when) => `${who || 'Пользователь'} · ${new Date(when).toLocaleString('ru-RU')}`;
        return h('p', { key, className: 'devdsh-status' }, label, ': ', item.reviewedAt ? `просмотрено ${stamp(item.reviewedBy, item.reviewedAt)}` : '', item.approvedAt ? `; утверждено ${stamp(item.approvedBy, item.approvedAt)}` : '; ещё не утверждено');
      };
      const targetPicker = h('div', { className: 'devdsh-field' },
        h('label', { htmlFor: 'devdsh-openspec-ticket-target' }, 'Спецификация для привязки'),
        h('select', { id: 'devdsh-openspec-ticket-target', value: linkTarget, disabled: busy, onChange: event => setTicketTarget(event.target.value) }, h('option', { value: '', disabled: true }, 'Выберите спецификацию для привязки…'), ...ticketChoices.map(item => h('option', { key: item.target, value: item.target }, item.label))),
        h('p', { className: 'devdsh-status' }, linkedTicket ? 'Текущая связь: ' + linkedTicket : linkTarget ? 'У выбранной спецификации пока нет тикета.' : 'Выберите изменение или основную спецификацию.'));
      return h('section', { className: 'devdsh-panel devdsh-openspec-panel', 'aria-label': 'Спецификации OpenSpec', 'aria-busy': busy },
        h('div', { className: 'devdsh-openspec-heading' }, h('h2', null, 'OpenSpec'), button('Создать новую', 'plus', startNew, { 'aria-expanded': creating })),
        h('div', { className: 'devdsh-spec-tabs', role: 'tablist', 'aria-label': 'Раздел OpenSpec' }, ...[['specs', 'Спецификации'], ['tickets', 'Тикеты']].map(([key, label]) => button(label, key === 'specs' ? 'file' : 'list', () => setPane(key), {
          id: 'devdsh-tab-' + key, key, role: 'tab', style: pane === key ? { fontWeight: 650, boxShadow: 'inset 0 -2px currentColor' } : undefined, 'aria-selected': pane === key, 'aria-controls': key === 'specs' ? 'devdsh-spec-pane' : 'devdsh-ticket-pane', tabIndex: pane === key ? 0 : -1,
          onKeyDown: event => { if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return; event.preventDefault(); const next = event.key === 'Home' ? 'specs' : event.key === 'End' ? 'tickets' : pane === 'specs' ? 'tickets' : 'specs'; setPane(next); globalThis.document?.getElementById?.('devdsh-tab-' + next)?.focus?.(); }
        }))),
        pane === 'tickets' ? h('section', { id: 'devdsh-ticket-pane', role: 'tabpanel', 'aria-labelledby': 'devdsh-tab-tickets', className: 'devdsh-field' },
          h('p', { className: 'devdsh-status' }, 'Источник списка для этого проекта. Загрузка тикетов — только по кнопке.'),
          h('label', { htmlFor: 'devdsh-ticket-provider' }, 'Тикет-система'),
          h('select', { id: 'devdsh-ticket-provider', value: ticketProvider, onChange: event => { editSource({ provider: event.target.value, server: '', cloudId: '' }); setTicketList(null); setTicketSelected([]); } }, ...TICKET_PROVIDERS.map(([value, label]) => h('option', { key: value, value }, label))),
          h('label', { htmlFor: 'devdsh-ticket-source-url' }, 'Ссылка на список или фильтр тикетов'),
          h('input', { id: 'devdsh-ticket-source-url', type: 'text', value: sourceConfig.url || '', maxLength: 2048, placeholder: TRACKER_EXAMPLES[ticketProvider] || (ticketProvider === 'youtrack' ? YOUTRACK_PLACEHOLDER : 'https://team.atlassian.net/issues/?filter=123'), onChange: event => editSource({ url: event.target.value }) }),
          h('p', { className: 'devdsh-status' }, TRACKER_HINTS[ticketProvider] || (ticketProvider === 'bitrix24' ? 'Укажите обычную ссылку портала. Bitrix24 MCP используется первым; без него задайте BITRIX24_WEBHOOK_URL в настройках выбранного проекта DSH с разрешением «Задачи». Секретный вебхук сюда не вставляйте.' : ticketProvider === 'youtrack' ? YOUTRACK_SOURCE_HINT + ' Токен сюда не вставляйте.' : ticketProvider === 'url' ? 'Только ссылка: текущая модель прочитает список доступными инструментами. API-схема и токен не требуются.' : 'URL читается моделью без Atlassian MCP. JQL нужен только для отдельной загрузки через Jira MCP.')),
          ticketProvider === 'jira' ? h(React.Fragment, null,
          h('label', { htmlFor: 'devdsh-ticket-jql' }, 'Фильтр Jira (JQL, необязательно)'),
          h('textarea', { id: 'devdsh-ticket-jql', value: sourceConfig.jql || '', maxLength: 2048, rows: 2, placeholder: 'Из ссылки; без ссылки — statusCategory != Done ORDER BY updated DESC', onChange: event => editSource({ jql: event.target.value }) }),
          h('p', { className: 'devdsh-status' }, 'Для «Через Jira MCP»: явный JQL или Jira-фильтр из ссылки. Настройки подключения и авторизации — в Atlassian/MCP.')) : null,
          !TRACKER_HINTS[ticketProvider] && ticketProvider !== 'url' ? h(React.Fragment, null,
          h('label', { htmlFor: 'devdsh-ticket-server' }, 'MCP-сервер'),
          h('select', { id: 'devdsh-ticket-server', value: ticketServer, onChange: event => editSource({ server: event.target.value, cloudId: '' }) }, h('option', { value: '' }, 'Определить при загрузке'), ...Array.from(new Set([ticketServer, ...(ticketList?.providers || []).map(item => item.server)].filter(Boolean))).map(server => h('option', { key: server, value: server }, server)))) : null,
          ticketProvider === 'jira' && (ticketSite || ticketList?.sites?.length) ? h(React.Fragment, null, h('label', { htmlFor: 'devdsh-ticket-site' }, 'Сайт Jira'),
            h('select', { id: 'devdsh-ticket-site', value: ticketSite, onChange: event => editSource({ cloudId: event.target.value }) }, h('option', { value: '' }, 'Определить при загрузке'), ...(ticketSite && !(ticketList?.sites || []).some(site => site.id === ticketSite) ? [h('option', { key: ticketSite, value: ticketSite }, ticketSite)] : []), ...(ticketList?.sites || []).map(site => h('option', { key: site.id, value: site.id }, site.name)))) : null,
          snapshot?.ticketSource?.invalid ? renderError(snapshot.ticketSource.warningRu) : null,
          h('div', { className: 'devdsh-actions' },
            button('Сохранить источник', 'save', async () => { const result = await runAction({ action: 'ticket-source', provider: ticketProvider, url: sourceConfig.url || '', jql: sourceConfig.jql || '', server: ticketServer, cloudId: ticketSite, expectedRevision: sourceConfig.revision ?? null }); if (result) setSourceDraft(null); }, { disabled: busy || !!snapshot?.ticketSource?.invalid }),
            sourceDraft ? button('Перечитать источник', 'refresh', () => { setSourceDraft(null); void state.load({ silent: true }); }) : null,
            button(listPending ? 'Модель читает список…' : 'Загрузить тикеты по ссылке', 'refresh', () => loadTickets('url'), { disabled: busy || listPending || !sourceConfig.url?.trim() }),
            ticketProvider !== 'url' ? button(READ_LABELS[ticketProvider] || 'Через Jira MCP', 'refresh', () => loadTickets('mcp'), { disabled: busy || listPending || READ_LABELS[ticketProvider] && !sourceConfig.url?.trim() }) : null,
            ticketList?.nextStart != null && !sourceDraft ? button('Следующие ' + (ticketList.pageSize || 50), 'next', () => loadTickets('mcp', ticketList.nextStart), { disabled: busy || listPending }) : null,
            listPending ? button('Отменить загрузку', 'close', async () => { await state.action({ action: 'tickets-cancel', requestId: ticketList?.requestId }); setTicketList(null); }) : null),
          h('p', { className: 'devdsh-status', role: 'status' }, 'До 50 тикетов за запрос · до 10 выбранных за запуск, либо все загруженные (до 50).'),
          ticketListError ? h('p', { className: 'devdsh-spec-feedback', role: 'alert' }, ticketListError) : null,
          ticketList?.statusRu ? h('p', { className: 'devdsh-status', role: 'status' }, ticketList.statusRu) : null,
          ticketList?.truncated ? h('p', { className: 'devdsh-status', role: 'status' }, 'Полнота списка не подтверждена либо получена часть результатов. «Все загруженные» охватывает только показанные строки.') : null,
          ticketRows.length ? h(React.Fragment, null,
            h('p', { className: 'devdsh-status' }, ticketList.mode === 'url' || READ_LABELS[ticketList.provider] ? 'Источник: ' + ticketList.sourceUrl : 'Загружено по JQL: ' + (ticketList.jql || 'указанному фильтру')),
            h('ul', { className: 'devdsh-spec-ticket-list' }, ...ticketRows.map(issue => h('li', { key: issue.ticket },
              h('label', null, h('input', { type: 'checkbox', checked: ticketSelected.includes(issue.ticket), disabled: busy || ticketListBusy || !ticketSelected.includes(issue.ticket) && ticketSelected.length >= 10,
                onChange: event => setTicketSelected(current => event.target.checked ? [...current, issue.ticket] : current.filter(value => value !== issue.ticket)) }),
                h('span', null, h('strong', null, issue.key), ' · ' + issue.summary, issue.status ? ' · ' + issue.status : '', issue.linkedTargets?.length ? h('small', null, 'Уже связан: ' + issue.linkedTargets.join(', ') + '. При создании будет пропущен.') : null))))),
            h('div', { className: 'devdsh-actions' },
              snapshot?.taskboardAvailable ? button('В задачи (' + ticketSelected.length + ')', 'plus', () => runAction({ action: 'ticket-import', tickets: ticketSelected }), { disabled: busy || !ticketSelected.length || listPending || !!ticketListError }) : null,
              button('Создать выбранные (' + ticketSelected.length + ')', 'plus', () => createTickets(ticketSelected, loadedTicketSource), { disabled: busy || !ticketSelected.length || ticketListBusy || !!ticketListError }),
              button('Создать по всем загруженным (' + ticketRows.length + ')', 'plus', () => createTickets(ticketRows.map(issue => issue.ticket), loadedTicketSource, true), { disabled: busy || ticketListBusy || !!ticketListError })),
            h('details', { className: 'devdsh-spec-extra' }, h('summary', null, 'Привязать к существующей спецификации'), targetPicker,
              button('Привязать выбранный', 'check', () => linkTicket(ticketSelected[0]), { disabled: busy || ticketSelected.length !== 1 || !linkTarget || !!snapshot?.tickets?.invalid, title: 'Выберите один тикет и спецификацию для привязки' }))) : null,
          messages) : null,
        pane === 'specs' ? h('div', { id: 'devdsh-spec-pane', role: 'tabpanel', 'aria-labelledby': 'devdsh-tab-specs' },
        exploreOpen && change ? h('form', { id: 'devdsh-spec-explore-form', className: 'devdsh-spec-create devdsh-field', onSubmit: async event => { event.preventDefault(); const result = await runAction({ action: 'workflow', workflow: 'explore', description: exploreTopic, ...(change ? { change: change.id } : {}) }); if (result) { setExploreOpen(false); setExploreTopic(''); } } },
          h('strong', null, 'Исследовать вопрос по спецификации'),
          h('p', { className: 'devdsh-status' }, `Спецификация: ${change.id} · ${stageLabels.find(([key]) => key === stage)?.[1] || 'Текущий этап'}`),
          h('label', { htmlFor: 'devdsh-openspec-explore' }, 'Что нужно исследовать?'),
          h('textarea', { id: 'devdsh-openspec-explore', value: exploreTopic, required: true, maxLength: 4000, rows: 2, autoFocus: true, placeholder: 'Идея, вопрос или требование для уточнения', onChange: event => setExploreTopic(event.target.value), 'aria-describedby': 'devdsh-spec-explore-help' }),
          h('p', { id: 'devdsh-spec-explore-help', className: 'devdsh-status' }, 'Уточните требования или техническое решение в текущем чате. Исследование не меняет и не утверждает документы; выбранная спецификация и этап сохраняются.'),
          h('div', { className: 'devdsh-actions' }, button('Начать исследование', 'search', undefined, { type: 'submit', disabled: busy || !exploreTopic.trim() }), button('Закрыть исследование', 'close', () => setExploreOpen(false)))) : null,
        creating ? h('form', { id: 'devdsh-spec-create-form', className: 'devdsh-spec-create devdsh-field', onSubmit: async event => { event.preventDefault(); const research = researchFirst && !explored; const source = loadedTicketSource || (READ_LABELS[ticketProvider] && sourceConfig.url ? { provider: ticketProvider, url: sourceConfig.url, ...(ticketServer ? { server: ticketServer } : {}) } : null); const result = await runAction({ action: 'workflow', workflow: research ? 'explore' : 'propose', description, ticket: newTicket, readDescription, ...(source ? { source } : {}), skipExplore: true }); if (research && result) setExplored(true); } },
          h('label', { htmlFor: 'devdsh-new-ticket' }, 'Ссылка на тикет (необязательно)'),
          h('input', { id: 'devdsh-new-ticket', type: 'text', value: newTicket, maxLength: 2048, placeholder: 'Полная ссылка или номер из загруженного списка', onChange: event => setNewTicket(event.target.value) }),
          newTicket.trim() ? h('label', { htmlFor: 'devdsh-ticket-read-description' }, h('input', { id: 'devdsh-ticket-read-description', type: 'checkbox', checked: readDescription, onChange: event => setReadDescription(event.target.checked) }), ' Получить описание из тикета') : null,
          h('label', { htmlFor: 'devdsh-openspec-description' }, newTicket.trim() && readDescription ? 'Дополнительные указания (необязательно)' : 'Что нужно изменить?'),
          h('textarea', { id: 'devdsh-openspec-description', value: description, required: !newTicket.trim() || !readDescription, maxLength: 4000, rows: 4, autoFocus: true, placeholder: 'Задача и ожидаемый результат', onChange: event => setDescription(event.target.value) }),
          h('p', { id: 'devdsh-openspec-ticket-help', className: 'devdsh-status' }, readDescription && newTicket.trim() ? 'Агент сначала прочитает полный тикет; если доступ закрыт, попросит содержание. Список тикетов не заменяет полное описание.' : 'Ручное описание используется без чтения тикета. Указанная ссылка будет сохранена в спецификации.'),
          !explored ? h(React.Fragment, null, h('label', { htmlFor: 'devdsh-openspec-start-mode' }, 'С чего начать'),
            h('select', { id: 'devdsh-openspec-start-mode', value: researchFirst ? 'explore' : 'propose', disabled: busy, onChange: event => setResearchFirst(event.target.value === 'explore') },
              h('option', { value: 'propose' }, 'Сразу подготовить постановку'), h('option', { value: 'explore' }, 'Сначала исследовать идею'))) : null,
          h('p', { className: 'devdsh-status' }, explored ? 'Исследование отправлено в текущий чат. После обсуждения нажмите «Подготовить постановку»; автоматически она не создаётся.' : researchFirst ? 'Сначала обсудите идею в текущем чате без создания документов. После исследования можно подготовить постановку.' : 'Подготовим постановку в текущем чате. Тип задачи — «Спецификация».'),
          h('div', { className: 'devdsh-actions' }, button(explored ? 'Подготовить постановку' : researchFirst ? 'Исследовать идею' : 'Создать спецификацию', explored || !researchFirst ? 'file' : 'search', undefined, { type: 'submit', className: 'devdsh-button devdsh-primary', disabled: busy || !(description.trim() || newTicket.trim() && readDescription) }), button('Закрыть', 'close', () => void closeNew()))) : null,
        !creating ? h('div', { className: 'devdsh-field' }, h('label', { htmlFor: 'devdsh-openspec-change' }, 'Спецификация'),
          h('select', { id: 'devdsh-openspec-change', value: change?.id || '', disabled: busy || !changes.length, onChange: event => { if (event.target.value) void runAction({ action: 'select', change: event.target.value }); } },
            h('option', { value: '', disabled: true }, changes.length ? 'Выберите спецификацию…' : 'Активных спецификаций нет'), ...changes.map(item => h('option', { key: item.id, value: item.id }, item.id + (snapshot.tickets?.links?.['changes/' + item.id] ? ' · ' + snapshot.tickets.links['changes/' + item.id] : ''))))) : null,
        !creating && ticketChoices.length ? h('details', { className: 'devdsh-spec-extra' },
          h('summary', null, icon('file'), 'Связь с тикетом', linkedTicket ? ' · ' + linkedTicket : ''),
          targetPicker,
          h('form', { id: 'devdsh-spec-ticket-form', className: 'devdsh-field', onSubmit: async event => {
            event.preventDefault();
            const result = await runAction({ action: 'ticket', target: linkTarget, ticket: linkDraft?.value ?? linkedTicket, expectedRevision: linkDraft ? linkDraft.revision : snapshot?.tickets?.revision ?? null });
            if (result) setTicketEdits(current => { const next = { ...current }; delete next[linkTarget]; return next; });
          } },
            h('label', { htmlFor: 'devdsh-openspec-ticket-link' }, 'Тикет (пустое поле удаляет связь)'),
            h('input', { id: 'devdsh-openspec-ticket-link', type: 'text', value: linkDraft?.value ?? linkedTicket, maxLength: 2048, placeholder: 'ABC-123 или ссылка', onChange: event => { const value = event.target.value; setTicketEdits(current => ({ ...current, [linkTarget]: { value, revision: current[linkTarget] ? current[linkTarget].revision : snapshot?.tickets?.revision ?? null } })); } }),
            /^https?:\/\//u.test(linkedTicket) ? h('a', { href: linkedTicket, target: '_blank', rel: 'noopener noreferrer' }, 'Открыть тикет') : null,
            snapshot?.tickets?.invalid ? h('p', { role: 'alert', className: 'devdsh-status' }, snapshot.tickets.warningRu) : null,
            button('Сохранить связь', 'check', undefined, { type: 'submit', disabled: busy || !linkTarget || !!snapshot?.tickets?.invalid }),
            linkDraft ? button('Перечитать связь', 'refresh', () => { setTicketEdits(current => { const next = { ...current }; delete next[linkTarget]; return next; }); void state.load({ silent: true }); }) : null)) : null,
        change ? h(React.Fragment, null,
          h('div', { className: 'devdsh-spec-primary-actions', role: 'group', 'aria-label': 'Действия спецификации' },
            button('Разработать', 'play', () => runAction({ action: 'workflow', workflow: 'apply', change: change.id }), { className: 'devdsh-button devdsh-primary', disabled: busy || unsavedChange, title: unsavedChange ? 'Сначала сохраните правки документов' : 'Запустить /opsx-apply в текущем чате без утверждения документов. Утвердить и разработать — в «Ещё». Тип задачи — Полный цикл.' }),
            button('Архивировать', 'archive', confirmArchive, { disabled: busy || unsavedChange }),
            h('details', { className: 'devdsh-spec-menu' }, h('summary', { title: 'Дополнительные действия' }, icon('more'), 'Ещё'),
              h('div', { className: 'devdsh-spec-menu-items' },
                button('Исследовать вопрос', 'search', closeMenu(() => setExploreOpen(true)), { 'aria-expanded': exploreOpen, 'aria-controls': 'devdsh-spec-explore-form' }),
                button('Утвердить всё и разработать', 'check', closeMenu(async () => { if (await saveChangeDrafts()) await runAction({ action: 'workflow', workflow: 'apply', change: change.id, approveAll: true }); }), { disabled: busy, title: unsavedChange ? 'Сначала сохранить черновики с проверкой версии, затем утвердить постановку и технические детали и запустить /opsx-apply' : 'Утвердить постановку и технические детали, затем запустить /opsx-apply в текущем чате' }),
                button('Разработать все спецификации', 'list', closeMenu(() => askConfirm({ title: 'Разработать все спецификации?', text: `Агент текущего чата последовательно разработает все активные спецификации (${changes.length}): ${changes.map(item => item.id).join(', ')}. Тип задачи — «Полный цикл»; новые чаты не создаются, архивирование не запускается.`, label: 'Разработать все', icon: 'list', run: () => runAction({ action: 'workflow', workflow: 'apply-all' }) })), { disabled: busy || Object.keys(drafts).length > 0 }),
                button('Проверить структуру', 'check', closeMenu(() => runAction({ action: 'validate', change: change.id }, result => result.valid ? 'Структура документов корректна. Проверка кода не запускалась.' : result.state === 'timeout' ? 'Проверка структуры не завершилась вовремя. Повторите её позже.' : `В документах найдены ошибки структуры${(String(result.output || '').match(/\[(?:ERROR|WARNING)\]/g) || []).length ? ` (замечаний: ${String(result.output || '').match(/\[(?:ERROR|WARNING)\]/g).length})` : ''}. Полный вывод проверки — в «Сведения о спецификации» внизу панели.`))),
                button('Перечитать файлы', 'refresh', closeMenu(refresh))))),
          unsavedChange ? h('p', { className: 'devdsh-status', role: 'status' }, 'Не сохранено: ', Object.keys(drafts).filter(path => path.startsWith(`changes/${change.id}/`)).map(path => path.replace(`changes/${change.id}/`, '')).join(', ')) : null,
          h('nav', { className: 'devdsh-spec-stages', 'aria-label': 'Этапы спецификации' }, ...stageLabels.flatMap(([key, label], index) => [
            index ? h('span', { key: `arrow-${key}`, className: 'devdsh-spec-stage-arrow' }, icon('arrow')) : null,
            h('button', { type: 'button', key, className: 'devdsh-spec-stage', 'aria-current': stage === key ? 'step' : undefined, 'data-complete': !!audit[key]?.approvedAt, disabled: busy, onClick: event => requestStage(key, event), title: 'Открыть этап' },
              h('span', { className: 'devdsh-spec-stage-number' }, audit[key]?.approvedAt ? icon('check') : index + 1), h('span', null, label))])),
          ['requirements', 'design'].includes(stage) ? h('div', { className: 'devdsh-spec-approval devdsh-spec-approval-top' },
            h('p', { className: 'devdsh-status' }, audit[stage]?.approvedAt ? 'Утверждено. Первый просмотр и утверждение сохранены.' : stage === 'requirements' ? 'Общее описание и требования утверждаются вместе; после утверждения откроются технические детали.' : 'Технические детали ожидают утверждения; после утверждения откроется этап «Разработка», запуск — кнопкой «Разработать».'),
            button(stage === 'requirements' ? audit.requirements?.approvedAt ? 'К техническим деталям' : 'Утвердить постановку' : audit.design?.approvedAt ? 'К разработке' : 'Утвердить технические детали', 'check', audit[stage]?.approvedAt ? () => navigate(stage === 'requirements' ? 'design' : 'development') : approveAndNext,
              { className: `devdsh-button ${audit[stage]?.approvedAt ? 'devdsh-secondary' : 'devdsh-spec-approve-button'}`, disabled: busy || !defaultArtifact || (!audit[stage]?.approvedAt && change.workflow?.invalid), title: unsavedChange ? 'Сначала сохранить черновики с проверкой версии, затем утвердить' : undefined })) : null,
          stage === 'development' ? h('p', { className: 'devdsh-status devdsh-spec-context' }, 'Текущий чат · ', `${change.tasks?.done || 0}/${change.tasks?.total || 0} задач выполнено`, change.tasks?.cancelled ? ` · ${change.tasks.cancelled} отменено` : '') : null,
          // R197 OS-6: предупреждение с путём — только у спецификации с повреждённой историей этапов.
          change.workflow?.invalid ? h('div', { className: 'devdsh-spec-feedback', role: 'alert' }, icon('notice'), h('span', null, change.workflow.warningRu)) : null,
          messages,
          stage === 'development' ? h('div', { className: 'devdsh-spec-tabs', role: 'group', 'aria-label': 'Представление задач' }, button('Список задач', 'list', () => setTaskView('list'), { 'aria-pressed': taskView === 'list' }), button('Текст tasks.md', 'file', () => setTaskView('text'), { 'aria-pressed': taskView === 'text' })) : null,
          stage === 'requirements' ? h(React.Fragment, null,
            h('div', { className: 'devdsh-spec-tabs', role: 'tablist', 'aria-label': 'Документы постановки' }, ...[['proposal', 'Общее описание'], ['requirements', 'Требования']].map(([tab, label]) =>
              button(label, 'file', () => { if (!busy) void navigate('requirements', tab === 'proposal' ? `changes/${change.id}/proposal.md` : (requirementDocuments.find(item => item.path === requirementsPath) || requirementDocuments[0])?.path, tab); },
                { key: tab, role: 'tab', id: `devdsh-spec-tab-${tab}`, disabled: false, 'aria-disabled': busy, 'aria-selected': documentTab === tab, 'aria-pressed': documentTab === tab, 'aria-controls': 'devdsh-spec-document-panel', tabIndex: focusedDocumentTab === tab ? 0 : -1, onFocus: () => setFocusedDocumentTab(tab),
                  onKeyDown: event => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) { event.preventDefault(); const wanted = event.key === 'Home' ? 'proposal' : event.key === 'End' ? 'requirements' : tab === 'proposal' ? 'requirements' : 'proposal'; setFocusedDocumentTab(wanted); event.currentTarget.parentElement?.querySelector?.(`#devdsh-spec-tab-${wanted}`)?.focus(); } } }))),
            documentTab === 'requirements' && requirementDocuments.length > 1 ? h('div', { className: 'devdsh-spec-documents devdsh-field' }, h('label', { htmlFor: 'devdsh-openspec-requirement' }, 'Файл требований'),
              h('select', { id: 'devdsh-openspec-requirement', value: artifactPath || requirementsPath, disabled: busy, onChange: event => navigate('requirements', event.target.value) }, ...requirementDocuments.map(item => h('option', { key: item.id, value: item.path }, item.label)))) : null) : null,
          !compact && stage === 'development' && taskView === 'list' ? tasks.length ? h('ul', { className: 'devdsh-spec-tasks', 'aria-label': 'Задачи спецификации' }, ...tasks.map(renderTask)) : h('p', { className: 'devdsh-spec-empty' }, 'Задач пока нет. Попросите агента подготовить tasks.md в текущем чате.') : null,
          stage === 'archive' ? h('div', { className: 'devdsh-spec-empty' }, icon('archive'), h('p', null, 'Архивирование завершает работу над спецификацией. Команда проверит готовность и перенесёт её в архив.'), button('Архивировать спецификацию', 'archive', confirmArchive)) : null,
          showEditor ? page && !page.missing ? h('div', { className: 'devdsh-spec-editor', id: 'devdsh-spec-document-panel', role: stage === 'requirements' ? 'tabpanel' : undefined, 'aria-labelledby': stage === 'requirements' ? `devdsh-spec-tab-${documentTab}` : undefined, tabIndex: 0 },
            h('div', { className: 'devdsh-spec-editor-heading' }, h('span', { className: 'devdsh-path', title: `openspec/${artifactPath}` }, artifactPath.replace(`changes/${change.id}/`, '')), h('span', { className: 'devdsh-status' }, dirty ? 'Не сохранено' : 'Сохранено'),
              button('ИИ-правка', 'chat', openAiEdit, { ref: aiTrigger, disabled: busy || !editable, 'aria-expanded': aiOpenPath === artifactPath, 'aria-controls': 'devdsh-spec-ai-form', onPointerDown: () => captureSelection({ currentTarget: editorRef.current }, false), title: selection ? 'Изменить выделенный фрагмент с ИИ' : 'Описать ИИ правку этого документа' })),
            aiOpenPath === artifactPath && aiDraft ? h('form', { className: 'devdsh-spec-ai-form devdsh-field', id: 'devdsh-spec-ai-form', onSubmit: sendAiEdit, onKeyDown: event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeAiEdit(); } } },
              h('div', { className: 'devdsh-spec-ai-heading' }, h('strong', null, aiDraft.scope === 'selection' ? 'Изменить выделенный фрагмент' : 'Правка по строке'), button('Закрыть', 'close', closeAiEdit, { 'aria-label': 'Закрыть ИИ-правку' })),
              h('p', { className: 'devdsh-path' }, `openspec/${artifactPath}`),
              aiDraft.scope === 'selection' ? h('blockquote', { className: 'devdsh-spec-ai-quote' }, aiDraft.fragment.text.slice(0, 700), aiDraft.fragment.text.length > 700 ? '…' : '') : h('p', { className: 'devdsh-status' }, `Строка ${aiDraft.line}`),
              h('label', { htmlFor: 'devdsh-spec-ai-instruction' }, 'Что изменить'), h('textarea', { id: 'devdsh-spec-ai-instruction', value: aiDraft.instruction, autoFocus: true, rows: 3, maxLength: 4000, disabled: busy, placeholder: 'Например: уточни поведение при пустом списке', onChange: event => updateAiDraft({ instruction: event.target.value, delivered: false }) }),
              aiDraft.error ? renderError(aiDraft.error) : null,
              aiDraft.delivered ? h('p', { className: 'devdsh-status devdsh-ok', role: 'status' }, 'Правка передана в текущий чат. Файл обновится после ответа агента; перечитайте документ.') : null,
              h('div', { className: 'devdsh-actions' }, button('Отмена', 'close', closeAiEdit), button(dirty ? 'Сохранить и отправить' : 'Отправить правку', 'chat', undefined, { type: 'submit', className: 'devdsh-button devdsh-primary', disabled: busy || !aiDraft.instruction.trim() || aiDraft.delivered }))) : null,
            h('textarea', { ref: editorRef, className: 'devdsh-spec-markdown', 'aria-label': `Редактор ${artifactPath}`, value: documentText, readOnly: !editable || busy, spellCheck: false, rows: 16, onChange: event => { const text = event.target.value; captureSelection({ currentTarget: event.target }); setDrafts(current => { const next = { ...current }; if (text === page.text) delete next[artifactPath]; else next[artifactPath] = { text, version: current[artifactPath]?.version ?? page.version ?? page.revision }; return next; }); }, onSelect: event => captureSelection(event, false), onMouseUp: captureSelection, onKeyUp: captureSelection, onBlur: event => captureSelection(event, false) }),
            !editable ? h('p', { className: 'devdsh-status' }, 'Для редактирования загрузите документ полностью.') : null,
            draft && draft.version !== (page.version ?? page.revision) ? h('details', { className: 'devdsh-spec-conflict' }, h('summary', null, 'Файл изменился на диске — сравнить'), h('pre', null, page.text), button('Сохранить мой вариант поверх этой версии', 'save', () => saveDocument(true), { disabled: busy || !editable })) : null,
            h('div', { className: 'devdsh-spec-editor-actions' }, button('Сохранить', 'save', () => saveDocument(), { disabled: busy || !editable || !dirty }),
              dirty ? button('Отменить правки', 'refresh', () => { setDrafts(current => { const next = { ...current }; delete next[artifactPath]; return next; }); void readArtifact(artifactPath); }) : null,
              page.nextOffsetBytes != null ? button('Загрузить продолжение', 'file', () => readArtifact(artifactPath, true)) : null)) : h('p', { className: 'devdsh-spec-empty' }, busy ? 'Читаю документ…' : stage === 'requirements' && documentTab === 'requirements' ? 'Файлы требований ещё не созданы. Попросите агента дополнить требования этой спецификации в текущем чате.' : 'Документ ещё не подготовлен. Напишите задачу в текущем чате — агент дополнит этот этап.') : null,
          transition ? h('dialog', { ref: transitionRef, className: 'devdsh-spec-transition', tabIndex: -1, 'aria-labelledby': 'devdsh-spec-transition-title', 'aria-describedby': 'devdsh-spec-transition-description', onKeyDown: event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!busy) setTransition(null); } else keepTransitionFocus(event); }, onCancel: event => { event.preventDefault(); event.stopPropagation(); if (!busy) setTransition(null); }, onClick: event => { if (!busy && event.target === event.currentTarget) setTransition(null); } },
            h('div', { className: 'devdsh-spec-transition-body' },
              h('div', { className: 'devdsh-spec-ai-heading' }, h('h3', { id: 'devdsh-spec-transition-title' }, transition.confirm ? transition.confirm.title : 'Утвердить перед переходом?'), button('Закрыть', 'close', () => setTransition(null), { 'aria-label': transition.confirm ? 'Закрыть подтверждение' : 'Закрыть подтверждение перехода' })),
              h('p', { id: 'devdsh-spec-transition-description' }, transition.confirm ? transition.confirm.text : `Не утверждено: ${transition.missing.map(key => key === 'requirements' ? 'постановка (общее описание и требования)' : 'технические детали').join(', ')}. Кнопка «Утвердить и перейти» утвердит ${transition.missing.length > 1 ? 'обе части' : 'эту часть'} и откроет этап «${stageLabels.find(([key]) => key === transition.stage)?.[1]}».`),
              // R197 OS-10: пояснение зависит от этапа; переход сам ничего не запускает.
              transition.confirm ? null : h('p', { className: 'devdsh-status' }, unsavedChange ? 'При утверждении несохранённые документы сначала сохранятся с проверкой версии. ' : 'Можно открыть этап без утверждения. ', transition.stage === 'archive' ? 'Архивирование автоматически не запускается: на этапе «Архив» нажмите «Архивировать спецификацию».' : transition.stage === 'development' ? 'Разработка автоматически не запускается: после перехода нажмите «Разработать».' : 'Разработка автоматически не запускается.'),
              state.error ? renderError(state.error) : null,
              h('div', { className: 'devdsh-spec-transition-actions' }, ...(transition.confirm
                ? [button(transition.confirm.label, transition.confirm.icon || 'check', confirmTransition, { key: 'confirm', className: 'devdsh-button devdsh-primary' }), button('Отмена', 'close', () => setTransition(null), { key: 'cancel', 'data-initial-focus': true })]
                : [button('Утвердить и перейти', 'check', approveTransition, { key: 'approve', className: 'devdsh-button devdsh-spec-approve-button', autoFocus: true, 'data-initial-focus': true }), button('Открыть без утверждения', 'arrow', () => { const nextStage = transition.stage; setTransition(null); void navigate(nextStage); }, { key: 'open' }), button('Отмена', 'close', () => setTransition(null), { key: 'cancel' })])))) : null) : !creating ? h('p', { className: 'devdsh-spec-empty' }, changes.length ? 'Выберите спецификацию или создайте новую.' : 'Создайте первую спецификацию — от постановки до готовой реализации.') : null,
        !change ? messages : null,
        h('details', { className: 'devdsh-spec-extra' }, h('summary', null, icon('file'), 'Сведения о спецификации'),
          change ? h(React.Fragment, null, auditLine('requirements', 'Постановка'), auditLine('design', 'Технические детали'), h('p', { className: 'devdsh-status' }, `Структура: ${change.validation?.valid === true ? 'проверена' : change.validation?.valid === false ? 'есть ошибки' : 'ещё не проверена'}. Проверка структуры не запускает тесты кода.`),
            // R197 OS-2: полный вывод CLI — только здесь, свёрнутым.
            change.validation?.output ? h('details', { className: 'devdsh-spec-conflict' }, h('summary', null, 'Вывод последней проверки структуры'), h('pre', null, change.validation.output)) : null) : button('Перечитать файлы', 'refresh', refresh),
          snapshot.git ? h('p', { className: 'devdsh-status' }, snapshot.git.statusRu) : null)) : null);
    }

    // OpenSpec panel end.
    function OpenSpecActivity() {
      const { snapshot, error, loading } = useOpenSpecWorkspace();
      const changes = snapshot?.changes || [];
      // R197 OS-16: без выбора счётчик не подставляет первую по алфавиту спецификацию.
      const selected = changes.find((change) => change.id === snapshot?.selectedChange);
      if (snapshot?.enabled === false) return null;
      const label = loading && !snapshot ? "План OpenSpec…" : selected ? `План OpenSpec ${selected.tasks?.done || 0}/${selected.tasks?.total || 0}` : "Изменения OpenSpec";
      return h("button", { type: "button", className: "devdsh-context-hud", title: error ? `OpenSpec: ${error}` : snapshot?.statusRu || "Открыть спецификации проекта", "aria-label": "Открыть изменения OpenSpec", onClick: openOpenSpecWorkspace }, label);
    }


    const css = '\n.devdsh-workspace-panel{min-height:0;overflow:auto;padding:14px;box-sizing:border-box;container-type:inline-size}\n.devdsh-panel{display:flex;flex-direction:column;gap:14px;min-width:0;color:var(--dsw-alias-label-primary)}.devdsh-panel h2{margin:0}.devdsh-panel p{margin:0;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-secondary)}\n.devdsh-field{display:flex;flex-direction:column;gap:6px}.devdsh-field input,.devdsh-field select,.devdsh-field textarea{box-sizing:border-box;min-width:0;width:100%;padding:8px;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit}.devdsh-field input[type=checkbox]{width:auto}.devdsh-actions{display:flex;align-items:center;flex-wrap:wrap;gap:8px}.devdsh-button{padding:8px 12px;border:0;border-radius:6px;cursor:pointer;font:inherit;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-module-platform)}.devdsh-primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}.devdsh-button:disabled{opacity:.5;cursor:default}.devdsh-status{font-size:12px!important}.devdsh-path{font-family:ui-monospace,monospace;overflow-wrap:anywhere}.devdsh-context-hud{font:inherit;font-size:12px;padding:4px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);cursor:pointer}\n      .devdsh-openspec-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}.devdsh-openspec-heading h2{margin:0}.devdsh-spec-header-actions{display:flex;gap:6px;flex-wrap:wrap}.devdsh-spec-feedback{display:flex;align-items:flex-start;gap:9px;margin:0;padding:11px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:7px;background:color-mix(in srgb,currentColor 4%,transparent);color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5;overflow-wrap:anywhere}.devdsh-spec-feedback svg{margin-top:2px}.devdsh-openspec-selection{padding:12px 0;border-bottom:1px solid var(--dsw-alias-border-l2)}.devdsh-openspec-selection h3{margin:0;overflow-wrap:anywhere;font-size:16px}.devdsh-openspec-panel .devdsh-task{display:flex;flex-direction:column;align-items:stretch}.devdsh-task-completion{width:100%}.devdsh-openspec-panel .devdsh-task .devdsh-button{height:auto;min-height:34px;white-space:normal;line-height:1.3;padding-top:7px;padding-bottom:7px}.devdsh-openspec-panel input,.devdsh-openspec-panel select,.devdsh-openspec-panel textarea{width:100%;box-sizing:border-box}.devdsh-openspec-panel button:focus-visible,.devdsh-openspec-panel select:focus-visible,.devdsh-openspec-panel textarea:focus-visible{outline:2px solid var(--dsw-alias-label-primary);outline-offset:2px}\n      .devdsh-spec-ticket-actions{padding:12px 0;border-bottom:1px solid var(--dsw-alias-border-l2)}.devdsh-spec-ticket-actions h3{margin:0 0 8px;font-size:15px}.devdsh-spec-ticket-list{list-style:none;padding:0;margin:10px 0;max-height:320px;overflow:auto}.devdsh-spec-ticket-list li{padding:8px 0;border-bottom:1px solid var(--dsw-alias-border-l2)}.devdsh-spec-ticket-list label{display:flex;align-items:flex-start;gap:8px!important}.devdsh-spec-ticket-list input{width:auto!important;margin-top:3px}.devdsh-spec-ticket-list span{overflow-wrap:anywhere;line-height:1.45}.devdsh-spec-ticket-list small{display:block;margin-top:4px}.devdsh-openspec-panel{gap:12px;min-width:0}.devdsh-openspec-panel h2{font-size:18px;letter-spacing:-.02em}.devdsh-openspec-panel .devdsh-button{border-radius:7px;display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:36px;height:auto;line-height:1.3;padding:8px 12px;white-space:normal;transition:background-color 160ms,color 160ms}.devdsh-openspec-panel svg{flex:none}.devdsh-openspec-panel .devdsh-button:disabled{opacity:.5;cursor:not-allowed}.devdsh-openspec-panel .devdsh-button:active:not(:disabled){transform:translateY(1px)}.devdsh-openspec-panel .devdsh-primary{font-weight:650}.devdsh-openspec-panel .devdsh-field label{font-size:12px}.devdsh-openspec-panel .devdsh-field select{min-height:38px;font-weight:550}.devdsh-spec-primary-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.devdsh-spec-primary-actions>.devdsh-spec-menu{margin-left:auto}.devdsh-spec-context{margin:0!important}.devdsh-spec-stages{display:grid;grid-template-columns:minmax(0,1fr) 12px minmax(0,1fr) 12px minmax(0,1fr) 12px minmax(0,1fr);align-items:start;gap:3px;padding:10px 0 14px;border-bottom:1px solid var(--dsw-alias-border-l2)}.devdsh-spec-stage{display:flex;flex-direction:column;align-items:center;gap:6px;min-height:68px;padding:7px 3px;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:16px;cursor:pointer;overflow-wrap:normal;word-break:normal;transition:background-color 160ms}.devdsh-spec-stage:hover,.devdsh-spec-stage[aria-current=step]{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}.devdsh-spec-stage[aria-current=step]{box-shadow:inset 0 -2px currentColor;font-weight:650}.devdsh-spec-stage-number{display:inline-flex;align-items:center;justify-content:center;width:25px;height:25px;border:1px solid var(--dsw-alias-border-l2);border-radius:50%;font-size:12px}.devdsh-spec-stage[aria-current=step] .devdsh-spec-stage-number{background:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-layer-1)}.devdsh-spec-stage[data-complete=true]:not([aria-current=step]) .devdsh-spec-stage-number{border-color:currentColor}.devdsh-spec-stage-arrow{display:flex;justify-content:center;color:var(--dsw-alias-label-secondary);padding-top:12px}.devdsh-spec-stage-arrow svg{width:12px}.devdsh-spec-tabs{display:flex;gap:4px;border-bottom:1px solid var(--dsw-alias-border-l2)}.devdsh-spec-tabs .devdsh-button{border:0;border-radius:4px 4px 0 0;background:transparent;box-shadow:none}.devdsh-spec-tabs [aria-pressed=true]{font-weight:650;box-shadow:inset 0 -2px currentColor!important}.devdsh-spec-documents{margin-top:2px}.devdsh-spec-menu{position:relative;flex:none}.devdsh-spec-menu>summary,.devdsh-spec-extra>summary{display:flex;align-items:center;gap:6px;list-style:none;cursor:pointer;min-height:36px;padding:6px 9px;box-sizing:border-box;font-size:12px;border-radius:6px;color:var(--dsw-alias-label-secondary)}.devdsh-spec-menu>summary::-webkit-details-marker,.devdsh-spec-extra>summary::-webkit-details-marker{display:none}.devdsh-spec-menu>summary:hover,.devdsh-spec-menu[open]>summary{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}.devdsh-spec-menu-items{position:absolute;top:calc(100% + 4px);right:0;z-index:4;display:flex;flex-direction:column;gap:2px;width:max-content;max-width:min(300px,calc(100vw - 64px));padding:6px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);box-shadow:0 8px 24px #0002}.devdsh-spec-menu-items .devdsh-button{justify-content:flex-start;border:0;background:transparent;text-align:left;font-size:12px}.devdsh-spec-menu-items .devdsh-button:hover:not(:disabled){background:var(--dsw-alias-bg-module-platform)}.devdsh-spec-menu>summary:focus-visible,.devdsh-spec-extra>summary:focus-visible{outline:2px solid var(--dsw-alias-label-primary);outline-offset:2px}.devdsh-spec-tasks{list-style:none;margin:0;padding:0}.devdsh-spec-task{display:grid;grid-template-columns:18px minmax(0,1fr) 32px;align-items:start;gap:10px;padding:12px 0;border-bottom:1px solid var(--dsw-alias-border-l2)}.devdsh-spec-task-mark{display:flex;align-items:center;min-height:22px;color:var(--dsw-alias-label-secondary)}.devdsh-spec-task-content{display:flex;flex-direction:column;gap:3px;min-width:0}.devdsh-spec-task-title{font-size:13px;line-height:20px;overflow-wrap:anywhere}.devdsh-spec-task-content .devdsh-status{margin:0;line-height:17px}.devdsh-spec-task[data-status=done] .devdsh-spec-task-title,.devdsh-spec-task[data-status=cancelled] .devdsh-spec-task-title{color:var(--dsw-alias-label-secondary)}.devdsh-spec-task[data-status=cancelled] .devdsh-spec-task-title{text-decoration:line-through}.devdsh-spec-task[data-status=in-progress] .devdsh-spec-task-mark{color:var(--dsw-alias-label-primary)}.devdsh-spec-task .devdsh-spec-menu>summary{padding:3px;justify-content:center;min-height:30px}.devdsh-spec-editor{overflow:hidden;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1)}.devdsh-spec-editor-heading{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 12px;border-bottom:1px solid var(--dsw-alias-border-l2)}.devdsh-spec-editor-heading>.devdsh-path{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin:0;min-width:0}.devdsh-spec-editor-heading>.devdsh-status{margin:0;flex:none}.devdsh-openspec-panel .devdsh-spec-markdown{display:block;width:100%;box-sizing:border-box;min-height:260px;max-height:70dvh;resize:vertical;border:0;border-radius:0;padding:14px;font:13px/1.65 Consolas,\'Cascadia Code\',monospace;color:var(--dsw-alias-label-primary);background:transparent;tab-size:2}.devdsh-openspec-panel .devdsh-spec-markdown:focus-visible{outline-offset:-2px}.devdsh-spec-editor-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;border-top:1px solid var(--dsw-alias-border-l2);padding:8px}.devdsh-spec-editor-actions .devdsh-button{font-size:12px;min-height:32px;padding:6px 8px}.devdsh-spec-approval{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:4px 0 8px}.devdsh-spec-approval .devdsh-status{margin:0;flex:1 1 160px}.devdsh-spec-approval>.devdsh-button{border-color:var(--dsw-alias-label-secondary)}.devdsh-spec-empty{padding:18px 12px;color:var(--dsw-alias-label-secondary);line-height:1.6;font-size:13px;border:1px dashed var(--dsw-alias-border-l2);border-radius:8px;margin:0}.devdsh-spec-create{padding:14px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px}.devdsh-spec-extra{border-top:1px solid var(--dsw-alias-border-l2);padding-top:4px}.devdsh-spec-extra>summary{padding-left:0}.devdsh-spec-extra[open]>summary{margin-bottom:8px}.devdsh-spec-extra textarea,.devdsh-spec-create textarea{resize:vertical;min-height:76px;font-family:inherit;font-size:13px;line-height:1.5}.devdsh-spec-extra .devdsh-field{margin:0 0 16px}.devdsh-spec-extra .devdsh-field>.devdsh-button{align-self:flex-start}@container(max-width:360px){.devdsh-spec-stage{font-size:11px}.devdsh-spec-primary-actions>.devdsh-spec-menu{margin-left:0}.devdsh-spec-stages{gap:0;grid-template-columns:repeat(4,minmax(0,1fr))}.devdsh-spec-stage-arrow{display:none}.devdsh-spec-primary-actions>.devdsh-button{flex:1 1 100px}}@container(max-width:250px){.devdsh-spec-stage{overflow-wrap:anywhere}}@media(prefers-reduced-motion:reduce){.devdsh-openspec-panel *{transition:none!important}}\n      .devdsh-spec-conflict{padding:10px 12px;border-top:1px solid var(--dsw-alias-border-l2);font-size:12px}.devdsh-spec-conflict>summary{cursor:pointer;padding:5px 0}.devdsh-spec-conflict pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:200px;overflow:auto;padding:10px;background:var(--dsw-alias-bg-module-platform)}\n      .devdsh-openspec-panel .devdsh-spec-approval-top{padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);align-items:center}.devdsh-spec-approval-top>.devdsh-status{flex:1 1 160px}.devdsh-openspec-panel .devdsh-spec-approve-button{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);border:1px solid transparent;font-weight:650}.devdsh-openspec-panel .devdsh-spec-approve-button:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover);border-color:transparent}.devdsh-openspec-panel:has(.devdsh-spec-approve-button:not(:disabled)) .devdsh-spec-primary-actions>.devdsh-primary{background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary)}.devdsh-spec-editor-heading .devdsh-button{flex:none;font-size:12px;padding:6px 9px;min-height:32px}.devdsh-spec-editor-heading>.devdsh-path{flex:1}.devdsh-spec-ai-form{padding:12px;border-bottom:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-module-platform);gap:9px}.devdsh-spec-ai-heading{display:flex;align-items:center;justify-content:space-between;gap:12px}.devdsh-spec-ai-heading>strong{font-size:13px}.devdsh-spec-ai-heading>.devdsh-button{padding:4px 7px;font-size:12px;min-height:30px}.devdsh-spec-ai-scope{display:flex;flex-wrap:wrap;gap:4px}.devdsh-spec-ai-scope>.devdsh-button{font-size:12px;min-height:30px;padding:5px 8px}.devdsh-spec-ai-scope>[aria-pressed=true]{box-shadow:inset 0 -2px currentColor;font-weight:650}.devdsh-spec-ai-quote{margin:0;padding:9px 10px;border-left:3px solid var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1);white-space:pre-wrap;font:12px/1.5 Consolas,\'Cascadia Code\',monospace;max-height:150px;overflow:auto;overflow-wrap:anywhere}.devdsh-spec-ai-form .devdsh-actions{flex-wrap:wrap}.devdsh-spec-ai-form textarea{font-family:inherit;font-size:13px}.devdsh-spec-transition{box-sizing:border-box;width:min(480px,calc(100vw - 32px));max-height:calc(100dvh - 48px);overflow:auto;padding:0;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);box-shadow:0 20px 80px #0005}.devdsh-spec-transition::backdrop{background:#0007}.devdsh-spec-transition-body{padding:20px;display:flex;flex-direction:column;gap:14px}.devdsh-spec-transition h3{font-size:17px;line-height:24px;margin:0}.devdsh-spec-transition p{line-height:1.6}.devdsh-spec-transition-actions{display:flex;align-items:stretch;flex-wrap:wrap;gap:8px}.devdsh-spec-transition-actions>.devdsh-button{flex:1 1 180px;min-height:40px}.devdsh-spec-transition-actions>.devdsh-button:last-child{flex:0 0 auto}.devdsh-spec-tabs [role=tab]:focus-visible{outline-offset:-3px}@container(max-width:400px){.devdsh-spec-approval-top>.devdsh-button{width:100%}.devdsh-spec-editor-heading{flex-wrap:wrap}.devdsh-spec-editor-heading>.devdsh-path{flex-basis:45%}}\n      .devdsh-openspec-toolbar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.devdsh-openspec-toolbar select{min-width:220px}.devdsh-markdown{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:14px;max-height:480px;overflow:auto;background:var(--dsw-alias-bg-layer-1)}.devdsh-markdown h1,.devdsh-markdown h2,.devdsh-markdown h3{margin:10px 0 6px}.devdsh-markdown p{white-space:pre-wrap;color:var(--dsw-alias-label-primary)}.devdsh-markdown pre{overflow:auto;padding:10px;border-radius:8px;background:var(--dsw-alias-bg-module-platform)}.devdsh-task{display:grid;grid-template-columns:auto 1fr auto;gap:8px;align-items:center}.devdsh-task[data-status="blocked"]{border-left:4px solid var(--dsw-alias-state-error-primary)}.devdsh-task-title{font-size:12px;line-height:18px}.devdsh-openspec-activity{display:flex;gap:6px;align-items:center;font-size:12px}.devdsh-openspec-overlay{position:fixed;inset:0;z-index:1090;background:var(--dsw-alias-bg-mask-1);display:flex;align-items:center;justify-content:center;padding:24px}.devdsh-openspec-overlay>.devdsh-dialog{width:min(960px,100%)}.devdsh-board{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}.devdsh-board h3{font-size:12px;margin:0 0 8px}.devdsh-board-col{min-height:80px}.devdsh-task-actions{display:flex;gap:6px;flex-wrap:wrap}';

    const inject = ["slots"];
    function apply(ctx) {
      ctx.effect(() => {
        const tag = document.createElement("style"); tag.dataset.pluginCss = "dsh-openspec-workflow"; tag.textContent = css; document.head.appendChild(tag); return () => tag.remove();
      });
      ctx.inject(["sessions"], ready => ready.effect(() => {
        workspacePanelsContext = ready;
        document.addEventListener("devdsh-open-openspec", openOpenSpecWorkspace);
        globalThis.addEventListener?.("devdsh:openspec-propose-ticket", queueOpenSpecTicket);
        globalThis.addEventListener?.("devdsh:openspec-open", openOpenSpecWorkspace);
        globalThis.addEventListener?.("dsh-openspec:ticket-settings", openOpenSpecWorkspace);
        return () => { if (workspacePanelsContext === ready) workspacePanelsContext = null; document.removeEventListener("devdsh-open-openspec", openOpenSpecWorkspace); globalThis.removeEventListener?.("devdsh:openspec-propose-ticket", queueOpenSpecTicket); globalThis.removeEventListener?.("devdsh:openspec-open", openOpenSpecWorkspace); globalThis.removeEventListener?.("dsh-openspec:ticket-settings", openOpenSpecWorkspace); };
      }));
      ctx.inject(["sidebarRight", "sidebarRightTabs"], ready => {
        const sidebar = ready.get("sidebarRight"); nativeWorkspaceSidebar = sidebar;
        ready.effect(() => () => { if (nativeWorkspaceSidebar === sidebar) nativeWorkspaceSidebar = null; });
        const id = "dsh-openspec-workflow/devdsh-openspec";
        ready.effect(() => ready.get("sidebarRightTabs").register({ id, kind: "devdsh-openspec", title: () => "Изменения OpenSpec", icon: OpenSpecIcon, guide: [{ order: 25, title: () => "Изменения OpenSpec", icon: OpenSpecIcon }] }));
        ready.effect(() => ready.slots.inject("sidebar.right.pane.tab", () => ready.slots.register({ name: "sidebar.right.pane.tab", key: id }, ({ sessionId }) => h("div", { className: "devdsh-workspace-panel" }, h(OpenSpecPanel, { key: sessionId, sessionId })))));
      });
      ctx.slots.inject("conversation.session.header.utilities", () => ctx.slots.register({ name: "conversation.session.header.utilities", id: "openspec-activity", order: 70 }, OpenSpecActivity));
      ctx.slots.inject("settings.section", () => ctx.slots.register({ name: "settings.section", id: "openspec-ticket-system", order: 15.5, label: () => "Система учета задач" }, TicketSystemSettingsSection));
    }
    return { apply, inject };
  }
});
