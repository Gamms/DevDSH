window.__ModuleLoader__.load({
  id: 'dsh-open-in-agent',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const shellRank = ['pwsh', 'powershell', 'bash', 'zsh', 'cmd']
    const STYLE_ID = 'dsh-open-in-agent-style'

    const UI_CSS = `
.dsh-oia-header-host{display:inline-flex;align-items:center;flex:none;position:relative;-webkit-app-region:no-drag}
header:has(.devdsh-header-toggle[aria-expanded="false"]) [data-slot="conversation.session.header.utilities"]>div.dsh-oia-header-host{display:inline-flex!important}
.dsh-oia-split{display:inline-flex;align-items:stretch;height:28px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);overflow:hidden;box-sizing:border-box}
.dsh-oia-split-main,.dsh-oia-split-more{display:inline-flex;align-items:center;justify-content:center;gap:6px;margin:0;border:0;background:transparent;color:inherit;font:inherit;font-size:12px;font-weight:500;line-height:1;cursor:pointer;white-space:nowrap;transition:background-color 120ms ease}
.dsh-oia-split-main{padding:0 9px}
.dsh-oia-split-more{width:24px;padding:0;border-left:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
.dsh-oia-split-main:hover:not(:disabled),.dsh-oia-split-more:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dsh-oia-split-main:disabled,.dsh-oia-split-more:disabled{opacity:.55;cursor:default}
.dsh-oia-split-main:focus-visible,.dsh-oia-split-more:focus-visible,.dsh-oia-item:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,currentColor);outline-offset:-2px}
[data-row-key^="workspace:"] :has(> [data-dsh-open-terminal-row][aria-expanded="true"]){display:inline-flex!important}
[data-dsh-open-terminal-row][aria-expanded="true"]{color:var(--dsw-alias-label-primary)}
.dsh-oia-popover{position:fixed;z-index:1300;box-sizing:border-box;min-width:236px;max-width:min(312px,calc(100vw - 16px));max-height:min(440px,calc(100vh - 24px));overflow-y:auto;padding:6px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1));color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-shadow-lv3,0 12px 32px rgba(0,0,0,.28));display:flex;flex-direction:column;gap:2px}
.dsh-oia-popover>*{flex-shrink:0}
.dsh-oia-popover-context{padding:4px 10px 6px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-oia-popover-section{padding:6px 10px 4px;font-size:11px;font-weight:600;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.dsh-oia-popover-sep{height:1px;margin:4px 6px;background:var(--dsw-alias-border-l2)}
.dsh-oia-item{display:flex;align-items:center;gap:8px;width:100%;min-height:34px;padding:6px 10px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer;box-sizing:border-box}
.dsh-oia-item:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dsh-oia-item:disabled{opacity:.58;cursor:default}
.dsh-oia-item-icon{flex:none;display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;color:var(--dsw-alias-label-tertiary)}
.dsh-oia-item-label{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-oia-item-hint{padding:6px 10px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dsh-oia-error{margin:4px 6px 2px;padding:6px 8px;border-radius:8px;font-size:12px;line-height:17px;color:var(--dsw-alias-state-error-primary,#dc2626);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#dc2626) 10%,transparent)}
@media (max-width:640px){.dsh-oia-split-text{display:none}}
`

    function ensureStyles() {
      if (typeof document?.getElementById !== 'function' || !document.head) return
      if (document.getElementById(STYLE_ID)) return
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = UI_CSS
      document.head.appendChild(style)
    }

    function getPortal() {
      try {
        const mod = require('react-dom')
        return typeof mod?.createPortal === 'function' ? mod.createPortal : null
      } catch {
        return null
      }
    }

    function icon(draw) {
      return function OpenInAgentIcon({ size, ...props } = {}) {
        return h('svg', {
          xmlns: 'http://www.w3.org/2000/svg', viewBox: '0 0 16 16', width: size ?? 16, height: size ?? 16,
          fill: 'none', 'aria-hidden': 'true', focusable: 'false', ...props,
        }, draw())
      }
    }
    function path(d) {
      return h('path', { d, stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' })
    }
    const icons = {
      'open-in-agent': icon(() => path('M3 4.5h10M3 8h6.5M3 11.5h8')),
      'open-in-agent.terminal': icon(() => path('M3 4.5l3 3.5-3 3.5M8 11.5h5')),
      'open-in-agent.chevron': icon(() => path('M4.5 6.5L8 10l3.5-3.5')),
      'open-in-agent.codex': icon(() => path('M3.5 3.5h9v9h-9zM6 8h4')),
      'open-in-agent.claude': icon(() => path('M8 2.5v11M3.5 5.2l9 5.6M3.5 10.8l9-5.6')),
      'open-in-agent.grok': icon(() => path('M4 3.5l8 9M12 3.5l-8 9')),
      'open-in-agent.kimi': icon(() => h('path', { d: 'M10 3.2a4.2 4.2 0 1 0 0 9.6 3.3 3.3 0 1 1 0-9.6z', fill: 'currentColor' })),
      'open-in-agent.cursor': icon(() => path('M4 2.5l8.2 5.2L8.2 9.2 7 13.2 4 2.5z')),
      'open-in-agent.opencode': icon(() => path('M6.2 3.2L2.8 8l3.4 4.8M9.8 3.2L13.2 8l-3.4 4.8')),
      'open-in-agent.gemini': icon(() => path('M8 2.5l2.2 3.3L14 8l-3.8 2.2L8 13.5l-2.2-3.3L2 8l3.8-2.2z')),
      'open-in-agent.qwen': icon(() => path('M5 12.2V3.8h4.2a2.6 2.6 0 0 1 0 5.2H5')),
      'open-in-agent.antigravity': icon(() => path('M8 2.2l1.6 3.4 3.7.4-2.8 2.5.8 3.6L8 10.3 4.7 12.1l.8-3.6L2.7 6l3.7-.4z')),
      'open-in-agent.pi': icon(() => path('M3 4.5h10M6 4.5v7.5M10.5 4.5v5.5a2 2 0 0 0 2 2')),
      'open-in-agent.hermes': icon(() => path('M2.5 11.5L7.5 4.5l2.5 3.5 3.5-3.5M2.5 11.5h11')),
    }

    function delay(ms) {
      return new Promise(resolve => { setTimeout(resolve, ms) })
    }
    function when(source, ready, ms) {
      if (ready(source.getSnapshot())) return Promise.resolve()
      return new Promise((resolve, reject) => {
        let settled = false
        const finish = (fn) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          stop()
          fn()
        }
        const timer = setTimeout(() => finish(() => reject(new Error('timeout'))), ms)
        const stop = source.subscribe(() => { if (ready(source.getSnapshot())) finish(resolve) })
      })
    }
    function shellKind(shell) {
      const name = String(shell?.name || shell?.path || '').toLowerCase()
      return name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1).replace(/\.exe$/, '')
    }
    function preferredShell(shells) {
      for (const name of shellRank) {
        const found = shells.find(shell => shellKind(shell) === name)
        if (found) return found
      }
      return shells[0]
    }
    function sessionFor(ctx, workspaceId) {
      const mounted = ctx.sidebarRight.mounted.getSnapshot()
      const item = ctx.workspaces.list.getSnapshot().items.find(row => row.workspaceId === workspaceId)
      return mounted && item?.sessionIds?.includes(mounted) ? mounted : undefined
    }
    function folderTitle(folder) {
      if (!folder) return ''
      const clean = String(folder).replace(/[\\/]+$/, '')
      const cut = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'))
      return cut >= 0 ? clean.slice(cut + 1) : clean
    }
    function resolveTarget(ctx, sessionsService, explicitSessionId) {
      const workspaces = ctx.workspaces?.list?.getSnapshot?.()?.items || []
      const byId = sessionsService?.list?.getSnapshot?.()?.byId || {}
      const mounted = ctx.sidebarRight?.mounted?.getSnapshot?.()
      const mainSession = Object.values(byId).find(row => (row?.retainedBy?.mainView ?? 0) > 0)?.id
      const sessionId = explicitSessionId || mounted || mainSession || undefined
      if (sessionId) {
        const workspace = workspaces.find(row => row.sessionIds?.includes(sessionId))
        const cwd = byId[sessionId]?.cwd || workspace?.path || ''
        return {
          sessionId,
          workspaceId: workspace?.workspaceId,
          path: cwd,
          title: workspace?.title || folderTitle(cwd) || '',
        }
      }
      const fallback = workspaces.find(row => row.path) || workspaces[0]
      if (fallback) {
        return {
          sessionId: undefined,
          workspaceId: fallback.workspaceId,
          path: fallback.path || '',
          title: fallback.title || folderTitle(fallback.path) || '',
        }
      }
      return null
    }
    async function openTerminal(sidebar, shellPath) {
      let placed = false
      let before = new Set()
      for (let attempt = 0; attempt < 20; attempt += 1) {
        if (!placed) {
          before = new Set(sidebar.tabsIn(sidebar.mounted.getSnapshot()).map(tab => tab.id))
          try {
            sidebar.openTab('terminal', { params: { shellPath } })
            placed = true
          } catch {
            await delay(50)
            continue
          }
        }
        const tab = sidebar.tabsIn(sidebar.mounted.getSnapshot()).find(item => item.kind === 'terminal' && !before.has(item.id))
        if (tab) return tab
        await delay(50)
      }
      throw new Error('terminal')
    }
    async function coverChat(sidebar) {
      if (!sidebar.isExpanded()) sidebar.toggleExpanded()
      for (let attempt = 0; attempt < 10; attempt += 1) {
        const panel = document.querySelector('[data-sidebar-right-panel]')
        if (panel?.getAttribute('data-sidebar-right-panel') === 'fullscreen') return
        if (panel) break
        await delay(50)
      }
      const panel = document.querySelector('[data-sidebar-right-panel]')
      if (!panel || panel.getAttribute('data-sidebar-right-panel') === 'fullscreen') return
      const target = sidebar.commandTarget(document.body)
      if (target) sidebar.toggleFullscreen(target)
    }
    async function workspaceSession(ctx, workspaceId) {
      let sessionId = sessionFor(ctx, workspaceId)
      if (!sessionId) {
        sessionId = await ctx.uiWorkspace.connectWorkspace(workspaceId)
        ctx.uiWorkspace.openSession(sessionId)
      }
      await when(ctx.sidebarRight.mounted, value => value === sessionId, 5000)
      return sessionId
    }
    async function ensureTargetSession(ctx, target) {
      if (target?.sessionId) {
        if (ctx.sidebarRight.mounted.getSnapshot() !== target.sessionId) {
          ctx.uiWorkspace?.openSession?.(target.sessionId)
        }
        await when(ctx.sidebarRight.mounted, value => value === target.sessionId, 5000)
        return target.sessionId
      }
      if (target?.workspaceId) return workspaceSession(ctx, target.workspaceId)
      throw new Error('session')
    }
    // R358: «Открыть терминал здесь» — обычный терминал без запуска агента.
    function absolute(value) {
      return /^(?:[A-Za-z]:[\\/]|[\\/])/.test(value)
    }
    function folderIn(base, folder) {
      if (!folder || absolute(folder) || !base) return folder || base
      const separator = base.includes('\\') ? '\\' : '/'
      const rest = folder.replace(/^(?:\.?[\\/])+/, '').replace(/[\\/]+/g, separator)
      return rest ? `${base.replace(/[\\/]+$/, '')}${separator}${rest}` : base
    }
    function samePath(left, right) {
      const norm = value => {
        const text = String(value || '').replace(/\\/g, '/').replace(/\/+$/, '')
        return /^[A-Za-z]:/.test(text) ? text.toLowerCase() : text
      }
      return norm(left) === norm(right)
    }
    function changeDirectory(shell, folder) {
      if (typeof folder !== 'string' || !folder || folder.length > 1024 || /[\0\r\n]/.test(folder)) throw new Error('path')
      const kind = shellKind({ path: shell })
      if (kind === 'pwsh' || kind === 'powershell') return `Set-Location -LiteralPath '${folder.replaceAll("'", "''")}'`
      if (kind === 'cmd') {
        if (/["&|<>^%]/.test(folder)) throw new Error('path')
        return `cd /d "${folder}"`
      }
      return `cd '${folder.replaceAll("'", "'\\''")}'`
    }
    async function terminalHere(ctx, sessionId, folder) {
      await when(ctx.sidebarRight.mounted, value => value === sessionId, 5000)
      const listed = await ctx.webTerminals.launchShells(sessionId, AbortSignal.timeout(5000))
      const shell = preferredShell(listed.shells ?? [])
      if (!shell?.path) throw new Error('shell')
      const tab = await openTerminal(ctx.sidebarRight, shell.path)
      if (!ctx.sidebarRight.isExpanded()) ctx.sidebarRight.toggleExpanded()
      if (!folder) return
      const view = ctx.webTerminals.view(sessionId, tab.id, tab.contentId, undefined, shell.path)
      await when(view.state, state => state.writable === true, 8000)
      const info = view.state.getSnapshot().info
      const target = folderIn(info?.cwd, folder)
      if (samePath(target, info?.cwd)) return
      const connected = info?.shell
      view.write(`${changeDirectory(connected?.path || connected?.name || shell.path, target)}\r`, true)
    }
    // Уточнение п.348 от 23.11.2026: список агентов загружается заранее и держится минуту,
    // чтобы меню проекта и кнопки терминала показывали его сразу, а не строку «проверяю…».
    const AGENTS_MS = 60_000
    let agentsCache
    function loadAgents() {
      if (agentsCache && Date.now() - agentsCache.at < AGENTS_MS && agentsCache.state !== 'error') return agentsCache.promise
      if (typeof fetch !== 'function') return Promise.reject(new Error('fetch'))
      const entry = { at: Date.now(), state: 'loading', list: undefined }
      entry.promise = fetch('/devdsh/open-in-agent', { credentials: 'same-origin', headers: { accept: 'application/json' } })
        .then(response => response.json().then(body => {
          if (!response.ok || !Array.isArray(body.agents)) throw new Error('catalog')
          entry.state = 'ready'
          entry.list = body.agents
          return body.agents
        }))
        .catch(error => { entry.state = 'error'; throw error })
      agentsCache = entry
      return entry.promise
    }
    function readyAgents() {
      return agentsCache?.state === 'ready' && Date.now() - agentsCache.at < AGENTS_MS ? agentsCache.list : null
    }
    function terminalItem(failureLabel, run) {
      return { id: 'terminal', label: 'Открыть терминал здесь', icon: { key: 'open-in-agent.terminal' }, failureLabel, run }
    }
    async function openIn(ctx, target, agent) {
      const sessionId = await ensureTargetSession(ctx, target)
      const listed = await ctx.webTerminals.launchShells(sessionId, AbortSignal.timeout(5000))
      const shell = preferredShell(listed.shells ?? [])
      if (!shell?.path) throw new Error('shell')
      const tab = await openTerminal(ctx.sidebarRight, shell.path)
      const view = ctx.webTerminals.view(sessionId, tab.id, tab.contentId, undefined, shell.path)
      await coverChat(ctx.sidebarRight)
      await when(view.state, state => state.writable === true, 8000)
      const info = view.state.getSnapshot().info
      const cwd = target.path || info?.cwd || ''
      if (!cwd) throw new Error('path')
      const connected = info?.shell
      const query = new URLSearchParams({
        id: agent.id,
        cwd,
        shell: connected?.path || connected?.name || shell.path,
      })
      const response = await fetch(`/devdsh/open-in-agent?${query}`, {
        credentials: 'same-origin', headers: { accept: 'application/json' },
      })
      const body = await response.json()
      if (!response.ok || !body.line || /acp|claude-agent-sdk|app-server/i.test(body.line)) {
        throw new Error(body.message || 'line')
      }
      view.write(`${body.line}\r`, true)
      try { await view.rename(agent.label) } catch { /* заголовок вкладки необязателен */ }
    }

    // R397: видимая кнопка «Терминал» в шапке чата с выпадающим списком установленных на
    // компьютере консольных клиентов. R398: кнопка в подвале левой панели снята, вместо неё
    // значок терминала в строке каждого проекта (placement 'row').
    function popoverPosition(anchorEl, placement) {
      const fallback = { top: 48, left: 16 }
      if (!anchorEl || typeof anchorEl.getBoundingClientRect !== 'function' || typeof window === 'undefined') return fallback
      const rect = anchorEl.getBoundingClientRect()
      const vw = window.innerWidth || 1280
      const vh = window.innerHeight || 800
      const menuW = 264
      const margin = 8
      if (placement === 'row') {
        const left = Math.max(margin, Math.min(rect.left - 8, vw - menuW - margin))
        const below = vh - rect.bottom - 6 - margin
        const above = rect.top - 6 - margin
        if (below < 280 && above > below) return { left, bottom: vh - rect.top + 6, maxHeight: Math.min(440, above) }
        return { left, top: rect.bottom + 6, maxHeight: Math.min(440, Math.max(120, below)) }
      }
      const left = Math.max(margin, Math.min(rect.right - menuW, vw - menuW - margin))
      const top = Math.min(rect.bottom + 6, Math.max(margin, vh - 180))
      return { left, top }
    }

    function TerminalMenuPopover({ open, anchorRef, placement, target, agents, error, busy, onClose, onOpenPlain, onOpenAgent }) {
      const menuRef = React.useRef(null)
      const [pos, setPos] = React.useState({ top: 48, left: 16 })

      React.useEffect(() => {
        if (!open) return
        ensureStyles()
        const update = () => setPos(popoverPosition(anchorRef.current, placement))
        update()
        const focusFirst = () => {
          const first = menuRef.current?.querySelector('button[role="menuitem"]:not(:disabled)')
          // R398: без прокрутки, иначе строка «Папка: …» над первым пунктом уезжает вверх.
          first?.focus({ preventScroll: true })
        }
        const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(focusFirst) : setTimeout(focusFirst, 0)
        const onPointerDown = event => {
          const el = event.target
          if (menuRef.current?.contains(el) || anchorRef.current?.contains(el)) return
          onClose(false)
        }
        const onKeyDown = event => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            onClose(true)
            return
          }
          if (event.key === 'Tab') { onClose(false); return }
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
          const items = [...(menuRef.current?.querySelectorAll('button[role="menuitem"]:not(:disabled)') || [])]
          if (!items.length) return
          event.preventDefault()
          const index = items.indexOf(document.activeElement)
          if (event.key === 'Home') items[0].focus()
          else if (event.key === 'End') items[items.length - 1].focus()
          else if (event.key === 'ArrowDown') items[(index + 1 + items.length) % items.length].focus()
          else items[(index - 1 + items.length) % items.length].focus()
        }
        const onViewport = () => update()
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('keydown', onKeyDown, true)
        window.addEventListener('resize', onViewport)
        return () => {
          if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
          else clearTimeout(raf)
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('keydown', onKeyDown, true)
          window.removeEventListener('resize', onViewport)
        }
      }, [open, placement])

      if (!open) return null
      const TerminalIcon = icons['open-in-agent.terminal']
      const canOpen = Boolean(target?.sessionId || target?.workspaceId)
      const content = h('div', {
        ref: menuRef,
        role: 'menu',
        'aria-label': 'Открыть терминал или консольный клиент',
        className: 'dsh-oia-popover',
        'data-dsh-open-terminal-popover': 'true',
        style: pos,
      },
        target?.title
          ? h('div', { className: 'dsh-oia-popover-context', title: target.path || target.title }, `Папка: ${target.title}`)
          : null,
        h('button', {
          type: 'button',
          role: 'menuitem',
          className: 'dsh-oia-item',
          'data-dsh-open-terminal-item': 'plain',
          disabled: busy || !canOpen,
          onClick: onOpenPlain,
        },
          h('span', { className: 'dsh-oia-item-icon' }, h(TerminalIcon)),
          h('span', { className: 'dsh-oia-item-label' }, 'Открыть терминал здесь'),
        ),
        h('div', { role: 'separator', className: 'dsh-oia-popover-sep' }),
        h('div', { className: 'dsh-oia-popover-section' }, 'Консольные клиенты'),
        agents === 'error'
          ? h('div', { className: 'dsh-oia-item-hint' }, 'Не удалось проверить установленные клиенты')
          : agents === null
            ? h('div', { className: 'dsh-oia-item-hint' }, 'Проверяю установленные клиенты…')
            : !agents.length
              ? h('div', { className: 'dsh-oia-item-hint' }, 'Установите CLI агента, например Codex или Claude Code')
              : agents.map(agent => {
                const AgentIcon = icons[`open-in-agent.${agent.id}`] || icons['open-in-agent']
                return h('button', {
                  key: agent.id,
                  type: 'button',
                  role: 'menuitem',
                  className: 'dsh-oia-item',
                  'data-dsh-open-terminal-item': agent.id,
                  disabled: busy || !canOpen,
                  onClick: () => onOpenAgent(agent),
                },
                  h('span', { className: 'dsh-oia-item-icon' }, h(AgentIcon)),
                  h('span', { className: 'dsh-oia-item-label' }, agent.label),
                )
              }),
        !canOpen ? h('div', { className: 'dsh-oia-item-hint' }, 'Сначала откройте чат или добавьте проект') : null,
        error ? h('div', { role: 'alert', className: 'dsh-oia-error' }, error) : null,
      )
      const createPortal = getPortal()
      return createPortal && document?.body ? createPortal(content, document.body) : content
    }

    function useTerminalLauncher(ctx, getTarget) {
      const [open, setOpen] = React.useState(false)
      const [agents, setAgents] = React.useState(readyAgents)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')

      React.useEffect(() => {
        ensureStyles()
        let alive = true
        loadAgents().then(list => { if (alive) setAgents(list) }, () => { if (alive) setAgents('error') })
        return () => { alive = false }
      }, [])

      const refreshAgents = () => {
        loadAgents().then(list => setAgents(list), () => setAgents('error'))
      }

      const run = async (job, failure) => {
        setBusy(true)
        setError('')
        try {
          await job()
          setOpen(false)
        } catch (err) {
          console.error('[dsh-open-in-agent]', failure, err)
          setError(failure)
        } finally {
          setBusy(false)
        }
      }

      const target = getTarget()

      const openPlain = () => {
        const current = getTarget()
        if (!current) {
          setError('Сначала откройте чат или добавьте проект.')
          setOpen(true)
          return
        }
        void run(async () => {
          const sid = await ensureTargetSession(ctx, current)
          await terminalHere(ctx, sid, current.path)
        }, 'Не удалось открыть терминал. Повторите попытку.')
      }

      const openAgent = agent => {
        const current = getTarget()
        if (!current) {
          setError('Сначала откройте чат или добавьте проект.')
          return
        }
        void run(() => openIn(ctx, current, agent), `Не удалось запустить ${agent.label} в терминале.`)
      }

      return { open, setOpen, agents, busy, error, setError, target, refreshAgents, openPlain, openAgent }
    }

    function createHeaderTerminalButton(ctx, getSessions) {
      return function HeaderTerminalButton({ sessionId } = {}) {
        const hostRef = React.useRef(null)
        const moreRef = React.useRef(null)
        const state = useTerminalLauncher(ctx, () => resolveTarget(ctx, getSessions(), sessionId))
        const TerminalIcon = icons['open-in-agent.terminal']
        const ChevronIcon = icons['open-in-agent.chevron']
        const close = restoreFocus => {
          state.setOpen(false)
          if (restoreFocus) moreRef.current?.focus()
        }
        const title =state.target?.title ? `Открыть терминал (${state.target.title})` : 'Открыть терминал'
        return h('div', { ref: hostRef, className: 'dsh-oia-header-host', 'data-dsh-open-terminal-control': 'header' },
          h('div', { className: 'dsh-oia-split' },
            h('button', {
              type: 'button',
              className: 'dsh-oia-split-main',
              'data-dsh-open-terminal-primary': 'true',
              title,
              'aria-label': title,
              disabled: state.busy,
              onClick: state.openPlain,
            },
              h(TerminalIcon, { width: 14, height: 14 }),
              h('span', { className: 'dsh-oia-split-text' }, 'Терминал'),
            ),
            h('button', {
              ref: moreRef,
              type: 'button',
              className: 'dsh-oia-split-more',
              'data-dsh-open-terminal-menu': 'true',
              title: 'Терминал и консольные клиенты',
              'aria-label': 'Выбрать терминал или консольный клиент',
              'aria-haspopup': 'menu',
              'aria-expanded': state.open,
              disabled: state.busy,
              onClick: () => {
                if (!state.open) { state.setError(''); state.refreshAgents() }
                state.setOpen(value => !value)
              },
            }, h(ChevronIcon, { width: 12, height: 12 })),
          ),
          h(TerminalMenuPopover, {
            open: state.open,
            anchorRef: hostRef,
            placement: 'below',
            target: state.target,
            agents: state.agents,
            error: state.error,
            busy: state.busy,
            onClose: close,
            onOpenPlain: state.openPlain,
            onOpenAgent: state.openAgent,
          }),
        )
      }
    }

    // R398: значок терминала в строке проекта левой панели между «⋯» и «+» (новый чат).
    // У строки проекта в ядре rc.5 нет слота, поэтому кнопка дописывается в DOM строки, как
    // пункты меню «⋯». Проект берётся из data-row-key строки (`workspace:<id>`), поэтому
    // терминал открывается в папке именно этого проекта, а не первого в списке.
    const ROW_ATTR = 'data-dsh-open-terminal-row'
    const ROW_PREFIX = 'workspace:'
    const ROW_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true" focusable="false"><path d="M3 4.5l3 3.5-3 3.5M8 11.5h5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'
    function workspaceById(ctx, workspaceId) {
      return (ctx.workspaces.list.getSnapshot().items || []).find(item => item.workspaceId === workspaceId)
    }
    function workspaceOfRow(ctx, row) {
      const key = row?.getAttribute?.('data-row-key') || ''
      return key.startsWith(ROW_PREFIX) ? workspaceById(ctx, key.slice(ROW_PREFIX.length)) : undefined
    }
    function rowTarget(ctx, workspaceId) {
      const item = workspaceById(ctx, workspaceId)
      if (!item) return null
      return { sessionId: sessionFor(ctx, workspaceId), workspaceId, path: item.path || '', title: item.title || folderTitle(item.path) || '' }
    }

    function createRowTerminalHost(ctx) {
      let toggle = null
      function RowTerminalHost() {
        const [request, setRequest] = React.useState(null)
        const requestRef = React.useRef(null)
        const anchorRef = React.useRef(null)
        requestRef.current = request
        anchorRef.current = request?.anchor ?? null
        const state = useTerminalLauncher(ctx, () => (requestRef.current ? rowTarget(ctx, requestRef.current.workspaceId) : null))
        React.useEffect(() => {
          toggle = (anchor, workspaceId) => {
            if (state.open && requestRef.current?.anchor === anchor) { state.setOpen(false); return }
            state.setError('')
            state.refreshAgents()
            setRequest({ anchor, workspaceId })
            state.setOpen(true)
          }
          return () => { toggle = null }
        })
        React.useEffect(() => {
          const anchor = request?.anchor
          if (!anchor) return undefined
          anchor.setAttribute('aria-expanded', state.open ? 'true' : 'false')
          return () => { anchor.setAttribute('aria-expanded', 'false') }
        }, [request, state.open])
        const close = restoreFocus => {
          state.setOpen(false)
          if (restoreFocus) requestRef.current?.anchor?.focus?.()
        }
        return h(TerminalMenuPopover, {
          open: state.open && Boolean(request),
          anchorRef,
          placement: 'row',
          target: state.target,
          agents: state.agents,
          error: state.error,
          busy: state.busy,
          onClose: close,
          onOpenPlain: state.openPlain,
          onOpenAgent: state.openAgent,
        })
      }
      return { RowTerminalHost, toggle: (anchor, workspaceId) => { toggle?.(anchor, workspaceId) } }
    }

    function installProjectRows(ctx, rowHost) {
      const { createRoot } = require('react-dom/client')
      const hostNode = document.createElement('div')
      hostNode.setAttribute('data-dsh-open-terminal-row-host', '')
      document.body.appendChild(hostNode)
      const root = createRoot(hostNode)
      root.render(h(rowHost.RowTerminalHost))
      const label = item => item.title || folderTitle(item.path) || 'проект'
      const makeButton = () => {
        const button = document.createElement('button')
        button.type = 'button'
        button.setAttribute('aria-haspopup', 'menu')
        button.setAttribute('aria-expanded', 'false')
        button.innerHTML = ROW_ICON
        button.addEventListener('click', event => {
          event.preventDefault()
          event.stopPropagation()
          rowHost.toggle(button, button.getAttribute(ROW_ATTR))
        })
        // Строка проекта сама реагирует на клавиши; Enter и пробел остаются у кнопки.
        button.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation() })
        return button
      }
      let timer
      const decorate = () => {
        timer = undefined
        for (const row of document.querySelectorAll(`[data-row-key^="${ROW_PREFIX}"]`)) {
          const workspace = workspaceOfRow(ctx, row)
          let button = row.querySelector(`[${ROW_ATTR}]`)
          if (!workspace?.path) { button?.remove(); continue }
          const buttons = [...row.querySelectorAll('button')].filter(item => !item.hasAttribute(ROW_ATTR))
          if (!buttons.length) continue
          // Кнопки строки ядра лежат в одном контейнере действий — прямом потомке строки.
          let actions = buttons[0]
          while (actions.parentElement && actions.parentElement !== row) actions = actions.parentElement
          if (actions.parentElement !== row) continue
          if (!button) {
            button = makeButton()
            const more = buttons.find(item => item.getAttribute('aria-haspopup') === 'menu')
            let after = more
            while (after && after.parentElement !== actions) after = after.parentElement
            actions.insertBefore(button, after ? after.nextSibling : actions.firstChild)
          }
          const plus = buttons.find(item => item.getAttribute('aria-haspopup') !== 'menu')
          const className = (plus || buttons[0]).className || ''
          if (button.className !== className) button.className = className
          if (button.getAttribute(ROW_ATTR) !== workspace.workspaceId) button.setAttribute(ROW_ATTR, workspace.workspaceId)
          const name = label(workspace)
          const aria = `Терминал в папке проекта ${name}`
          if (button.getAttribute('aria-label') !== aria) {
            button.setAttribute('aria-label', aria)
            button.title = `Терминал и консольные клиенты — ${name}`
          }
        }
      }
      const schedule = () => { if (timer === undefined) timer = setTimeout(decorate, 120) }
      const observer = new MutationObserver(schedule)
      observer.observe(document.body, { childList: true, subtree: true })
      const stopList = ctx.workspaces.list.subscribe(schedule)
      decorate()
      return () => {
        clearTimeout(timer)
        observer.disconnect()
        stopList?.()
        for (const node of document.querySelectorAll(`[${ROW_ATTR}]`)) node.remove()
        root.unmount()
        hostNode.remove()
      }
    }

    // R358: у меню проекта в ядре 0.2.2 нет точки расширения (нет цели 'workspace' контекстного
    // меню и слота строки), поэтому пункты дописываются в уже открытое меню — так же, как это
    // делает штатный резервный путь dsh-open-in-vscode («Открыть в VS Code»).
    const MENU_ATTR = 'data-dsh-open-in-agent-menu'
    let domMenuActive = false
    const rowStyle = { display: 'flex', alignItems: 'center', gap: 8, width: '100%', minHeight: 36, padding: '6px 10px', border: 'none', borderRadius: 10, background: 'transparent', cursor: 'pointer', font: 'inherit', fontSize: 14, lineHeight: '22px', color: 'var(--dsw-alias-label-primary)', textAlign: 'left' }
    function MenuRow({ iconKey, label, disabled, indent, onRun }) {
      const Icon = icons[iconKey] || icons['open-in-agent']
      const [hover, setHover] = React.useState(false)
      return h('button', {
        type: 'button', role: 'menuitem', disabled, 'aria-disabled': disabled || undefined,
        style: { ...rowStyle, paddingLeft: indent ? 34 : 10, opacity: disabled ? 0.55 : 1, cursor: disabled ? 'default' : 'pointer', background: hover && !disabled ? 'var(--dsw-alias-interactive-bg-hover)' : 'transparent' },
        onMouseEnter: () => setHover(true), onMouseLeave: () => setHover(false),
        onClick: disabled ? undefined : onRun,
      }, h('span', { style: { display: 'inline-flex', width: 16, height: 16, color: 'var(--dsw-alias-label-tertiary)' } }, h(Icon)), h('span', null, label))
    }
    function WorkspaceMenuRows({ ctx, workspace, close }) {
      const [agents, setAgents] = React.useState(readyAgents)
      React.useEffect(() => {
        let alive = true
        loadAgents().then(list => { if (alive) setAgents(list) }, () => { if (alive) setAgents('error') })
        return () => { alive = false }
      }, [])
      const run = (job, failure) => () => {
        close()
        job().catch(error => { console.error('[dsh-open-in-agent]', failure, error) })
      }
      const target = { workspaceId: workspace.workspaceId, path: workspace.path }
      const rows = [h(MenuRow, { key: 'terminal', iconKey: 'open-in-agent.terminal', label: 'Открыть терминал здесь', disabled: !workspace.path,
        onRun: run(async () => { await terminalHere(ctx, await workspaceSession(ctx, workspace.workspaceId), workspace.path) }, 'Не удалось открыть терминал. Повторите из меню проекта.') })]
      rows.push(h(MenuRow, { key: 'open', iconKey: 'open-in-agent', label: agents === 'error' ? 'Открыть в другом агенте: не удалось проверить агентов' : agents && !agents.length ? 'Открыть в другом агенте: установите CLI, например Codex или Claude Code' : agents ? 'Открыть в другом агенте:' : 'Открыть в другом агенте: проверяю…', disabled: true }))
      if (Array.isArray(agents)) for (const agent of agents) rows.push(h(MenuRow, { key: agent.id, indent: true, iconKey: `open-in-agent.${agent.id}`, label: agent.label, disabled: !workspace.path,
        onRun: run(() => openIn(ctx, target, agent), 'Не удалось открыть терминал. Повторите из меню проекта.') }))
      return h(React.Fragment, null, h('div', { role: 'separator', style: { height: 1, margin: '4px 6px', background: 'var(--dsw-alias-border-l2)' } }), ...rows)
    }
    function installWorkspaceMenu(ctx) {
      const t = ctx.locale.bind('workspace')
      const { createRoot } = require('react-dom/client')
      let active
      const unmount = () => {
        active?.root?.unmount()
        active?.mount?.remove()
        active?.menu?.removeAttribute(MENU_ATTR)
        active = undefined
      }
      const isWorkspaceMenu = menu => {
        const labels = [...menu.querySelectorAll('[role="menuitem"]')].map(item => item.textContent?.trim())
        return labels.includes(t('rename')) && labels.includes(t('delete.workspace'))
      }
      const close = () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) }
      const mount = () => {
        if (!active || active.root) return
        const menu = [...document.querySelectorAll('[role="menu"]')].filter(isWorkspaceMenu).at(-1)
        if (!menu || menu.hasAttribute(MENU_ATTR)) return
        const viewport = menu.querySelector(':scope > [role="presentation"]') ?? menu
        const node = document.createElement('div')
        node.setAttribute('role', 'presentation')
        node.addEventListener('pointerover', () => { active?.anchor?.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })) })
        viewport.appendChild(node)
        menu.setAttribute(MENU_ATTR, '')
        active.menu = menu
        active.mount = node
        active.root = createRoot(node)
        active.root.render(h(WorkspaceMenuRows, { ctx, workspace: active.workspace, close }))
      }
      const observer = new MutationObserver(() => {
        if (active?.menu && !active.menu.isConnected) { unmount(); return }
        mount()
      })
      observer.observe(document.body, { childList: true, subtree: true })
      const onClick = event => {
        const button = event.target instanceof Element ? event.target.closest('button[aria-label]') : null
        if (!button) return
        const aria = button.getAttribute('aria-label')
        const matches = (ctx.workspaces.list.getSnapshot().items || []).filter(item => t('actions.workspace.aria', { name: item.title }) === aria)
        if (matches.length !== 1) return
        unmount()
        active = { workspace: matches[0], anchor: button.parentElement ?? button }
        queueMicrotask(mount)
      }
      // R398: правый клик (и клавиша меню / Shift+F10) по строке проекта открывает то же меню
      // проекта, что и «⋯», но без нажатия кнопки пункты терминала туда не попадали.
      const fromRow = event => {
        const row = event.target instanceof Element ? event.target.closest(`[data-row-key^="${ROW_PREFIX}"]`) : null
        const workspace = row ? workspaceOfRow(ctx, row) : undefined
        if (!workspace) return
        unmount()
        const more = row.querySelector(`button[aria-haspopup="menu"]:not([${ROW_ATTR}])`)
        active = { workspace, anchor: more?.parentElement ?? row }
        queueMicrotask(mount)
      }
      const onKeyDown = event => {
        if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) fromRow(event)
      }
      document.addEventListener('click', onClick, true)
      document.addEventListener('contextmenu', fromRow, true)
      document.addEventListener('keydown', onKeyDown, true)
      domMenuActive = true
      return () => {
        domMenuActive = false
        document.removeEventListener('click', onClick, true)
        document.removeEventListener('contextmenu', fromRow, true)
        document.removeEventListener('keydown', onKeyDown, true)
        observer.disconnect()
        unmount()
      }
    }

    // R398: пункт «Терминал» в меню «+» поля ввода чата и команда /terminal. Штатный сервис
    // commandUi ядра (как пункт «Файл»): по выбору открывается список «Открыть терминал здесь»
    // и установленных консольных клиентов для папки текущего чата.
    const PLAIN_OPTION = 'terminal'
    function composerCommand(ctx, getSessions) {
      const groups = {
        terminal: { name: 'terminal', label: 'Терминал' },
        agents: { name: 'agents', label: 'Консольные клиенты' },
      }
      return {
        name: 'terminal',
        label: () => 'Терминал',
        description: () => 'Терминал или консольный клиент в папке чата',
        icon: icons['open-in-agent.terminal'],
        available: session => Boolean(session?.sessionId),
        ui: {
          kind: 'popupSelect',
          searchLabels: () => ({ placeholder: 'Терминал или консольный клиент', empty: 'Консольные клиенты не найдены', noResults: 'Ничего не найдено' }),
          async options(session) {
            const target = resolveTarget(ctx, getSessions(), session.sessionId)
            const plain = { id: PLAIN_OPTION, label: 'Открыть терминал здесь', group: groups.terminal, ...(target?.path ? { detail: target.path } : {}) }
            let agents = []
            try { agents = readyAgents() ?? await loadAgents() } catch { /* остаётся обычный терминал */ }
            return [plain, ...agents.map(agent => ({ id: agent.id, label: agent.label, group: groups.agents }))]
          },
          async onSelect(option, session) {
            try {
              const target = resolveTarget(ctx, getSessions(), session.sessionId)
              if (!target) throw new Error('target')
              if (option.id === PLAIN_OPTION) {
                await terminalHere(ctx, await ensureTargetSession(ctx, target), target.path)
                return
              }
              const agent = (readyAgents() || []).find(item => item.id === option.id) || { id: option.id, label: option.label }
              await openIn(ctx, target, agent)
            } catch (error) {
              console.error('[dsh-open-in-agent]', 'Не удалось открыть терминал из меню «+».', error)
            }
          },
        },
      }
    }

    async function buildAgentMenuRows(ctx, target, signal, failureLabel) {
      const here = terminalItem(failureLabel, async () => {
        const sid = await ensureTargetSession(ctx, target)
        await terminalHere(ctx, sid, target.path)
      })
      let agents
      try {
        agents = readyAgents() ?? await loadAgents()
      } catch {
        if (signal?.aborted) return []
        return [here, {
          id: 'unavailable', label: 'Открыть в другом агенте', icon: { key: 'open-in-agent' },
          children: [{ id: 'error', label: 'Не удалось проверить агентов', disabled: true }],
        }]
      }
      signal?.throwIfAborted?.()
      const children = agents.length === 0
        ? [{ id: 'empty', label: 'Установите CLI агента, например Codex или Claude Code', disabled: true }]
        : [{ id: 'hint', label: 'Запустить в терминале папки проекта', disabled: true }, ...agents.map(agent => ({
          id: agent.id,
          label: agent.label,
          icon: { key: `open-in-agent.${agent.id}` },
          failureLabel,
          run: () => openIn(ctx, target, agent),
        }))]
      return [here, { id: 'open', label: 'Открыть в другом агенте', icon: { key: 'open-in-agent' }, children }]
    }

    return {
      inject: ['contextMenus', 'slots', 'uiWorkspace', 'sidebarRight', 'webTerminals', 'workspaces', 'locale'],
      apply(ctx) {
        ensureStyles()
        let sessionsService = null
        const getSessions = () => sessionsService || ctx.sessions || null
        if (typeof ctx.inject === 'function') {
          ctx.inject(['sessions'], scope => {
            sessionsService = scope.sessions
            scope.effect(() => () => { if (sessionsService === scope.sessions) sessionsService = null }, 'open-in-agent sessions')
          })
          ctx.inject(['commandUi'], scope => {
            const commands = scope.commandUi ?? scope.get?.('commandUi')
            if (typeof commands?.register !== 'function') return
            scope.effect(() => commands.register(composerCommand(ctx, getSessions)), 'open-in-agent composer command')
          })
        }
        const HeaderTerminalButton = createHeaderTerminalButton(ctx, getSessions)
        const rowHost = createRowTerminalHost(ctx)

        ctx.effect(() => installWorkspaceMenu(ctx), 'open-in-agent workspace menu')
        ctx.effect(() => installProjectRows(ctx, rowHost), 'open-in-agent project rows')
        loadAgents().catch(() => { /* меню повторит запрос при открытии */ })
        ctx.slots.inject('contextMenu.icon', function* registerIcons() {
          for (const [key, Icon] of Object.entries(icons)) {
            yield ctx.slots.register({ name: 'contextMenu.icon', key }, Icon)
          }
        })
        ctx.slots.inject('conversation.session.header.utilities', function* registerHeaderButton() {
          yield ctx.slots.register({
            name: 'conversation.session.header.utilities',
            id: 'open-in-agent.terminal-button',
            order: 92,
          }, HeaderTerminalButton)
        })
        ctx.effect(() => ctx.contextMenus.register({
          id: 'open-in-agent',
          target: 'workspace',
          order: 180,
          async resolve(target, signal) {
            // Уточнение п.348 от 23.11.2026: пока список грузился 4–15 с, ядро rc.5 не показывало эти
            // пункты; с быстрым списком они дублировали плоский список меню «⋯» и вытесняли
            // «Показать в папке». Когда работает вставка в меню «⋯», здесь пункты не отдаём.
            if (domMenuActive) return []
            if (!target.path) {
              return [{ id: 'missing', label: 'Папка проекта не найдена', icon: { key: 'open-in-agent' }, disabled: true }]
            }
            return buildAgentMenuRows(ctx, target, signal, 'Не удалось открыть терминал. Повторите из меню проекта.')
          },
        }), 'open-in-agent menu')
        ctx.effect(() => ctx.contextMenus.register({
          id: 'open-in-agent.session-header',
          target: 'sessionHeader',
          order: 180,
          async resolve({ sessionId }, signal) {
            const target = resolveTarget(ctx, getSessions(), sessionId)
            if (!target) return []
            const rows = await buildAgentMenuRows(ctx, target, signal, 'Не удалось открыть терминал.')
            return rows.map((row, index) => index === 0 ? { ...row, separatorBefore: true } : row)
          },
        }), 'open-in-agent session header menu')
        ctx.effect(() => ctx.contextMenus.register({
          id: 'open-in-agent.directory',
          target: 'directory',
          order: 150,
          resolve(target) {
            if (!target.sessionId || !target.path) return []
            return [terminalItem('Не удалось открыть терминал в этой папке.',
              () => terminalHere(ctx, target.sessionId, target.path))]
          },
        }), 'open-in-agent folder menu')
      },
    }
  },
})
