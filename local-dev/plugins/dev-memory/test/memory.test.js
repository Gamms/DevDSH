import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../lib/index.js'
import { uploadOpenVikingFile } from '../lib/openviking-core.js'

test('memory uses the owner-only connection route and requires CSRF for POST',async()=>{
 let route
 apply({effect:run=>run(),connection:{fetch:{register:r=>{route=r}}}})
 assert.equal(route.path,'/api/dev-memory')
 assert.equal(route.requestBody,'streaming')
 const url='http://localhost/api/dev-memory'
 const first=await route.fetch(new Request(url))
 const {csrf}=await first.json()
 assert.ok(csrf)
 assert.equal(first.headers.get('cache-control'),'no-store')
 const post=token=>route.fetch(new Request(url,{method:'POST',headers:{'content-type':'application/json','x-dsh-csrf':token},body:'{}'}))
 assert.equal((await post('bad')).status,403)
 assert.equal((await post(csrf)).status,400)
})
test('OpenViking upload performs upload then ingest',async()=>{
 const calls=[];const fetchImpl=async(url,options)=>{calls.push(url);if(options.body && typeof options.body!=='string')for await(const _ of options.body){};return new Response(JSON.stringify({status:'ok',result:calls.length===1?{temp_file_id:'tmp'}:{status:'accepted',task_id:'task'}}),{status:200,headers:{'content-type':'application/json'}})}
 const result=await uploadOpenVikingFile({url:'http://127.0.0.1:1933',relativePath:'notes.txt',body:[Buffer.from('hello')],size:5,fetchImpl});assert.equal(result.ok,true);assert.equal(calls.length,2);assert.equal(result.taskId,'task')
})

test('Cognee graph uses configured service and returns graph data',async()=>{
 const {runMemoryWorkspaceAction}=await import('../lib/memory-workspace.js');const seen=[];const fetchImpl=async url=>{seen.push(String(url));const path=new URL(url).pathname;let body=path==='/health'?{status:'healthy',version:'1'}:path==='/openapi.json'?{info:{title:'Cognee'},paths:{'/api/v1/visualize/json':{get:{}},'/api/v1/datasets':{get:{}}}}:path==='/api/v1/visualize/json'?{nodes:[{id:'one',label:'One'}],edges:[]}:{};return new Response(JSON.stringify(body),{headers:{'content-type':'application/json'}})};const result=await runMemoryWorkspaceAction({provider:'cognee',action:'graph',datasetId:'00000000-0000-4000-8000-000000000001'},{cogneeUrl:'http://127.0.0.1:8010'},{fetchImpl});assert.equal(result.ok,true,JSON.stringify(result));assert.ok(seen.some(url=>url.includes('/api/v1/visualize/json')))
})

test('registered native history tools return verbatim current-chat evidence', async () => {
  const { apply: install } = await import('../lib/history-recall.js')
  const tools = new Map()
  const events = [
    { type: 'user/message', seq: 0, time: 1, surfaceOp: 'append', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Preserve the exact symbol Widget.init' }] } },
    { type: 'user/message', seq: 1, time: 2, surfaceOp: 'replace', data: { source: { kind: 'compact-checkpoint' }, content: [{ type: 'text', text: 'Widget.init' }] } },
  ]
  install({
    tools: { register: tool => tools.set(tool.name, tool) },
    sessionQuery: { async observeSession(id) { assert.equal(id, 'current'); return { events } } },
  })
  const exec = { agent: { session: { id: 'current' } }, signal: new AbortController().signal }
  const found = await tools.get('history_search').execute({ query: 'widget.init' }, exec)
  assert.equal(found.hits.length, 1)
  const result = await tools.get('history_read').execute({ event_id: found.hits[0].event_id }, exec)
  assert.equal(result.text, 'Preserve the exact symbol Widget.init')
})

test('compaction guidance extends the native final instruction', async () => {
  const { apply: install } = await import('../lib/context-restore.js')
  const hooks = new Map()
  install({ on: (name, fn) => hooks.set(name, fn) }, { compactionInstruction: 'Keep exact test commands.' })
  const original = Object.freeze({ role: 'user', content: Object.freeze([{ type: 'text', text: 'Native checkpoint.' }]) })
  const options = { purpose: 'compaction', messages: [original] }
  hooks.get('llm/stream')(options, () => undefined)
  assert.deepEqual(options.messages[0].content.map(block => block.text), ['Native checkpoint.', 'Keep exact test commands.'])
  assert.equal(original.content.length, 1)
})
