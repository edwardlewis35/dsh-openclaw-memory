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
      if (e.code !== 'EEXIST') throw e
      if (n >= 100) throw new Error('写入忙，请稍后重试。若进程已异常退出，请检查 .write.lock')
      await delay(25 + Math.random() * 25, undefined, { signal })
    }
  }
  try { return await run() }
  finally { await fd.close(); await unlink(lock) }
}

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

export class MemoryStore {
  constructor(cwd, home, now = new Date()) {
    this.root = workspaceRoot(cwd, home)
    this.base = resolve(this.root, '..')
    this.now = now
    this.today = localDate(now)
    this.recent = [this.today, localDate(now, -1)].map(day => 'memory/' + day + '.md')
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

  async snapshot(all = true) {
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
        docs.push({path, text: mask(text)})
      } catch { skipped.push(path) }
    }
    return {docs, skipped}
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

  async mutate(path, signal, update) {
    await this.prepare(!LONG.includes(path), true)
    const file = join(this.root, path)
    return locked(this.root, async () => {
      const raw = await readFile(file)
      const eol = raw.includes('\r\n') ? '\r\n' : '\n'
      const lines = raw ? raw.replace(/\r?\n$/, '').split(/\r?\n/) : []
      const result = update(lines)
      if (result.action !== 'unchanged') {
        if (await readFile(file) !== raw) throw new Error('记忆已在外部修改，请重试')
        signal?.throwIfAborted()
        await commit(file, lines.length ? lines.join(eol) + eol : '')
      }
      return {path, ...result}
    }, signal)
  }
}
