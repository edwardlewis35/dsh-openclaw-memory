import test from 'node:test'
import assert from 'node:assert/strict'
import { search, triggers } from '../src/search.js'

const doc = (text, path = 'MEMORY.md') => ({ path, text })

test('中文问题混排英文标识符，返回原文行号并去掉注释', () => {
  const docs = [doc('# 测试\r\n\r\n- API 版本 v1\r\n- API版本v2的发布流程\r\n  先跑集成测试。 <!-- importance: 8 -->')]
  const [hit] = search(docs, '上次的api版本V2怎么发布？')
  assert.equal(hit.snippet, '- API版本v2的发布流程\n  先跑集成测试。')
  assert.equal(hit.citation, 'MEMORY.md#L4-L5')
  assert.equal(hit.startLine, 4)
  assert.equal(hit.endLine, 5)
  assert.equal(search(docs, '跑')[0].startLine, 4)
  assert.deepEqual(search(docs, 'importance'), [])
})

test('English phrases outrank partial matches, with limits and deduplication', () => {
  const docs = [doc('- Gateway config\n- API gateway config\n- API keys\n- [09:30] api GATEWAY config')]
  const hits = search(docs, 'API gateway')
  assert.equal(hits.length, 3)
  assert.equal(hits[0].citation, 'MEMORY.md#L2')
  assert.ok(hits.every(hit => hit.score > 0 && hit.score <= 1))
  assert.deepEqual(search(docs, 'API gateway', {maxResults: 1}), hits.slice(0, 1))
  assert.deepEqual(search(docs, 'API gateway', {minScore: 0.7}), hits.slice(0, 1))
  assert.deepEqual(search(docs, '  '), [])
  assert.deepEqual(search([], 'unmatched'), [])
})

test('dated files decay with calendar age, evergreen notes stay unchanged', () => {
  const docs = [
    doc('deploy a', 'memory/archive/2026-10-02-setup.md'),
    doc('deploy b', 'memory/2026-11-01.md'),
    doc('deploy c', 'memory/manual.md'),
  ]
  const options = {today: '2026-12-01'}
  const [manual, nov, oct] = search(docs, 'deploy', options)
  assert.equal(manual.path, 'memory/manual.md')
  assert.equal(manual.score, nov.score * 2)
  assert.equal(nov.score, oct.score * 2)
  assert.equal(search(docs, '2026-11-01.md', options)[0].path, nov.path)
  assert.equal(search(docs, 'deploy', {...options, halfLifeDays: 0})[0].score, manual.score)
})

test('long lines remain searchable across overlapping snippet boundaries', () => {
  const docs = [doc('\n' + '甲'.repeat(698) + '特别标记' + '乙'.repeat(1500) + '末尾')]
  const [hit] = search(docs, '特别标记', {maxResults: 1})
  assert.ok(hit.snippet.includes('特别标记'))
  assert.ok(hit.snippet.length <= 700)
  assert.equal(search(docs, '末尾')[0].startLine, 2)
  assert.equal(search(docs, '特别标记').length, 1)
})

test('triggers only use curated entries, sorted by importance and capped at three', () => {
  const docs = [
    doc('- A <!-- trigger: release; 发布流程 -->\n- B <!-- trigger: 发布流程 --> <!-- importance: 9 -->'),
    doc('- C <!-- trigger: ci，发布流程 -->\n- D <!-- trigger: 发布流程 --> <!-- importance: 1 -->', 'USER.md'),
    doc('- E <!-- trigger: 发布流程 --> <!-- importance: 10 -->', 'memory/2026-11-01.md'),
  ]
  assert.deepEqual(triggers(docs, '走发布流程吧', 10).map(x => x.snippet), ['- B', '- A', '- C'])
  assert.equal(triggers(docs, '走发布流程吧', 1).length, 1)
  assert.equal(triggers(docs, 'RELEASE!')[0].snippet, '- A')
  assert.equal(triggers(docs, '请跑CI检查')[0].snippet, '- C')
  assert.deepEqual(triggers(docs, 'prerelease'), [])
})

test('literal punctuation, one-character exclusions and duplicate triggers', () => {
  const docs = [doc('Use C++ <!-- trigger: c++；x；词 -->\n\nUse C++ <!-- trigger: C++ -->')]
  assert.deepEqual(triggers(docs, 'x 词'), [])
  assert.equal(triggers(docs, 'C++ build').length, 1)
  assert.deepEqual(triggers(docs, 'cc build'), [])
})
