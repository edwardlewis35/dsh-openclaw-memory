import { createHash } from 'node:crypto'
import { basename, join } from 'node:path'
import { hasCredential, localDate, standaloneEntries, syncFiles } from './store.js'

const {readFile, locked, commit} = syncFiles
const defaults = {enabled:false, intervalHours:24, lookbackDays:14, minDays:2, minImportance:8}
const ranges = {intervalHours:[1,720], lookbackDays:[1,90], minDays:[2,30], minImportance:[1,10]}
const batch = 50
const stateFile = store => join(store.root, '.dream.json')
const hash = text => createHash('sha256').update(text).digest('base64url')
const validId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{43}$/.test(id)
const normalize = text => text.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ')
const fingerprint = text => hash(normalize(text))
const stale = () => { throw new Error('候选记忆已变化，请重新预览后选择。') }

function settingsOf(input) {
  if (typeof input?.enabled !== 'boolean' || Object.keys(input).some(k => !Object.hasOwn(defaults, k)))
    throw new Error('请检查梦境整理设置。')
  for (const [key, [min,max]] of Object.entries(ranges)) {
    if (!Number.isInteger(input[key]) || input[key] < min || input[key] > max)
      throw new Error('梦境周期、回看天数、重复天数或重要度超出范围。')
  }
  return {...input}
}

async function readState(store) {
  const raw = await store.prepare(false) && await readFile(stateFile(store))
  if (!raw) return {v:1, settings:{...defaults}, lastRunAt:null, nextRunAt:null, seen:[]}
  const iso = text => typeof text === 'string' && Number.isFinite(Date.parse(text)) && new Date(text).toISOString() === text
  let state
  try { state = JSON.parse(raw) } catch {}
  if (state?.v !== 1 || !Array.isArray(state.seen) || !state.seen.every(validId)
      || !(state.lastRunAt === null || iso(state.lastRunAt))
      || !(state.settings?.enabled ? iso(state.nextRunAt) : state.nextRunAt === null))
    throw new Error('梦境整理记录损坏，已暂停整理。')
  settingsOf(state.settings)
  return state
}

const due = (store, state) => state.settings.enabled && Date.parse(state.nextRunAt) <= store.now.getTime()
const schedule = (store, settings) => settings.enabled
  ? new Date(store.now.getTime() + settings.intervalHours * 3600000).toISOString() : null
const status = ({settings, lastRunAt, nextRunAt}, saved = 0) => ({settings, lastRunAt, nextRunAt, saved})

