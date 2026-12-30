import test from 'node:test'
import assert from 'node:assert/strict'
import { link, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isMemoryPath, localDate, MemoryStore, workspaceRoot } from '../src/store.js'

const now = new Date(2024, 2, 1, 0, 5)
const daily = 'memory/2024-03-01.md'
const long = 'MEMORY.md'

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-memory-test-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  const home = join(dir, 'dsh-home'), cwd = join(dir, 'a', '中文项目')
  const store = new MemoryStore(cwd, home, now)
  return { dir, home, cwd, store, root: store.root }
}

test('global storage is shared only within one data home and serializes writers from different projects', async t => {
  const {store,dir,home} = await fixture(t)
  const other = new MemoryStore(join(dir,'global'),home,now)
  const separate = new MemoryStore(store.cwd,join(dir,'another-home'),now)
  const shared = store.selectScope('global')
  assert.equal(shared.root,join(home,'openclaw-memory','global'))
  assert.notEqual(shared.root,other.root)
  assert.equal(shared.selectScope('workspace').root,store.root)
  assert.deepEqual(await other.snapshotScopes(),{docs:[], skipped:[]})
  assert.deepEqual(await readdir(dir),[])
  await Promise.all(Array.from({length:8},(_,i)=>
    (i%2 ? store : other).selectScope('global').write({content:'并行记录 '+i})))
  assert.equal((await other.listEntries({range:'global'})).total,8)
  assert.equal((await store.listEntries({range:'workspace'})).total,0)
  assert.deepEqual(await separate.snapshotScopes(),{docs:[],skipped:[]})
  assert.deepEqual(await readdir(shared.root),['memory'])
})

test('a linked global directory cannot expose unrelated notes or block workspace recall', async t => {
  const {store,dir} = await fixture(t)
  const outside = join(dir,'unrelated')
  await mkdir(outside)
  await writeFile(join(outside,'USER.md'),'- 外部资料')
  await store.write({target:'user',content:'项目资料'})
  const shared = store.selectScope('global')
  await symlink(outside,shared.root,process.platform==='win32'?'junction':'dir')
  await assert.rejects(shared.write({target:'user',content:'拒绝写入'}))
  assert.equal(await readFile(join(outside,'USER.md'),'utf8'),'- 外部资料')
  const {docs,skipped} = await store.snapshotScopes()
  assert.deepEqual(skipped,['global/'])
  assert.deepEqual(docs.map(d=>d.scope),['workspace'])
  assert.match(docs[0].text,/项目资料/)
  assert.doesNotMatch(JSON.stringify(docs),/外部资料/)
})

test('same-named workspaces are isolated and reads on an empty store create no files', async t => {
  const { store, dir, cwd, home, root } = await fixture(t)
  const other = new MemoryStore(join(dir, 'b', '中文项目'), home, now)
  assert.throws(() => workspaceRoot('relative', home))
  assert.equal(workspaceRoot(join(cwd, '..', '中文项目'), home), root)
  if (process.platform === 'win32') assert.equal(workspaceRoot(cwd.toUpperCase(), home), root)
  assert.notEqual(root, other.root)
  assert.equal((await store.get(long)).text, '')
  assert.deepEqual(await store.snapshot(), {docs: [], skipped: []})
  await assert.rejects(lstat(home), {code: 'ENOENT'})
  await store.write({target: 'long', content: '仅工作区 A 可见'})
  assert.equal((await other.get(long)).totalLines, 0)
  assert.equal((await new MemoryStore(cwd, home, now).get(long)).totalLines, 3)
})

