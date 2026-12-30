import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installRecall } from '../src/recall.js'
import { MemoryStore } from '../src/store.js'

async function fixture(t, contextChars = 3600) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-global-recall-'))
  t.after(() => rm(home, {recursive:true, force:true, maxRetries:3}))
  const hooks = {}
  const ctx = {
    on:(name, fn) => { hooks[name] = fn },
    get:() => undefined, tools:{get:() => true}, logger:{warn:assert.fail}
  }
  const open = (name, day = 15) => new MemoryStore(join(home, name), home, new Date(2026, 2, day, 10))
  const config = {contextChars, autoRecall:true, flushReminder:true, halfLifeDays:0}
  installRecall(ctx, config, agent => agent.store, () => true)
  function chat(name) {
    const agent = {session:{}, store:open(name)}
    const signal = new AbortController().signal
    return {
      compact:() => hooks['session/event'](agent.session, {type:'compaction/end', data:{}}),
      async step(text) {
        const messages = text ? [{source:{kind:'user'}, content:[{type:'text', text}]}] : []
        const result = await hooks['agent/pre-step']({agent, signal, messages, step:text ? 1 : 2},
          async () => ({kind:'enter', messages}))
        return result.messages[messages.length]?.content[0].text ?? ''
      }
    }
  }
  return {open, chat, global:open('甲').selectScope('global')}
}

test('全局记忆跨项目共享，工作区优先且彼此隔离，修改和删除会替换已注入的摘要', async t => {
  const {open, chat, global} = await fixture(t)
  await open('甲').write({target:'user', content:'甲项目使用英文'})
  await global.write({target:'user', content:'默认使用中文'})
  const a = chat('甲'), b = chat('乙')
  const initial = await a.step('你好')
  assert.match(initial, /以当前工作区为准/)
  assert.match(initial, /【当前工作区记忆】[\s\S]*甲项目使用英文/)
  assert.match(initial, /【全局记忆】[\s\S]*默认使用中文/)
  const other = await b.step('你好')
  assert.match(other, /默认使用中文/)
  assert.doesNotMatch(other, /甲项目/)
  assert.equal(await a.step('下一条'), '')
  await global.write({target:'user', replace:'默认使用中文', content:'默认使用法文'})
  const changed = await a.step('你好')
  assert.match(changed, /默认使用法文/)
  assert.doesNotMatch(changed, /默认使用中文/)
  await global.forget({path:'USER.md', content:'默认使用法文'})
  const cleared = await a.step('你好')
  assert.match(cleared, /旧摘要已失效/)
  assert.match(cleared, /甲项目使用英文/)
  assert.doesNotMatch(cleared, /默认使用法文/)
  assert.match(await b.step('你好'), /旧摘要已失效/)
  assert.equal(await b.step('你好'), '')
})

test('同名文件的触发词和历史日记各自带来源，压缩提醒仅建议写当前工作区', async t => {
  const {open, chat, global} = await fixture(t)
  await global.write({target:'long', content:'全局规则', trigger:'发布流程'})
  await open('甲').write({target:'long', content:'项目规则', trigger:'发布流程'})
  const old = open('甲', 1)
  await old.write({content:'云杉部署在甲区'})
  await old.selectScope('global').write({content:'云杉部署在公共区'})
  const a = chat('甲')
  assert.doesNotMatch(await a.step('你好'), /云杉/)
  const hit = await a.step('发布流程')
  assert.match(hit, /\nMEMORY\.md#L3 .*项目规则/)
  assert.match(hit, /global\/MEMORY\.md#L3 .*全局规则/)
  const history = await a.step('之前云杉部署在哪里')
  assert.match(history, /\nmemory\/2026-03-01\.md#L3 .*甲区/)
  assert.match(history, /global\/memory\/2026-03-01\.md#L3 .*公共区/)
  a.compact()
  const refreshed = await a.step()
  assert.match(refreshed, /全局规则/)
  assert.match(refreshed, /项目规则/)
  assert.match(refreshed, /默认写入当前工作区/)
})

test('最小预算同时保留两侧摘要，转义标签和来源标记均计入总长度', async t => {
  const {open, chat, global} = await fixture(t, 512)
  for (const [store, label] of [[open('甲'), '项目'], [global, '公共']]) {
    for (const target of ['user','long','daily']) {
      await store.write({target, content:label + '内容' + '<&>'.repeat(220)})
    }
  }
  const summary = await chat('甲').step('你好')
  assert.match(summary, /项目内容/)
  assert.match(summary, /公共内容/)
  assert.match(summary, /&lt;&amp;&gt;/)
  assert.ok(summary.length <= 512)
  assert.ok(summary.endsWith('</workspace-memory>'))
})
