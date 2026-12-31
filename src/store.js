import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'

const MAX_BYTES = 256 * 1024
const LONG = ['USER.md', 'MEMORY.md']
const NOTE = /^memory\/[\p{L}\p{N}][\p{L}\p{N}_. -]{0,118}\.md$/u
const DEVICE = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?: *\.|$)/i
const pad = n => String(n).padStart(2, '0')

export function localDate(now, shift = 0) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + shift, 12)
  return [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-')
}

export function workspaceRoot(cwd, home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')) {
  if (!cwd || !isAbsolute(cwd)) throw new Error('当前会话没有有效的工作目录')
  const absolute = resolve(cwd)
  const key = process.platform === 'win32' ? absolute.toLowerCase() : absolute
  const slug = basename(key).replace(/[^\p{L}\p{N}_-]/gu, '_').slice(0, 36) || 'root'
  const hash = createHash('sha256').update(key).digest('hex').slice(0, 20)
  if (/^~(?:[/\\]|$)/.test(home)) home = join(homedir(), home.slice(1))
  return resolve(home, 'openclaw-memory', slug + '-' + hash)
}

export function isMemoryPath(path) {
  return typeof path === 'string' && (LONG.includes(path)
    || (NOTE.test(path) && !DEVICE.test(basename(path))))
}

// A conservative guard for common credential forms, not a general DLP classifier.
const credential = /-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:sk-|gh[pousr]_|github_pat_|AKIA)[\w-]{12,}|\bbearer\s+\S{8,}|(?:pass(?:word|wd)|api[-_ ]?key|secret|access[_ -]?token|token|密码|密钥|口令|令牌)["']?\s*(?:为|是|[=:：])\s*\S/i
const hidden = '[已隐藏疑似凭据]'
export const hasCredential = text => text.includes(hidden) || credential.test(text.normalize('NFKC'))
function mask(text) {
  let inKey = false
  return text.split(/\r?\n/).map(line => {
    if (/-----BEGIN [\w ]*PRIVATE KEY-----/i.test(line)) inKey = true
    const skip = inKey || credential.test(line)
    if (/-----END [\w ]*PRIVATE KEY-----/i.test(line)) inKey = false
    return skip ? hidden : line
  }).join('\n')
}

async function stat(path) {
  try { return await lstat(path) }
  catch (e) { if (e.code !== 'ENOENT') throw e }
}

// Do not traverse links in the memory tree, including Windows directory junctions.
async function directory(path, create = false) {
  if (create) {
    try { await mkdir(path, { mode: 0o700 }) }
    catch (e) { if (e.code !== 'EEXIST') throw e }
  }
  const info = await stat(path)
  if (info && (!info.isDirectory() || info.isSymbolicLink())) throw new Error('记忆目录不是普通目录')
  return !!info
}

async function readFile(path) {
  const info = await stat(path)
  if (!info) return ''
  if (!info.isFile() || info.nlink !== 1 || info.isSymbolicLink()) throw new Error('只允许读取无链接的普通文件')
  if (info.size > MAX_BYTES) throw new Error('记忆文件超过 256 KiB，请拆分')
  const fd = await open(path, 'r')
  try {
    const current = await fd.stat()
    if (current.dev !== info.dev || current.ino !== info.ino || current.nlink !== 1 || current.size > MAX_BYTES)
      throw new Error('文件已变动，请重试')
    const bytes = await fd.readFile()
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } finally { await fd.close() }
}

async function commit(path, data) {
  if (Buffer.byteLength(data) > MAX_BYTES) throw new Error('记忆文件已满，请精简或拆分')
  const temp = path + '.' + randomUUID() + '.tmp'
  const file = await open(temp, 'wx', 0o600)
  try {
    try {
      await file.writeFile(data, 'utf8')
      await file.sync()
    } finally { await file.close() }
    await rename(temp, path)
  } catch (err) {
    await unlink(temp).catch(() => {})
    throw err
  }
}

async function locked(root, run, signal) {
  const lock = join(root, '.write.lock')
  let fd
  for (let n = 0; !fd; n++) {
    signal?.throwIfAborted()
    try { fd = await open(lock, 'wx', 0o600) }
    catch (e) {
      // Windows can briefly deny creation while another process's unlink is pending.
      const pending = process.platform === 'win32' && ['EPERM','EACCES','EBUSY'].includes(e.code)
      if (e.code !== 'EEXIST' && !pending) throw e
      if (pending && n >= 100) throw e
      if (n >= 100) throw new Error('写入忙，请稍后重试。若进程已异常退出，请检查 .write.lock')
      await delay(25 + Math.random() * 25, undefined, { signal })
    }
  }
  try { return await run() }
  finally { await fd.close(); await unlink(lock) }
}

export const syncFiles = {directory, readFile, commit, locked}
export const syncKey = ({path,row}) => createHash('sha256').update(path).update('\0').update(row).digest('hex')

function plain(line, daily) {
  return line.replace(daily ? /^[-*+] +(?:\[\d\d:\d\d\] +)?/ : /^[-*+] +/, '')
    .replace(/\s*<!--\s*(?:trigger|importance):.*?-->/gi, '').trim()
}

function bulletIndex(lines, content, required, daily) {
  const matches = []
  lines.forEach((line, index) => {
    if (/^[-*+] +/.test(line) && plain(line, daily) === content.trim()) matches.push(index)
  })
  if (required && matches.length !== 1) throw new Error('需要唯一匹配一条完整的列表正文，请先用 memory_get 核对')
  return matches[0] ?? -1
}

function checkText(value, limit = 800) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit ||
      /[\u0000-\u001f\u007f\u2028\u2029]|<!--|-->/.test(value))
    throw new Error('请提供不含控制字符或注释的单行正文，长度上限 ' + limit)
  if (credential.test(value) || value.includes(hidden)) throw new Error('拒绝写入疑似凭据')
  return value.trim()
}

