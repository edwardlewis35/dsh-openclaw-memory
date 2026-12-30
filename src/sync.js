import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { validateSyncEntry, syncFiles, syncKey as keyOf } from './store.js'
import { GistClient, validateGistId } from './gist.js'

const {directory, readFile, locked, commit} = syncFiles
const validHash = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)
const validDevice = s => typeof s === 'string' && /^[0-9a-f]{32}$/.test(s)
const validClock = x => Number.isSafeInteger(x) && x > 0 && x < Number.MAX_SAFE_INTEGER - 1
const different = (keys, other) => [...keys].filter(key => !other.has(key))
const invalid = () => { throw new Error('同步记录不完整或格式不兼容，已停止同步。') }
function workspaceName(name) {
  const value = typeof name === 'string' ? name.normalize('NFC').trim() : ''
  if (!/^[\p{L}\p{N}_. -]{1,48}$/u.test(value)) throw new Error('请填写 1–48 字符的工作区同步名，限文字、数字、空格和 _ . -')
  return value
}
const spaceOf = state => state.name ? 'workspace/' + state.name : 'global'

// Each binding updates only its own encrypted file. Editing a bullet removes
// its old fingerprint and adds another. Divergent edits survive side by side.
// Logical clocks avoid relying on device time. Ties favor retaining a note.
function observe(files, state) {
  const seen = {}, merged = new Map(), own = new Map()
  let clock = 0
  for (const [device, file] of files) {
    if (!validDevice(device) || file?.v !== 1 || typeof file.space !== 'string') invalid()
    if (file.space !== spaceOf(state)) {
      if (device === state.binding) invalid()
      continue
    }
    if (!validClock(file.clock) || !Array.isArray(file.ops) || file.ops.length > 9000) invalid()
    seen[device] = file.clock
    clock = Math.max(clock, file.clock)
    const keys = new Set()
    for (const op of file.ops) {
      if (!validHash(op?.key) || !validClock(op.at) || op.at > file.clock || keys.has(op.key)) invalid()
      keys.add(op.key)
      const event = {key:op.key, at:op.at}
      if (op.row !== undefined || op.path !== undefined) {
        const entry = validateSyncEntry(op)
        if (keyOf(entry) !== op.key) invalid()
        Object.assign(event, entry)
      }
      if (device === state.binding) own.set(event.key, event)
      const prior = merged.get(event.key)
      if (!prior || prior.at < event.at || (prior.at === event.at && event.row)) merged.set(event.key, event)
    }
  }
  for (const [device, at] of Object.entries(state.seen)) {
    if (!(seen[device] >= at)) throw new Error('远端设备文件缺失或版本回退，未覆盖本地记忆。请检查 Gist 历史。')
  }
  return {clock, seen, merged, own}
}

function sizeCheck(entries) {
  if (entries.size > 3000) throw new Error('每个同步范围最多 3000 条记忆。请先整理或归档。')
  const sizes = new Map()
  for (const {path,row} of entries.values()) {
    const bytes = (sizes.get(path) ?? 64) + Buffer.byteLength(row) + 2
    if (bytes > 256 * 1024) throw new Error('同步后单个文件会超过 256 KiB，请先精简。')
    sizes.set(path, bytes)
  }
  if (sizes.size > 512 || [...sizes.values()].reduce((a,b) => a+b, 0) > 2*1024*1024)
    throw new Error('合并后的记忆超过同步上限。')
}

export async function reconcile(store, state, client, signal, guard = () => {}) {
  guard()
  const files = await client.read(state.id, signal)
  const {clock, seen, merged, own} = observe(files, state)
  const base = new Set(state.base)
  // A previous PATCH may have succeeded just before a timeout or a local
  // concurrent edit. Replay only our unacknowledged operations so that undoing
  // a deletion locally is still recognized as a new addition on retry.
  const acknowledged = state.seen[state.binding] ?? 0
  for (const op of own.values()) {
    if (op.at <= acknowledged) continue
    if (op.row) base.add(op.key)
    else base.delete(op.key)
  }
  const before = await store.syncEntries({known:base, paths:state.paths})
  const local = new Map(before.map(item => [keyOf(item), item]))
  for (const key of base) if (!merged.has(key)) invalid()
  const remote = new Map([...merged].filter(([, op]) => op.row))
  const next = new Map(remote)
  const at = clock + 1
  let uploaded = 0, deleted = 0
  for (const key of different(local.keys(), base)) {
    if (remote.has(key)) continue
    const item = local.get(key)
    next.set(key, item)
    own.set(key, {key, at, ...item})
    uploaded++
  }
  const removedHere = different(base, local)
  for (const key of removedHere) {
    if (!remote.has(key)) continue
    next.delete(key)
    own.set(key, {key, at})
    deleted++
  }
  sizeCheck(next)
  const added = different(next.keys(), local).length
  const removed = different(local.keys(), next).length
  const conflicts = added && uploaded ? removedHere.filter(key => !remote.has(key)).length : 0
  if (uploaded || deleted) {
    if (!validClock(at) || own.size > 9000) throw new Error('此设备的同步历史已满，请新建同步空间。')
    guard()
    const file = {v:1, space:spaceOf(state), clock:at, ops:[...own.values()]}
    await client.write(state.id, state.binding, file, signal)
    seen[state.binding] = at
  }
  guard()
  // Revalidate the complete local snapshot under the writer lock. Never
  // advance the local baseline on a failed transfer or an interrupted apply.
  await store.applySync(before, [...next.values()].map(({path,row}) => ({path,row})), signal)
  const paths = [...new Set([...next.values()].map(item => item.path))]
  return {...state, base:[...next.keys()], paths, seen,
    last:{time:new Date().toISOString(), added, removed, uploaded, deleted, devices:Object.keys(seen).length, conflicts}}
}

