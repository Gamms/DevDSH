window.__ModuleLoader__.load({
  id: 'dev-memory',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const route = '/api/dev-memory'
    const maxFileSize = 8 * 1024 * 1024

    function MemoryPanel() {
      const [provider, setProvider] = React.useState('cognee')
      const [query, setQuery] = React.useState('')
      const [dataset, setDataset] = React.useState('')
      const [datasets, setDatasets] = React.useState([])
      const [file, setFile] = React.useState(null)
      const [output, setOutput] = React.useState('')
      const [busy, setBusy] = React.useState(false)

      async function run(action, inputs = {}) {
        setBusy(true)
        setOutput('')
        try {
          const init = await fetch(route, { cache: 'no-store' })
          if (!init.ok) throw Error('Memory connection rejected.')
          const { csrf } = await init.json()
          if (action === 'upload') {
            if (!file?.size || file.size > maxFileSize) throw Error('Select a nonempty file up to 8 MiB.')
            const bytes = new Uint8Array(await file.arrayBuffer())
            let binary = ''
            for (let i = 0; i < bytes.length; i += 8192) {
              binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
            }
            inputs = { confirm: true, datasetId: dataset, filename: file.name, data: btoa(binary) }
          }
          const response = await fetch(route, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-dsh-csrf': csrf },
            body: JSON.stringify({ provider, action, ...inputs }),
          })
          const data = await response.json()
          if (action === 'datasets' && data.ok) setDatasets(data.datasets ?? [])
          setOutput(JSON.stringify(data, null, 2))
        } catch (error) {
          setOutput(error.message)
        } finally {
          setBusy(false)
        }
      }

      const cognee = provider === 'cognee'
      const button = (label, action, inputs, disabled = false) => h('button', {
        type: 'button', disabled: busy || disabled, onClick: () => run(action, inputs),
        style: { padding: '6px', margin: '3px' },
      }, label)
      return h('section', { style: { padding: 14, overflow: 'auto' }, 'aria-label': 'Memory' },
        h('label', null, 'Provider ', h('select', {
          value: provider, disabled: busy, onChange: event => { setProvider(event.target.value); setOutput('') },
        }, h('option', { value: 'cognee' }, 'Cognee'), h('option', { value: 'openviking' }, 'OpenViking'))),
        h('div', null, button('Status', 'status'), cognee
          ? button('Load datasets', 'datasets')
          : button('Processing', 'processing')),
        h('form', { onSubmit: event => { event.preventDefault(); if (!busy && query.trim()) run('search', { query }) } },
          h('input', { 'aria-label': 'Search memory', placeholder: 'Search memory', value: query,
            maxLength: 4000, onChange: event => setQuery(event.target.value), style: { width: '100%' } }),
          h('button', { type: 'submit', disabled: busy || !query.trim() }, 'Search')),
        cognee && h('div', null, h('label', null, 'Dataset ', h('select', {
          value: dataset, disabled: busy, onChange: event => setDataset(event.target.value),
        }, h('option', { value: '' }, 'Select a dataset'),
        datasets.map(row => h('option', { key: row.id, value: row.id }, row.name || row.id)))),
        button('Graph', 'graph', { datasetId: dataset }, !dataset)),
        h('input', { type: 'file', 'aria-label': 'File to upload', disabled: busy, onChange: event => setFile(event.target.files[0]) }),
        button('Upload and index', 'upload', undefined, !file || (cognee && !dataset)),
        h('pre', { role: 'status', style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, busy ? 'Working...' : output))
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.inject(['sidebarRightTabs'], ready => {
          const id = 'dev-memory/panel'
          const title = () => 'Memory'
          const icon = () => h('span', null, 'M')
          ready.effect(() => ready.sidebarRightTabs.register({
            id, kind: 'dev-memory', title, icon, guide: [{ order: 26, title, icon }],
          }))
          ready.effect(() => ready.slots.inject('sidebar.right.pane.tab', () =>
            ready.slots.register({ name: 'sidebar.right.pane.tab', key: id }, MemoryPanel)))
        })
      },
    }
  },
})
