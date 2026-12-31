import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, readdir, rm, link } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryStore } from '../src/store.js'
import { dream } from '../src/dream.js'

const defaults = {enabled:false, intervalHours:24, lookbackDays:14, minDays:2, minImportance:8}
const ok = () => {}
const denied = () => { throw new Error('写入已暂停') }
const preview = store => dream(store, {action:'dreamPreview'}, denied)
const status = store => dream(store, {action:'dreamStatus'}, denied)
const save = (store, options) => dream(store, {action:'dreamSave', settings:{...defaults, ...options}}, ok)
const tick = (store, guard = ok) => dream(store, {action:'dreamTick'}, guard)
const run = (store, ids, guard = ok, signal) => dream(store, {action:'dreamRun', ids}, guard, signal)
async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-dream-'))
  t.after(() => rm(home, {recursive:true, force:true, maxRetries:3}))
  const at = (hours = 0, cwd = 'workspace') =>
    new MemoryStore(join(home, cwd), home, new Date(2024, 2, 1, 8 + hours, 5))
  const store = at(), global = store.selectScope('global')
  return {home, store, at, global, state:join(store.root, '.dream.json')}
}

test('梦境默认关闭，状态、预览和未到期的轮询不写盘、不加锁、不扫描日记', async t => {
  const {home, store, at, state} = await fixture(t)
  const first = await status(store)
  assert.deepEqual(first, {settings:defaults, lastRunAt:null, nextRunAt:null, saved:0})
  assert.deepEqual(await tick(store, denied), first)
  assert.deepEqual((await preview(store)).candidates, [])
  assert.deepEqual(await readdir(home), [])
  const configured = await save(store, {enabled:true, intervalHours:3})
  assert.equal(configured.nextRunAt, at(3).now.toISOString())
  const before = await readFile(state, 'utf8')
  await writeFile(join(store.root, '.write.lock'), '')
  await writeFile(join(store.root, 'memory'), 'unavailable')
  assert.deepEqual(await tick(at(2), denied), configured)
  assert.equal(await readFile(state, 'utf8'), before)
  await assert.rejects(preview(store))
})

test('只整理窗口内当前工作区日记，按自然日去重，保留最新正文和最高重要度', async t => {
  const {store, global, at} = await fixture(t)
  await store.write({content:'默认使用 TypeScript', importance:4})
  await store.write({content:'默认使用  typescript'})
  await at(-24).write({content:'默认使用 ＴｙｐｅＳｃｒｉｐｔ', importance:7})
  await store.write({content:'默认使用中文', importance:8})
  await store.write({content:'[全局] 回复附带验证结果'})
  await store.write({content:'同日重复'})
  await store.write({content:'同日  重复'})
  await store.write({content:'同日 重复'})
  await store.write({target:'long', content:'项目的长期约定', importance:10})
  await store.write({target:'user', content:'[全局] 工作区偏好'})
  await at(-24 * 14).write({content:'[全局] 超窗记录'})
  await at(24).write({content:'[全局] 未来记录'})
  await at(0, 'other').write({content:'[全局] 其他工作区日记'})
  await global.write({content:'[全局] 全局日记'})
  await writeFile(join(store.root, 'memory', 'other.md'), '- [全局] 自定义文件\n')
  const {candidates, total} = await preview(store)
  assert.equal(total, 3)
  const [marked, repeated, high] = candidates
  assert.equal(marked.content, '回复附带验证结果')
  assert.equal(marked.importance, null)
  assert.deepEqual(repeated.dates, ['2024-03-01', '2024-02-29'])
  assert.equal(repeated.days, 2)
  assert.equal(repeated.content, '默认使用 TypeScript')
  assert.equal(repeated.importance, 7)
  assert.equal(high.content, '默认使用中文')
  assert.equal((await global.get('MEMORY.md')).text, '')
  await save(store, {lookbackDays:1, minImportance:9})
  assert.deepEqual((await preview(store)).candidates.map(x => x.content), [marked.content])
})

