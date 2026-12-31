import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import manifest from '../package.json' with {type:'json'}
import { Updates } from '../src/updates.js'
import { manage } from '../src/manager.js'

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-plugin-upgrade-'))
  t.after(() => rm(dir,{force:true,recursive:true,maxRetries:3}))
  const release = {version:'9.10.0',digest:'d'.repeat(64)}
  const config = {readOnly:false}
  const bundle = {name:manifest.name,version:manifest.version,availability:'profile',installed:true,enabled:true}
  const calls = []
  const sample = Buffer.from('package fixture')
  const manager = {
    listBundles:async () => [bundle],
    async installBundle(spec,options) {
      calls.push('install')
      assert.equal(options.enabled,true)
      assert.deepEqual(options.expected,{name:manifest.name,version:release.version})
      assert.ok(spec.startsWith('file:'+join(dir,'plugin-sources',manifest.name+'-'+release.version+'-')))
      assert.deepEqual(await readFile(spec.slice(5)),sample)
      bundle.version = release.version
      return {bundle:manifest.name,version:bundle.version,application:'restart-required'}
    }
  }
  const ctx = {
    get:key => ({profileContext:{dir},pluginManager:manager})[key],
    sandboxPolicy:{resolve:()=>({mode:'workspace-write'})}
  }
  const releases = {
    async latest() { calls.push('check'); return release },
    async download(item) { assert.equal(item,release); calls.push('download');return sample }
  }
  const updates = new Updates(releases)
  const run = (input, signal) => manage(ctx,config,()=>true,input,signal,undefined,undefined,updates)
  const install = {action:'updateInstall',confirm:true,...release}
  return {ctx,config,run,bundle,calls,install,releases,release,manager}
}

test('打开设置只读本机信息，确认后才通过宿主安装经验证的正式包，拒绝重复安装',async t => {
  const {run,calls,install} = await setup(t)
  const initial = await run({action:'updateStatus'})
  assert.equal(initial.current,manifest.version)
  assert.equal(initial.supported,true)
  assert.deepEqual(calls,[])
  assert.equal((await run({action:'updateCheck'})).available,true)
  assert.deepEqual(calls,['check'])
  await assert.rejects(run({...install,confirm:false}),/确认/)
  await assert.rejects(run({...install,digest:'b'.repeat(64)}),/变化/)
  await assert.rejects(run({...install,version:'2.0.0'}),/变化/)
  assert.ok(calls.every(action=>action==='check'))
  const result = await run({...install,url:'https://untrusted.invalid',name:'another',dir:'..'})
  assert.equal(result.restartRequired,true)
  assert.equal(result.installed,install.version)
  assert.deepEqual(calls.slice(-3),['check','download','install'])
  await assert.rejects(run(install),/已变化/)
})

test('拒绝降级、只读环境和取消，下载后重新检查权限及实际安装版本',async t => {
  const {run,calls,install,config,ctx,bundle,releases,release} = await setup(t)
  await assert.rejects(run(install,AbortSignal.abort()),{name:'AbortError'})
  config.readOnly = true
  await assert.rejects(run(install),/只读/)
  config.readOnly = false
  bundle.enabled = false
  await assert.rejects(run(install),/不支持/)
  bundle.enabled = true
  assert.deepEqual(calls,[])
  release.version = '0.0.1'
  assert.equal((await run({action:'updateCheck'})).available,false)
  await assert.rejects(run({...install,version:release.version}),/变化/)
  release.version = install.version
  releases.download = async () => { ctx.sandboxPolicy.resolve=()=>({mode:'read-only'}) }
  await assert.rejects(run(install),/只读/)
  ctx.sandboxPolicy.resolve=()=>({mode:'workspace-write'})
  releases.download = async () => {bundle.version='9.99.1'}
  await assert.rejects(run(install),/已变化/)
  assert.ok(!calls.includes('install'))
})

test('宿主热重载后不再访问旧插件的会话和权限服务', async t => {
  const {ctx,run,manager,install} = await setup(t)
  const apply = manager.installBundle
  manager.installBundle = async (...args) => {
    const result = await apply(...args)
    ctx.sandboxPolicy.resolve = () => {throw new Error('disposed')}
    return {...result,application:'applied'}
  }
  const result = await run(install)
  assert.equal(result.current,install.version)
  assert.equal(result.installed,install.version)
  assert.equal(result.restartRequired,false)
})

test('并发更新被阻止，宿主安装错误不返回日志或凭证，可重试',async t => {
  const {run,manager,releases,install} = await setup(t)
  const pause = Promise.withResolvers(), started = Promise.withResolvers()
  releases.download = async () => {started.resolve(); return pause.promise}
  manager.installBundle = async () => { throw new Error('私有日志内容') }
  const pending = run(install)
  await started.promise
  await assert.rejects(run(install),/正在安装/)
  pause.resolve(Buffer.from('fixture'))
  await assert.rejects(pending,/未确认更新成功/)
  await assert.rejects(run(install),/未确认更新成功/)
})