const folder = store => join(store.root, '.gist-sync')
const statusFile = store => join(folder(store), 'state.json')
async function loadBinding(store) {
  if (!await store.prepare(false) || !await directory(folder(store))) return null
  const raw = await readFile(statusFile(store))
  if (!raw) return null
  let value
  try { value = JSON.parse(raw) } catch { invalid() }
  if (value === null) return null
  if (value.v !== 1 || !validDevice(value.binding) || validateGistId(value.id) !== value.id ||
      !Array.isArray(value.base) || value.base.length > 3000 || !value.base.every(validHash) ||
      !Array.isArray(value.paths) || value.paths.length > 512 ||
      !value.seen || typeof value.seen !== 'object' || Array.isArray(value.seen) ||
      !Object.entries(value.seen).every(([k,v]) => validDevice(k) && validClock(v)) ||
      (store.scope === 'global' ? value.name !== '' : workspaceName(value.name) !== value.name)) invalid()
  return value
}

const saveBinding = (store, value) => commit(statusFile(store), JSON.stringify(value))
const matches = (session,data) => !!session && !!data && session.binding===data.binding &&
  session.id===data.id && session.name===data.name
const safeMessage = e => !e?.code && /^[\u3400-\u9fff]/u.test(e?.message) ? e.message : '同步失败，请检查网络、凭证或本地文件权限。'

// Secrets and timers live only for the lifetime of this Harness host.
export class SyncController {
  constructor({makeClient = opts => new GistClient(opts)} = {}) {
    this.makeClient = makeClient
    this.sessions = new Map()
    this.active = new Map()
    this.closed = false
  }

  lock(key) {
    clearInterval(this.sessions.get(key)?.timer)
    this.sessions.delete(key)
  }

  close() {
    this.closed = true
    for (const task of this.active.values()) task.abort()
    for (const key of this.sessions.keys()) this.lock(key)
  }

  async status(store) {
    const data = await loadBinding(store)
    const key = store.root
    const cached = this.sessions.get(key)
    if (cached && !matches(cached, data)) this.lock(key)
    const session = this.sessions.get(key)
    return {binding:data?.binding || '', id:data?.id || '', name:data?.name || '',
      last:data?.last ?? null, unlocked:!!session, interval:session?.interval ?? 0,
      busy:this.active.has(key), problem:session?.problem ?? ''}
  }

  remember(store, {binding, id, name}, client, interval, guard) {
    const key = store.root
    this.lock(key)
    const current = {client,binding,id,name,interval}
    this.sessions.set(key, current)
    if (!interval) return
    current.timer = setInterval(async () => {
      if (this.closed || this.active.has(key) || this.sessions.get(key) !== current) return
      try {
        await this.run(store, {action:'syncRun', interval, binding}, guard)
      } catch (e) {
        // Pause on failure rather than retrying rejected credentials unattended.
        clearInterval(current.timer)
        current.interval = 0
        current.problem = safeMessage(e)
      }
    }, interval * 60000)
    current.timer.unref?.()
  }

  async run(store, input, guard = () => {}, signal) {
    const {action, binding} = input
    if (this.closed) throw new Error('同步服务已停止')
    if (action === 'syncStatus') return this.status(store)
    const key = store.root
    if (this.active.has(key)) throw new Error('正在同步，请稍后重试')
    const controller = new AbortController()
    const abort = signal ? AbortSignal.any([signal,controller.signal]) : controller.signal
    const check = () => { abort.throwIfAborted(); guard() }
    this.active.set(key, controller)
    try {
      if (action !== 'syncLock' && action !== 'syncDisconnect') check()
      await store.prepare(false, true)
      await directory(folder(store), true)
      await locked(folder(store), async () => {
        const data = await loadBinding(store)
        if (binding !== (data?.binding ?? '')) throw new Error('同步绑定已变化，请刷新后重试。')
        if (action === 'syncLock' && data) { this.lock(key); return }
        if (action === 'syncDisconnect' && data && input.confirm === true) {
          this.lock(key)
          await saveBinding(store, null)
          return
        }
        check()
        if (action === 'syncConnect' && !data && typeof input.create === 'boolean') {
          const name = store.scope === 'global' ? '' : workspaceName(input.name)
          const client = this.makeClient({token:input.token,passphrase:input.passphrase})
          const id = input.create ? await client.create(abort) : validateGistId(input.id)
          if (!input.create) await client.read(id, abort)
          check()
          const device = randomBytes(16).toString('hex')
          const created = {v:1, binding:device, name, id, base:[], paths:[], seen:{}}
          await saveBinding(store, created)
          if (!this.closed) this.remember(store, created, client, 0, guard)
          return
        }
        if (action !== 'syncRun' || !data || ![0,5,15,60].includes(input.interval)) throw new Error('无效的同步操作')
        const session = this.sessions.get(key)
        if (session && !matches(session,data)) {
          this.lock(key)
          throw new Error('同步目标已改变，请刷新并重新解锁。')
        }
        const client = session && !input.token && !input.passphrase
          ? session.client : this.makeClient({token:input.token,passphrase:input.passphrase})
        const updated = await reconcile(store, data, client, abort, check)
        await saveBinding(store, updated)
        if (!this.closed) this.remember(store, updated, client, input.interval, guard)
      }, abort)
    } finally { this.active.delete(key) }
    return this.status(store)
  }
}