test('过滤凭据、临时状态、私密内容、代码、注释、多行和非法行，显式标记也不能绕过', async t => {
  const {store, state, global} = await fixture(t)
  await store.prepare(true, true)
  await writeFile(join(store.root, store.recent[0]), [
    '# 工作日记', '~~~', '- [全局] 代码块', '~~~', '<!--', '- [全局] 备注', '-->',
    '- [全局] 多行', '  不可编辑', '', '- [全局] password = sample', '- [全局] 私密内容',
    '- [全局] 暂时保持', '- [全局] 仅限本项目', '- [全局] 我不希望你保存密码',
    '- [全局] 请联系 demo@example.invalid', '- [全局] C:\\Users\\demo', '- [全局] TODO one',
    '- [全局] 192.168.1.1', '- [全局] 13800000000', '- [全局] 行\u200b分隔符',
    '- [26:75] [全局] 时间错误', '- [全局] <tag>', '- [全局] 进度汇报', '- [全局] 待确认',
    '- [全局] 不要共享', '- [全局] 禁止放入全局记忆', '- [全局] 请勿共享', '- [全局] local only',
    '- [全局] ', '- [全局] 可共享的决定', ''
  ].join('\r\n'))
  const {candidates} = await preview(store)
  assert.deepEqual(candidates.map(x => x.content), ['可共享的决定'])
  await assert.rejects(readFile(state), {code:'ENOENT'})
  assert.equal(await global.prepare(false), false)
})

test('手动执行仅写选中的条目，复用全局长期记忆，保留日记，不向 Gist 或检索泄露整理记录', async t => {
  const {store, global, state} = await fixture(t)
  const {path} = await store.write({content:'[全局] 已知偏好'})
  await store.write({content:'[全局] 已知事实'})
  await store.write({content:'[全局] 回复用中文', importance:9})
  await store.write({content:'[全局] 测试写注释'})
  await global.write({target:'user', content:'已知偏好'})
  await global.write({target:'long', content:'已知事实'})
  const before = await readFile(join(store.root, path), 'utf8')
  const source = await store.syncEntries()
  const {candidates} = await preview(store)
  assert.deepEqual(candidates.map(x => x.content), ['回复用中文', '测试写注释'])
  const result = await run(store, [candidates[0].id])
  assert.equal(result.saved, 1)
  assert.equal(result.nextRunAt, null)
  assert.equal(result.lastRunAt, store.now.toISOString())
  assert.deepEqual(result.candidates, candidates.slice(1))
  assert.equal((await global.get('MEMORY.md')).text, '# 长期记忆\n\n- 已知事实\n- 回复用中文 <!-- importance: 9 -->')
  assert.equal(await readFile(join(store.root, path), 'utf8'), before)
  assert.deepEqual(await store.syncEntries(), source)
  assert.deepEqual((await store.snapshot()).docs.map(doc => doc.path), [path])
  assert.doesNotMatch(await readFile(state, 'utf8'), /中文|注释/)
  await global.forget({path:'MEMORY.md', content:'回复用中文'})
  assert.deepEqual((await preview(store)).candidates, candidates.slice(1))
})

test('失效或跨工作区的预览、重复 ID、空选和越权提交均拒绝，不写入部分结果', async t => {
  const {store, global, at} = await fixture(t)
  const other = at(0, 'other')
  for (const notebook of [store, other]) {
    await notebook.write({content:'[全局] 记录甲'})
    await notebook.write({content:'[全局] 记录乙'})
  }
  const ids = (await preview(store)).candidates.map(x => x.id)
  for (const invalid of [undefined, [], [ids[0], ids[0]], ['fake'], [null], ids[0]])
    await assert.rejects(run(store, invalid), /选择/)
  await assert.rejects(run(other, ids), /重新预览/)
  await assert.rejects(run(store, ids, denied), /暂停/)
  await assert.rejects(run(store, ids, ok, AbortSignal.abort()), {name:'AbortError'})
  let checks = 0
  await assert.rejects(run(store, ids, () => { if (++checks === 3) denied() }), /暂停/)
  await store.write({replace:'[全局] 记录甲', content:'[全局] 已修改'})
  await assert.rejects(run(store, ids), /重新预览/)
  assert.equal((await global.get('MEMORY.md')).text, '')
  assert.equal((await status(store)).lastRunAt, null)
  await assert.rejects(status(global))
})

