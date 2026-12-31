import {createHash} from 'node:crypto'

const repo = 'edwardlewis35/dsh-openclaw-memory'
const api = 'https://api.github.com/repos/' + repo + '/releases'
const web = 'https://github.com/' + repo + '/releases'
const maxSize = 8 * 1024 * 1024
const maxMetadata = 1024 * 1024
const versionPattern = /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/
const positive = n => Number.isSafeInteger(n) && n > 0

class ReleaseError extends Error {}
function invalid() { throw new ReleaseError('未找到可验证的正式版安装包，请检查 GitHub 发布信息和 SHA-256 摘要。') }

function checked({version, url, name, size, digest, assetId, publishedAt, source}) {
  if (typeof version !== 'string' || !versionPattern.test(version) || url !== web + '/tag/v' + version ||
      name !== 'dsh-openclaw-memory-' + version + '.tgz' || !positive(size) ||
      size > maxSize || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) invalid()
  if (source === 'page') return Object.freeze({version, url, name, digest, size, source})
  if (!positive(assetId) ||
      typeof publishedAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(publishedAt)) invalid()
  const date = new Date(publishedAt)
  if (!Number.isFinite(date.getTime()) ||
      date.toISOString().replace('.000Z','Z') !== publishedAt.replace('.000Z','Z')) invalid()
  return Object.freeze({version, url, name, digest, size, assetId, publishedAt})
}

function parseRelease(data) {
  if (!positive(data?.id) || data.url !== api + '/' + data.id || data.draft !== false || data.prerelease !== false ||
      typeof data.tag_name !== 'string' || !data.tag_name.startsWith('v') || !Array.isArray(data.assets)) invalid()
  const version = data.tag_name.slice(1)
  if (!versionPattern.test(version)) invalid()
  const name = 'dsh-openclaw-memory-' + version + '.tgz'
  const found = data.assets.filter(asset => asset?.name === name)
  if (found.length !== 1) invalid()
  const asset = found[0]
  if (asset.state !== 'uploaded' || asset.url !== api + '/assets/' + asset.id ||
      asset.browser_download_url !== web + '/download/v' + version + '/' + name ||
      typeof asset.digest !== 'string' || !asset.digest.startsWith('sha256:')) invalid()
  return checked({version, name, url:data.html_url, digest:asset.digest.slice(7),
    size:asset.size, assetId:asset.id, publishedAt:data.published_at})
}

// GitHub can stream an asset or issue one signed redirect to its release CDN.
// Never use a URL from the UI or forward authentication, cookies or referrers.
function releaseCdn(location) {
  const error = new ReleaseError('安装包下载地址不受信任，已停止更新。')
  if (!location || location.length > 8192 || /[\\\s#]/.test(location)) throw error
  let url
  try { url = new URL(location) } catch { throw error }
  if (!['https://release-assets.githubusercontent.com','https://objects.githubusercontent.com'].includes(url.origin) ||
      url.username || url.password || !/^\/github-production-release-asset(?:-[a-f0-9]+)?\/\d+\/[\w.-]+$/.test(url.pathname)) throw error
  return url.href
}

function discard(response) {
  response.body?.cancel().catch(() => {})
}

async function read(response, limit, signal) {
  if (response.status !== 200 || response.redirected || !response.body) {
    discard(response)
    if ([403,429].includes(response.status)) throw new ReleaseError('访问 GitHub 受限，请稍后再试。')
    if (response.status === 404) throw new ReleaseError('正式版或安装包暂不可用，请重新检查更新。')
    throw new ReleaseError('无法读取 GitHub 发布信息或安装包，请稍后重试。')
  }
  const large = new ReleaseError('更新数据超出允许的大小，已停止下载。')
  if (Number(response.headers.get('content-length')) > limit) {
    discard(response)
    throw large
  }
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    signal.throwIfAborted()
    size += chunk.length
    if (size > limit) throw large
    chunks.push(chunk)
  }
  signal.throwIfAborted()
  return Buffer.concat(chunks)
}

export function createReleases({fetchImpl = globalThis.fetch, timeoutMs = 15000} = {}) {
  async function request(url, binary, signal, method = 'GET') {
    signal.throwIfAborted()
    return fetchImpl(url, {
      method, redirect:'manual', credentials:'omit', cache:'no-store', referrerPolicy:'no-referrer', signal,
      headers:{Accept:binary ? 'application/octet-stream' : url.startsWith(api) ? 'application/vnd.github+json' : 'text/html',
        'User-Agent':'dsh-openclaw-memory'}
    })
  }

  const limited = response => response.status === 429 ||
    (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')
  const assetUrl = ({version, name}) => web + '/download/v' + version + '/' + name
  async function follow(response, signal, method = 'GET') {
    if (response.status !== 302 || response.redirected) return response
    discard(response)
    return request(releaseCdn(response.headers.get('location')), true, signal, method)
  }

  // Shared networks can exhaust the anonymous API quota. GitHub's public
  // latest link and the repository's published checksum also work without a
  // token. Do not downgrade validation on invalid API metadata or a mismatch.
  async function fromPage(signal) {
    const page = await request(web + '/latest', false, signal)
    discard(page)
    const url = page.headers.get('location')
    const prefix = web + '/tag/v'
    if (page.status !== 302 || page.redirected || !url?.startsWith(prefix)) invalid()
    const version = url.slice(prefix.length)
    if (!versionPattern.test(version)) invalid()
    const name = 'dsh-openclaw-memory-' + version + '.tgz'
    const path = assetUrl({version, name})
    const sum = await follow(await request(path + '.sha256', true, signal), signal)
    const line = (await read(sum, 512, signal)).toString('utf8').trimEnd()
    const digest = line.slice(0,64)
    if (!/^[a-f0-9]{64}$/.test(digest) || line !== digest + '  ' + name) invalid()
    const head = await follow(await request(path, true, signal, 'HEAD'), signal, 'HEAD')
    discard(head)
    if (head.status !== 200 || head.redirected) invalid()
    const size = Number(head.headers.get('content-length'))
    return checked({version, url, name, size, digest, source:'page'})
  }

  async function bounded(signal, operation) {
    const timeout = AbortSignal.timeout(timeoutMs)
    const combined = signal ? AbortSignal.any([timeout, signal]) : timeout
    try {
      combined.throwIfAborted()
      const result = await operation(combined)
      combined.throwIfAborted()
      return result
    } catch (error) {
      signal?.throwIfAborted()
      if (timeout.aborted) throw new ReleaseError('访问 GitHub 超时，请稍后重试。')
      if (error instanceof ReleaseError) throw error
      throw new ReleaseError('无法读取 GitHub 更新数据，请检查网络后重试。')
    }
  }

  return {
    latest(signal) {
      return bounded(signal, async combined => {
        const response = await request(api + '/latest', false, combined)
        if (limited(response)) {
          discard(response)
          return fromPage(combined)
        }
        const bytes = await read(response, maxMetadata, combined)
        return parseRelease(JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes)))
      })
    },
    download(release, signal) {
      return bounded(signal, async combined => {
        const item = checked(release)
        const {assetId, size, digest} = item
        let response = await request(assetId ? api + '/assets/' + assetId : assetUrl(item), true, combined)
        if (assetId && limited(response)) {
          discard(response)
          response = await request(assetUrl(item), true, combined)
        }
        const bytes = await read(await follow(response, combined), size, combined)
        if (bytes.length !== size || createHash('sha256').update(bytes).digest('hex') !== digest)
          throw new ReleaseError('安装包大小或 SHA-256 校验失败，已停止更新。')
        return bytes
      })
    }
  }
}
