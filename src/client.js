// Browser entry for DSH's plugin detail panel. No host files or note contents are sent to this form.
window.__ModuleLoader__.load({
  id: 'dsh-openclaw-memory',
  factory(require) {
    const {createElement: h, useState, useRef, useId} = require('react')
    const fields = [
      ['autoRecall', '自动召回', '新会话带入长期记忆和近两天的笔记。关闭后仍可主动搜索。'],
      ['flushReminder', '压缩前提醒', '上下文即将压缩时，提醒模型保存关键进度。'],
      ['readOnly', '只读模式', '允许读取和搜索，禁止通过工具和 /memory 写入、修改或删除。'],
      ['contextChars', '召回字数上限', '每次自动带入 512 至 12,000 个字符。', '字符'],
      ['halfLifeDays', '日记权重半衰期', '每经过这段时间，旧日记的检索权重减半。设为 0 可关闭衰减。', '天']
    ]
    const defaults = {autoRecall:true, flushReminder:true, readOnly:false, contextChars:3600, halfLifeDays:30}
    const muted = {fontSize:13, opacity:0.72, lineHeight:1.6}
    const line = '1px solid color-mix(in srgb, currentColor 14%, transparent)'
    const plain = {font:'inherit', color:'inherit', border:line, borderRadius:8, background:'transparent', padding:'7px 14px'}

    function MemorySettings({useSettings, save, view}) {
      const source = useSettings(state => state)
      const [draft, setDraft] = useState(null)
      const [saving, setSaving] = useState(false)
      const [message, setMessage] = useState('')
      const pending = useRef(false)
      const prefix = useId()
      if (view === 'summary') return '管理自动召回、只读模式、压缩提醒和检索权重。'
      if (!source.value) return h('p', {role:'status'}, source.status === 'loading' ? '正在读取记忆设置…' : '当前配置不可用，请确认插件已启用。')

      const value = draft?.value ?? source.value
      const writable = !!source.writable && !saving
      const stale = !!draft && draft.revision !== source.revision && !saving
      const chars = Number(value.contextChars)
      const days = Number(value.halfLifeDays)
      const error = !Number.isInteger(chars) || chars < 512 || chars > 12000
        ? '召回字数上限应为 512 至 12,000 的整数。'
        : String(value.halfLifeDays).trim() === '' || !Number.isFinite(days) || days < 0
          ? '半衰期应为大于或等于 0 的天数。' : ''
      const normalized = {...value, contextChars:chars, halfLifeDays:days}
      const changed = fields.filter(([key]) => normalized[key] !== source.value[key])
      const valid = writable && !stale && !error && changed.length > 0
      function edit(patch) {
        setMessage('')
        setDraft({revision:draft?.revision ?? source.revision, value:{...value, ...patch}})
      }
      function cancel() { setDraft(null); setMessage('') }
      async function submit() {
        if (!valid || pending.current) return
        pending.current = true
        setSaving(true)
        setMessage('')
        try {
          const ops = changed.map(([key]) => ({op:'set', path:[key], value:normalized[key]}))
          if (!await save(ops, draft.revision)) throw new Error('rejected')
          setDraft(null)
          setMessage('设置已保存')
        } catch {
          setMessage('保存失败，请检查配置是否可写，或取消后重试。')
        } finally { pending.current = false; setSaving(false) }
      }
      function button(text, onClick, enabled, primary=false) {
        return h('button', {type:'button', onClick, disabled:!enabled,
          style:{...plain, ...(primary ? {background:'#146b60',color:'white',borderColor:'transparent'} : {}),
            cursor:enabled ? 'pointer' : 'default', opacity:enabled ? 1 : 0.48}}, text)
      }
      function row([key, title, description, unit]) {
        const id = prefix + '-' + key
        const checked = value[key] === true
        const common = {id, 'aria-label':title, 'aria-describedby':id + '-help', disabled:!writable || stale}
        const control = unit
          ? h('div', {style:{display:'flex', alignItems:'center',gap:8}},
              h('input', {...common,type:'number', min:key === 'contextChars' ? 512 : 0,
                max:key === 'contextChars' ? 12000 : undefined, step:key === 'contextChars' ? 1 : 'any',
                style:{...plain, width:94, padding:'7px 9px', textAlign:'right'},
                value:value[key], onChange:e=>edit({[key]:e.currentTarget.value})}),
              h('span',{style:muted},unit))
          : h('button', {...common, type:'button', role:'switch', 'aria-checked':checked,
              onClick:()=>edit({[key]:!checked}),
              style:{width:40, height:24, borderRadius:20, border:'none', padding:3,
                background:checked ? '#168574' : 'color-mix(in srgb, currentColor 28%, transparent)',
                color:'inherit', cursor:common.disabled ? 'default' : 'pointer', opacity:common.disabled ? 0.6 : 1}},
              h('span',{style:{display:'block', width:18, height:18, borderRadius:'50%', background:'white',
                boxShadow:'0 1px 3px #0003', transform:checked ? 'translateX(16px)' : 'none'}}))
        return h('div', {key,style:{display:'flex',alignItems:'center',justifyContent:'space-between',
          gap:16, padding:'16px 0', borderBottom:line, flexWrap:'wrap'}},
          h('div',{style:{flex:'1 1 200px'}},
            h('label',{htmlFor:id,style:{fontWeight:550}}, title),
            h('div',{id:id + '-help',style:{...muted,marginTop:4}},description)), control)
      }
      const status = !source.writable ? '当前配置不可编辑。' : stale ? '设置已在其他窗口更新，请取消编辑以载入最新值。'
        : error || message || (changed.length ? '有尚未保存的更改' : '')
      return h('section', {'aria-label':'工作区记忆设置',style:{width:'100%',fontSize:14,lineHeight:1.5}},
        h('h2',{style:{fontSize:17,fontWeight:600,margin:'0 0 6px'}},'工作区记忆'),
        h('p',{style:{...muted,margin:0}},'设置应用于当前配置下的所有工作区。各工作区的记忆独立保存。'),
        ...fields.map(row),
        h('div',{style:{display:'flex',flexWrap:'wrap',gap:8,alignItems:'center',marginTop:18}},
          button('恢复默认',()=>edit({...defaults,...source.base}),writable && !stale),
          h('span',{style:{flex:1}}),
          (changed.length > 0 || stale || error) ? button('取消',cancel,!saving) : null,
          button(saving ? '正在保存…' : '保存设置', submit, valid, true)),
        h('div',{role:'status','aria-live':'polite',style:{...muted,marginTop:8,textAlign:'right'}},status),
        h('p',{style:{...muted,margin:'10px 0 0'}},'在会话中输入 ',h('code',null,'/memory'),' 查看笔记目录。召回的内容会随对话发送给当前模型。'))
    }
    return {
      inject:['slots','configForms'],
      apply(ctx) {
        const form = ctx.configForms.get('openclaw-memory')
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name:'plugins.bundle.config', key:'dsh-openclaw-memory',
          inject:() => ({hooks:{settings:form}, save:(ops, revision) => form.mutate(ops, revision)})
        }, MemorySettings))
      }
    }
  }
})
