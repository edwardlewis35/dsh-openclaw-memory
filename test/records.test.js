import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryStore } from '../src/store.js'

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-records-test-'))
  t.after(() => rm(home, {recursive:true, force:true, maxRetries:3}))
  return new MemoryStore(join(home, 'workspace'), home, new Date(2026, 11, 30, 9, 5))
}

test('manager counts, paging, filtering and mixed-language substring search', async t => {
  const store = await fixture(t)
  assert.deepEqual(await store.listEntries(), {
    items:[], total:0, page:1, pages:1, counts:{all:0, user:0, long:0, daily:0}, skipped:[],
  })
  await store.write({target:'user', content:'默认中文', trigger:'Deploy, 发布流程', importance:8})
  await store.write({target:'long', content:'旧记录'})
  await store.write({target:'long', content:'新记录'})
  const {path} = await store.write({content:'测试中文'})
  const old = 'memory/2025-01-01.md'
  await writeFile(join(store.root, old), Array.from({length:10}, (_, i) => '- 笔记 ' + i).join('\n'))
  const first = await store.listEntries()
  assert.equal(first.items.length, 12)
  assert.equal(first.pages, 2)
  assert.deepEqual(first.counts, {all:14, user:1, long:2, daily:11})
  const last = await store.listEntries({page:50})
  assert.equal(last.page, 2)
  assert.deepEqual(last.items.map(x => x.content), ['笔记 1', '笔记 0'])
  assert.deepEqual((await store.listEntries({kind:'long'})).items.map(x => x.content), ['新记录', '旧记录'])
  const recent = await store.listEntries({query:'中文', kind:'daily'})
  assert.deepEqual(recent.counts, {all:2, user:1, long:0, daily:1})
  assert.equal(recent.total, 1)
  assert.equal(recent.items[0].time, '09:05')
  assert.equal(recent.items[0].path, path)
  assert.equal((await store.listEntries({query:'2025-01-01 笔记'})).total, 10)
  const hit = await store.listEntries({query:'USER.md 中文 ploy 发布 8'})
  assert.deepEqual(hit.items, [{
    path:'USER.md', kind:'user', line:3, content:'默认中文', time:'', trigger:'Deploy, 发布流程',
    importance:8, editable:true, revision:createHash('sha256').update(await readFile(join(store.root, 'USER.md'))).digest('hex'),
  }])
})

test('edit and delete an old manual daily bullet without rewriting adjacent lines', async t => {
  const store = await fixture(t)
  await store.write({content:'今天'})
  const path = 'memory/2024-01-02.md', file = join(store.root, path)
  const raw = '# 手写\r\n试验结果\n\n*   [12:34]   日记正文 <!-- importance: 9 -->\r\n+ 保留'
  await writeFile(file, raw)
  const [old] = (await store.listEntries({query:'日记正文'})).items
  assert.equal(old.line, 4)
  assert.equal(old.time, '12:34')
  await assert.rejects(store.changeEntry({...old, action:'edit', trigger:'触发词'}))
  await assert.rejects(store.changeEntry({...old, action:'edit', content:'保留'}))
  const result = await store.changeEntry({action:'edit', path, line:4, revision:old.revision, content:'更新结果'})
  assert.deepEqual(result, {path, line:4, action:'updated'})
  assert.equal(await readFile(file, 'utf8'), raw.replace('日记正文', '更新结果'))
  await assert.rejects(store.changeEntry({...old, action:'delete'}), /刷新/)
  const [updated] = (await store.listEntries({query:'更新结果'})).items
  await store.changeEntry({...updated, action:'delete'})
  assert.equal(await readFile(file, 'utf8'), '# 手写\r\n试验结果\n\n+ 保留')
})

test('metadata changes, explicit clearing, no-op and stale manual-edit rejection', async t => {
  const store = await fixture(t)
  await store.write({target:'long', content:'发布记录', trigger:'发布', importance:3})
  const current = async () => (await store.listEntries()).items[0]
  const first = await current()
  assert.equal((await store.changeEntry({...first, action:'edit'})).action, 'unchanged')
  await store.changeEntry({...first, action:'edit', trigger:'部署；上线', importance:10})
  const second = await current()
  assert.equal(second.trigger, '部署, 上线')
  assert.equal(second.importance, 10)
  await store.changeEntry({...second, action:'edit', trigger:'', importance:null})
  const third = await current()
  assert.equal((await store.get('MEMORY.md', 3)).text, '- 发布记录')
  await appendFile(join(store.root, 'MEMORY.md'), '- 人工编辑\n')
  await assert.rejects(store.changeEntry({...third, action:'delete'}), /刷新/)
  assert.equal((await store.get('MEMORY.md', 3)).text, '- 发布记录\n- 人工编辑')
})

test('redacted, multiline and code rows cannot be edited even with valid revisions', async t => {
  const store = await fixture(t)
  const {path} = await store.write({target:'user', content:'安全正文'})
  const file = join(store.root, path)
  const raw = ['# 标题', '手写说明', '- 多行项目', '  续行', '- 密码：private-value',
    '-----BEGIN PRIVATE KEY-----', '- hidden-material', '-----END PRIVATE KEY-----',
    '~~~md', '- 代码示例', '~~~', '- 安全正文'].join('\n')
  await writeFile(file, raw)
  const list = await store.listEntries()
  assert.doesNotMatch(JSON.stringify(list), /private-value|hidden-material|代码示例/)
  assert.equal((await store.listEntries({query:'private-value'})).total, 0)
  const [safe] = list.items.filter(x => x.editable)
  assert.equal(safe.content, '安全正文')
  for (const line of [1, 2, 3, 4, 5, 6, 7, 10, 13]) {
    await assert.rejects(store.changeEntry({...safe, line, action:'delete'}))
    await assert.rejects(store.changeEntry({...safe, line, action:'edit', content:'替换'}))
  }
  assert.equal(await readFile(file, 'utf8'), raw)
  await store.changeEntry({...safe, action:'edit', content:'已更新'})
  assert.equal(await readFile(file, 'utf8'), raw.replace('安全正文', '已更新'))
})

test('manager validates input and concurrent edits to the same revision allow only one winner', async t => {
  const store = await fixture(t)
  await store.write({target:'long', content:'原文'})
  const [item] = (await store.listEntries()).items
  for (const args of [{kind:'__proto__'}, {page:0}, {page:1.1}, {query:{}}, {query:'字'.repeat(513)}]) {
    await assert.rejects(store.listEntries(args))
  }
  for (const invalid of [{path:'../USER.md'}, {action:'rename'}, {line:0}, {line:'3'}, {revision:[]},
    {revision:'0'.repeat(64)}, {trigger:'x'}, {importance:11}, {content:'两\n行'}, {content:'密码=example'}]) {
    await assert.rejects(store.changeEntry({...item, action:'edit', ...invalid}))
  }
  await assert.rejects(store.changeEntry({...item, action:'delete'}, AbortSignal.abort()))
  const outcomes = await Promise.allSettled(['甲', '乙'].map(content => store.changeEntry({...item, action:'edit', content})))
  assert.equal(outcomes.filter(x => x.status === 'fulfilled').length, 1)
  assert.match((await store.get('MEMORY.md', 3)).text, /^- [甲乙]$/)
})
