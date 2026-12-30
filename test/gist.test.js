import {test} from 'node:test'
import assert from 'node:assert/strict'
import {GistClient, validateGistId} from '../src/gist.js'

const token = 'test-credential-only', passphrase = 'offline test passphrase'
const a = 'a'.repeat(32), b = 'b'.repeat(32)
const one = {v:1, space:'workspace/示例项目', ops:[{row:'- 本地文本'}]}
function fixture() {
  const remote = {id:'abc123',public:false,files:{}}
  const calls = []
  const fetchImpl = async (url,init) => {
    const body = init.body && JSON.parse(init.body)
    calls.push({url,method:init.method,body,redirect:init.redirect})
    assert.equal(init.headers.Authorization, 'Bearer ' + token)
    if (body) Object.assign(remote.files,body.files)
    return Response.json(remote,{status:init.method === 'POST' ? 201 : 200})
  }
  const make = overrides => new GistClient({token,passphrase,fetchImpl,...overrides})
  return {remote,calls,make}
}

test('Secret Gist 加密往返，只有单设备文件会被更新，重复写入生成新密文', async () => {
  const {remote,calls,make} = fixture()
  const first = make(), second = make()
  const id = await first.create()
  assert.equal(id,remote.id)
  assert.equal(calls[0].body.public,false)
  assert.equal(Object.keys(calls[0].body.files).length,1)
  assert.equal((await second.read(id)).size,0)
  await first.write(id,a,one)
  const filename = Object.keys(remote.files).find(n=>n.includes(a))
  const firstCiphertext = remote.files[filename].content
  await second.write(id,b,{v:1, ops:[]})
  assert.equal(remote.files[filename].content,firstCiphertext)
  await first.write(id,a,one)
  assert.notEqual(remote.files[filename].content,firstCiphertext)
  assert.deepEqual(await second.read(id),new Map([[a,one],[b,{v:1,ops:[]}]]))
  for (const call of calls) {
    assert.equal(call.redirect,'error')
    assert.equal(call.url,'https://api.github.com/gists' + (call.method==='POST'?'':'/'+id))
    if (call.method==='PATCH') assert.equal(Object.keys(call.body.files).length,1)
  }
  for (const field of [token,passphrase,'本地文本','示例项目'])
    assert.equal(JSON.stringify({calls,remote,first,second}).includes(field),false)
})

test('错误口令、改名、截断、公开和非插件文件均会阻止同步', async () => {
  const {remote,calls,make} = fixture()
  const client = make()
  const id = await client.create()
  await client.write(id,a,one)
  const key = Object.keys(remote.files).find(n=>n.includes(a))
  const marker = Object.keys(remote.files).find(n=>!n.includes(a))
  await assert.rejects(make({passphrase:'incorrect test passphrase'}).read(id),/口令/)
  const source = structuredClone(remote)
  for (const change of [
    () => { remote.public = true },
    () => { delete remote.public },
    () => { remote.id = 'ee' },
    () => { remote.truncated = true },
    () => { remote.files[key].truncated = true },
    () => { remote.files[key].content = '!' },
    () => { remote.files[key.replace(a,b)] = remote.files[key]; delete remote.files[key] },
    () => { delete remote.files[marker] },
    () => { remote.files.other = {content:'some unrelated gist'} }
  ]) {
    Object.assign(remote,structuredClone(source),{truncated:false})
    change()
    await assert.rejects(client.write(id,a,one))
  }
  assert.equal(calls.filter(c=>c.method==='PATCH').length,1)
})

test('拒绝不合法 ID、无效凭据及超大文件', async () => {
  const {make,calls} = fixture()
  assert.equal(validateGistId('ABc123'),'abc123')
  for (const id of ['https://example.com/12','',0,[],null,'../abc','x','a'.repeat(65)]) {
    assert.throws(()=>validateGistId(id))
    await assert.rejects(make().read(id))
  }
  assert.equal(calls.length,0)
  for (const value of [{token:''},{token:'abc def'},{passphrase:''},{passphrase:'x'.repeat(257)}])
    assert.throws(()=>make(value))
  const client = make()
  const id = await client.create()
  await assert.rejects(client.write(id,'../abc',one))
  await assert.rejects(client.write(id,a,{note:'x'.repeat(700*1024)}),/容量/)
  assert.equal(calls.filter(c=>c.method==='PATCH').length,0)
})

test('GitHub 错误与超时不泄漏令牌、口令或响应正文', async () => {
  const {make} = fixture()
  const sensitive = token + passphrase
  for (const status of [301, 401, 403, 404, 429, 500]) {
    const client = make({fetchImpl:async()=>new Response(sensitive,{status})})
    await assert.rejects(client.read('a1'), error => !error.message.includes(sensitive))
  }
  await assert.rejects(make({fetchImpl:async()=>{throw new Error(sensitive)}}).read('a1'), /无法读取/)
  const slow = make({timeoutMs:10,fetchImpl:(_, {signal}) => new Promise((resolve,reject)=>{
    const guard = setTimeout(()=>resolve(Response.json({})),1000)
    signal.addEventListener('abort',()=>{clearTimeout(guard); reject(signal.reason)},{once:true})
  })})
  await assert.rejects(slow.read('a1'),/超时/)
  await assert.rejects(slow.read('a1',AbortSignal.abort()),{name:'AbortError'})
})
