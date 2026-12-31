import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import metadata from '../package.json' with {type:'json'}
import { createReleases } from './releases.js'
import { syncFiles } from './store.js'

const {name, version:current} = metadata

function newer(version, installed) {
  if (![version,installed].every(v => typeof v === 'string' && /^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(v))) return false
  const from = installed.split('.').map(Number), to = version.split('.').map(Number)
  return (to[0]-from[0] || to[1]-from[1] || to[2]-from[2]) > 0
}

// The owner route exposes no package, URL or install path parameter. Keep all
// authority to install with the profile's plugin manager, including rollback,
// compatibility checks and its decision about whether a restart is needed.
export class Updates {
  #busy = false
  #releases
  constructor(releases = createReleases()) { this.#releases = releases }

  async run(ctx, config, canWrite, input, signal) {
    const manager = ctx.get('pluginManager')
    const dir = ctx.get('profileContext')?.dir
    const writable = () => {
      if (config.readOnly) return false
      const id = input.sessionId
      const session = id && ctx.get('sessions')?.get(id)
      if (session && (ctx.workingDirectory.host(session) || session.header?.delegationDepth)) return false
      const agent = session && ctx.get('agents')?.get(id)
      if (agent) return canWrite(agent)
      if (session && session.snapshotEvents().findLast(e => e.type === 'plan/mode')?.data.active) return false
      return ['workspace-write','danger-full-access'].includes(ctx.sandboxPolicy.resolve(session ? {session} : {}).mode)
    }
    const status = async () => {
      const bundles = await manager?.listBundles({names:[name]})
      const item = bundles?.find(b => b.name === name)
      const installed = item?.version ?? current
      return {current, installed, readOnly:!writable(), restartRequired:installed !== current,
        supported:!!(dir && manager?.installBundle && item?.installed && item.enabled && !item.readOnlyReason &&
          !item.error && !item.official && item.availability === 'profile')}
    }
    signal?.throwIfAborted()
    const state = await status()
    if (input.action === 'updateStatus') return state
    if (input.action === 'updateCheck') {
      const release = await this.#releases.latest(signal)
      return {...state, release, available:newer(release.version, state.installed)}
    }
    if (input.action !== 'updateInstall' || input.confirm !== true)
      throw new Error('请先检查并确认插件更新。')
    if (this.#busy) throw new Error('正在安装更新，请稍后刷新。')
    const check = state => {
      signal?.throwIfAborted()
      if (!state.supported) throw new Error('当前环境不支持在插件内更新。')
      if (state.readOnly || !writable()) throw new Error('只读或计划模式下不能安装更新。')
      if (state.restartRequired) throw new Error('已安装的版本已变化，请重新打开 Harness。')
    }
    check(state)
    this.#busy = true
    try {
      const release = await this.#releases.latest(signal)
      const {version, digest} = release
      if (version !== input.version || digest !== input.digest || !newer(version, state.installed))
        throw new Error('版本或安装包已变化，请重新检查更新。')
      const bytes = await this.#releases.download(release,signal)
      check(await status())
      const sources = join(dir, 'plugin-sources')
      await syncFiles.directory(sources, true)
      // pnpm records this path for future profile installs. Never replace a
      // previous archive or remove the running plugin to perform the update.
      const path = join(sources, name+'-'+version+'-'+digest.slice(0,12)+'-'+randomUUID()+'.tgz')
      await writeFile(path,bytes,{flag:'wx',mode:0o600,signal})
      check(await status())
      let result
      try {
        result = await manager.installBundle('file:'+path,{enabled:true,expected:{name,version}})
      } catch {}
      if (!result || !['applied','restart-required'].includes(result.application) ||
          result.bundle !== name || result.version !== version)
        throw new Error('Harness 未确认更新成功，请刷新插件列表并检查安装日志。')
      // HMR may already have retired our own context. The host service
      // outlives it, so verify the installed bundle without reading old hooks.
      const after = await manager.listBundles({names:[name]})
      if (!after.some(b => b.name === name && b.installed && b.version === version))
        throw new Error('未能核实安装版本，请刷新插件列表。')
      const restartRequired = result.application === 'restart-required'
      return {...state, current:restartRequired ? current : version, installed:version,
        release, available:false, restartRequired}
    } finally { this.#busy = false }
  }
}
