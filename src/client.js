// Browser entry for DSH's plugin detail panel. Notes are never stored in configForms.
window.__ModuleLoader__.load({
  id: 'dsh-openclaw-memory',
  factory(require) {
    const {createElement: h, useState, useRef, useId, useEffect} = require('react')
    const fields = [
      ['autoRecall', '自动召回', '新会话带入全局和当前工作区的长期记忆与近两天笔记。关闭后仍可主动搜索。'],
      ['flushReminder', '压缩前提醒', '上下文即将压缩时，提醒模型保存关键进度。'],
      ['readOnly', '只读模式', '允许查看和搜索，禁止通过管理页、工具和 /memory 新增、修改或删除记忆。'],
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
        h('p',{style:{...muted,margin:0}},'设置应用于当前配置下的所有工作区。全局记忆共享，工作区记忆按目录分开。'),
        ...fields.map(row),
        h('div',{style:{display:'flex',flexWrap:'wrap',gap:8,alignItems:'center',marginTop:18}},
          button('恢复默认',()=>edit({...defaults,...source.base}),writable && !stale),
          h('span',{style:{flex:1}}),
          (changed.length > 0 || stale || error) ? button('取消',cancel,!saving) : null,
          button(saving ? '正在保存…' : '保存设置', submit, valid, true)),
        h('div',{role:'status','aria-live':'polite',style:{...muted,marginTop:8,textAlign:'right'}},status),
        h('p',{style:{...muted,margin:'10px 0 0'}},'在会话中输入 ',h('code',null,'/memory'),' 查看笔记目录。召回的内容会随对话发送给当前模型。'))
    }
    const labels = {all:'全部', user:'用户偏好', long:'长期记忆', daily:'日记'}
    const ranges = {all:'全部范围', workspace:'当前工作区', global:'全局记忆'}
    const copying = draft => draft.op==='edit' && draft.range!==draft.destination
    const flex = {display:'flex',alignItems:'center',gap:8,flexWrap:'wrap'}
    const inputStyle = {...plain, width:'100%', minWidth:0, boxSizing:'border-box', padding:'8px 10px',
      background:'color-mix(in srgb,currentColor 2%,transparent)'}
    const tint = 'color-mix(in srgb,#168574 12%,transparent)'
    const accent = 'color-mix(in srgb,#168574 72%,currentColor)'
    const danger = 'color-mix(in srgb,#e04c4c 80%,currentColor)'
    function actionButton(title, fn, disabled, style = {}, attrs = {}) {
      return h('button',{type:'button', disabled:!!disabled, onClick:fn,
        style:{...plain, fontSize:13, padding:'6px 11px',cursor:disabled?'default':'pointer',opacity:disabled?0.5:1,...style},
        ...attrs},title)
    }
    const primary = {background:'#146b60',borderColor:'transparent',color:'#fff',fontWeight:550}
    const minor = {border:'none', padding:'4px 6px',color:accent}

    // Use DSH's authenticated owner connection, never a model tool or a conversation.
    async function request(payload, signal) {
      if ((payload.token || payload.passphrase) && location.protocol==='http:' &&
          !['127.0.0.1','localhost','[::1]'].includes(location.hostname)) {
        throw new Error('请在桌面版、本机回环地址或 HTTPS 页面输入同步凭据。')
      }
      const send = globalThis.__DSH_TRANSPORT__?.fetch ?? ((url, init) => globalThis.fetch(url, init))
      const endpoint = new URL('api/openclaw-memory/manage',document.baseURI)
      const response = await send(endpoint.href, {method:'POST', headers:{'content-type':'application/json'},
        body:JSON.stringify(payload), signal, cache:'no-store'})
      if (response.status === 401 || response.status === 403) throw new Error('仅限当前 Harness 的所有者管理记忆。')
      if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('管理服务未就绪，请刷新后重试。')
      const data = await response.json()
      if (!response.ok || data.error) throw new Error(data.error || '无法操作记忆，请重试。')
      return data
    }

    function Editor({draft, setDraft, busy, readOnly, commit, error}) {
      const {op, kind, content, importance, trigger, range, destination} = draft
      const deleting = op === 'delete'
      const copy = copying(draft)
      const shared = destination === 'global'
      const invalid = !content.trim() || content.length > 800 || /[\r\n]/.test(content)
      const patch = changes => setDraft({...draft,...changes})
      return h('div',{style:{padding:14,borderRadius:10,background:deleting?'color-mix(in srgb,#e04c4c 6%,transparent)':tint,
        margin:'10px 0',display:'grid',gap:11},onKeyDown:e=>{
          if(e.key==='Escape' && !busy && !e.nativeEvent.isComposing) {e.stopPropagation(); setDraft(null)}
        }},
        h('strong',null,deleting?(shared?'确认从所有工作区删除这条全局记忆？':'确认删除这条工作区记忆？'):op==='create'?'新增记忆':'编辑记忆'),
        deleting ? h('div',{style:{overflowWrap:'anywhere'}},content)
          : h('div',{style:{display:'grid',gap:10}},
            h('div',{style:{...flex,gap:16}},
              h('label',{style:flex},'保存到',
                h('select',{'aria-label':'保存范围',style:plain,disabled:busy,value:destination,
                  onChange:e=>patch({destination:e.target.value})},
                  h('option',{value:'workspace'},'当前工作区'), h('option',{value:'global'},'全局（所有工作区）'))),
              op==='create' ? h('label',{style:flex},'类型',
                h('select',{'aria-label':'记忆类型',style:plain,disabled:busy,value:kind,
                  onChange:e=>patch({kind:e.target.value})},
                  ...['user','long','daily'].map(k=>h('option',{key:k,value:k},k==='daily'?'今日日记':labels[k])))) : null),
            h('div',{style:{...muted,marginTop:-4}},
              shared ? '所有工作区都能检索和召回这条记忆。' : '仅在上方所选的工作区内使用。',
              copy ? '将另存一份，保留原记忆。'+(kind==='daily'?'副本会写入今日日记。':'') : ''),
            h('textarea',{'aria-label':'记忆正文',autoFocus:true,rows:3,style:{...inputStyle,resize:'vertical',lineHeight:1.6},
              value:content,disabled:busy,maxLength:800,placeholder:'输入一条简短的记忆',onChange:e=>patch({content:e.target.value})}),
            h('div',{style:{...muted,marginTop:-7}},'每条记忆限一行 · ' + content.length + ' / 800'),
            h('div',{style:{...flex, alignItems:'end'}},
              kind!=='daily' ? h('label',{style:{flex:'1 1 164px',minWidth:0,fontSize:13}},'触发词（可选）',
                h('input',{style:{...inputStyle,marginTop:4},'aria-label':'触发词',placeholder:'多个词用逗号分隔',
                  disabled:busy,maxLength:160,value:trigger,onChange:e=>patch({trigger:e.target.value})})) : null,
              h('label',{style:{fontSize:13}},'重要度',
                h('select',{style:{...inputStyle,marginTop:4},'aria-label':'重要度',disabled:busy,value:importance ?? '',
                  onChange:e=>patch({importance:e.target.value?Number(e.target.value):null})},
                  h('option',{value:''},'默认'),...Array.from({length:10},(_,i)=>h('option',{key:i,value:i+1},i+1)))))),
        op==='create' ? null : h('div',{style:muted},ranges[range]+' · '+draft.path+' · 第 '+draft.line+' 行'+(deleting?'。删除后无法撤销。':'')),
        error ? h('div',{role:'alert',style:{color:danger}},error) : null,
        h('div',{style:{...flex,justifyContent:'flex-end'}},
          actionButton('取消',()=>setDraft(null),busy),
          actionButton(busy?'处理中…':deleting?'确认删除':copy?(shared?'另存到全局':'另存到当前工作区'):'保存记忆',commit,
            busy || readOnly || (!deleting && invalid),deleting?{...primary,background:'#b63838'}:primary)))
    }

    function Entry({item, start, readOnly, disabled}) {
      const {kind,path,time,trigger,importance,editable,content,line:row} = item
      const shared = item.range==='global'
      const origin = ranges[item.range] + ' · ' + path + ' · 第 ' + row + ' 行'
      return h('article',{'aria-label':origin,style:{padding:'13px 0',borderBottom:line,overflowWrap:'anywhere'}},
        h('div',{style:{...flex, gap:5,fontSize:12}},
          h('span',{style:{padding:'2px 7px',borderRadius:6,fontWeight:550,
            color:shared?'color-mix(in srgb,#5266d3 80%,currentColor)':accent,
            background:shared?'color-mix(in srgb,#5266d3 12%,transparent)':tint}},shared?'全局':'工作区'),
          h('span',{style:{fontWeight:550}},labels[kind]),
          h('span',{style:{...muted,fontSize:12},title:origin},
            (kind==='daily'?path.slice(7,-3):path)+'  '+time),
          importance ? h('span',{style:{...muted,fontSize:12}},' · 重要度 '+importance) : null,
          h('span',{style:{flex:1}}),
          !editable ? h('span',{style:muted,title:'手工 Markdown 或受保护的内容，仅供查看'},'仅查看')
            : readOnly ? null : h('div',{style:{...flex,gap:1}},
              actionButton('编辑',()=>start({...item,op:'edit'}),disabled,minor),
              actionButton('删除',()=>start({...item,op:'delete'}),disabled,{...minor,color:danger}))),
        h('div',{style:{marginTop:6,whiteSpace:'pre-wrap',lineHeight:1.65}},content),
        trigger ? h('div',{style:{...muted,marginTop:5}},'触发词 · '+trigger) : null)
    }

    function Manager({useSettings, sessionId}) {
      const source = useSettings(s=>s)
      const [spaces,setSpaces] = useState(null)
      const [selected,setSelected] = useState('')
      const [query,setQuery] = useState('')
      const [range,setRange] = useState('all')
      const [kind,setKind] = useState('all')
      const [page,setPage] = useState(1)
      const [refresh,setRefresh] = useState(0)
      const [reload,setReload] = useState(0)
      const [data,setData] = useState(null)
      const [draft,setDraft] = useState(null)
      const [busy,setBusy] = useState(false)
      const [error,setError] = useState('')
      const [notice,setNotice] = useState('')
      const [loading,setLoading] = useState(false)
      const writing = useRef(false)
      const current = spaces?.find(w=>w.id===selected) ?? spaces?.find(w=>w.current) ?? spaces?.[0]
      const workspaceId = current?.id
      const readOnly = !source.writable || source.value?.readOnly || data?.readOnly
      const locked = !!draft || busy
      const reset = () => {setPage(1); setQuery(''); setKind('all'); setNotice(''); setError('')}
      function start(item) {
        // Keep the original target even if a settings update refreshes the list.
        setDraft(item && {workspaceId, scope:data?.scope, destination:item.range, ...item})
        setError(''); setNotice('')
      }
      useEffect(()=>{
        const controller = new AbortController()
        setError('')
        request({action:'workspaces',sessionId},controller.signal)
          .then(r=>{if(!controller.signal.aborted) setSpaces(r.spaces)})
          .catch(e=>{if(!controller.signal.aborted) setError(e.message)})
        return ()=>controller.abort()
      },[sessionId,refresh])
      useEffect(()=>{
        if (!workspaceId) return
        const controller = new AbortController()
        setLoading(true)
        setError('')
        const timer = setTimeout(async()=>{
          try {
            const result = await request({action:'list',workspaceId,sessionId,query,kind,page,range},controller.signal)
            if (!controller.signal.aborted) setData({...result,workspaceId})
          } catch(e) {
            if (!controller.signal.aborted) {setData(null);setError(e.message)}
          } finally {if(!controller.signal.aborted) setLoading(false)}
        },query ? 220 : 0)
        return ()=>{clearTimeout(timer);controller.abort()}
      },[workspaceId,sessionId,query,kind,page,range,reload,refresh,source.revision])
      async function commit() {
        if (writing.current || !draft || readOnly || loading || !data || targetChanged) return
        writing.current=true
        setBusy(true); setError(''); setNotice('')
        try {
          const {path,line:row,revision,kind:category,content,trigger,importance,destination} = draft
          const op = copying(draft) ? 'create' : draft.op
          const payload = {action:op,workspaceId,sessionId,scope:draft.scope,range:destination}
          if (op!=='create') Object.assign(payload,{path,line:row,revision})
          if(op==='delete') payload.confirm = true
          else Object.assign(payload,{kind:category,content,trigger:category==='daily'?'':trigger,importance})
          const result = await request(payload)
          setDraft(null)
          if (op==='create') {
            reset()
            if (range!=='all' || data.pages>1 || data.total>=12) setRange(destination)
            if (data.total>=12) setKind(category)
          }
          setNotice(ranges[destination]+' · '+({removed:'已删除记忆',saved:copying(draft)?'已另存，原记忆保留':'已新增记忆',
            updated:'已保存修改',unchanged:'内容已存在，未重复写入'})[result.action])
          setReload(n=>n+1)
        } catch(e) { setError(e.message) }
        finally {writing.current=false;setBusy(false)}
      }
      const result = data?.workspaceId===workspaceId ? data : null
      const items = result?.items ?? []
      const pageNo = result?.page || 1
      const targetChanged = draft && (draft.workspaceId!==workspaceId || draft.scope!==result?.scope)
      const inline = item => draft && draft.range===item.range && draft.path===item.path && draft.line===item.line && !targetChanged
      const editor = draft ? h(Editor,{draft,setDraft:start,busy,commit,
        readOnly:readOnly || loading || targetChanged,
        error:error || (targetChanged ? '工作目录已变化，请取消后刷新列表。' : '')}) : null
      return h('section',{'aria-label':'记忆管理',style:{fontSize:14,lineHeight:1.5,marginTop:16}},
        h('div',{style:{...flex,gap:6}},
          h('label',{style:{...flex,flex:'1 1 208px',minWidth:0}},'工作区',
            h('select',{'aria-label':'工作区',style:{...inputStyle,flex:1,textOverflow:'ellipsis'},
              disabled:locked || !spaces?.length,value:workspaceId ?? '',title:current?.cwd,
              onChange:e=>{setSelected(e.target.value);setData(null);reset()}},
              ...((spaces ?? []).map(w=>h('option',{key:w.id,value:w.id},w.title==='default-workspace'?'默认工作区':w.title || w.cwd))))),
          actionButton('刷新',()=>{setRefresh(n=>n+1);setNotice('')},locked||loading),
          !readOnly && result ? actionButton('＋ 新增记忆',()=>start({op:'create',kind:kind==='all'?'long':kind,
            range:range==='global'?'global':'workspace',content:'',trigger:'',importance:null}),locked || loading,primary,{'aria-label':'新增记忆'}) : null),
        current ? h('div',{style:{...muted,fontSize:12,margin:'6px 0 14px',overflowWrap:'anywhere'}},
          result?.cwd ?? current.cwd) : null,
        !spaces && !error ? h('p',null,'正在载入工作区…') : null,
        spaces && !spaces.length ? h('p',{style:muted},'请先在 Harness 中打开一个本地工作区。') : null,
        !current ? editor : null,
        current ? h('div',null,
          h('div',{style:flex},
            h('select',{'aria-label':'查看范围',style:{...inputStyle,width:'auto'},value:range,disabled:locked,
              onChange:e=>{setRange(e.target.value);setPage(1);setNotice('')}},
              ...Object.entries(ranges).map(([key,title])=>h('option',{value:key,key},title))),
            h('input',{type:'search','aria-label':'搜索记忆',placeholder:'搜索正文、触发词或日期',style:{...inputStyle,flex:'1 1 180px'},
              value:query,disabled:locked,maxLength:512,onChange:e=>{setQuery(e.target.value);setPage(1);setNotice('')}})),
          h('div',{style:{...flex,gap:4,margin:'10px 0',paddingBottom:10,borderBottom:line}},
            ...Object.entries(labels).map(([key,label])=>actionButton(label+' '+(result?.counts[key] ?? ''),
              ()=>{setKind(key);setPage(1);setNotice('')},locked,{border:'none',padding:'5px 8px',
                background:kind===key?tint:'transparent',color:kind===key?accent:'inherit',fontWeight:kind===key?600:400},
              {key,'aria-pressed':kind===key,'aria-label':label}))),
          readOnly && result ? h('p',{style:muted},'当前为只读模式，可以查看和搜索记忆。') : null,
          result?.skipped?.length ? h('p',{style:muted},'部分文件无法读取或已超出扫描上限。') : null,
          loading || !items.some(inline) ? editor : null,
          h('div',{role:'status','aria-live':'polite',style:muted},loading?'正在读取…':notice),
          !loading && !items.length && result && !draft ? h('div',{style:{textAlign:'center',padding:'34px 10px'}},
            h('strong',null,query?'没有匹配的记忆':'还没有'+(kind==='all'?'记忆':labels[kind])),
            h('div',{style:{...muted,marginTop:6}},query?'试试更短的关键词，或更换分类。':'可在对话中说「请记住…」，或使用 /memory 命令。')) : null,
          !loading ? items.map(item => h('div',{key:item.range+'/'+item.path+'#'+item.line},
            inline(item) ? editor
              : h(Entry,{item,readOnly,disabled:locked,start}))) : null,
          result?.pages > 1 ? h('div',{style:{...flex,justifyContent:'center',marginTop:14}},
            actionButton('上一页',()=>setPage(pageNo-1),locked||loading||pageNo===1),
            h('span',{style:muted},pageNo+' / '+result.pages+' 页 · 共 '+result.total+' 条'),
            actionButton('下一页',()=>setPage(pageNo+1),locked||loading||pageNo>=result.pages)) : null) : null,
        !draft && error ? h('div',{role:'alert',style:{color:danger,marginTop:10}},error) : null)
    }

    const syncGrid = {display:'grid',gap:13,minWidth:0}
    const syncNote = text => h('div',{style:muted},text)
    const syncField = (title,control) => h('label',{style:{...syncGrid,gap:5,flex:'1 1 170px'}},title,control)

    function SyncPanel({sessionId,useSettings}) {
      const settings = useSettings(s=>s)
      const [spaces,setSpaces] = useState(null)
      const [selected,setSelected] = useState('')
      const [range,setRange] = useState('global')
      const [error,setError] = useState('')
      const [refresh,setRefresh] = useState(0)
      const [busy,setBusy] = useState(false)
      useEffect(()=>{
        const controller = new AbortController()
        setError('')
        request({action:'workspaces',sessionId},controller.signal)
          .then(data=>{if (!controller.signal.aborted) setSpaces(data.spaces)})
          .catch(e=>{if (!controller.signal.aborted) setError(e.message)})
        return ()=>controller.abort()
      },[sessionId,refresh])
      const current = spaces?.find(w=>w.id===selected) ?? spaces?.find(w=>w.current) ?? spaces?.[0]
      const workspaceId = current?.id
      return h('section',{'aria-label':'Gist 同步',style:{...syncGrid,fontSize:14,lineHeight:1.55}},
        h('div',{style:flex},
          h('strong',{style:{fontSize:16}},'GitHub Gist 多端同步'),
          h('span',{style:{flex:1}}),
          actionButton('刷新状态',()=>{setSpaces(null);setRefresh(n=>n+1)},busy)),
        syncNote('仅同步所选范围内可编辑的单行记忆。内容在本机加密，保存到 GitHub Secret Gist。'),
        h('div',{style:flex},
          syncField('同步范围',h('select',{'aria-label':'同步范围',style:inputStyle,disabled:busy,value:range,
            onChange:e=>setRange(e.target.value)},
            h('option',{value:'global'},'全局记忆'),h('option',{value:'workspace'},'工作区记忆'))),
          range==='workspace' && current ? syncField('工作区',
            h('select',{'aria-label':'工作区',style:inputStyle,value:workspaceId,disabled:busy,
              onChange:e=>setSelected(e.target.value)},
              ...spaces.map(w=>h('option',{key:w.id,value:w.id},w.title==='default-workspace'?'默认工作区':w.title||w.cwd)))) : null),
        error ? h('div',{role:'alert',style:{color:danger}},error)
          : !current ? syncNote(spaces?'请先在 Harness 打开一个本地工作区。':'正在读取工作区…')
          : h(SyncForm,{key:JSON.stringify([sessionId,workspaceId,range,refresh]),range,workspaceId,sessionId,
              busy,setBusy,readOnly:!settings.writable || settings.value?.readOnly}))
    }

    // Remount on each scope change. Neither credentials nor a prior binding
    // can be carried into a different project by a pending request.
    function SyncForm({workspaceId,sessionId,range,busy,setBusy,readOnly}) {
      const target = {workspaceId,sessionId,range}
      const [status,setStatus] = useState(null)
      const [error,setError] = useState('')
      const [notice,setNotice] = useState('')
      const [create,setCreate] = useState(true)
      const [id,setId] = useState('')
      const [name,setName] = useState('')
      const [interval,setIntervalMinutes] = useState(0)
      const [confirm,setConfirm] = useState(false)
      const pending = useRef(false)
      const token = useRef(null), pass = useRef(null)
      function clearSecrets() {
        if (pass.current) pass.current.value=''
        if (token.current) token.current.value=''
      }
      useEffect(()=>{
        const controller = new AbortController()
        let timer
        async function load() {
          try {
            const result = await request({action:'syncStatus',...target},controller.signal)
            if (controller.signal.aborted) return
            setStatus(result)
            setIntervalMinutes(result.interval)
            if (result.busy) timer=setTimeout(load,2000)
          } catch(e) { if (!controller.signal.aborted) setError(e.message) }
        }
        load()
        return ()=>{clearTimeout(timer);controller.abort()}
      },[])
      if (!status) return error ? h('div',{role:'alert',style:{color:danger}},error) : syncNote('正在读取同步状态…')
      const linked = !!status.binding, project = range==='workspace'
      const locked = busy || status.busy
      const disabled = locked || readOnly || status.readOnly
      const last = status.last
      function choose(mode) {
        if (mode===create) return
        clearSecrets()
        setCreate(mode);setId('');setError('');setNotice('')
      }
      async function submit(action) {
        if (locked || pending.current) return
        const payload = {action,...target,scope:status.scope,binding:status.binding}
        setError('');setNotice('')
        if (action==='syncConnect' || action==='syncRun') {
          if (disabled) return
          if (!linked) {
            if (!create && !/^[0-9a-f]{1,64}$/i.test(id.trim())) return setError('请输入 Gist ID，去掉网址和用户名。')
            if (project && !/^[\p{L}\p{N}_. -]{1,48}$/u.test(name.trim())) return setError('同步名限 1–48 位文字、数字、空格、下划线、点和短横线。')
            Object.assign(payload,{create,id:create?'':id.trim(),name:project?name.trim():''})
          } else payload.interval=interval
          if (!status.unlocked) {
            const secret = token.current.value.trim(), phrase = pass.current.value
            if (!secret || /\s/.test(secret)) return setError('请输入可读写 Gist 的 GitHub 令牌。')
            if (phrase.trim().length<12 || phrase.length>256) return setError('同步口令需为 12–256 个字符。')
            Object.assign(payload,{token:secret,passphrase:phrase})
          }
        } else if (action==='syncDisconnect') {
          if (!confirm) return
          payload.confirm=true
        }
        clearSecrets()
        pending.current=true
        setBusy(true)
        try {
          const result=await request(payload)
          setStatus(result)
          setIntervalMinutes(result.interval)
          setConfirm(false);setId('');setName('')
          setNotice(({syncConnect:'已连接。点击「立即同步」开始交换记忆。',syncRun:'双向同步完成。',
            syncLock:'已暂停同步并清除本次凭据。',syncDisconnect:'已断开，本地和远端记忆均已保留。'})[action])
        } catch(e) { setError(e.message) }
        finally {pending.current=false;setBusy(false)}
      }
      const textInput = (title,attrs) => syncField(title,h('input',{style:inputStyle,'aria-label':title,
        disabled,spellCheck:false,autoComplete:'off',...attrs}))
      const secrets = !status.unlocked && !confirm && !readOnly && !status.readOnly
        ? h('div',{style:{...syncGrid,gap:7}},
            h('div',{style:flex},
              textInput('GitHub 令牌',{type:'password',ref:token,autoComplete:'new-password',placeholder:'需 Gists 读写权限'}),
              textInput('同步口令',{type:'password',ref:pass,autoComplete:'new-password',maxLength:256,
                placeholder:!linked && create?'自设 12–256 位口令':'输入首台设备的口令'})),
            syncNote('令牌需有 GitHub Gists 读写权限。凭据仅保存在本次运行的内存中，重启后需重新输入。请妥善保管口令，丢失后无法解密。')) : null
      const heading = h('div',{style:{...flex,borderTop:line,paddingTop:12}},
        h('strong',null,linked?'已连接':'连接 Gist'),
        linked ? h('span',{style:{...muted,color:accent}},status.unlocked?
          (status.interval?'每 '+status.interval+' 分钟同步':'手动同步'):'已锁定') : null,
        h('span',{style:{flex:1}}),
        status.unlocked ? actionButton('锁定',()=>submit('syncLock'),locked || confirm) : null,
        linked && !confirm ? actionButton('断开连接',()=>{clearSecrets();setConfirm(true);setNotice('');setError('')},locked,
          {...minor,color:danger}) : null)
      const details = linked ? h('div',{style:{...syncGrid,gap:6,padding:12,background:tint,borderRadius:9}},
        h('div',{style:flex},'Gist ID',h('code',{style:{fontSize:13,userSelect:'all',overflowWrap:'anywhere'}},status.id)),
        project ? h('div',null,'工作区同步名 · '+status.name) : null,
        syncNote('在其他设备选择「关联已有 Gist」，使用相同 ID、同步口令'+(project?'及工作区同步名。':'。'))) : null
      const connect = h('div',{style:syncGrid},
        h('div',{style:flex},...[true,false].map(mode=>actionButton(mode?'新建 Gist':'关联已有 Gist',()=>choose(mode),
          locked,create===mode?{background:tint,color:accent,fontWeight:600}:{},{key:String(mode),'aria-pressed':mode===create}))),
        create ? syncNote('首台设备新建加密 Gist。连接时只创建加密验证文件，暂不上传记忆。')
          : textInput('Gist ID',{value:id,onChange:e=>setId(e.target.value),maxLength:64,placeholder:'从另一台设备复制 Gist ID'}),
        project ? textInput('工作区同步名',{value:name,onChange:e=>setName(e.target.value),maxLength:48,placeholder:'两端使用相同名称，目录可以不同'}) : null,
        secrets,
        actionButton(create?'创建并连接':'关联并连接',()=>submit('syncConnect'),disabled,primary))
      const run = confirm ? h('div',{style:syncGrid},
        h('strong',null,'确认断开此范围的 Gist 连接？'),syncNote('将停止自动同步并清除本次凭据，保留本地与远端记忆。'),
        h('div',{style:{...flex,justifyContent:'flex-end'}},actionButton('取消',()=>setConfirm(false),locked),
          actionButton('确认断开',()=>submit('syncDisconnect'),locked,{...primary,background:'#b63838'})))
        : h('div',{style:syncGrid},secrets,
          h('div',{style:flex},h('label',{style:flex},'同步频率',
            h('select',{'aria-label':'同步频率',style:plain,disabled,value:interval,onChange:e=>setIntervalMinutes(Number(e.target.value))},
              ...[0,5,15,60].map(n=>h('option',{key:n,value:n},n?'每 '+n+' 分钟':'仅手动')))),
            h('span',{style:{flex:1}}),actionButton(status.unlocked?'立即同步':'解锁并同步',()=>submit('syncRun'),disabled,primary)),
          syncNote('点击同步后应用所选频率。首次合并两端记录，之后的删除也会同步。锁定即可暂停。'),
          last ? h('div',{style:{borderTop:line,paddingTop:10}},
            h('strong',null,'上次同步 · '+new Date(last.time).toLocaleString()),
            syncNote('本地新增 '+last.added+' 条，移除 '+last.removed+' 条。远端上传 '+last.uploaded+' 条，删除 '+last.deleted+' 条。'),
            last.conflicts ? syncNote('有 '+last.conflicts+' 处并发变更，请在记忆管理中核对。') : null) : null)
      return h('div',{style:syncGrid},
        project ? h('div',{style:{...muted,overflowWrap:'anywhere'}},status.cwd) : null,
        heading,details,
        readOnly || status.readOnly ? syncNote('当前处于只读或计划模式，连接与同步已禁用。') : null,
        linked?run:connect,
        error || status.problem ? h('div',{role:'alert',style:{color:danger}},error || status.problem) : null,
        h('div',{role:'status','aria-live':'polite',style:{color:accent}},locked?'正在处理…':notice))
    }

    function MemoryPanel(props) {
      const [tab,setTab] = useState('manage')
      if (props.view==='summary') return '管理记忆、自动召回和加密的 Gist 多端同步。'
      return h('div',null,
        h('nav',{'aria-label':'工作区记忆页面',style:{...flex,gap:4,marginBottom:16}},
          ...[['manage','记忆管理'],['settings','记忆设置'],['sync','Gist 同步']].map(([id,title]) =>
            actionButton(title,()=>setTab(id),false,{padding:'7px 14px',fontWeight:550,
              ...(tab===id?primary:{borderColor:'transparent'})},{key:id,'aria-pressed':tab===id}))),
        tab==='manage' ? h(Manager,props) : tab==='sync' ? h(SyncPanel,{...props,key:props.sessionId}) : h(MemorySettings,props))
    }
    return {
      inject:['slots','configForms','sessions'],
      apply(ctx) {
        const form = ctx.configForms.get('openclaw-memory')
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name:'plugins.bundle.config', key:'dsh-openclaw-memory',
          inject:() => {
            const {byId} = ctx.sessions.list.getSnapshot()
            let current = Object.values(byId).find(s=>s.retainedBy?.mainView > 0)
            const seen = new Set()
            while (current?.parentId && ['subagent','side'].includes(current.origin) && !seen.has(current.id)) {
              seen.add(current.id)
              current = byId[current.parentId]
            }
            return {hooks:{settings:form}, save:(ops, revision) => form.mutate(ops, revision),
              sessionId:current?.id}
          }
        }, MemoryPanel))
      }
    }
  }
})
