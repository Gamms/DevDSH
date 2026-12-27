/** Session-scoped project journal and explicit worktree creation in the existing right sidebar. */
window.__ModuleLoader__.load({
  id: 'dev-project',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const ns = 'dev-project'
    const route = '/api/dev-project'
    const dictionaries = {
      ru: {
        title: 'Журнал проекта', description: 'Действия в чатах и создание ветки Git',
        enable: 'Включить журнал', disable: 'Отключить журнал', enabled: 'Запись включена',
        privacy: 'Журнал сохраняет запросы, команды, пути файлов и ошибки на этом устройстве. До 30 дней и 5 МБ на проект. Секреты могут распознаваться не полностью.',
        disabled: 'Новые события не записываются.', empty: 'Нет записей по заданным условиям.',
        all: 'Все действия', kind: 'Действие', prompt: 'Запрос', command: 'Команда', file: 'Файл', error: 'Ошибка', turn: 'Ход',
        completed: 'Завершён', aborted: 'Остановлен', blocked: 'Отклонён', interrupted: 'Прерван', 'max-tokens': 'Лимит токенов',
        period: 'Период', hour: 'За час', day: 'За сутки', week: 'За неделю', month: 'За 30 дней',
        query: 'Поиск по журналу', chat: 'Только этот чат', show: 'Показать', more: 'Ещё', open: 'Открыть чат',
        fork: 'Продолжить чат в ветке Git', name: 'Имя копии', automatic: 'Автоматически', base: 'Ветка или коммит',
        effect: 'Новая ветка wt/… получит отдельную рабочую папку и историю по последний завершённый ход. Локальные правки останутся в исходной папке.',
        create: 'Создать ветку и открыть чат', busy: 'Загрузка…', creating: 'Создаётся рабочая копия…',
        failed: 'Запрос не выполнен. Проверьте подключение и состояние проекта.', retry: 'Повторить',
      },
      en: {
        title: 'Project journal', description: 'Chat activity and Git worktrees',
        enable: 'Enable journal', disable: 'Disable journal', enabled: 'Recording enabled',
        privacy: 'The journal stores prompts, commands, file paths and errors on this device for up to 30 days and 5 MiB per project. Some secrets may go undetected.',
        disabled: 'Recording is off.', empty: 'No entries match the filters.',
        all: 'All activity', kind: 'Activity', prompt: 'Prompt', command: 'Command', file: 'File', error: 'Error', turn: 'Turn',
        completed: 'Completed', aborted: 'Stopped', blocked: 'Blocked', interrupted: 'Interrupted', 'max-tokens': 'Token limit',
        period: 'Period', hour: 'Last hour', day: 'Last day', week: 'Last week', month: 'Last 30 days',
        query: 'Search journal', chat: 'This chat only', show: 'Show', more: 'More', open: 'Open chat',
        fork: 'Continue chat on a Git branch', name: 'Worktree name', automatic: 'Automatic', base: 'Branch or commit',
        effect: 'The new wt/… branch gets its own folder and the chat through the last completed turn. Local edits stay in the original folder.',
        create: 'Create branch and open chat', busy: 'Loading…', creating: 'Creating worktree…',
        failed: 'Request failed. Check the connection and the project.', retry: 'Retry',
      },
    }

    const css = [
      '.dev-project-ui { flex:1 1 auto; min-width:0; overflow:auto; overflow-wrap:anywhere; padding:14px; font-size:13px; line-height:1.5; color:var(--dsw-alias-label-primary); }',
      '.dev-project-ui .dp-pair { display:flex; flex-wrap:wrap; gap:8px; align-items:center; justify-content:space-between; }',
      '.dev-project-ui .dp-section { border-bottom:1px solid var(--dsw-alias-border-l3); margin-bottom:12px; padding-bottom:12px; }',
      '.dev-project-ui .dp-form { display:grid; gap:8px; margin-top:10px; }',
      '.dev-project-ui .dp-field { min-width:0; flex:1 1 8rem; }',
      '.dev-project-ui .dp-control { width:100%; min-width:0; margin-top:3px; }',
      '.dev-project-ui .dp-btn, .dev-project-ui .dp-control { font:inherit; border:1px solid var(--dsw-alias-border-l3); border-radius:var(--dsw-radius-sm); color:inherit; background:var(--dsw-alias-bg-layer-1); padding:5px 8px; box-sizing:border-box; }',
      '.dev-project-ui .dp-btn, .dev-project-ui .dp-link, .dev-project-ui .dp-summary { cursor:pointer; font-weight:500; }',
      '.dev-project-ui .dp-btn:hover { background:var(--dsw-alias-interactive-bg-hover); }',
      '.dev-project-ui .dp-btn:disabled { opacity:.55; cursor:default; }',
      '.dev-project-ui .dp-note { color:var(--dsw-alias-label-secondary); font-size:12px; margin:4px 0; }',
      '.dev-project-ui .dp-list { list-style:none; margin:12px 0; padding:0; }',
      '.dev-project-ui .dp-link { text-decoration:underline; text-underline-offset:3px; font:inherit; font-size:12px; text-align:left; color:inherit; border:0; background:none; padding:4px 0; overflow-wrap:anywhere; max-width:100%; }',
      '.dev-project-ui .dp-error { color:var(--dsw-alias-state-error-primary); }',
    ].join('\n')

    async function request(input, signal, t) {
      const init = await fetch(route, { cache: 'no-store', signal })
      if (!init.ok) throw Error(t('failed'))
      const { csrf } = await init.json()
      const response = await fetch(route, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-dsh-csrf': csrf },
        body: JSON.stringify(input), signal,
      })
      const result = await response.json()
      if (!response.ok || !result.ok) throw Error(result.message || t('failed'))
      return result
    }

    function Entry({ row, openSession, useSessions, t }) {
      const title = useSessions(state => state.byId[row.sessionId]?.title)
      const date = new Date(row.at)
      const turn = row.kind === 'turn' && Object.hasOwn(dictionaries.en, row.text)
      return h('li', { className: 'dp-section' },
        h('div', { className: 'dp-pair dp-note' },
          h('span', { className: row.kind === 'error' ? 'dp-error' : '' }, t(row.kind), row.tool && ' · ' + row.tool),
          h('time', { dateTime: date.toISOString() }, date.toLocaleString())),
        h('div', null, turn ? t(row.text) : row.text),
        h('button', { type: 'button', className: 'dp-link', onClick: () => openSession(row.sessionId) },
          t('open'), ' · ', title || row.sessionId))
    }

    function ProjectPanel({ sessionId, t, openSession, useSessions, useSessionAccess }) {
      const allowed = useSessionAccess(sessionId, 'session/fork')
      const [page, setPage] = React.useState(null)
      const [busy, setBusy] = React.useState('')
      const [error, setError] = React.useState('')
      const active = React.useRef(null)
      const filters = React.useRef({})
      const run = React.useCallback(async (action, params = {}) => {
        if (active.current) return
        const controller = new AbortController()
        active.current = controller
        setBusy(action)
        setError('')
        try {
          const result = await request({ action, sessionId, ...params }, controller.signal, t)
          if (controller.signal.aborted) return
          if (action === 'fork') openSession(result.sessionId)
          else if (action === 'configure') setPage(previous => ({ ...previous, enabled: result.enabled }))
          else if (params.cursor) setPage(previous => ({ ...result, entries: previous.entries.concat(result.entries) }))
          else {
            filters.current = params
            setPage(result)
          }
        } catch (cause) {
          if (!controller.signal.aborted) setError(cause.message || t('failed'))
        } finally {
          if (active.current === controller) {
            active.current = null
            setBusy('')
          }
        }
      }, [sessionId, openSession, t])
      React.useEffect(() => {
        void run('read')
        return () => { active.current?.abort(); active.current = null }
      }, [run])

      function search(event) {
        event.preventDefault()
        const data = new window.FormData(event.currentTarget)
        void run('read', {
          kind: data.get('kind'), q: data.get('q'), chat: data.has('chat') ? sessionId : undefined,
          since: Date.now() - Number(data.get('hours')) * 3_600_000,
        })
      }

      function create(event) {
        event.preventDefault()
        const data = new window.FormData(event.currentTarget)
        void run('fork', { confirm: true, name: data.get('name').trim(), baseRef: data.get('baseRef').trim() || 'HEAD' })
      }

      const submit = key => h('button', { className: 'dp-btn', type: 'submit', disabled: !!busy }, t(key))
      const button = (key, onClick) => h('button', { className: 'dp-btn', type: 'button', disabled: !!busy, onClick }, t(key))
      const field = (label, element) => h('label', { className: 'dp-field' }, t(label), element)
      const select = (label, name, items) => field(label, h('select', { name, className: 'dp-control' },
        items.map(([value, key]) => h('option', { key, value }, t(key)))))
      return h('section', { className: 'dev-project-ui', 'aria-label': t('title'), 'aria-busy': !!busy },
        h('style', null, css),
        page && h('header', { className: 'dp-section' },
          page.title && h('div', { className: 'dp-note' }, page.title),
          h('div', { className: 'dp-pair' }, t(page.enabled ? 'enabled' : 'disabled'),
            button(page.enabled ? 'disable' : 'enable', () => run('configure', { enabled: !page.enabled }))),
          h('p', { className: 'dp-note' }, t('privacy'))),
        allowed && page && h('details', { className: 'dp-section' },
          h('summary', { className: 'dp-summary' }, t('fork')),
          h('form', { className: 'dp-form', onSubmit: create },
            h('div', { className: 'dp-pair' },
              field('name', h('input', { className: 'dp-control', name: 'name', placeholder: t('automatic'), maxLength: 64 })),
              field('base', h('input', { className: 'dp-control', name: 'baseRef', placeholder: 'HEAD', maxLength: 256 }))),
            h('p', { className: 'dp-note' }, t('effect')), submit('create'))),
        busy && h('div', { role: 'status' }, t(busy === 'fork' ? 'creating' : 'busy')),
        error && h('p', { className: 'dp-error', role: 'alert' }, error, !page && button('retry', () => run('read'))),
        page && h('form', { className: 'dp-form', onSubmit: search },
          h('div', { className: 'dp-pair' },
            select('period', 'hours', [[720, 'month'], [168, 'week'], [24, 'day'], [1, 'hour']]),
            select('kind', 'kind', [['', 'all'], ...['command', 'file', 'error', 'prompt', 'turn'].map(key => [key, key])])),
          h('input', { name: 'q', type: 'search', className: 'dp-control', maxLength: 200, 'aria-label': t('query'), placeholder: t('query') }),
          h('div', { className: 'dp-pair' },
            h('label', null, h('input', { name: 'chat', type: 'checkbox' }), ' ', t('chat')), submit('show'))),
        page && !page.entries.length && !busy && h('p', { className: 'dp-note' }, t('empty')),
        page && h('ol', { className: 'dp-list' }, page.entries.map(row => h(Entry, { key: row.id, row, t, openSession, useSessions }))),
        page?.next && button('more', () => run('read', { ...filters.current, cursor: page.next })))
    }

    function Tab(props) {
      return h(ProjectPanel, { ...props, key: props.sessionId })
    }

    return {
      inject: ['slots', 'locale', 'sidebarRightTabs', 'uiWorkspace'],
      apply(ctx) {
        const id = 'dev-project/journal'
        ctx.effect(() => ctx.locale.register(ns, dictionaries))
        const t = ctx.locale.bind(ns)
        const title = () => t('title')
        const openSession = sessionId => ctx.uiWorkspace.openSession(sessionId)
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id, kind: ns, title, guide: [{ id, order: 27, title, description: () => t('description') }],
        }))
        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab', key: id, locale: ns, inject: () => ({ openSession }),
        }, Tab)))
      },
    }
  },
})
