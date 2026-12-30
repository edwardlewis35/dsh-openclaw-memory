import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
export const name = 'local-fixture'
export const inject = ['llm']
const expected = '我偏好松绿色主题'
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
    const recall = messages.some(m=>m.content.some(b=>b.type==='text'&&b.text.includes(expected)))
    const result = messages.findLast(m=>m.role==='tool')
    log({purpose,mode,names,sessionId,recall,result})
    if (!tools?.length && purpose!=='agent') return yield* text('Title')
    if (mode==='probe') return yield* text('PROBE_OK')
    if (++count>2) return yield* text('FAIL_count')
    const name = mode==='write'?'memory_write':'memory_search'
    if (!names.includes(name)) return yield* text('FAIL_missing_'+name)
    if (count===1) {
      if (mode==='search' && !recall) return yield* text('FAIL_no_recall')
      const args = mode==='write' ? {target:'user',content:expected} : {query:'松绿色'}
      yield {type:'tool-call-delta',index:0,id:'call_01',name,argumentsDelta:JSON.stringify(args)}
      yield {type:'finish',reason:{kind:'tool-calls'}}
      return
    }
    const out=JSON.stringify(result?.content??[])
    if (!result || result.isError || !out.includes('USER.md') || (mode==='search'&&!out.includes(expected))) {
      return yield* text('FAIL_result_'+out.slice(0,500))
    }
    return yield* text(mode==='write'?'WRITE_OK':'RECALL_SEARCH_OK')
  }
}
function* text(text) {
  yield {type:'text-delta',index:0,text}
  yield {type:'finish',reason:{kind:'stop'}}
}