test('local dates cross leap days and year boundaries, recent mode excludes older notes', async t => {
  const { store, cwd, home } = await fixture(t)
  assert.equal(localDate(new Date(2025, 0, 1), -1), '2024-12-31')
  assert.deepEqual(store.recent, [daily, 'memory/2024-02-29.md'])
  for (const day of [28, 29]) {
    await new MemoryStore(cwd, home, new Date(2024, 1, day, 23, 55)).write({content: '二月' + day})
  }
  await store.write({content: '今日进度'})
  await store.write({target: 'long', content: '项目结论'})
  await store.write({target: 'user', content: '偏好中文'})
  assert.equal((await store.get(daily, 3, 1)).text, '- [00:05] 今日进度')
  assert.deepEqual((await store.snapshot(false)).docs.map(d => d.path).sort(), [long, 'USER.md', ...store.recent].sort())
  assert.ok((await store.snapshot()).docs.some(d => d.path === 'memory/2024-02-28.md'))
})

test('idempotent writes, exact replacement and forgetting preserve unrelated entries', async t => {
  const { store } = await fixture(t)
  const first = {target: 'user', content: '默认英文', trigger: '论文；Report', importance: 8}
  assert.deepEqual(await store.write(first), {action: 'saved', path: 'USER.md', line: 3})
  assert.equal((await store.write(first)).action, 'unchanged')
  assert.equal((await store.get('USER.md', 3)).text, '- 默认英文 <!-- trigger: 论文, Report --> <!-- importance: 8 -->')
  await store.write({target: 'user', content: '先列结论'})
  await assert.rejects(store.write({target: 'user', replace: first.content, content: '先列结论'}))
  await assert.rejects(store.write({target: 'user', replace: '英文', content: '默认中文'}))
  assert.equal((await store.write({target: 'user', replace: first.content, content: '默认中文'})).action, 'updated')
  assert.equal((await store.get('USER.md', 3)).text, '- 默认中文\n- 先列结论')
  assert.equal((await store.forget({path: 'USER.md', content: '默认中文'})).action, 'removed')
  assert.equal((await store.get('USER.md', 3)).text, '- 先列结论')
  await assert.rejects(store.forget({path: 'USER.md', content: '默认中文'}))
})

test('literal timestamps in curated entries are distinct from generated daily timestamps', async t => {
  const { store } = await fixture(t)
  for (const target of ['long', 'user', 'daily']) {
    const note = {target, content: '[08:30] 开会'}
    const {path} = await store.write(note)
    assert.equal((await store.write(note)).action, 'unchanged')
    assert.equal((await store.forget({path, content: note.content})).action, 'removed')
  }
})

test('manual edits, CRLF preservation, blank-line pagination and ambiguous matches', async t => {
  const { store, root } = await fixture(t)
  await store.write({target: 'long', content: '自动保存'})
  const file = join(root, long)
  const raw = '# 手工记录\r\n\r\n* 重复正文\r\n+ 重复正文\r\n- 另一条\r\n'
  await writeFile(file, raw)
  const page = await store.get(long, 2, 1)
  assert.equal(page.text, '')
  assert.equal(page.end, 2)
  assert.equal(page.truncated, true)
  assert.equal((await store.snapshot()).docs[0].text, raw.replaceAll('\r\n', '\n'))
  await assert.rejects(store.forget({path: long, content: '重复正文'}))
  await assert.rejects(store.write({target: 'long', replace: '重复正文', content: '修改'}))
  assert.equal(await readFile(file, 'utf8'), raw)
  await store.write({target: 'long', replace: '另一条', content: '新正文'})
  assert.equal(await readFile(file, 'utf8'), raw.replace('另一条', '新正文'))
})

test('reject credential writes and redact existing secrets before line slicing and search', async t => {
  const { store, root } = await fixture(t)
  const secrets = ['api_key = example', '密码：临时口令', 'Bearer abcdefghijkl', 'sk-0123456789abcdef']
  for (const content of secrets) await assert.rejects(store.write({content}), /凭据/)
  await assert.rejects(store.write({target: 'long', content: '正常文字', trigger: secrets[0]}), /凭据/)
  await store.write({target: 'long', content: '普通内容'})
  const raw = [...secrets, '-----BEGIN PRIVATE KEY-----', 'sample-private-material', '-----END PRIVATE KEY-----', '安全行'].join('\n')
  await writeFile(join(root, long), raw)
  assert.equal((await store.get(long, 6, 1)).text, '[已隐藏疑似凭据]')
  const masked = (await store.get(long)).text
  assert.equal(masked, '[已隐藏疑似凭据]\n'.repeat(7) + '安全行')
  assert.equal((await store.snapshot()).docs[0].text, masked)
  assert.equal(await readFile(join(root, long), 'utf8'), raw)
})

