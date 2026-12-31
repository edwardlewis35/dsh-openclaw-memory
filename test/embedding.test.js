import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {EmbeddingEngine, normalizeBaseUrl} from '../src/embedding.js'
import {search} from '../src/search.js'

const local = {baseUrl:'http://127.0.0.1:11434/v1/', model:'test-model', weight:0.6, root:'test-root'}
const doc = (text, path = 'MEMORY.md', scope = 'workspace') => ({text, path, scope})
const remote = {...local, baseUrl:'https://vector.invalid/v1', apiKey:'example-credential', includeGlobal:true}

function fixture(encode = () => [1,0]) {
  const calls = []
  const engine = new EmbeddingEngine({
    fetchImpl:async (url, {method, headers, redirect, body}) => {
      const {input, model, encoding_format} = JSON.parse(body)
      calls.push({url, method, headers, redirect, model, input, encoding_format})
      const data = input.map((text, index) => ({index, embedding:encode(text)}))
      return Response.json({data:data.reverse()})
    }
  })
  return {calls, engine}
}

test('基址限定为 HTTPS 或本机回环 HTTP，拒绝隐含凭据、查询、片段', () => {
  assert.equal(normalizeBaseUrl(local.baseUrl), local.baseUrl.slice(0,-1))
  assert.equal(normalizeBaseUrl(' https://VECTOR.invalid/v1/// '), remote.baseUrl)
  for (const host of ['localhost','[::1]','127.0.0.1']) {
    const url = 'http://' + host + ':11434/v1'
    assert.equal(normalizeBaseUrl(url), url)
  }
  for (const value of [null,'','file:///c:/fake','data:,','http://example.org/v1','http://localhost.example.org',
    'http://[::]','http://192.168.1.2','https://user:secret@example.org','https://@host','http://localhost@other',
    'https://host/path?token=example','https://host?','https://host#','https://host/#part','https://ho\nst'])
    assert.throws(() => normalizeBaseUrl(value), /HTTPS/)
})

test('测试连接只发样例，检查维度，不复用缓存、不保存密钥到可枚举字段', async () => {
  const {engine, calls} = fixture(() => [1,2,3])
  for (const profile of [local, remote, remote]) assert.deepEqual(await engine.test(profile), {dimensions:3})
  assert.equal(calls.length, 3)
  assert.deepEqual(calls[0], {url:'http://127.0.0.1:11434/v1/embeddings', method:'POST', redirect:'error',
    headers:{'Content-Type':'application/json'}, model:'test-model', input:['记忆检索测试'], encoding_format:'float'})
  assert.equal(calls[1].headers.Authorization, 'Bearer ' + remote.apiKey)
  assert.equal(JSON.stringify(engine), '{}')
})

test('语义召回支持无共同字词、乱序的向量响应和跨范围行号，不发送路径和元数据', async () => {
  const docs = [doc('# 今日\n\n- [09:30] 乘坐高铁 <!-- importance: 7 -->','memory/2026-12-01.md'),
    doc('- 出差用铁路 <!-- trigger: 交通 -->\n- 咖啡不加糖', 'USER.md','global')]
  assert.deepEqual(search(docs, 'train'), [])
  const {engine, calls} = fixture(text => text.includes('咖啡') ? [0,1] : [3,0])
  const opts = {today:'2026-12-31'}
  const hits = await engine.search(docs, 'train', opts, remote)
  assert.deepEqual(hits.map(x => x.citation), ['global/USER.md#L1','memory/2026-12-01.md#L3'])
  assert.deepEqual(hits.map(x => x.snippet), ['- 出差用铁路','- [09:30] 乘坐高铁'])
  assert.equal(hits[0].score, 0.6)
  assert.equal(hits[1].score, 0.3)
  assert.deepEqual(calls[0].input.sort(), ['train','乘坐高铁','出差用铁路','咖啡不加糖'].sort())
  assert.deepEqual(await engine.search(docs, 'train', {...opts,minScore:0.5}, remote), hits.slice(0,1))
  assert.deepEqual(await engine.search(docs, 'train', {...opts,maxResults:1}, remote), hits.slice(0,1))
  const date = '2026-12-01'
  assert.deepEqual(await engine.search(docs,date,opts,remote), search(docs,date,opts))
  assert.equal(calls.length, 1)
})

