import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {createReleases} from '../src/releases.js'

const api = 'https://api.github.com/repos/edwardlewis35/dsh-openclaw-memory/releases'
const web = 'https://github.com/edwardlewis35/dsh-openclaw-memory/releases'
const cdn = 'https://release-assets.githubusercontent.com/github-production-release-asset/123/7c12-abcd?sig=example'
const bytes = Buffer.from('fake release archive for tests')
const digest = createHash('sha256').update(bytes).digest('hex')
const release = {version:'1.20.3', url:web + '/tag/v1.20.3', name:'dsh-openclaw-memory-1.20.3.tgz',
  digest, size:bytes.length, assetId:123, publishedAt:'2026-11-30T15:00:00Z'}
const asset = {name:release.name, digest:'sha256:' + digest, id:123, state:'uploaded', size:bytes.length,
  url:api + '/assets/123', browser_download_url:web + '/download/v1.20.3/' + release.name}
const metadata = {id:80, url:api + '/80', html_url:release.url, tag_name:'v1.20.3', draft:false, prerelease:false,
  published_at:release.publishedAt, assets:[asset, {name:release.name + '.sha256'}]}

function fixture(...responses) {
  const calls = []
  const client = createReleases({fetchImpl:async (url, init) => {
    calls.push({url, init})
    const response = responses.shift()
    if (response instanceof Error) throw response
    return response
  }})
  return {client,calls}
}
const redirect = location => new Response(null,{status:302,headers:{location}})

test('仅查询指定公开仓库，返回正式版安装包信息，固定 API 下载并校验内容', async () => {
  const {client,calls} = fixture(Response.json(metadata), new Response(bytes))
  const result = await client.latest()
  assert.deepEqual(result, release)
  assert.ok(Object.isFrozen(result))
  assert.deepEqual(await client.download(result), bytes)
  assert.deepEqual(calls.map(c => c.url), [api + '/latest', asset.url])
  assert.deepEqual(calls.map(c => c.init.headers.Accept), ['application/vnd.github+json','application/octet-stream'])
  for (const {init} of calls) {
    assert.equal(init.method,'GET')
    assert.equal(init.redirect,'manual')
    assert.equal(init.credentials,'omit')
    assert.equal(init.referrerPolicy,'no-referrer')
    assert.deepEqual(Object.keys(init.headers).sort(), ['Accept','User-Agent'])
  }
})

test('排除错误仓库、草稿、非正式标签、非法日期和重复或缺失的资产', async () => {
  const bad = [{id:-1}, {url:api + '/81'}, {html_url:release.url.replace('edwardlewis35','other')},
    {draft:true}, {prerelease:true}, {draft:null}, {published_at:'2026-02-30T12:00:00Z'},
    {published_at:null}, {assets:[]}, {assets:[asset,asset]}, {assets:[{...asset,name:'wrong.tgz'}]}]
  for (const tag_name of ['1.20.3','v1.20','v1.20.3-beta','v1.20.3+build','v01.20.3','v1.20.3/extra',null])
    bad.push({tag_name})
  for (const item of bad)
    await assert.rejects(fixture(Response.json({...metadata,...item})).client.latest(), /正式版/)
  for (const item of [{state:'open'}, {id:0}, {id:'123'}, {url:api + '/assets/888'},
    {browser_download_url:asset.browser_download_url.replace('github.com','other.invalid')},
    {digest:null}, {digest}, {digest:'md5:' + digest}, {digest:'sha256:invalid'},
    {size:0}, {size:2.5}, {size:8 * 1024 * 1024 + 1}])
    await assert.rejects(fixture(Response.json({...metadata,assets:[{...asset,...item}]})).client.latest(), /正式版/)
})

test('下载参数会再次检查，拒绝伪造的链接、ID、文件名和摘要', async () => {
  const {client,calls} = fixture()
  for (const patch of [{version:'2.0.0'}, {url:'https://other.invalid'}, {name:'../package.tgz'},
    {digest:'0'.repeat(63)}, {assetId:'1/other'}, {assetId:1.1}, {size:Infinity}])
    await assert.rejects(client.download({...release,...patch}), /正式版/)
  assert.equal(calls.length,0)
})