test('reject traversal, Windows device names, malformed arguments and metadata', async t => {
  const { store, root } = await fixture(t)
  assert.ok(isMemoryPath('memory/手工笔记 1.md'))
  for (const path of ['../USER.md', join(root, long), 'memory\\foo.md', 'memory/a/b.md', 'memory/../x.md',
    'memory/CON.md', 'memory/lpt1.extra.md', 'memory/aux .md', 'memory/foo:stream.md', 'memory/a.md\0', null]) {
    assert.equal(isMemoryPath(path), false)
    await assert.rejects(store.get(path))
    await assert.rejects(store.forget({path, content: '正文'}))
  }
  for (const [from, lines] of [[0, 1], [1.5, 1], [1, 0], [1, 201]]) await assert.rejects(store.get(long, from, lines))
  for (const args of [{target: 'constructor'}, {content: '\n分行'}, {content: '<!-- trigger: 注入 -->'},
    {trigger: '日记'}, {target: 'long', trigger: 'a'}, {importance: 0}, {importance: 11}]) {
    await assert.rejects(store.write({content: '测试', ...args}))
  }
})

test('a directory junction cannot redirect daily reads or writes', async t => {
  const { dir, root, store } = await fixture(t)
  const outside = join(dir, 'outside')
  await mkdir(outside)
  await store.write({target: 'long', content: '安全'})
  await writeFile(join(outside, '2024-03-01.md'), 'outside')
  await symlink(outside, join(root, 'memory'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(store.get(daily))
  await assert.rejects(store.write({content: '拒绝重定向'}))
  assert.equal(await readFile(join(outside, '2024-03-01.md'), 'utf8'), 'outside')
  assert.deepEqual((await store.snapshot(false)).docs.map(d => d.path), [long])
})

test('hard links and oversized notes are skipped without disrupting readable files', async t => {
  const { dir, store, root } = await fixture(t)
  await store.write({content: '可读'})
  const outside = join(dir, 'outside.md')
  await writeFile(outside, '- 私有正文')
  await link(outside, join(root, long))
  await writeFile(join(root, 'USER.md'), Buffer.alloc(256 * 1024 + 1))
  await assert.rejects(store.get(long))
  await assert.rejects(store.write({target: 'long', content: '拒绝覆盖链接'}))
  await assert.rejects(store.get('USER.md'))
  const {docs, skipped} = await store.snapshot()
  assert.deepEqual(docs.map(d => d.path), [daily])
  assert.deepEqual(skipped.sort(), [long, 'USER.md'])
  assert.equal(await readFile(outside, 'utf8'), '- 私有正文')
})

test('parallel writers serialize without lost updates or stale locks', async t => {
  const { store, cwd, home, root } = await fixture(t)
  const other = new MemoryStore(cwd, home, now)
  const notes = Array.from({length: 12}, (_, i) => '条目 ' + (i % 8))
  const results = await Promise.all(notes.map((content, i) => (i % 2 ? store : other).write({content})))
  assert.equal(results.filter(r => r.action === 'saved').length, 8)
  assert.equal(results.filter(r => r.action === 'unchanged').length, 4)
  await assert.rejects(store.write({content: '已取消'}, AbortSignal.abort()))
  const rows = (await store.get(daily, 3)).text.split('\n').map(row => row.replace('- [00:05] ', ''))
  assert.deepEqual(rows.sort(), [...new Set(notes)].sort())
  assert.deepEqual(await readdir(root), ['memory'])
  assert.deepEqual(await readdir(join(root, 'memory')), ['2024-03-01.md'])
})
