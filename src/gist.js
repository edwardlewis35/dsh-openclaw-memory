import {createCipheriv, createDecipheriv, hkdfSync, randomBytes, scrypt} from 'node:crypto'
import {promisify} from 'node:util'

const derive = promisify(scrypt)
const marker = 'dsh-memory-v1.txt'
const devicePattern = /^dsh-memory-([0-9a-f]{32})\.txt$/
const maxFile = 700 * 1024
const maxTotal = 8 * 1024 * 1024
const maxResponse = 12 * 1024 * 1024
const bytes = text => Buffer.byteLength(text, 'utf8')
const invalid = () => { throw new Error('Gist 不是完整的记忆同步文件，已停止同步。') }
const tooLarge = () => { throw new Error('Gist 超出同步容量或文件数量限制，请先整理记忆。') }

export function validateGistId(id) {
  if (typeof id !== 'string' || !/^[0-9a-f]{1,64}$/i.test(id)) throw new Error('Gist ID 应为十六进制字符串，请勿粘贴完整网址。')
  return id.toLowerCase()
}

// Only a public salt and authenticated ciphertext go to GitHub. The marker
// verifies the passphrase even before a device has published any memories.
function seal(key, name, value) {
  const data = Buffer.from(JSON.stringify(value))
  if (data.length > maxFile) tooLarge()
  const salt = randomBytes(16), iv = randomBytes(12)
  const subkey = hkdfSync('sha256', key, salt, name, 32)
  const cipher = createCipheriv('aes-256-gcm', subkey, iv)
  cipher.setAAD(Buffer.from(name))
  const body = Buffer.concat([cipher.update(data), cipher.final()])
  return Buffer.concat([salt, iv, cipher.getAuthTag(), body]).toString('base64url')
}

function unpack(text) {
  if (typeof text !== 'string' || !text.length || !/^[\w-]+$/.test(text)) invalid()
  const buf = Buffer.from(text, 'base64url')
  if (buf.toString('base64url') !== text) invalid()
  return buf
}

