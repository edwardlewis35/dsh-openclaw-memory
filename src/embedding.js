import {createHash} from 'node:crypto'
import {hasCredential, standaloneEntries} from './store.js'
import {blend, search} from './search.js'

const maxEntries = 64, maxCharacters = 12000, batchSize = 32
const maxDimensions = 8192, maxResponse = 6 * 1024 * 1024, maxCache = 512
class ServiceError extends Error {}
const invalid = () => { throw new ServiceError('向量响应无效，请检查模型是否支持 Embeddings 接口。') }
const sensitive = (text, apiKey) => hasCredential(text) || (apiKey && text.includes(apiKey))
  || /\b(?:https?:\/\/[^/\s]+@|authorization\s*[:=]\s*\S)/i.test(text)

export function normalizeBaseUrl(value) {
  const raw = typeof value === 'string' ? value.trim() : ''
  const error = new Error('请输入 HTTPS 服务基址或本机回环 HTTP 地址，不含凭据、查询参数和片段。')
  if (!/^https?:\/\/[^/]/i.test(raw) || raw.length > 1024 || /[\s\p{Cc}\p{Cf}\\?#@]/u.test(raw)) throw error
  let url
  try { url = new URL(raw) } catch { throw error }
  const local = /^(?:localhost|\[::1\]|127(?:\.\d+){3})$/.test(url.hostname)
  if (url.username || url.password || (url.protocol !== 'https:' && !local)) throw error
  return url.href.replace(/\/+$/, '')
}

function settings({baseUrl, model, apiKey = '', weight = 0.5, includeGlobal, root} = {}) {
  if (typeof model !== 'string' || !model.trim() || model.length > 256 || /[\p{Cc}\p{Cf}]/u.test(model) || hasCredential(model))
    throw new Error('请输入有效的向量模型名称。')
  if (typeof apiKey !== 'string' || !/^[!-~]{0,4096}$/.test(apiKey)) throw new Error('向量服务密钥格式不正确。')
  if (!Number.isFinite(weight) || weight < 0.1 || weight > 0.9) throw new Error('向量权重应在 0.1 到 0.9 之间。')
  return {baseUrl:normalizeBaseUrl(baseUrl), model:model.trim(), apiKey, weight, includeGlobal:includeGlobal === true, root}
}

// Prioritize lexical matches, then rotate through notebooks and record types.
// Send only the standalone content, never paths, timestamps or trigger metadata.
function select(docs, keywords, profile) {
  const allowed = scope => scope === 'workspace' || (scope === 'global' && profile.includeGlobal)
  const priority = keywords.filter(hit => allowed(hit.scope)).slice(0, 12)
  const matches = new Map(), groups = new Map()
  for (const {path, text, scope = 'workspace'} of docs) {
    if (!allowed(scope)) continue
    const group = scope + '/' + (path.startsWith('memory/') ? 'daily' : path)
    if (!groups.has(group)) groups.set(group, [])
    const other = groups.get(group)
    const wanted = priority.filter(hit => hit.path === path && hit.scope === scope)
    if (!wanted.length && other.length >= maxEntries) continue
    const lines = text.split(/\r?\n/)
    for (const {line, content, importance} of standaloneEntries(path, text).reverse()) {
      if (sensitive(content, profile.apiKey)) continue
      const snippet = lines[line - 1].split('<!--')[0].trim()
      const entry = {scope, path, startLine:line, endLine:line, snippet, importance:importance ?? 5}
      const hit = wanted.find(hit => hit.startLine === line)
      if (hit) matches.set(hit, {content, entry})
      else if (other.length < maxEntries) other.push({content, entry})
      else if (!wanted.length) break
    }
  }
  const ordered = priority.map(hit => matches.get(hit))
  for (let i = 0; i < maxEntries; i++) {
    for (const group of groups.values()) if (group[i]) ordered.push(group[i])
  }
  const chosen = []
  let remaining = maxCharacters
  for (const item of ordered) {
    if (!item || item.content.length > remaining) continue
    remaining -= item.content.length
    chosen.push(item)
    if (chosen.length >= maxEntries) break
  }
  return chosen
}

async function vectors(response, count) {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > maxResponse) {
    await response.body?.cancel().catch(() => {})
    if ([401,403].includes(response.status)) throw new ServiceError('向量服务拒绝访问，请检查密钥和模型权限。')
    if (response.status === 429) throw new ServiceError('向量服务请求过多，请稍后重试。')
    invalid()
  }
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > maxResponse) invalid()
    chunks.push(chunk)
  }
  let data
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')).data } catch { invalid() }
  if (!Array.isArray(data) || data.length !== count) invalid()
  const out = []
  for (const [position, row] of data.entries()) {
    const {index = position, embedding} = row ?? {}
    if (!Number.isInteger(index) || index < 0 || index >= count || out[index] ||
        !Array.isArray(embedding) || !embedding.length || embedding.length > maxDimensions ||
        !embedding.every(Number.isFinite)) invalid()
    const norm = Math.sqrt(embedding.reduce((sum, x) => sum + x * x, 0))
    if (!Number.isFinite(norm) || norm === 0) invalid()
    out[index] = Float32Array.from(embedding, x => x / norm)
  }
  return out
}