test('跨进程周期可恢复，到期只执行一次，手动整理、修改间隔和停用都更新下次时间', async t => {
  const {store, at, global} = await fixture(t)
  await store.write({content:'[全局] 首选简洁表达'})
  await save(store, {enabled:true, intervalHours:3})
  assert.equal((await status(at(1))).nextRunAt, at(3).now.toISOString())
  assert.equal((await status(at(0, 'other'))).settings.enabled, false)
  await assert.rejects(tick(at(3), denied), /暂停/)
  const outcomes = await Promise.all([tick(at(3)), tick(at(3)), tick(at(3))])
  assert.equal(outcomes.reduce((count, x) => count + x.saved, 0), 1)
  assert.equal((await status(at(4))).nextRunAt, at(6).now.toISOString())
  await at(4).write({content:'[全局] 保持兼容'})
  const {candidates} = await preview(at(4))
  assert.equal((await run(at(4), [candidates[0].id])).nextRunAt, at(7).now.toISOString())
  assert.equal((await save(at(5), {enabled:true, intervalHours:5})).nextRunAt, at(10).now.toISOString())
  assert.equal((await save(at(6), {enabled:true, intervalHours:5, minImportance:9})).nextRunAt, at(10).now.toISOString())
  assert.equal((await tick(at(10))).saved, 0)
  assert.equal((await status(at(10))).nextRunAt, at(15).now.toISOString())
  await save(at(11), {enabled:false})
  await at(12).write({content:'[全局] 不再自动处理'})
  assert.equal((await tick(at(16), denied)).nextRunAt, null)
  assert.equal((await global.listEntries()).total, 2)
})

test('两个工作区同时到期，全局按规范化正文去重，后续删除不会被另一工作区恢复', async t => {
  const {store, at, global} = await fixture(t)
  await global.prepare(false, true)
  const file = join(global.root, 'MEMORY.md')
  const original = '# 测试\r\n一段文字\n另一段'
  await writeFile(file, original)
  for (const scope of ['workspace', 'other']) {
    const notebook = at(0, scope)
    await save(notebook, {enabled:true, intervalHours:1})
    await notebook.write({content:scope === 'workspace' ? '[全局] 使用 YAML' : '[全局] 使用 yaml'})
  }
  const results = await Promise.all([tick(at(1)), tick(at(1, 'other'))])
  assert.equal(results.reduce((count, x) => count + x.saved, 0), 1)
  const raw = await readFile(file, 'utf8')
  assert.ok(raw.startsWith(original))
  assert.match(raw.slice(original.length), /^\r\n- 使用 yaml\r\n$/i)
  assert.equal((await preview(store)).total, 0)
  await global.forget({path:'MEMORY.md', content:raw.split('- ').at(-1).trim()})
  for (const scope of ['workspace', 'other']) {
    assert.equal((await preview(at(2, scope))).total, 0)
    assert.equal((await tick(at(2, scope))).saved, 0)
  }
  assert.doesNotMatch(await readFile(file, 'utf8'), /yaml/i)
  const third = at(0, 'third')
  await third.write({content:'[全局] 使用 YAML'})
  assert.equal((await preview(third)).total, 1)
})

test('每批最多 50 条，提交后补入剩余候选，编辑已整理的全局记忆不会恢复旧版本', async t => {
  const {store, global} = await fixture(t)
  await store.prepare(true, true)
  await writeFile(join(store.root, store.recent[0]),
    Array.from({length:52}, (_, i) => '- [全局] 记忆 ' + i).join('\n'))
  const {total, candidates} = await preview(store)
  assert.equal(total, 52)
  assert.equal(candidates.length, 50)
  const next = await run(store, candidates.map(x => x.id))
  assert.equal(next.saved, 50)
  assert.equal(next.total, 2)
  assert.deepEqual(next.candidates.map(x => x.content), ['记忆 50', '记忆 51'])
  await global.write({target:'long', replace:'记忆 0', content:'替代内容'})
  assert.deepEqual(await preview(store), {...next, saved:0})
})

test('配置、文件安全及提交失败不会推进周期或泄漏输入', async t => {
  const {store, home, state, global} = await fixture(t)
  for (const settings of [{enabled:1}, {intervalHours:0}, {intervalHours:721}, {minImportance:11},
    {lookbackDays:91}, {minDays:'2'}, {minDays:1}, {minDays:31}, {minImportance:0.5}, {content:'非法'}])
    await assert.rejects(save(store, settings))
  assert.equal(await store.prepare(false), false)
  await store.write({content:'[全局] 可见的长期记忆'})
  await writeFile(state, '{broken')
  await assert.rejects(status(store), /损坏/)
  await rm(state)
  await link(join(store.root, store.recent[0]), join(home, 'outside.md'))
  await assert.rejects(preview(store), /无链接/)
  await rm(join(home, 'outside.md'))
  const {candidates} = await preview(store)
  await global.prepare(false, true)
  const file = join(global.root, 'MEMORY.md')
  await writeFile(file, '# 标题\n~~~\n未完成')
  await assert.rejects(run(store, [candidates[0].id]), /无法安全追加/)
  assert.equal((await status(store)).lastRunAt, null)
  assert.equal(await readFile(file, 'utf8'), '# 标题\n~~~\n未完成')
})