function open(key, name, envelope) {
  const data = unpack(envelope)
  if (data.length < 46 || data.length > maxFile + 44) invalid()
  try {
    const subkey = hkdfSync('sha256', key, data.subarray(0,16), name, 32)
    const cipher = createDecipheriv('aes-256-gcm', subkey, data.subarray(16,28))
    cipher.setAAD(Buffer.from(name))
    cipher.setAuthTag(data.subarray(28,44))
    const plain = Buffer.concat([cipher.update(data.subarray(44)), cipher.final()])
    const value = JSON.parse(plain.toString('utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalid()
    return value
  } catch {
    throw new Error('同步口令有误或 Gist 密文已损坏，未应用远端记忆。')
  }
}

async function readJson(response) {
  if (Number(response.headers.get('content-length')) > maxResponse) {
    await response.body?.cancel().catch(() => {})
    tooLarge()
  }
  const chunks = []
  let size = 0
  if (!response.body) invalid()
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > maxResponse) tooLarge()
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { invalid() }
}

function check(result, expected) {
  if (!result || result.public !== false) throw new Error('仅支持 Secret Gist，拒绝使用公开或未知可见性的 Gist。')
  if (result.truncated || !result.files || typeof result.files !== 'object' || Array.isArray(result.files)) invalid()
  const id = validateGistId(result.id)
  if (expected && id !== expected) invalid()
  const files = new Map()
  let total = 0
  for (const [name,file] of Object.entries(result.files)) {
    if (name !== marker && !devicePattern.test(name)) invalid()
    if (file?.truncated || typeof file?.content !== 'string' || (file.filename && file.filename !== name)) invalid()
    total += bytes(file.content)
    files.set(name, file.content)
  }
  if (!files.has(marker)) invalid()
  if (files.size > 101 || total > maxTotal) tooLarge()
  return {id, files, total}
}

export class GistClient {
  #token
  #passphrase
  #fetch
  #timeout
  #key
  #salt
  #last

  constructor({token,passphrase,fetchImpl=globalThis.fetch,timeoutMs=15000}) {
    if (typeof token !== 'string' || !/^[!-~]{1,512}$/.test(token))
      throw new Error('请输入有效的 GitHub 令牌。')
    if (typeof passphrase !== 'string' || passphrase.trim().length < 12 || passphrase.length > 256 || !passphrase.isWellFormed())
      throw new Error('同步口令需要 12–256 个字符。')
    this.#token = token
    this.#passphrase = passphrase
    this.#fetch = fetchImpl
    this.#timeout = timeoutMs
  }

  async #request(method, id, body, signal) {
    const timeout = AbortSignal.timeout(this.#timeout)
    const combined = signal ? AbortSignal.any([signal,timeout]) : timeout
    let response
    try {
      combined.throwIfAborted()
      response = await this.#fetch('https://api.github.com/gists' + (id ? '/' + validateGistId(id) : ''), {
        method, redirect:'error', signal:combined, cache:'no-store',
        headers:{Accept:'application/vnd.github+json', Authorization:'Bearer ' + this.#token,
          'X-GitHub-Api-Version':'2026-03-10', 'User-Agent':'dsh-openclaw-memory', 'Content-Type':'application/json'},
        body:body && JSON.stringify(body)
      })
      if (response.ok) return await readJson(response)
      await response.body?.cancel().catch(() => {})
    } catch {
      signal?.throwIfAborted()
      if (timeout.aborted) throw new Error('GitHub 请求超时，请稍后重试。')
      throw new Error('无法读取 GitHub 响应，请检查网络和 Gist 容量。')
    }
    if (response.status === 401) throw new Error('GitHub 令牌无效或已过期。')
    if ([403,429].includes(response.status)) throw new Error('请检查令牌的 Gists 读写权限或稍后再试。')
    if (response.status === 404) throw new Error('找不到 Gist，请检查 ID 和访问权限。')
    throw new Error('GitHub 请求失败，请稍后重试。')
  }

  async #deriveKey(salt) {
    if (this.#salt === salt) return this.#key
    const bytes = unpack(salt)
    if (bytes.length !== 16) invalid()
    const key = await derive(this.#passphrase, bytes, 32, {N:32768, r:8, p:1, maxmem:64 * 1024 * 1024})
    this.#salt = salt
    this.#key = key
    return key
  }

  async create(signal) {
    signal?.throwIfAborted()
    const salt = randomBytes(16).toString('base64url')
    const key = await this.#deriveKey(salt)
    const content = salt + '.' + seal(key, marker, {version:1, kind:'dsh-memory'})
    const response = await this.#request('POST', '', {
      public:false, description:'DeepSeek Harness · Encrypted memory', files:{[marker]:{content}}
    }, signal)
    const created = check(response)
    if (created.files.get(marker) !== content || created.files.size !== 1) invalid()
    this.#last = created
    return created.id
  }

  async read(id, signal) {
    id = validateGistId(id)
    const result = check(await this.#request('GET', id, undefined, signal), id)
    const parts = result.files.get(marker).split('.')
    if (parts.length !== 2) invalid()
    const key = await this.#deriveKey(parts[0])
    const info = open(key, marker, parts[1])
    if (info.version !== 1 || info.kind !== 'dsh-memory') invalid()
    const devices = new Map()
    for (const [name,content] of result.files) {
      if (name !== marker) devices.set(name.match(devicePattern)[1],open(key,name,content))
    }
    this.#last = result
    return devices
  }

  async write(id, deviceId, value, signal) {
    id = validateGistId(id)
    if (typeof deviceId !== 'string' || !/^[a-f0-9]{32}$/.test(deviceId)) invalid()
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalid()
    const name = 'dsh-memory-' + deviceId + '.txt'
    const previous = this.#last
    // Check visibility again immediately before writing. Other devices may
    // update their own files concurrently, but never overwrite their files.
    await this.read(id, signal)
    const {files,total} = this.#last
    if (previous?.id === id && (files.get(marker) !== previous.files.get(marker) ||
        files.get(name) !== previous.files.get(name))) throw new Error('当前设备的远端文件已变化，请重新同步。')
    const content = seal(this.#key, name, value)
    if ((!files.has(name) && files.size >= 101) || total - bytes(files.get(name) || '') + bytes(content) > maxTotal) tooLarge()
    const result = check(await this.#request('PATCH', id, {files:{[name]:{content}}}, signal), id)
    if (result.files.get(name) !== content || result.files.get(marker) !== files.get(marker)) invalid()
    this.#last = result
  }
}