const digest = text => createHash('sha256').update(text).digest('hex')
const cosine = (a, b) => Math.min(1, a.reduce((sum, x, i) => sum + x * b[i], 0))

export class EmbeddingEngine {
  #fetch
  #timeout
  #cache = new Map()
  #lifetime = new AbortController()
  #active = 0

  constructor({fetchImpl = globalThis.fetch, timeoutMs = 4000} = {}) {
    this.#fetch = fetchImpl
    this.#timeout = timeoutMs
  }

  clear() {
    this.#lifetime.abort()
    this.#lifetime = new AbortController()
    this.#cache.clear()
  }

  async #embed(texts, profile, signal, cache = true) {
    signal?.throwIfAborted()
    if (this.#active >= 3) throw new Error('向量服务正忙，请稍后重试。')
    const {baseUrl, model, apiKey, root} = profile
    const partition = digest(JSON.stringify([baseUrl, model, apiKey, root]))
    const key = text => partition + digest(text)
    const found = new Map(), pending = []
    for (const text of new Set(texts)) {
      const id = key(text)
      const vector = cache && this.#cache.get(id)
      if (vector) {
        this.#cache.delete(id)
        this.#cache.set(id, vector)
        found.set(text, vector)
      } else pending.push(text)
    }
    const timeout = AbortSignal.timeout(this.#timeout)
    const combined = AbortSignal.any([this.#lifetime.signal, timeout, ...(signal ? [signal] : [])])
    const headers = {'Content-Type':'application/json'}
    if (apiKey) headers.Authorization = 'Bearer ' + apiKey
    this.#active++
    try {
      for (let i = 0; i < pending.length; i += batchSize) {
        const input = pending.slice(i, i + batchSize)
        let response
        try {
          combined.throwIfAborted()
          response = await this.#fetch(baseUrl + '/embeddings', {
            method:'POST', redirect:'error', cache:'no-store', headers, signal:combined,
            body:JSON.stringify({model, input, encoding_format:'float'})
          })
        } catch { throw new ServiceError('无法连接向量服务，请检查基址和网络。') }
        const batch = await vectors(response, input.length)
        for (const [index, text] of input.entries()) found.set(text, batch[index])
      }
      combined.throwIfAborted()
      const dimensions = found.get(texts[0]).length
      for (const vector of found.values()) {
        if (vector.length === dimensions) continue
        if (cache) for (const text of found.keys()) this.#cache.delete(key(text))
        invalid()
      }
      if (cache) for (const text of pending) {
        this.#cache.set(key(text), found.get(text))
        if (this.#cache.size > maxCache) this.#cache.delete(this.#cache.keys().next().value)
      }
      return found
    } catch (error) {
      signal?.throwIfAborted()
      if (timeout.aborted) throw new Error('向量服务请求超时，请稍后重试。')
      if (error instanceof ServiceError) throw error
      invalid()
    } finally { this.#active-- }
  }

  async test(profile, signal) {
    const sample = '记忆检索测试'
    const result = await this.#embed([sample], settings(profile), signal, false)
    return {dimensions:result.get(sample).length}
  }

  async search(docs, query, options = {}, profile, signal) {
    signal?.throwIfAborted()
    let keywords
    const fallback = () => keywords
      ? keywords.filter(hit => hit.score >= (options.minScore ?? 0)).slice(0, options.maxResults ?? 6)
      : search(docs, query, options)
    if (!profile || profile.enabled === false || !query.trim() || !query.isWellFormed() || query.length > 4096) return fallback()
    try {
      const config = settings(profile)
      const path = query.trim().toLowerCase()
      if (sensitive(query, config.apiKey) || docs.some(doc => {
        const file = doc.path.toLowerCase()
        return file === path || file === 'memory/' + path || file === 'memory/' + path + '.md'
      })) return fallback()
      keywords = search(docs, query, {...options, minScore:0, maxResults:200})
      const candidates = select(docs, keywords, config)
      if (candidates.length) {
        const result = await this.#embed([query, ...candidates.map(item => item.content)], config, signal)
        signal?.throwIfAborted()
        const question = result.get(query)
        for (const item of candidates) item.similarity = cosine(question, result.get(item.content))
        return blend(keywords, candidates, config.weight, options)
      }
    } catch {
      signal?.throwIfAborted()
    }
    return fallback()
  }
}