test('调整权重改变混排顺序，缓存按工作区、模型、基址和密钥隔离，编辑与删除即时生效', async () => {
  const {engine, calls} = fixture(text => text === 'green tea' ? [0,2] : [2,0])
  const docs = [doc('- green tea\n- 红茶')]
  const first = await engine.search(docs, 'tea', {}, {...remote,weight:0.1})
  const next = await engine.search(docs, 'tea', {}, {...remote,weight:0.9})
  assert.equal(first[0].startLine, 1)
  assert.equal(next[0].startLine, 2)
  assert.equal(calls.length, 1)
  for (const patch of [{model:'other-model'}, {baseUrl:'https://other.invalid/v1'}, {apiKey:'other-key'}, {root:'other'}])
    await engine.search(docs, 'tea', {}, {...remote,...patch})
  assert.equal(calls.length, 5)
  assert.ok(calls.every(call => call.input.length === 3))
  const updated = [doc('- green tea\n- 白茶')]
  const hits = await engine.search(updated, 'tea', {}, remote)
  assert.deepEqual(calls.at(-1).input, ['白茶'])
  assert.equal(hits[0].snippet, '- 白茶')
  assert.equal((await engine.search([doc('- green tea')], 'tea', {}, remote)).length, 1)
  assert.equal(calls.length, 6)
  engine.clear()
  await engine.search(updated, 'tea', {}, remote)
  assert.equal(calls.at(-1).input.length, 3)
})

test('全局范围单独授权，未授权时仍可本地搜索且不会发送查询或可疑内容', async () => {
  const {engine, calls} = fixture()
  const global = doc('- 全局存档', 'USER.md', 'global')
  assert.deepEqual(await engine.search([global],'存档',{},local), search([global],'存档'))
  const docs = [global, doc('# 标题\n- 本地内容\n\n- 密码=abc\n- [已隐藏疑似凭据]\n- token: private\n' +
    '- https://user:pass@service.invalid/path\n- 多行\n  续行\n<!--\n- 注释\n-->\n~~~\n- code\n~~~')]
  for (const query of ['  ', 'https://u:p@service.invalid', '令牌：abcde', 'Bearer only-test-example',remote.apiKey])
    assert.deepEqual(await engine.search(docs,query,{},remote), search(docs,query))
  for (const profile of [null, {}, {...local,enabled:false}, {...local, weight:1}, {...local,model:' '}, {...local,apiKey:'bad\nvalue'},
    {...local, baseUrl:'http://other.invalid'}])
    assert.deepEqual(await engine.search(docs,'存档',{},profile), search(docs,'存档'))
  assert.equal(calls.length, 0)
  const hits = await engine.search(docs,'存档',{},local)
  assert.ok(hits.some(hit => hit.scope === 'global'))
  assert.deepEqual(calls[0].input, ['存档','本地内容'])
})

test('批次、候选数和字符总数有上限，保留两处候选以及预算外的关键词命中', async () => {
  const {engine, calls} = fixture()
  const many = (label, extra) => Array.from({length:100}, (_,i) => '- ' + label + '项目 ' + i + extra).join('\n')
  const docs = [doc(many('工作区','')), doc(many('全局',''), 'MEMORY.md','global'),
    doc('- searchword\n  手写段落\n\n- 偏好示例','USER.md'), doc('- 最近日记', 'memory/2026-12-19.md')]
  const hits = await engine.search(docs,'searchword',{},remote)
  assert.ok(hits.some(hit => hit.path === 'USER.md'))
  assert.ok(calls.every(call => call.input.length <= 32))
  const all = calls.flatMap(call => call.input)
  assert.equal(all.length,65)
  assert.ok(all.some(text => text.startsWith('全局项目')))
  assert.ok(all.some(text => text.startsWith('工作区项目')))
  assert.ok(all.includes('偏好示例') && all.includes('最近日记'))
  calls.length = 0
  await engine.search([doc(many('长文本','字'.repeat(600)))], '长记忆', {}, remote)
  assert.ok(calls.flatMap(call => call.input).slice(1).join('').length <= 12000)
})

