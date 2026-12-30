import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, writeFile, readdir, link, symlink, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryStore, validateSyncEntry } from '../src/store.js'

const daily = 'memory/2024-02-29.md'
const entry = (row, path = 'USER.md') => ({path, row})
async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-sync-store-'))
  t.after(() => rm(home, {recursive:true, force:true, maxRetries:3}))
  const store = new MemoryStore(join(home, '项目'), home)
  return {home, store, file:path => join(store.root, path)}
}

test('同步只接受有效日期、独立列表行和合法元数据', () => {
  const ok = entry('*   [13:24]   今天进度 <!-- importance: 8 -->', daily)
  assert.deepEqual(validateSyncEntry(ok), ok)
  for (const path of ['../USER.md', 'memory/2023-02-29.md', 'memory/2024-13-01.md',
    'memory/手写.md', 'memory\\2024-01-01.md', 'USER.md:stream', 'global/USER.md', null])
    assert.throws(() => validateSyncEntry(entry('- 正文', path)))
  for (const row of ['普通段落', '- ', '- 正文\n- 另一条', '- 写入\r正文', '- A\u200bB',
    '- <span hidden>内容</span>', '- 正文 <!-- 隐藏 -->', '- 备注 <!-- importance: 12 -->',
    '- 密码：123', '- token=example', '- Bearer abcdefghijk', '- [已隐藏疑似凭据]',
    '- 正文 <!-- trigger: secret=abc -->', '- ' + '长'.repeat(801)]) {
    assert.throws(() => validateSyncEntry(entry(row)))
  }
  assert.throws(() => validateSyncEntry(entry('- [26:79] 日记', daily)))
  assert.throws(() => validateSyncEntry(entry('- 日记 <!-- trigger: 工作 -->', daily)))
})

test('首次同步保留日记时间及标签，重复项按原行去重，全局与工作区互不干扰', async t => {
  const {store, file} = await fixture(t)
  const user = entry('- 中文 <!-- trigger: 回复, 邮件 --> <!-- importance: 9 -->')
  const journal = entry('+ [19:40] 晚上完成', daily)
  const shared = store.selectScope('global')
  assert.deepEqual(await store.syncEntries(), [])
  await store.applySync([], [journal, user, user])
  assert.deepEqual(await store.syncEntries(), [user, journal])
  assert.equal(await readFile(file(daily), 'utf8'), '# 2024-02-29\n\n' + journal.row + '\n')
  await store.applySync([user, journal], [journal, user])
  assert.deepEqual(await shared.syncEntries(), [])
  await shared.applySync([], [user])
  await store.applySync([journal, user], [journal])
  assert.deepEqual(await shared.syncEntries(), [user])
  assert.deepEqual(await store.syncEntries(), [journal])
})

test('保留手写段落、重复行和 CRLF，跳过凭据、代码、注释及非日期文件，备份不参与扫描', async t => {
  const {store, file} = await fixture(t)
  await store.prepare(true, true)
  const manual = ['# 标题','说明','- 多行','  续行','','~~~','- 示例','~~~','<!--','- 隐藏','-->',
    '- api_key = abc','- <script>危险</script>', '','- 保留','- 移除','- 保留','- 移除',''].join('\r\n')
  await writeFile(file('USER.md'), manual)
  await writeFile(file('memory/手写.md'), '- 不上传')
  const before = await store.syncEntries()
  assert.deepEqual(before, [entry('- 保留'), entry('- 移除')])
  await store.applySync(before, [entry('- 新增'), entry('- 保留')])
  assert.equal(await readFile(file('USER.md'), 'utf8'), manual.replaceAll('- 移除\r\n', '') + '- 新增\r\n')
  const [backup] = await readdir(file('.sync-backups'))
  assert.equal(await readFile(file(join('.sync-backups', backup, 'USER.md')), 'utf8'), manual)
  assert.deepEqual((await store.snapshot()).docs.map(d => d.path).sort(), ['USER.md', 'memory/手写.md'])
  assert.deepEqual(await store.syncEntries(), [entry('- 保留'), entry('- 新增')])
})

test('旧快照、取消、不可安全追加和非法目标均在写入前拒绝', async t => {
  const {store, file} = await fixture(t)
  await store.write({target:'user', content:'基础'})
  const before = await store.syncEntries()
  await store.write({target:'user', content:'并行'})
  await assert.rejects(store.applySync(before, []), /变化/)
  const current = await store.syncEntries()
  await assert.rejects(store.applySync(current, [], AbortSignal.abort()), {name:'AbortError'})
  await assert.rejects(store.applySync(current, [entry('- 正文', '../USER.md')]))
  await writeFile(file('MEMORY.md'), '# 说明\n~~~\n- 手写')
  await assert.rejects(store.applySync(current, [entry('- 新增', 'MEMORY.md')]), /手写/)
  assert.deepEqual(await store.syncEntries(), current)
})

test('超大文件、编码错误、硬链接和目录链接均中止同步', async t => {
  const {home, store, file} = await fixture(t)
  await store.prepare(false, true)
  const local = file('USER.md')
  await writeFile(local, Buffer.alloc(256 * 1024 + 1))
  await assert.rejects(store.syncEntries())
  await writeFile(local, Buffer.from([0xff,0xff]))
  await assert.rejects(store.syncEntries())
  await writeFile(local, '- 不能上传')
  await link(local, join(home, 'external.md'))
  await assert.rejects(store.syncEntries())
  await assert.rejects(store.applySync([], [entry('- 不可覆盖')]))
  await rm(local)
  await mkdir(join(home, 'outside'))
  await symlink(join(home, 'outside'), file('memory'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(store.syncEntries())
  await assert.rejects(store.applySync([], [entry('- 不可写入', daily)]))
  assert.deepEqual(await readdir(join(home, 'outside')), [])
})
