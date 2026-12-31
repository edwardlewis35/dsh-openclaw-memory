import { join } from 'node:path'
import { EmbeddingEngine, normalizeBaseUrl } from './embedding.js'
import { hasCredential, syncFiles } from './store.js'
import { search } from './search.js'

const defaults = {
  enabled:false, baseUrl:'http://127.0.0.1:11434/v1', model:'nomic-embed-text',
  weight:0.6, includeGlobal:false
}
const fileOf = store => join(store.root, '.embedding.json')

function validate(value) {
  if (!value || typeof value.enabled !== 'boolean' || typeof value.includeGlobal !== 'boolean' ||
      !Number.isFinite(value.weight) || value.weight < 0.1 || value.weight > 0.9)
    throw new Error('请检查向量开关和权重，权重范围为 0.1 到 0.9。')
  const {enabled, weight, includeGlobal} = value
  if (typeof value.model !== 'string' || !/^[\p{L}\p{N}_.:@/+~-]{1,200}$/u.test(value.model.trim()) ||
      hasCredential(value.model)) throw new Error('请输入有效的 Embedding 模型名。')
  if (typeof value.baseUrl !== 'string' || value.baseUrl.length > 1024 || hasCredential(value.baseUrl))
    throw new Error('请填写模型服务基址，密钥应单独填写。')
  return {enabled, baseUrl:normalizeBaseUrl(value.baseUrl), model:value.model.trim(), weight, includeGlobal}
}

async function read(store) {
  const raw = await store.prepare(false) && await syncFiles.readFile(fileOf(store))
  if (!raw) return {settings:{...defaults}, requiresKey:false}
  const {settings, requiresKey} = JSON.parse(raw)
  if (typeof requiresKey !== 'boolean') throw new Error('向量配置文件无效。')
  return {settings:validate(settings), requiresKey}
}

// Only an authenticated settings request may supply a key. Never take it from
// Markdown, tool parameters, a different workspace or an earlier endpoint.
export class Retrieval {
  #keys = new Map()
  #engine
  #generation = 0
  constructor(engine = new EmbeddingEngine()) { this.#engine = engine }

  #key(store, baseUrl) {
    const entry = this.#keys.get(store.root)
    return entry?.baseUrl === baseUrl ? entry.apiKey : undefined
  }

  async manage(store, input, guard, signal) {
    signal?.throwIfAborted()
    const status = data => ({...data, hasKey:!!this.#key(store, data.settings.baseUrl)})
    if (input.action === 'embeddingStatus') return status(await read(store))
    if (input.action === 'embeddingLock') {
      this.#generation++
      this.#keys.delete(store.root)
      this.#engine.clear()
      return status(await read(store))
    }
    guard()
    const settings = validate(input.settings)
    const {baseUrl} = settings
    const key = input.apiKey ?? ''
    if (typeof key !== 'string' || !/^[\x21-\x7e]{0,4096}$/.test(key))
      throw new Error('密钥不能包含空格、换行或非 ASCII 字符。')
    const generation = this.#generation
    if (input.action === 'embeddingTest') {
      const current = await read(store)
      if (generation !== this.#generation) throw new Error('密钥已清除，请重新测试。')
      const apiKey = key || this.#key(store, baseUrl)
      if (!apiKey && current.requiresKey && current.settings.baseUrl === baseUrl)
        throw new Error('请先重新填写此服务的密钥。')
      guard()
      const {dimensions} = await this.#engine.test({...settings, apiKey, root:store.root}, signal)
      return {...status(current), dimensions}
    }
    if (input.action !== 'embeddingSave') throw new Error('无效的向量设置操作。')
    await store.prepare(false, true)
    return syncFiles.locked(store.root, async () => {
      const previous = await read(store)
      const requiresKey = !!key || !!this.#key(store, baseUrl) ||
        (previous.requiresKey && previous.settings.baseUrl === baseUrl)
      const data = {settings, requiresKey}
      signal?.throwIfAborted()
      guard()
      await syncFiles.commit(fileOf(store), JSON.stringify(data) + '\n')
      this.#engine.clear()
      // An empty password leaves an in-memory key untouched. Never restore a
      // key that was cleared by another window while this write was pending.
      if (key && generation === this.#generation) this.#keys.set(store.root, {baseUrl, apiKey:key})
      else if (!this.#key(store, baseUrl)) this.#keys.delete(store.root)
      return status(data)
    }, signal)
  }

  async search(store, docs, query, options, signal) {
    signal?.throwIfAborted()
    if (!docs.length) return []
    try {
      const {settings, requiresKey} = await read(store)
      const apiKey = this.#key(store, settings.baseUrl)
      signal?.throwIfAborted()
      if (settings.enabled && (!requiresKey || apiKey) &&
          (settings.includeGlobal || docs.some(d => d.scope !== 'global'))) {
        return await this.#engine.search(docs, query, options, {...settings, apiKey, root:store.root}, signal)
      }
    } catch {
      // Unreadable settings and unavailable models must never break offline recall.
      signal?.throwIfAborted()
    }
    return search(docs, query, options)
  }

  close() {
    this.#generation++
    this.#keys.clear()
    this.#engine.clear()
  }
}
