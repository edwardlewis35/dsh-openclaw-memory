import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryStore } from '../src/store.js'
import { SyncController } from '../src/sync.js'

const credentials = {token:'test-token-only', passphrase:'synthetic test phrase'}
const gistId = '1234abcd1234abcd1234abcd1234abcd'

// Emulate GitHub PATCH, which replaces just the supplied file. Encryption
// and HTTP are tested separately. Clones avoid sharing state across clients.
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-sync-'))
  const remote = {files:new Map(), writes:0}
  const controllers = []
  t.after(async () => {
    for (const controller of controllers) controller.close()
    await rm(root, {recursive:true, force:true, maxRetries:3})
  })
  function makeClient({token,passphrase}) {
    if (token !== credentials.token || passphrase !== credentials.passphrase) throw new Error('未解锁')
    return {
      async create() { return gistId },
      async read(id) {
        assert.equal(id, gistId)
        return structuredClone(remote.files)
      },
      async write(id, device, value) {
        assert.equal(id, gistId)
        if (remote.onWrite) await remote.onWrite()
        remote.files.set(device, structuredClone(value))
        remote.writes++
      }
    }
  }
  function device(folder, name = '', project = folder) {
    const home = join(root, folder)
    const store = new MemoryStore(join(home, project), home).selectScope(name ? 'workspace' : 'global')
    const controller = new SyncController({makeClient})
    controllers.push(controller)
    const endpoint = {
      store, controller, binding:'',
      call:(action, params = {}, guard = () => {}) => controller.run(store,
        {action, binding:endpoint.binding, ...params}, guard, new AbortController().signal),
      async connect(create = false) {
        const info = await endpoint.call('syncConnect', {...credentials, create, id:create ? '' : gistId, name})
        endpoint.binding = info.binding
        assert.equal(info.id, gistId)
        assert.ok(info.unlocked && endpoint.binding)
        return info
      },
      sync:(params, guard) => endpoint.call('syncRun', {interval:0, ...params}, guard),
      status:() => endpoint.call('syncStatus'),
      disk:() => readFile(join(store.root,'.gist-sync','state.json'), 'utf8'),
      add:(content, replace) => store.write({target:'user',content,replace}),
      remove:content => store.forget({path:'USER.md',content}),
      async check(...expected) {
        const rows = (await store.syncEntries()).map(e => e.row).sort()
        assert.deepEqual(rows, expected.map(text => '- ' + text).sort())
      }
    }
    return endpoint
  }
  return {remote,device,a:device('a'),b:device('b')}
}

test('关联不上传，首次手动同步合并两端已有笔记，后续同步幂等且本地状态无正文和密钥', async t => {
  const {remote,a,b} = await fixture(t)
  await a.add('仅甲端已有')
  await b.add('仅乙端已有')
  await a.connect(true)
  assert.equal(remote.files.size,0)
  await a.sync()
  await b.connect()
  await b.check('仅乙端已有')
  assert.equal(remote.writes,1)
  await b.sync()
  await a.sync()
  await a.check('仅甲端已有','仅乙端已有')
  await b.check('仅甲端已有','仅乙端已有')
  const writes = remote.writes
  await a.sync()
  await b.sync()
  assert.equal(remote.writes,writes)
  for (const d of [a,b]) {
    const status = await d.status()
    assert.ok(status.last)
    const local = await d.disk() + JSON.stringify(status)
    for (const value of [...Object.values(credentials),'仅甲端已有','仅乙端已有'])
      assert.equal(local.includes(value),false)
  }
})

test('多端离线编辑保留不同的新内容，删除传播后旧设备不会复活已删除记录', async t => {
  const {device,a,b} = await fixture(t)
  const c = device('c')
  await a.add('共同原文')
  await a.add('将被删除')
  await a.connect(true)
  await a.sync()
  for (const d of [b,c]) { await d.connect(); await d.sync() }
  await a.add('甲改写','共同原文')
  await a.remove('将被删除')
  await b.add('乙改写','共同原文')
  await b.add('乙新增')
  await a.sync()
  await b.sync()
  await c.add('丙离线新增')
  await c.sync()
  for (const d of [a,b,c]) {
    await d.sync()
    await d.check('甲改写','乙改写','乙新增','丙离线新增')
  }
  await b.add('将被删除')
  await b.sync()
  await c.sync()
  await c.check('甲改写','乙改写','乙新增','丙离线新增','将被删除')
})

test('同一 Gist 内全局与不同工作区独立，路径不同的相同项目按同步名匹配', async t => {
  const {device,a,b} = await fixture(t)
  const left = device('a','共享项目','资料库')
  const right = device('b','共享项目','projects/demo')
  const other = device('b','另一个项目','another')
  await a.connect(true)
  await a.add('共享偏好')
  await a.sync()
  await left.connect()
  await left.add('项目约定')
  await left.sync()
  for (const d of [b,right,other]) { await d.connect(); await d.sync() }
  await b.check('共享偏好')
  await right.check('项目约定')
  await other.check()
  await right.remove('项目约定')
  await right.sync()
  await left.sync()
  await left.check()
  await a.sync()
  await a.check('共享偏好')
})

test('断网、权限变化与本地并发修改后保留待同步变更，重试时重新合并', async t => {
  const {a,b,remote} = await fixture(t)
  await a.connect(true)
  await a.add('待同步')
  const original = await a.disk()
  await assert.rejects(a.sync({}, () => { throw new Error('只读') }),/只读/)
  assert.equal(remote.writes,0)
  remote.onWrite = async () => { throw new Error('断网') }
  await assert.rejects(a.sync())
  assert.equal(await a.disk(),original)
  await a.check('待同步')
  remote.onWrite = () => a.add('同步过程中新增')
  await assert.rejects(a.sync())
  assert.equal(await a.disk(),original)
  await a.check('待同步','同步过程中新增')
  remote.onWrite = undefined
  await a.sync()
  await b.connect()
  await b.sync()
  await b.check('待同步','同步过程中新增')
})