function metadata(trigger, importance) {
  let result = ''
  if (trigger !== undefined) {
    const parts = checkText(trigger, 160).split(/[,;，；]/).map(t => t.trim())
    if (parts.length > 8 || parts.some(t => t.length < 2 || t.length > 48 || /[<>]/.test(t)))
      throw new Error('触发词最多 8 个，每个 2–48 字符')
    result += ' <!-- trigger: ' + parts.join(', ') + ' -->'
  }
  if (importance !== undefined) {
    if (!Number.isInteger(importance) || importance < 1 || importance > 10) throw new Error('重要度应为 1–10 的整数')
    result += ' <!-- importance: ' + importance + ' -->'
  }
  return result
}

// A global and a local file can have identical bytes and line numbers.
const revisionOf = (raw, scope) => createHash('sha256').update(scope === 'global' ? 'global\0' : '').update(raw).digest('hex')
const PAGE_SIZE = 12
const fold = text => text.normalize('NFKC').toLowerCase()
const prefixOf = (row, daily) => row.match(daily ? /^[-*+] +(?:\[(\d\d:\d\d)\] +)?/ : /^[-*+] +/)

// Parse the masked view for both listing and revalidation under the write lock.
// Only self-contained bullets can be safely changed by a single-line editor.
function records({path, text, revision}, onlyLine) {
  const kind = path === 'USER.md' ? 'user' : path === 'MEMORY.md' ? 'long' : 'daily'
  const rows = text.split('\n'), items = []
  let fence = '', comment = false
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i], trimmed = row.trim()
    if (fence) {
      if (trimmed.startsWith(fence) && !trimmed.slice(fence.length).trim()) fence = ''
      continue
    }
    if (comment) { comment = !row.includes('-->'); continue }
    fence = trimmed.match(/^(?:~{3,}|\x60{3,})/)?.[0] ?? ''
    if (row.lastIndexOf('<!--') > row.lastIndexOf('-->')) comment = true
    if (fence || !trimmed || /^#{1,6}\s|^<!--/.test(trimmed) || (onlyLine && onlyLine !== i + 1)) continue
    const prefix = prefixOf(row, kind === 'daily')
    const body = row.slice(prefix?.[0].length ?? 0)
    const split = body.indexOf('<!--')
    const content = (split < 0 ? body : body.slice(0, split)).trim()
    if (!content) continue
    const tags = split < 0 ? '' : body.slice(split).trim()
    const fields = tags.length <= 240 && tags.match(/^(?:<!--\s*trigger:\s*([^<>]+?)-->\s*)?(?:<!--\s*importance:\s*(10|[1-9])\s*-->)?$/i)
    const trigger = fields?.[1]?.trim() || '', importance = fields?.[2] ? Number(fields[2]) : null
    const next = rows[i + 1] ?? ''
    let editable = !!(prefix && body.startsWith(content) && fields && !comment && !(kind === 'daily' && trigger)
      && (!next.trim() || /^(?:[-*+] |#{1,6}\s)/.test(next)))
    if (editable) {
      try { checkText(content); metadata(trigger || undefined, importance ?? undefined) }
      catch { editable = false }
    }
    items.push({path, line:i + 1, kind, content, time:prefix?.[1] ?? '', trigger, importance, revision, editable})
  }
  return items.reverse()
}

const dated = /^memory\/(\d{4}-\d{2}-\d{2})\.md$/
function syncPath(path) {
  if (LONG.includes(path)) return true
  const date = typeof path === 'string' && dated.exec(path)?.[1]
  if (!date) return false
  const day = new Date(date + 'T00:00:00Z')
  return Number.isFinite(day.getTime()) && day.toISOString().startsWith(date)
}

// Allow only the two metadata comments parsed by records(). No other markup,
// line breaks, invisible controls or invalid UTF-16 can cross the sync boundary.
function syncable(item, row) {
  return item?.editable && row.length <= 1100 && row.isWellFormed()
    && !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(row) && !/[<>]/.test(item.content)
    && !credential.test(row.normalize('NFKC'))
    && (!item.time || /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(item.time))
}

export function validateSyncEntry(entry) {
  const {path, row} = entry ?? {}
  if (!syncPath(path) || typeof row !== 'string' || row.length > 1100 ||
      !syncable(records({path, text:row})[0], row)) throw new Error('同步记忆路径、正文或标签不合法')
  return {path, row}
}

// Dream consolidation and sync both cross a notebook boundary. Neither may
// include a redacted, multiline, hidden or otherwise non-editable bullet.
export function standaloneEntries(path, raw) {
  const rows = raw.split(/\r?\n/)
  return records({path, text:mask(raw)}).reverse().filter(item => syncable(item, rows[item.line - 1]))
}

function syncRows(path, raw) {
  const rows = raw.split(/\r?\n/)
  return new Map(standaloneEntries(path, raw).map(({line}) => [line, rows[line - 1]]))
}

const sameRows = (a, b) => a.size === b.size && [...a].every(row => b.has(row))

function syncGroups(entries) {
  if (!Array.isArray(entries)) throw new Error('同步记忆清单无效')
  const groups = new Map()
  for (const entry of entries) {
    const {path, row} = validateSyncEntry(entry)
    if (!groups.has(path)) groups.set(path, new Set())
    groups.get(path).add(row)
  }
  return groups
}

// Unlike normal recall, incomplete scans must fail. A skipped file could be
// mistaken for a deletion on every other device.
async function syncScan(store) {
  const names = (await readdir(store.root)).filter(name => LONG.includes(name))
  if (await store.prepare(true)) {
    for (const name of (await readdir(join(store.root, 'memory'))).sort()) {
      const path = 'memory/' + name
      if (dated.test(path)) names.push(path)
    }
  }
  if (names.length > 512) throw new Error('同步记忆文件超过扫描上限')
  const files = new Map()
  let size = 0
  for (const path of names) {
    if (!syncPath(path)) throw new Error('日记日期无效，请检查后同步')
    const file = join(store.root, path)
    const raw = await readFile(file)
    if (!await stat(file)) throw new Error('同步期间文件已丢失，请重试')
    size += Buffer.byteLength(raw)
    if (size > 2 * 1024 * 1024) throw new Error('同步记忆超过 2 MiB 扫描上限')
    files.set(path, {raw, lines:syncRows(path, raw)})
  }
  return files
}

function syncText(path, raw, lines, desired) {
  const chunks = raw.split(/(?<=\n)/)
  const existing = new Set(lines.values())
  for (const [line, row] of lines) if (!desired.has(row)) chunks[line - 1] = ''
  let text = chunks.join('')
  const additions = [...desired].filter(row => !existing.has(row))
  if (additions.length) {
    const eol = raw.includes('\r\n') ? '\r\n' : '\n'
    if (!raw) text = '# ' + (path === 'USER.md' ? '用户偏好' : path === 'MEMORY.md' ? '长期记忆' : path.slice(7, -3)) + eol + eol
    if (text && !text.endsWith('\n')) text += eol
    text += additions.join(eol) + eol
  }
  if (Buffer.byteLength(text) > MAX_BYTES) throw new Error('同步后记忆文件将超过 256 KiB')
  if (text !== raw && !sameRows(new Set(syncRows(path, text).values()), desired))
    throw new Error('同步会改变手写内容的结构，请检查记忆文件')
  return text
}

async function writeSyncChanges(store, changes, signal) {
  if (!changes.length) return
  if (changes.some(c => dated.test(c.path))) await store.prepare(true, true)
  const backups = join(store.root, '.sync-backups')
  const dir = join(backups, Date.now() + '-' + randomUUID())
  if (changes.some(c => c.existed)) {
    await directory(backups, true)
    await mkdir(dir, {mode:0o700})
    for (const c of changes) {
      if (!c.existed) continue
      if (dated.test(c.path)) await directory(join(dir, 'memory'), true)
      await commit(join(dir, c.path), c.raw)
    }
  }
  const written = []
  try {
    for (const c of changes) {
      if (await readFile(c.file) !== c.raw || !!await stat(c.file) !== c.existed)
        throw new Error('记忆已在外部修改，请重新同步')
      signal?.throwIfAborted()
      await commit(c.file, c.text)
      written.push(c)
    }
  } catch (error) {
    for (const c of written.reverse()) {
      if (await readFile(c.file) !== c.text) continue
      if (c.existed) await commit(c.file, c.raw)
      else await unlink(c.file)
    }
    throw error
  }
}

export class MemoryStore {
  constructor(cwd, home, now = new Date(), scope = 'workspace') {
    if (scope !== 'workspace' && scope !== 'global') throw new Error('无效的记忆范围')
    const local = workspaceRoot(cwd, home)
    this.cwd = cwd
    this.scope = scope
    this.base = resolve(local, '..')
    // Workspace folders always end in a digest. The fixed sibling never aliases one.
    this.root = scope === 'global' ? join(this.base, 'global') : local
    this.now = now
    this.today = localDate(now)
    this.recent = [this.today, localDate(now, -1)].map(day => 'memory/' + day + '.md')
  }

  selectScope(scope = 'workspace') {
    return scope === this.scope ? this : new MemoryStore(this.cwd, resolve(this.base, '..'), this.now, scope)
  }

  async syncEntries({known, paths = []} = {}) {
    if (!await this.prepare(false)) return []
    return locked(this.root, async () => {
      const entries = []
      const files = await syncScan(this)
      if (paths.some(path => !files.has(path))) throw new Error('已同步的本地文件缺失，请恢复原文件后重试。')
      for (const [path, {lines,raw}] of files) {
        if (known?.size) {
          // A hand-edited bullet can become a multiline or protected record
          // without being deleted. Do not propagate that as a remote removal.
          const rows = raw.split(/\r?\n/)
          for (const [index,row] of rows.entries()) {
            if (!lines.has(index + 1) && known.has(syncKey({path,row})))
              throw new Error('已有记忆变为只读或多行格式，请先核对原文件。')
          }
        }
        for (const row of new Set(lines.values())) entries.push({path, row})
      }
      return entries
    })
  }

  async applySync(before, after, signal) {
    const previous = syncGroups(before), desired = syncGroups(after)
    signal?.throwIfAborted()
    await this.prepare(false, true)
    return locked(this.root, async () => {
      const files = await syncScan(this)
      const changes = []
      const paths = new Set([...files.keys(), ...previous.keys(), ...desired.keys()])
      if (paths.size > 512) throw new Error('同步记忆文件超过扫描上限')
      let size = 0
      for (const path of paths) {
        const {raw = '', lines = new Map()} = files.get(path) ?? {}
        if (!sameRows(new Set(lines.values()), previous.get(path) ?? new Set()))
          throw new Error('本地记忆已变化，请重新同步')
        const text = syncText(path, raw, lines, desired.get(path) ?? new Set())
        size += Buffer.byteLength(text)
        if (size > 2 * 1024 * 1024) throw new Error('同步后记忆将超过 2 MiB')
        if (text !== raw) changes.push({path, file:join(this.root, path), existed:files.has(path), raw, text})
      }
      await writeSyncChanges(this, changes, signal)
    }, signal)
  }

  async snapshotScopes(scope = 'all', all = true, withRevision = false) {
    const stores = (scope === 'all' ? ['workspace', 'global'] : [scope]).map(key => this.selectScope(key))
    const docs = [], skipped = []
    for (const store of stores) {
      const prefix = store.scope === 'global' ? 'global/' : ''
      try {
        const snapshot = await store.snapshot(all, withRevision)
        for (const doc of snapshot.docs) docs.push({...doc, scope:store.scope})
        for (const path of snapshot.skipped) skipped.push(prefix + path)
      } catch (err) {
        if (stores.length === 1) throw err
        // An unreadable directory must not suppress the other notebook.
        skipped.push(store.scope + '/')
      }
    }
    return {docs, skipped}
  }

  async prepare(daily, create = false) {
    if (create) await mkdir(resolve(this.base, '..'), {recursive: true, mode: 0o700})
    if (!await directory(this.base, create) || !await directory(this.root, create)) return false
    return !daily || await directory(join(this.root, 'memory'), create)
  }

  async get(path, from = 1, lines = 40) {
    if (!isMemoryPath(path)) throw new Error('路径限 MEMORY.md、USER.md 或 memory/ 下的单层 Markdown 文件')
    if (!Number.isSafeInteger(from) || from < 1 || !Number.isInteger(lines) || lines < 1 || lines > 200)
      throw new Error('from 从 1 开始，lines 取 1–200')
    const raw = await this.prepare(!LONG.includes(path)) ? await readFile(join(this.root, path)) : ''
    const rows = raw ? mask(raw).replace(/\n$/, '').split('\n') : []
    const slice = rows.slice(from - 1, from - 1 + lines).join('\n')
    const text = slice.slice(0, 12000)
    const end = from <= rows.length ? from + text.split('\n').length - 1 : rows.length
    return {path, from, end, totalLines: rows.length, text, truncated: slice.length > text.length || end < rows.length}
  }

  async snapshot(all = true, withRevision = false) {
    const docs = [], skipped = []
    if (!await this.prepare(false)) return {docs, skipped}
    const names = new Set([...LONG, ...this.recent])
    if (all && await this.prepare(true)) {
      const files = (await readdir(join(this.root, 'memory'))).map(file => 'memory/' + file)
        .filter(isMemoryPath).sort().reverse()
      for (const path of files) names.add(path)
    }
    let remaining = 2 * 1024 * 1024, scanned = 0
    for (const path of names) {
      if (++scanned > 512 || remaining <= 0) { skipped.push('已达到扫描上限'); break }
      try {
        if (!all && !LONG.includes(path) && !await this.prepare(true)) break
        const text = await readFile(join(this.root, path))
        if (!text) continue
        const bytes = Buffer.byteLength(text)
        if (bytes > remaining) { skipped.push(path); continue }
        remaining -= bytes
        const doc = {path, text:mask(text)}
        if (withRevision) doc.revision = revisionOf(text, this.scope)
        docs.push(doc)
      } catch { skipped.push(path) }
    }
    return {docs, skipped}
  }

  async listEntries({query = '', kind = 'all', page = 1, range} = {}) {
    const counts = {all:0, user:0, long:0, daily:0}
    if (typeof query !== 'string' || query.length > 512 || !Number.isSafeInteger(page) || page < 1
        || typeof kind !== 'string' || !Object.hasOwn(counts, kind)) throw new Error('无效的记忆筛选条件')
    const words = fold(query).trim().split(/\s+/).filter(Boolean)
    const {docs, skipped} = range === undefined
      ? await this.snapshot(true, true) : await this.snapshotScopes(range, true, true)
    let total = 0, last = [], items = []
    for (const doc of docs) {
      for (const item of records(doc)) {
        if (words.length) {
          const text = fold([item.path, item.content, item.time, item.trigger, item.importance].join(' '))
          if (!words.every(word => text.includes(word))) continue
        }
        counts.all++
        counts[item.kind]++
        if (kind !== 'all' && kind !== item.kind) continue
        if (total % PAGE_SIZE === 0) {
          last = []
          if (total / PAGE_SIZE + 1 === page) items = last
        }
        if (doc.scope) item.range = doc.scope
        if (item.content.length > 1200) item.content = item.content.slice(0, 1200) + '…'
        last.push(item)
        total++
      }
    }
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
    return {items:page > pages ? last : items, total, page:Math.min(page, pages), pages, counts, skipped}
  }

  async changeEntry({action, path, line, revision, content, trigger, importance}, signal) {
    if (!isMemoryPath(path) || !['edit', 'delete'].includes(action) || !Number.isSafeInteger(line) || line < 1
        || typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision)) throw new Error('无效的记忆条目或版本')
    return this.mutate(path, signal, (lines, raw) => {
      if (revisionOf(raw, this.scope) !== revision) throw new Error('文件已变更，请刷新后重试')
      const [item] = records({path, text:mask(raw)}, line)
      if (!item?.editable) throw new Error('该行不可编辑，请核对原文件')
      if (action === 'delete') return {action:'removed', line, row:null}
      const daily = item.kind === 'daily'
      const next = content === undefined ? item.content : checkText(content)
      const tags = trigger === undefined ? item.trigger : trigger
      const rank = importance === undefined ? item.importance : importance
      if (daily && tags !== '' && tags !== null) throw new Error('日记不支持触发词')
      if (next !== item.content && bulletIndex(lines, next, false, daily) >= 0)
        throw new Error('新正文已经存在，请核对后重试')
      const old = lines[line - 1], prefix = prefixOf(old, daily)[0]
      const suffix = tags === item.trigger && rank === item.importance
        ? old.slice(prefix.length + item.content.length)
        : metadata(tags === '' || tags === null ? undefined : tags, rank === '' || rank === null ? undefined : rank)
      const row = prefix + next + suffix
      return {action:row === old ? 'unchanged' : 'updated', line, row}
    }, false)
  }

  async write({target = 'daily', content, replace, trigger, importance}, signal) {
    content = checkText(content)
    if (replace !== undefined) replace = checkText(replace)
    const targets = {daily: this.recent[0], long: 'MEMORY.md', user: 'USER.md'}
    if (!Object.hasOwn(targets, target)) throw new Error('target 应为 daily、long 或 user')
    if (target === 'daily' && trigger !== undefined) throw new Error('日记不支持触发词')
    const suffix = metadata(trigger, importance)
    return this.mutate(targets[target], signal, lines => {
      const old = replace === undefined ? -1 : bulletIndex(lines, replace, true, target === 'daily')
      const duplicate = bulletIndex(lines, content, false, target === 'daily')
      if (duplicate >= 0 && duplicate !== old) {
        if (old >= 0) throw new Error('新正文已经存在，请核对后删除旧条目')
        return {action:'unchanged', line:duplicate + 1}
      }
      const time = target === 'daily' ? '[' + pad(this.now.getHours()) + ':' + pad(this.now.getMinutes()) + '] ' : ''
      const row = '- ' + time + content + suffix
      if (old >= 0) {
        lines[old] = row
        return {action:'updated', line:old + 1}
      }
      if (!lines.length) lines.push('# ' + ({daily:this.today, user:'用户偏好', long:'长期记忆'})[target], '')
      return {action:'saved', line:lines.push(row)}
    })
  }

  async forget({path, content}, signal) {
    if (!isMemoryPath(path)) throw new Error('无效记忆路径')
    content = checkText(content)
    return this.mutate(path, signal, lines => {
      const old = bulletIndex(lines, content, true, !LONG.includes(path))
      lines.splice(old, 1)
      return {action:'removed', line:old + 1}
    })
  }

  async mutate(path, signal, update, create = true) {
    if (!await this.prepare(!LONG.includes(path), create)) throw new Error('记忆文件已不存在，请刷新后重试')
    const file = join(this.root, path)
    return locked(this.root, async () => {
      const raw = await readFile(file)
      const eol = raw.includes('\r\n') ? '\r\n' : '\n'
      const lines = raw ? raw.replace(/\r?\n$/, '').split(/\r?\n/) : []
      const {row, ...result} = update(lines, raw)
      if (result.action !== 'unchanged') {
        if (await readFile(file) !== raw) throw new Error('记忆已在外部修改，请重试')
        signal?.throwIfAborted()
        if (row === undefined) await commit(file, lines.length ? lines.join(eol) + eol : '')
        else {
          // Preserve even mixed line endings and the absence of a final newline.
          const chunks = raw.split(/(?<=\n)/), index = result.line - 1
          chunks[index] = row === null ? '' : row + (chunks[index].match(/\r?\n$/)?.[0] ?? '')
          await commit(file, chunks.join(''))
        }
      }
      return {path, ...result}
    }, signal)
  }
}
