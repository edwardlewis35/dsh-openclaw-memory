// Stateless keyword retrieval. The caller supplies a snapshot of readable files.
const cjk = /([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+)/u
const stop = new Set('a an and are do did for how i in is it my of on our the to was we what when where which with you 上次 之前 什么 怎么 如何 哪个 哪些 请问'.split(' '))
const normalize = s => s.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ')

// Overlapping CJK pairs work without a dictionary, including next to ASCII IDs.
function* terms(text, singles) {
  for (const [i, run] of text.split(cjk).entries()) {
    if (i % 2 === 0) {
      yield* run.match(/[\p{L}\p{N}]+/gu) ?? []
    } else {
      const chars = Array.from(run)
      if (chars.length === 1) yield run
      else for (const [j, ch] of chars.entries()) {
        if (singles?.has(ch)) yield ch
        if (j) yield chars[j - 1] + ch
      }
    }
  }
}

// Keep separate bullets independent. Retain source coordinates even when metadata
// is removed or a long line spans multiple snippets.
function* entries({ path, text, scope = 'workspace' }) {
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length;) {
    if (!lines[i].trim()) { i++; continue }
    const startLine = i + 1
    let raw = lines[i++]
    while (i < lines.length && lines[i].trim() && !/^\s*(?:[-*+]|#{1,6}|\d+[.)])\s/.test(lines[i])
      && raw.length + lines[i].length < 700) raw += '\n' + lines[i++]
    let importance = 5, trigger
    const body = raw.replace(/<!--([\s\S]*?)(?:-->|$)/g, (_, metadata) => {
      const value = metadata.trim()
      const rank = value.match(/^importance:\s*(10|[1-9])$/i)
      if (rank) importance = Number(rank[1])
      if (/^trigger:/i.test(value)) trigger = value.slice(8)
      return ''
    }).trim()
    for (let offset = 0; offset < body.length; offset += 620) {
      const snippet = body.slice(offset, offset + 700)
      yield { path, scope, startLine, endLine: i, snippet, importance, trigger }
      if (offset + 700 >= body.length) break
    }
  }
}

function result({path, scope, startLine, endLine, snippet}, score) {
  const citation = (scope === 'global' ? 'global/' : '') + path + '#L' + startLine + (startLine === endLine ? '' : '-L' + endLine)
  return {path, scope, startLine, endLine, snippet, score, citation}
}

function top(hits, limit) {
  const seen = new Set(), citations = new Set(), out = []
  for (const hit of hits.sort((a, b) => b.score - a.score)) {
    if (out.length >= limit) break
    const key = hit.scope + '/' + normalize(hit.snippet).replace(/^[-*+] (?:\[\d\d:\d\d\] )?/, '')
    if (seen.has(key) || citations.has(hit.citation)) continue
    out.push(hit)
    citations.add(hit.citation)
    seen.add(key)
  }
  return out
}

function freshness(path, today, halfLifeDays) {
  const date = path.match(/\/(\d{4}-\d\d-\d\d)(?:-.*)?\.md$/)?.[1]
  if (!date || !(halfLifeDays > 0)) return 1
  const days = (Date.parse(today) - Date.parse(date)) / 86400000
  return days > 0 ? 2 ** (-days / halfLifeDays) : 1
}

export function search(docs, query, {
  maxResults = 6, minScore = 0, today = new Date().toISOString().slice(0, 10), halfLifeDays = 30,
} = {}) {
  const phrase = normalize(query.slice(0, 4096))
  const wanted = new Set([...terms(phrase)].filter(t => !stop.has(t)).slice(0, 128))
  if (!wanted.size) return []
  const matches = [], df = new Map()
  let count = 0, total = 0
  for (const doc of docs) {
    const age = freshness(doc.path, today, halfLifeDays)
    const file = normalize(doc.path)
    const filename = file.split('/').pop()
    const byName = [file, filename, filename.replace(/\.md$/, '')].includes(phrase)
    for (const entry of entries(doc)) {
      const body = normalize(entry.snippet), tf = new Map()
      let length = 0
      for (const word of terms(body, wanted)) {
        length++
        if (wanted.has(word)) tf.set(word, (tf.get(word) ?? 0) + 1)
      }
      count++
      total += length
      if (!tf.size && !byName) continue
      for (const word of tf.keys()) df.set(word, (df.get(word) ?? 0) + 1)
      matches.push({entry, tf, length, age, exact: body.includes(phrase), byName})
    }
  }
  // BM25 term saturation and length normalization, blended with weighted coverage
  // and an exact phrase bonus. Missing question terms carry a small penalty.
  const weight = word => df.has(word) ? 1 + Math.log((count + 1) / (df.get(word) + 1)) : 0.4
  const denominator = [...wanted].reduce((sum, word) => sum + weight(word), 0)
  const hits = []
  for (const {entry, tf, length, age, exact, byName} of matches) {
    const k = 1.2 * (0.25 + 0.75 * length * count / (total || 1))
    let relevance = byName ? 0.9 : exact ? 0.18 : 0
    for (const [word, n] of tf) relevance += weight(word) * (0.6 + 0.32 * n / (n + k)) / denominator
    const score = Math.min(1, relevance * (0.9 + 0.02 * entry.importance)) * age
    if (score >= minScore) hits.push(result(entry, score))
  }
  return top(hits, Math.min(200, maxResults))
}

// Both retrieval methods use the same coordinates, decay, and duplicate rules.
// A record outside the embedding budget (or permission) keeps its keyword score.
export function blend(keywords, candidates, weight, {
  maxResults = 6, minScore = 0, today = new Date().toISOString().slice(0, 10), halfLifeDays = 30,
} = {}) {
  const hits = new Map(keywords.map(hit => [hit.citation, hit]))
  for (const {entry, similarity} of candidates) {
    const hit = result(entry, 0)
    const lexical = hits.get(hit.citation)
    const age = freshness(entry.path, today, halfLifeDays)
    // A weak positive cosine is common even for unrelated notes.
    const semantic = similarity < 0.35 ? 0 : Math.min(1, similarity * (0.9 + 0.02 * entry.importance)) * age
    if (!semantic && !lexical) continue
    hit.score = weight * semantic + (1 - weight) * (lexical?.score ?? 0)
    hits.set(hit.citation, hit)
  }
  return top([...hits.values()].filter(hit => hit.score >= minScore), Math.min(200, maxResults))
}

// Treat CJK text around a Latin phrase as a boundary ("请跑CI检查").
const inWord = ch => /[\p{L}\p{N}_]/u.test(ch) && !cjk.test(ch)
function matchesTrigger(message, raw) {
  const phrase = normalize(raw)
  if (Array.from(phrase).length < 2) return false
  for (let i = message.indexOf(phrase); i !== -1; i = message.indexOf(phrase, i + 1)) {
    if (cjk.test(phrase) || (!inWord(message.charAt(i - 1)) && !inWord(message.charAt(i + phrase.length)))) return true
  }
  return false
}

export function triggers(docs, message, limit = 3) {
  const text = normalize(message), hits = []
  for (const doc of docs) {
    if (doc.path !== 'MEMORY.md' && doc.path !== 'USER.md') continue
    for (const entry of entries(doc)) {
      if (entry.trigger?.split(/[,;，；]/).some(t => matchesTrigger(text, t))) {
        hits.push(result(entry, entry.importance / 10))
      }
    }
  }
  return top(hits, Math.min(limit, 3))
}