test('同步期间撤销删除时，已到达远端的变更可在重试时反向合并', async t => {
  const {a,b,remote} = await fixture(t)
  await a.connect(true)
  await a.add('需要保留的笔记')
  await a.sync()
  await b.connect()
  await b.sync()
  await a.remove('需要保留的笔记')
  remote.onWrite = () => a.add('需要保留的笔记')
  await assert.rejects(a.sync(),/已变化/)
  remote.onWrite = undefined
  await a.sync()
  await b.sync()
  for (const d of [a,b]) await d.check('需要保留的笔记')
})

test('本地文件丢失、变为复杂段落或绑定被改变时不会自动覆盖远端', async t => {
  const {a,remote} = await fixture(t)
  await a.connect(true)
  await a.add('不会误删')
  await a.sync()
  const writes = remote.writes
  const file = join(a.store.root,'USER.md')
  await writeFile(file,'- 不会误删\n  手工加的说明\n')
  await assert.rejects(a.sync(),/多行/)
  await unlink(file)
  await assert.rejects(a.sync(),/缺失/)
  const data=JSON.parse(await a.disk())
  data.id='aa55'
  await writeFile(join(a.store.root,'.gist-sync','state.json'),JSON.stringify(data))
  await assert.rejects(a.sync(),/重新解锁/)
  assert.equal((await a.status()).unlocked,false)
  assert.equal(remote.writes,writes)
})

test('两台设备读取同一版本后同时上传，各自写独立文件并在下一轮收敛', {timeout:8000}, async t => {
  const {a,b,remote} = await fixture(t)
  await a.connect(true)
  await b.connect()
  await a.add('甲同时提交')
  await b.add('乙同时提交')
  let release, waiting = 0
  const barrier = new Promise(resolve => { release = resolve })
  remote.onWrite = async () => {
    if (++waiting === 2) release()
    await barrier
  }
  await Promise.all([a.sync(),b.sync()])
  remote.onWrite = undefined
  assert.equal(remote.files.size,2)
  await Promise.all([a.sync(),b.sync()])
  for (const d of [a,b]) await d.check('甲同时提交','乙同时提交')
})

test('远端回退、遗漏设备文件或导入异常路径时拒绝覆盖本地和推进同步状态', async t => {
  const {a,b,remote} = await fixture(t)
  await a.connect(true)
  await a.add('最初')
  await a.sync()
  const previous = structuredClone(remote.files)
  await a.add('新的')
  await a.sync()
  await b.connect()
  await b.sync()
  const current = structuredClone(remote.files)
  const broken = structuredClone(current)
  broken.get(a.binding).ops[0].path = '../outside.md'
  await b.add('待上传')
  const state = await b.disk(), writes = remote.writes
  for (const files of [previous,new Map(),broken]) {
    remote.files = files
    await assert.rejects(b.sync())
    await b.check('最初','新的','待上传')
    assert.equal(await b.disk(),state)
    assert.equal(remote.writes,writes)
  }
  remote.files = current
  await b.sync()
  await a.sync()
  await a.check('最初','新的','待上传')
})

test('锁定和重启不保留凭证，断开需要确认且不删除任一端记忆', async t => {
  const {device,a,b,remote} = await fixture(t)
  await a.connect(true)
  await a.add('保留笔记')
  await a.sync({interval:5})
  const locked = await a.call('syncLock')
  assert.equal(locked.unlocked,false)
  assert.equal(locked.interval,0)
  await assert.rejects(a.sync())
  await a.sync(credentials)
  a.controller.close()
  const again = device('a')
  const state = await again.status()
  assert.equal(state.unlocked,false)
  assert.equal(state.binding,a.binding)
  again.binding = state.binding
  await assert.rejects(again.call('syncDisconnect'))
  await assert.rejects(again.call('syncDisconnect',{binding:'stale',confirm:true}))
  const files = structuredClone(remote.files)
  const result = await again.call('syncDisconnect',{confirm:true})
  assert.equal(result.binding,'')
  assert.deepEqual(remote.files,files)
  await again.check('保留笔记')
  await b.connect()
  await b.sync()
  await b.check('保留笔记')
})

test('定时同步按设置运行，遇到只读模式暂停并提示，锁定后不会继续传输', async t => {
  const {a,b,remote} = await fixture(t)
  const timers = new Map()
  t.mock.method(globalThis, 'setInterval', (tick, ms) => {
    const timer = {tick, ms}
    timers.set(timer, tick)
    return timer
  })
  t.mock.method(globalThis, 'clearInterval', timer => timers.delete(timer))
  let writable = true
  const guard = () => { if (!writable) throw new Error('只读模式') }
  await a.connect(true)
  await b.connect()
  await a.sync({interval:15},guard)
  assert.equal(timers.size,1)
  const [first] = timers.keys()
  assert.equal(first.ms,15 * 60000)
  await a.add('稍后上传')
  await first.tick()
  await b.sync()
  await b.check('稍后上传')
  assert.equal(timers.size,1)
  const [next] = timers.keys()
  writable = false
  await a.add('禁止上传')
  const writes = remote.writes
  await next.tick()
  const state = await a.status()
  assert.equal(state.interval,0)
  assert.ok(state.problem)
  assert.equal(timers.size,0)
  assert.equal(remote.writes,writes)
  writable = true
  await a.call('syncLock')
  await next.tick()
  assert.equal(remote.writes,writes)
})
