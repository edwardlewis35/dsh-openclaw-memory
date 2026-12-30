// DSH provides Schemastery. Keep the storage and retrieval modules usable in plain Node.
import z from '@deepseek-ai/schemastery'
export { name, inject, apply } from './index.js'

export const Config = z.object({
  autoRecall: z.boolean().default(true).description('自动召回').volatile(),
  flushReminder: z.boolean().default(true).description('压缩提醒').volatile(),
  readOnly: z.boolean().default(false).description('只读模式').volatile(),
  contextChars: z.number().step(1).min(512).max(12000).default(3600).description('召回字数上限').volatile(),
  halfLifeDays: z.number().min(0).default(30).description('日记权重半衰期（天）').volatile()
})