// This is a deliberately conservative filter in addition to Markdown masking.
// It is not a privacy classifier. A marker never overrides an exclusion.
const marker = /^(?:\[(?:全局|global)\]|【全局】)\s*/i
const restricted = /私密|隐私|保密|机密|敏感|密码|令牌|密钥|口令|验证码|身份证|银行卡|手机号|电话|住址|邮箱|个人信息|仅|本项目|本工作区|当前(?:工作区|项目)|\b(?:private|confidential|internal only|secret|password|token|api[-_ ]?key|workspace only|local only)\b/i
const optOut = /(?:勿|禁止|不(?:要|应|能|可|得|宜)?).{0,10}(?:分享|共享|记住|记忆|保存|公开|外传|同步|全局)|\b(?:do not|don't|never) (?:share|save|remember|sync)\b/i
const transient = /临时|暂时|暂定|待办|待确认|未确认|今天|昨天|明天|今晚|本周|下周|稍后|进行中|进度|下一步|\[[ xX]\]|\b(?:todo|wip|temporary|today|tomorrow|yesterday|pending)\b/i
const identifier = /https?:\/\/|(?:[a-z]:|~|\.\.)[\\/]|\/(?:home|users|root|tmp|var|mnt)\/|[\w.+-]+@[\w.-]+|\b(?:\d{1,3}\.){3}\d{1,3}\b|\d{7}|[a-z\d_-]{32,}/i
function excluded(text) {
  const normalized = normalize(text)
  return !normalized || hasCredential(text) || restricted.test(normalized) || optOut.test(normalized)
    || transient.test(normalized) || identifier.test(normalized)
}

async function collect(store, {settings, seen}, signal) {
  if (!await store.prepare(true)) return []
  const grouped = new Map(), history = new Set(seen)
  let size = 0
  for (let offset = 0; offset < settings.lookbackDays; offset++) {
    signal?.throwIfAborted()
    const date = localDate(store.now, -offset), path = 'memory/' + date + '.md'
    const raw = await readFile(join(store.root, path))
    if (!raw) continue
    size += Buffer.byteLength(raw)
    if (size > 2 * 1024 * 1024) throw new Error('日记超过 2 MiB，请缩短回看天数。')
    for (const row of standaloneEntries(path, raw)) {
      const content = row.content.replace(marker, '').trim()
      if (excluded(content)) continue
      const key = fingerprint(content)
      if (history.has(key)) continue
      const item = grouped.get(key) ?? {content, dates:[], importance:null, marked:false}
      if (item.dates.at(-1) !== date) item.dates.push(date)
      if (row.importance > item.importance) item.importance = row.importance
      item.marked ||= marker.test(row.content)
      grouped.set(key, item)
    }
  }
  const items = []
  for (const {content, dates, importance, marked} of grouped.values()) {
    const days = dates.length
    const reason = marked ? '标记为全局' : days >= settings.minDays ? '跨日重复' : '高重要度'
    if (!marked && days < settings.minDays && importance < settings.minImportance) continue
    // The approval refers to this workspace and this exact preview, not a
    // list index or a client-supplied body.
    const id = hash(JSON.stringify([basename(store.root), content, dates, importance, reason]))
    items.push({id, content, days, importance, reason, dates})
  }
  return items.sort((a,b) => Number(b.reason === '标记为全局') - Number(a.reason === '标记为全局')
    || b.days - a.days || b.importance - a.importance)
}

async function available(global, items) {
  if (!items.length || !await global.prepare(false)) return {items, raw:'', existing:[]}
  const raw = await readFile(join(global.root, 'MEMORY.md'))
  const user = await readFile(join(global.root, 'USER.md'))
  const known = new Set([...standaloneEntries('MEMORY.md', raw), ...standaloneEntries('USER.md', user)]
    .map(item => fingerprint(item.content)))
  const existing = [], pending = []
  for (const item of items) {
    const key = fingerprint(item.content)
    if (known.has(key)) existing.push(key)
    else pending.push(item)
  }
  return {items:pending, raw, existing}
}

function append(raw, chosen) {
  const eol = raw.includes('\r\n') ? '\r\n' : '\n'
  let text = raw || '# 长期记忆' + eol + eol
  if (!text.endsWith('\n')) text += eol
  for (const {content, importance} of chosen)
    text += '- ' + content + (importance ? ' <!-- importance: ' + importance + ' -->' : '') + eol
  // A handwritten, unfinished fence or comment must not swallow new notes.
  const added = standaloneEntries('MEMORY.md', text).slice(-chosen.length)
  if (chosen.some(({content}, i) => added[i]?.content !== content))
    throw new Error('无法安全追加全局记忆，请检查 MEMORY.md 中的代码块或注释。')
  return text
}

const page = items => ({total:items.length, candidates:items.slice(0, batch)})

// All mutations take the workspace lock first, then the shared notebook lock.
// Status, preview and inactive ticks do not create any file, including locks.
export async function dream(store, input, guard, signal) {
  const {action, ids} = input
  if (store.scope !== 'workspace') throw new Error('只能从工作区日记整理全局记忆。')
  const check = () => { signal?.throwIfAborted(); guard() }
  signal?.throwIfAborted()
  const global = store.selectScope('global')
  const tick = action === 'dreamTick'
  if (tick || action === 'dreamStatus' || action === 'dreamPreview') {
    const state = await readState(store)
    if (action === 'dreamPreview') {
      const {items} = await available(global, await collect(store, state, signal))
      return {...status(state), ...page(items)}
    }
    if (!tick || !due(store, state)) return status(state)
  } else if (action === 'dreamRun') {
    if (!Array.isArray(ids) || !ids.length || ids.length > batch || !ids.every(validId)
        || new Set(ids).size !== ids.length) throw new Error('请选择有效的候选记忆。')
  } else if (action === 'dreamSave') settingsOf(input.settings)
  else throw new Error('无效的梦境整理操作。')

  check()
  if (!await store.prepare(false, action === 'dreamSave')) stale()
  return locked(store.root, async () => {
    const state = await readState(store)
    if (tick && !due(store, state)) return status(state)
    if (action === 'dreamSave') {
      const settings = settingsOf(input.settings)
      if (settings.enabled !== state.settings.enabled || settings.intervalHours !== state.settings.intervalHours)
        state.nextRunAt = schedule(store, settings)
      state.settings = settings
      check()
      await commit(stateFile(store), JSON.stringify(state))
      return status(state)
    }
    const candidates = await collect(store, state, signal)
    if (!tick && ids.some(id => !candidates.some(item => item.id === id))) stale()
    const run = async () => {
      const {items, raw, existing} = await available(global, candidates)
      const chosen = items.slice(0, batch).filter(item => tick || ids.includes(item.id))
      if (!tick && chosen.length !== ids.length) stale()
      state.lastRunAt = store.now.toISOString()
      state.nextRunAt = schedule(store, state.settings)
      // A different workspace may have promoted the same fact first. Record
      // the match on an automatic pass so a later deletion is respected here.
      if (tick) state.seen.push(...existing)
      state.seen.push(...chosen.map(item => fingerprint(item.content)))
      const serialized = JSON.stringify(state)
      if (Buffer.byteLength(serialized) > 256 * 1024)
        throw new Error('梦境整理指纹记录已满，请先归档。')
      if (chosen.length) {
        const path = join(global.root, 'MEMORY.md')
        const text = append(raw, chosen)
        if (await readFile(path) !== raw) throw new Error('全局记忆已变化，请重试。')
        check()
        await commit(path, text)
      }
      check()
      await commit(stateFile(store), serialized)
      return {...status(state, chosen.length), ...page(items.filter(item => !chosen.includes(item)))}
    }
    if (!candidates.length) return run()
    check()
    await global.prepare(false, true)
    return locked(global.root, run, signal)
  }, signal)
}