test('缓存有容量上限，后续批次失败不会复用部分结果或破坏关键词排序和筛选', async () => {
  const {engine, calls} = fixture()
  const docs = i => [doc(Array.from({length:64}, (_,n) => '- sample ' + i + ' row ' + n).join('\n'))]
  for (let i = 0; i < 9; i++) await engine.search(docs(i), 'q' + i, {}, local)
  calls.length = 0
  await engine.search(docs(8), 'q8', {}, local)
  assert.equal(calls.length, 0)
  await engine.search(docs(0), 'q0', {}, local)
  assert.equal(calls.flatMap(call => call.input).length, 65)

  let batches = 0
  const interrupted = new EmbeddingEngine({fetchImpl:async (_, {body}) => {
    if (++batches % 2 === 0) throw new Error('network')
    return Response.json({data:JSON.parse(body).input.map(() => ({embedding:[0,1]}))})
  }})
  const opts = {minScore:0.4,maxResults:2}
  const expected = search(docs(0), 'sample 0 row', opts)
  for (let i = 0; i < 2; i++) assert.deepEqual(await interrupted.search(docs(0),'sample 0 row',opts,local), expected)
  assert.equal(batches, 4)
})

test('超出并发上限的检索直接返回本地命中，不阻塞对话', async () => {
  let count = 0
  const engine = new EmbeddingEngine({fetchImpl:async (_, {signal}) => {
    count++
    return delay(1000, null, {signal})
  }})
  const docs = [doc('- local fallback')]
  const pending = Array.from({length:3}, () => engine.search(docs,'local',{},local))
  try {
    assert.deepEqual(await engine.search(docs,'local',{},local), search(docs,'local'))
    assert.equal(count,3)
  } finally {
    engine.clear()
    await Promise.all(pending)
  }
})

test('接入失败、错误维度、索引或过大的响应均回退原关键词结果，拒绝返回服务端正文', async () => {
  const docs = [doc('- tea leaves')]
  const vector = {index:0, embedding:[1,0]}
  const secret = '向量服务' + remote.apiKey
  const errors = [
    () => { throw new Error(secret) },
    ...[301,401,403,429,500].map(status => () => new Response(secret,{status})),
    () => new Response(secret, {headers:{'content-length':String(10 * 1024 * 1024)}}),
    () => new Response(new ReadableStream({start(c){c.error(new Error(secret))}})),
    () => new Response(secret), () => Response.json({data:[]}),
    () => Response.json({data:[{...vector,index:2}]}),
    ...[[0,0],['1',2],[null],[],new Array(8193).fill(1)].map(embedding => () => Response.json({data:[{embedding}]}))
  ]
  for (const fetchImpl of errors) {
    const engine = new EmbeddingEngine({fetchImpl})
    await assert.rejects(engine.test(remote), e => /^[\u3400-\u9fff]/.test(e.message) && !e.message.includes(remote.apiKey))
    assert.deepEqual(await engine.search(docs, 'tea', {}, remote), search(docs, 'tea'))
  }
  for (const row of [vector, {index:1,embedding:[1,0,0]}, {index:1,embedding:[0,0]}]) {
    const engine = new EmbeddingEngine({fetchImpl:async () => Response.json({data:[vector,row]})})
    assert.deepEqual(await engine.search(docs, 'tea', {}, remote), search(docs, 'tea'))
  }
})

test('超时回退本地搜索，外部取消正常向上传递，清空配置取消未完成的请求', async () => {
  const docs = [doc('- fresh tea')]
  const fetchImpl = (_, {signal}) => delay(1000, null, {signal})
  const engine = new EmbeddingEngine({fetchImpl, timeoutMs:20})
  await assert.rejects(engine.test(local), /超时/)
  assert.deepEqual(await engine.search(docs, 'tea', {}, local), search(docs, 'tea'))
  await assert.rejects(engine.search(docs, 'tea', {}, null, AbortSignal.abort()), {name:'AbortError'})
  const controller = new AbortController()
  const task = engine.search(docs,'tea',{},local,controller.signal)
  controller.abort()
  await assert.rejects(task, {name:'AbortError'})
  const pending = engine.search(docs,'tea',{},local)
  engine.clear()
  assert.deepEqual(await pending, search(docs,'tea'))
})
