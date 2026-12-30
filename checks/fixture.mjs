import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
export const name = 'local-fixture'
export const inject = ['llm']
const first = '我偏好松绿色主题'
const shared = '我偏好赤铜色主题'
const second = '我偏好北极蓝主题'
const stages = {
  write: {args:{target:'user',content:first}, ok:'WRITE_OK'},
  search: {args:{query:'松绿色'}, ok:'RECALL_SEARCH_OK'},
  globalWrite: {args:{scope:'global',target:'user',content:shared}, ok:'GLOBAL_WRITE_OK'},
  secondWrite: {args:{target:'user',content:second}, ok:'SECOND_WRITE_OK'},
  combinedSearch: {args:{query:'主题'}, ok:'GLOBAL_RECALL_ISOLATION_OK'}
}
const log = data => appendFileSync(join(process.env.DSH_HOME, 'trace.jsonl'), JSON.stringify(data)+'\n')
export function apply(ctx) {
  const modelInfo = (provider, id) => ({provider,id,name:id,context:{contextWindow:131072},defaultMaxTokens:4096})
  let count = 0
  ctx.llm.registerAdapter(['fixture'], {
    providerInfo: id => ({ id, name:'Offline fixture' }),
    providerRetryPolicy() {},
    imageRequestPricing() {},
    listModels: async provider => [modelInfo(provider,'offline')],
    resolveModel: async (provider,id) => modelInfo(provider,id),
    prepareCall: async (provider,id) => ({model:modelInfo(provider,id),stream}),
  })
  async function* stream({purpose,messages,tools,sessionId}) {
    const mode = process.env.MEMORY_TEST_MODE
    const names = (tools??[]).map(t=>t.name).filter(n=>n.startsWith('memory_'))
    const contains = note => messages.some(m=>m.content.some(b=>b.type==='text'&&b.text.includes(note)))
    const result = messages.findLast(m=>m.role==='tool')
    if (!tools?.length && purpose!=='agent') return yield* text('Title')
    if (mode==='probe') return yield* text('PROBE_OK')
    log({purpose,mode,names,sessionId,cwd:process.cwd(),recall:[first,shared,second].filter(contains),result})
    if (++count>2) return yield* text('FAIL_count')
    const {args,ok} = stages[mode]
    const name = args.query ? 'memory_search' : 'memory_write'
    if (!names.includes(name)) return yield* text('FAIL_missing_'+name)
    // Both workspaces use the same DSH home. A private note must never appear
    // in the second one's prompt, including after tools return.
    if ((mode==='secondWrite'||mode==='combinedSearch') && contains(first)) return yield* text('FAIL_workspace_leak')
    if (count===1) {
      if (mode==='search' && !contains(first)) return yield* text('FAIL_no_recall')
      if (mode==='secondWrite' && !contains(shared)) return yield* text('FAIL_global_recall_empty_workspace')
      if (mode==='combinedSearch' && (!contains(shared)||!contains(second))) return yield* text('FAIL_combined_recall')
      yield {type:'tool-call-delta',index:0,id:'call_01',name,argumentsDelta:JSON.stringify(args)}
      yield {type:'finish',reason:{kind:'tool-calls'}}
      return
    }
    const out = result?.content.find(block=>block.type==='text')?.text
    if (!out || result.isError) return yield* text('FAIL_result_'+out?.slice(0,500))
    const data = JSON.parse(out)
    if (name==='memory_write') {
      if (data.scope!==(args.scope??'workspace') || data.path!=='USER.md' || data.action!=='saved')
        return yield* text('FAIL_write_'+out.slice(0,500))
    } else {
      const localNote = mode==='search' ? first : second
      if (!data.results?.some(r=>r.scope==='workspace' && r.path==='USER.md' && r.snippet.includes(localNote)))
        return yield* text('FAIL_local_search')
      // Deliberately omit scope in both searches to exercise the default.
      if (mode==='combinedSearch' && !data.results.some(r=>r.scope==='global' && r.path==='USER.md'
          && r.citation==='global/USER.md#L3' && r.snippet.includes(shared))) return yield* text('FAIL_global_search')
    }
    return yield* text(ok)
  }
}
function* text(text) {
  yield {type:'text-delta',index:0,text}
  yield {type:'finish',reason:{kind:'stop'}}
}