test('允许一次 GitHub 发布 CDN 跳转，拒绝元数据跳转、伪造域名、降级和再次跳转', async () => {
  const {client,calls} = fixture(redirect(cdn), new Response(bytes))
  assert.deepEqual(await client.download(release), bytes)
  assert.deepEqual(calls.map(c => c.url), [asset.url, cdn])
  const meta = fixture(redirect(cdn))
  await assert.rejects(meta.client.latest())
  assert.equal(meta.calls.length,1)
  const repeated = fixture(redirect(cdn),redirect(cdn))
  await assert.rejects(repeated.client.download(release))
  assert.equal(repeated.calls.length,2)
  for (const to of ['http://localhost', '//example.invalid', 'https://example.invalid/secret', cdn.replace('https:','http:'),
    cdn.replace('.com/', '.com.other.invalid/'), cdn.replace('.com/', '.com:8080/'), cdn.replace('//','//bad@'),
    cdn.replace('github-production-release-asset','other'), cdn + '#fragment']) {
    const mock = fixture(redirect(to))
    await assert.rejects(mock.client.download(release), /不受信任/)
    assert.equal(mock.calls.length,1)
  }
})

test('拒绝错误摘要、截断、报头或流式超限，不泄漏网络错误和响应正文', async () => {
  const secret = 'private-response-data'
  for (const response of [new Response(Buffer.alloc(bytes.length)), new Response(bytes.subarray(1)),
    new Response(Buffer.alloc(bytes.length + 1)), new Response(bytes,{headers:{'content-length':'10000000'}}),
    new Response(secret,{status:403}), new Response(secret,{status:404}), new Error(secret)])
    await assert.rejects(fixture(response).client.download(release), err => /^[\u3400-\u9fff]/.test(err.message) && !err.message.includes(secret))
  await assert.rejects(fixture(new Response('x'.repeat(1024 * 1024 + 1))).client.latest(), /大小/)
  await assert.rejects(fixture(new Response(secret)).client.latest(), err => !err.message.includes(secret))
})

const quota = () => new Response(null,{status:403,headers:{'x-ratelimit-remaining':'0'}})
const checksum = () => new Response(digest+'  '+release.name+'\r\n')
const head = () => new Response(null,{headers:{'content-length':String(bytes.length)}})

test('匿名 API 配额耗尽后，从固定仓库最新发布页核验正式标签、校验文件和包大小', async () => {
  const {client,calls} = fixture(quota(),redirect(release.url),redirect(cdn),checksum(),redirect(cdn),head(),
    redirect(cdn),new Response(bytes))
  const item = await client.latest()
  assert.deepEqual(item,{version:release.version,name:release.name,url:release.url,digest,size:bytes.length,source:'page'})
  assert.deepEqual(await client.download(item),bytes)
  assert.deepEqual(calls.map(c=>c.url),[api+'/latest',web+'/latest',asset.browser_download_url+'.sha256',
    cdn,asset.browser_download_url,cdn,asset.browser_download_url,cdn])
  assert.deepEqual(calls.map(c=>c.init.method),['GET','GET','GET','GET','HEAD','HEAD','GET','GET'])
})

test('网页备用路径拒绝跨仓库、预发布、篡改校验文件、超限或摘要不符',async () => {
  for (const url of ['https://untrusted.invalid','https://github.com/other/repo/releases/tag/v1.20.3',
      release.url+'-beta',release.url+'?download=1',release.url+'/../other'])
    await assert.rejects(fixture(quota(),redirect(url)).client.latest(),/正式版/)
  for (const invalid of [digest+'  another.tgz',digest+'  '+release.name+'\nextra','invalid  '+release.name])
    await assert.rejects(fixture(quota(),redirect(release.url),new Response(invalid)).client.latest(),/正式版/)
  await assert.rejects(fixture(quota(),redirect(release.url),checksum(),
    new Response(null,{headers:{'content-length':'9999999'}})).client.latest(),/正式版/)
  const {client} = fixture(quota(),redirect(release.url),checksum(),head(),new Response(Buffer.alloc(bytes.length)))
  await assert.rejects(client.download(await client.latest()),/校验失败/)
})

test('下载期间配额耗尽仍使用 API 提供的摘要校验，普通权限错误不降级',async () => {
  const {client,calls} = fixture(quota(),new Response(bytes))
  assert.deepEqual(await client.download(release),bytes)
  assert.deepEqual(calls.map(c=>c.url),[asset.url,asset.browser_download_url])
  const denied = fixture(new Response(null,{status:403}))
  await assert.rejects(denied.client.latest(),/访问 GitHub 受限/)
  assert.equal(denied.calls.length,1)
})

test('更新检查与下载均支持超时和主动取消', async () => {
  let count = 0
  const client = createReleases({timeoutMs:15,fetchImpl:async (_, {signal}) => {
    count++
    return delay(1000, null, {signal})
  }})
  await assert.rejects(client.latest(AbortSignal.abort()), {name:'AbortError'})
  assert.equal(count,0)
  await assert.rejects(client.latest(), /超时/)
  await assert.rejects(client.download(release), /超时/)
  const controller = new AbortController()
  const pending = client.download(release, controller.signal)
  controller.abort()
  await assert.rejects(pending, {name:'AbortError'})
})
