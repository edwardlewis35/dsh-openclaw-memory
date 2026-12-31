import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installManager, manage, sweepDreams } from '../src/manager.js'
import { Retrieval } from '../src/retrieval.js'
import { MemoryStore } from '../src/store.js'
import { dream } from '../src/dream.js'
import { SyncController } from '../src/sync.js'
import { GistClient } from '../src/gist.js'

const active = {workspaceId:'alpha', sessionId:'live'}

async function setup(t) {
  const old = process.env.DSH_HOME
  const home = await mkdtemp(join(tmpdir(), 'dsh-manager-'))
  process.env.DSH_HOME = home
  t.after(async () => {
    if (old === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = old
    await rm(home, {recursive:true, force:true, maxRetries:3})
  })
  const spaces = [
    {id:'alpha', title:'甲', defaultEnvironmentId:'a', sessionIds:['live']},
    {id:'beta', title:'乙', defaultEnvironmentId:'b', sessionIds:[]}
  ]
  const session = {header:{}, cwd:join(home, 'a', '子项目'), events:[], snapshotEvents:() => session.events}
  const agent = {session, writable:true}
  const services = {sessions:new Map([['live', session]]), agents:new Map([['live', agent]])}
  const config = {readOnly:false}
  const ctx = {
    workspaceRegistry:{
      list:() => spaces, get:id => spaces.find(w => w.id === id),
      environments:{mainDirectory:id => join(home, id)}
    },
    workingDirectory:{get:s => s.cwd, host:s => s.host},
    sandboxPolicy:{resolve:() => ({mode:'workspace-write'})},
    get:name => services[name]
  }
  const canWrite = a => a === agent && a.writable
  const call = (input, signal) => manage(ctx, config, canWrite, input, signal)
  const list = (target = active) => call({...target, action:'list'})
  return {home, ctx, config, canWrite, session, agent, services, call, list}
}

test('管理页按工作区归属选择当前会话目录，目录切换后拒绝旧表单', async t => {
  const {home, call, list, session} = await setup(t)
  const {spaces} = await call({action:'workspaces', sessionId:'live'})
  assert.deepEqual(spaces.map(w => [w.id, w.current, w.cwd]), [
    ['alpha', true, join(home, 'a')], ['beta', false, join(home, 'b')]
  ])
  const {cwd, scope} = await list()
  assert.equal(cwd, session.cwd)
  const save = {...active, action:'create', kind:'long', scope, content:'只属于子项目'}
  assert.equal((await call(save)).path, 'MEMORY.md')
  assert.equal((await list()).total, 1)
  const other = await list({workspaceId:'beta', sessionId:'live'})
  assert.equal(other.cwd, join(home, 'b'))
  assert.equal(other.total, 0)
  assert.equal((await list({workspaceId:'alpha'})).total, 0)
  await assert.rejects(call({...save, workspaceId:'beta'}), /刷新/)
  session.cwd = join(home, 'a', '另一个项目')
  await assert.rejects(call(save), /刷新/)
  assert.equal((await list()).total, 0)
})

test('创建、编辑与删除保留日记时间，删除要求明确确认和最新版本', async t => {
  const {call, list} = await setup(t)
  const {scope} = await list()
  const run = input => call({...active, scope, ...input})
  await run({action:'create', kind:'user', content:'使用中文', trigger:'回复', importance:9})
  await run({action:'create', kind:'daily', content:'开始测试'})
  const {items, counts} = await list()
  assert.deepEqual(counts, {all:2, user:1, daily:1, long:0})
  const note = items.find(i => i.kind === 'daily')
  assert.match(note.path, /^memory\/\d{4}-\d{2}-\d{2}\.md$/)
  assert.match(note.time, /^\d{2}:\d{2}$/)
  const changed = await run({...note, action:'edit', content:'测试通过'})
  assert.equal(changed.action, 'updated')
  await assert.rejects(run({...note, action:'delete', confirm:true}), /刷新/)
  const [current] = (await list({...active, query:'通过'})).items
  assert.equal(current.time, note.time)
  assert.equal(current.content, '测试通过')
  for (const confirm of [undefined, false, 'true', 1]) {
    await assert.rejects(run({...current, action:'delete', confirm}), /确认/)
  }
  assert.equal((await run({...current, action:'delete', confirm:true})).action, 'removed')
  const [user] = (await list()).items
  assert.deepEqual([user.content, user.trigger, user.importance], ['使用中文', '回复', 9])
  assert.equal((await list()).total, 1)
})

test('只读开关和会话权限即时生效，无活动代理时核对沙箱与计划模式', async t => {
  const {ctx, config, agent, session, services, list, call} = await setup(t)
  async function blocked(target = active) {
    const {readOnly, scope} = await list(target)
    assert.equal(readOnly, true)
    for (const action of ['create', 'edit', 'delete']) {
      await assert.rejects(call({...target, scope, action, kind:'user', content:'不可保存', confirm:true}), /只读/)
    }
  }
  config.readOnly = true
  await blocked()
  config.readOnly = false
  agent.writable = false
  await blocked()
  agent.writable = true
  session.host = {id:'remote'}
  await blocked()
  delete session.host
  session.header.delegationDepth = 1
  await blocked()
  session.header.delegationDepth = 0
  services.agents.clear()
  session.events.push({type:'plan/mode', data:{active:true}})
  await blocked()
  session.events.push({type:'plan/mode', data:{active:false}})
  assert.equal((await list()).readOnly, false)
  ctx.sandboxPolicy.resolve = () => ({mode:'read-only'})
  await blocked({workspaceId:'beta'})
  assert.equal((await list()).total, 0)
})

test('拒绝无效参数、越界路径及已取消的写操作', async t => {
  const {call, list, home} = await setup(t)
  const {scope} = await list()
  for (const bad of [null, [], 'list', {action:'workspaces', sessionId:7},
    {action:'list', workspaceId:home}, {...active, action:'list', page:-1},
    {...active, action:'list', kind:'constructor'}]) await assert.rejects(call(bad))
  const create = {...active, action:'create', kind:'daily', scope, content:'进展'}
  for (const patch of [{kind:'other'}, {trigger:'触发词'}, {importance:11}, {content:'两行\n正文'},
    {scope:undefined}, {action:'import'}, {action:'edit', path:'../USER.md', line:1, revision:'0'.repeat(64)}]) {
    await assert.rejects(call({...create, ...patch}))
  }
  await assert.rejects(call(create, AbortSignal.abort()), {name:'AbortError'})
  assert.equal((await list()).total, 0)
})

test('从另一工作区管理同一条全局记忆，无权改动同文件同行的局部记录', async t => {
  const {call, config} = await setup(t)
  const alpha = active, beta = {workspaceId:'beta'}
  const list = (at, range='all', filters={}) => call({...at, action:'list', range, ...filters})
  const a = (await list(alpha)).scope, b = (await list(beta)).scope
  const entry = {action:'create', kind:'user', content:'通用偏好', trigger:'通用触发词'}
  await call({...alpha, ...entry, scope:a})
  assert.equal((await list(beta)).total, 0)
  await call({...alpha, ...entry, scope:a, range:'global'})
  const {items:[local,shared], counts} = await list(alpha, 'all', {query:'通用偏好 通用触发词'})
  assert.deepEqual(counts, {all:2, user:2, daily:0, long:0})
  assert.deepEqual([local.range,shared.range], ['workspace','global'])
  assert.equal(shared.path,local.path)
  assert.equal(shared.line,local.line)
  assert.notEqual(shared.revision,local.revision)
  assert.deepEqual((await list(beta)).items,[shared])
  assert.equal((await list(beta,'workspace')).total,0)
  const edit = {...beta, ...shared, scope:b, action:'edit', content:'已修改的全局偏好'}
  await assert.rejects(call({...edit, scope:a}), /工作目录/)
  await assert.rejects(call({...edit, ...alpha, scope:a, range:'workspace'}), /文件已变更/)
  config.readOnly=true
  await assert.rejects(call(edit),/只读/)
  config.readOnly=false
  await call(edit)
  const refreshed = (await list(alpha,'global')).items[0]
  assert.equal(refreshed.content,edit.content)
  const remove = {...alpha, scope:a, action:'delete', confirm:true}
  await assert.rejects(call({...remove, ...shared}),/文件已变更/)
  await call({...remove, ...refreshed})
  assert.deepEqual((await list(alpha)).items,[local])
  assert.equal((await list(beta)).total,0)
})

test('范围必须明确有效，合并列表跨来源分页，拒绝批量写入', async t => {
  const {call, list} = await setup(t)
  const {scope} = await list()
  const save = {...active, scope, action:'create', kind:'long', content:'样例'}
  for (const range of [null, '', '../global', 'other', [], {}, 'constructor']) {
    await assert.rejects(call({...save, range}), /范围/)
    await assert.rejects(call({...active, action:'list', range}), /范围/)
  }
  await assert.rejects(call({...save, range:'all'}), /范围/)
  for (let i=0; i<14; i++) await call({...save, range:i<7?'workspace':'global', content:'记录'+i})
  const view = {...active, action:'list', range:'all'}
  const first = await call(view), second = await call({...view, page:2})
  assert.deepEqual([first.total, first.items.length, second.items.length], [14,12,2])
  assert.equal(new Set([...first.items, ...second.items].map(item=>item.content)).size, 14)
  assert.equal(second.items[0].range,'global')
})

test('同步管理接口通过加密 Gist 在两个目录收发，不返回凭据，校验绑定、只读及工作目录', async t => {
  const {ctx, config, canWrite, session, call, list} = await setup(t)
  const remote = {id:'aabbeeff', public:false, files:{}}
  let network = 0
  const fetchImpl = async (url, init) => {
    network++
    if (init.body) Object.assign(remote.files, JSON.parse(init.body).files)
    return Response.json(remote, {status:init.method==='POST'?201:200})
  }
  const sync = new SyncController({makeClient:opts => new GistClient({...opts,fetchImpl})})
  t.after(()=>sync.close())
  const token = 'fixture-gist-token', passphrase = 'fixture-passphrase-for-testing'
  const run = (options) => manage(ctx,config,canWrite,{range:'workspace',...options},undefined,sync)
  const other = {workspaceId:'beta'}
  const {scope} = await run({...active,action:'syncStatus'})
  const connect = {action:'syncConnect',name:'示例',create:true,binding:'',token,passphrase}
  const content = '两端保留日期偏好'
  await call({...active,scope,action:'create',kind:'user',content})
  await assert.rejects(run({...active,...connect,scope,range:'all'}))
  config.readOnly = true
  await assert.rejects(run({...active,...connect,scope}),/只读/)
  config.readOnly = false
  assert.equal(network,0)
  const status = await run({...active,...connect,scope})
  assert.equal(Object.keys(remote.files).length,1)
  const request = {...active,action:'syncRun',scope,binding:status.binding,interval:0}
  await run(request)
  const second = await run({...other, ...connect, scope:(await list(other)).scope, create:false, id:status.id})
  await run({...request,...other,scope:second.scope,binding:second.binding})
  assert.equal((await list(other)).items[0].content,content)
  for (const secret of [token,passphrase,content]) assert.ok(!JSON.stringify([status,second,remote]).includes(secret))
  const count = network
  session.cwd=join(session.cwd,'changed')
  await assert.rejects(run(request),/工作目录/)
  assert.equal(network,count)
})

test('管理接口只接受已预览的候选，允许只读预览，拒绝旧目录及外部调用定时操作', async t => {
  const {call, list, agent, session} = await setup(t)
  const {settings, scope} = await call({...active, action:'dreamStatus'})
  const run = input => call({...active, scope, ...input})
  await run({action:'create', kind:'daily', content:'[全局] 文档需要版本号'})
  await assert.rejects(run({action:'dreamTick'}), /无效/)
  agent.writable = false
  const {candidates} = await run({action:'dreamPreview'})
  assert.equal(candidates.length, 1)
  const choose = {action:'dreamRun',ids:[candidates[0].id]}
  await assert.rejects(run(choose), /只读/)
  await assert.rejects(run({action:'dreamSave', settings}), /只读/)
  agent.writable = true
  const old = session.cwd
  session.cwd = join(old, 'changed')
  await assert.rejects(run(choose), /工作目录/)
  session.cwd = old
  assert.equal((await run(choose)).saved, 1)
  const global = await list({workspaceId:'beta',range:'global'})
  assert.equal(global.items[0].content, '文档需要版本号')
  assert.equal((await list()).items[0].content, '[全局] 文档需要版本号')
})

test('定时器检查主目录和当前子目录，尊重计划、只读和插件退出，再次扫描不会重复写入', async t => {
  const {ctx, config, canWrite, agent, home, session, list} = await setup(t)
  const controller = new AbortController()
  const tick = () => sweepDreams(ctx, config, canWrite, controller.signal)
  async function prepare(cwd, content) {
    const store = new MemoryStore(cwd,home,new Date(Date.now() - 7200000))
    await store.write({target:'daily', content:'[全局] '+content})
    const {settings} = await dream(store,{action:'dreamStatus'})
    await dream(store,{action:'dreamSave',settings:{...settings,enabled:true,intervalHours:1}},()=>{})
  }
  await prepare(session.cwd,'写作附出处')
  await prepare(join(home,'b'),'英文日期用统一格式')
  // A second registration of the same directory cannot bypass plan mode.
  ctx.workspaceRegistry.list().push({id:'alias',defaultEnvironmentId:join('a','子项目'),sessionIds:[]})
  const count = async () => (await list({workspaceId:'alpha',range:'global'})).total
  config.readOnly = true
  await tick()
  assert.equal(await count(),0)
  config.readOnly = false
  agent.writable = false
  await tick()
  assert.equal(await count(),1)
  agent.writable = true
  await tick()
  await tick()
  assert.equal(await count(),2)
  await prepare(join(home,'a'),'技术文档附术语表')
  controller.abort()
  await tick()
  assert.equal(await count(),2)
})

test('向量设置按工作目录隔离，试连不写入且检查读写权限，切目录后旧配置不可提交', async t => {
  const {ctx, config, canWrite, session} = await setup(t)
  const calls = []
  const retrieval = new Retrieval({test:profile => { calls.push(profile.model); return {dimensions:3} },clear(){}})
  const run = input => manage(ctx, config, canWrite, {...active, ...input}, undefined, undefined, retrieval)
  const {scope, settings} = await run({action:'embeddingStatus'})
  const test = {scope, action:'embeddingTest', settings:{...settings,model:'fixture',enabled:true}}
  const save = {...test,action:'embeddingSave'}
  config.readOnly = true
  await assert.rejects(run(test),/只读/)
  await assert.rejects(run(save),/只读/)
  config.readOnly = false
  assert.equal((await run(test)).dimensions,3)
  assert.equal((await run({action:'embeddingStatus'})).settings.enabled,false)
  assert.equal((await run(save)).settings.enabled,true)
  session.cwd=join(session.cwd,'another')
  await assert.rejects(run(save),/工作目录/)
  await assert.rejects(run(test),/工作目录/)
  assert.equal((await run({action:'embeddingStatus'})).settings.enabled,false)
  assert.deepEqual(calls,['fixture'])
})

test('原生连接只注册 POST 管理接口，JSON 请求通过真实存储往返且响应禁止缓存', async t => {
  const {ctx, config, canWrite} = await setup(t)
  let route
  ctx.inject = (keys, mount) => {
    assert.deepEqual(keys, ['connection', 'workspaceRegistry'])
    mount(ctx)
  }
  ctx.effect = start => t.after(start())
  ctx.connection = {fetch:{register:def => { route = def; return () => { route = undefined } }}}
  installManager(ctx, config, canWrite)
  assert.equal(route.path, '/api/openclaw-memory/manage')
  assert.deepEqual(route.methods, ['POST'])
  assert.equal(route.requestBody, 'buffered')
  async function request(body, status, options = {}) {
    const init = {method:'POST', headers:{'content-type':'application/json; charset=UTF-8'}, body, ...options}
    const response = await route.fetch(new Request('https://example.invalid' + route.path, init))
    assert.equal(response.status, status)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const data = await response.json()
    if (status >= 400) assert.equal(typeof data.error, 'string')
    return data
  }
  await request(undefined, 405, {method:'GET'})
  await request('{}', 415, {headers:{'content-type':'text/plain'}})
  await request('{', 400)
  await request('{}', 413, {headers:{'content-type':'application/json', 'content-length':'20000'}})
  await request(JSON.stringify('字'.repeat(6000)), 413)
  const input = JSON.stringify({...active, action:'list'})
  const {scope} = await request(input, 200)
  const write = JSON.stringify({...active, action:'create', scope, kind:'user', content:'绿色主题'})
  assert.equal((await request(write, 200)).action, 'saved')
  assert.equal((await request(input, 200)).items[0].content, '绿色主题')
  config.readOnly = true
  await request(write, 409)
  ctx.workspaceRegistry.get = () => { throw Object.assign(new Error('内部路径 /private/data'), {code:'EACCES'}) }
  assert.doesNotMatch((await request(input, 409)).error, /private|内部路径/)
})
