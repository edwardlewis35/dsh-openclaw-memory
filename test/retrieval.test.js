import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryStore } from '../src/store.js'
import { Retrieval } from '../src/retrieval.js'
import { EmbeddingEngine } from '../src/embedding.js'

async function setup(t) {
  const home = await mkdtemp(join(tmpdir(),'dsh-retrieval-'))
  t.after(() => rm(home,{recursive:true,force:true,maxRetries:3}))
  const a = new MemoryStore(join(home,'a'),home)
  const b = new MemoryStore(join(home,'b'),home)
  const source = [{path:'USER.md',text:'- 默认骑车'}]
  const calls = []
  const fetchImpl = async (url, {headers,body}) => {
    const {input} = JSON.parse(body)
    calls.push([url,headers.Authorization,input])
    return Response.json({data:input.map((_,index)=>({index,embedding:[1,0]}))})
  }
  const load = () => new Retrieval(new EmbeddingEngine({fetchImpl}))
  const retrieval = load()
  const manage = (input, store=a, signal) => retrieval.manage(store,input,()=>{},signal)
  const {settings} = await manage({action:'embeddingStatus'})
  const search = (store=a, service=retrieval, query='通勤') => service.search(store,source,query,{})
  return {a,b,load,search,calls,manage,config:join(a.root,'.embedding.json'),
    save:{action:'embeddingSave',settings:{...settings,enabled:true,model:'local/test',baseUrl:'https://example.test/v1/'}}}
}

test('密钥仅限当前工作区和同一基址，试连不保存，重载或清除后不发送未认证请求', async t => {
  const {a,b,load,search,calls,manage,config,save} = await setup(t)
  const apiKey='fixture-value-123'
  assert.equal((await search()).length,0)
  const test = {...save,action:'embeddingTest',apiKey}
  const status = await manage(test)
  assert.equal(status.hasKey,false)
  assert.equal(status.dimensions,2)
  assert.deepEqual(calls.pop(),['https://example.test/v1/embeddings','Bearer '+apiKey,['记忆检索测试']])
  await assert.rejects(readFile(config),{code:'ENOENT'})
  const saved = await manage({...save,apiKey})
  assert.ok(saved.hasKey && saved.requiresKey)
  assert.equal(saved.settings.baseUrl,'https://example.test/v1')
  assert.ok(!JSON.stringify(saved).includes(apiKey))
  assert.ok(!(await readFile(config,'utf8')).includes(apiKey))
  assert.equal((await search()).length,1)
  assert.equal(calls.pop()[1],'Bearer '+apiKey)
  assert.equal((await search(a,load())).length,0)
  assert.equal(calls.length,0)
  await manage(save,b)
  await search(b)
  assert.equal(calls.pop()[1],undefined)
  await manage({...test,apiKey:'',settings:{...test.settings,baseUrl:'https://elsewhere.test/v1'}})
  assert.equal(calls.pop()[1],undefined)
  assert.equal((await manage(save)).hasKey,true)
  const pending = manage(save)
  const locked = await manage({action:'embeddingLock'})
  assert.equal((await pending).hasKey,false)
  assert.ok(!locked.hasKey && locked.requiresKey)
  assert.equal((await search()).length,0)
  await assert.rejects(manage({...test,apiKey:''}),/密钥/)
  assert.equal(calls.length,0)
  await manage({...save,apiKey})
  const moved = await manage({...save,settings:{...save.settings,baseUrl:'http://127.0.0.1:8899/v1'}})
  assert.ok(!moved.requiresKey && !moved.hasKey)
  await search()
  assert.equal(calls.pop()[1],undefined)
})

test('拒绝无效配置、取消及携密地址，损坏的本机配置不影响关键词匹配', async t => {
  const {a,search,calls,manage,config,save} = await setup(t)
  for (const patch of [{enabled:'yes'},{includeGlobal:1},{baseUrl:'https://a:b@example.test/'},
    {baseUrl:'https://example.test?token=sample'},{model:''},{model:'x\nbad'},
    {weight:NaN},{weight:0.01},{weight:1}])
    await assert.rejects(manage({...save,settings:{...save.settings,...patch}}))
  await assert.rejects(manage({...save,apiKey:'bad\nheader'}),/密钥/)
  await assert.rejects(manage(save,a,AbortSignal.abort()),{name:'AbortError'})
  assert.equal(await a.prepare(false),false)
  await a.prepare(false,true)
  await writeFile(config,'{invalid')
  assert.equal((await search(a,undefined,'骑车')).length,1)
  assert.equal(calls.length,0)
})
