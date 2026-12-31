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

    function MemorySettings({useSettings, save, view, sessionId}) {
      const source = useSettings(state => state)
      const [draft, setDraft] = useState(null)
      const [saving, setSaving] = useState(false)
      const [installing, setInstalling] = useState(false)
      const [message, setMessage] = useState('')
      const pending = useRef(false)
      const prefix = useId()
      if (view === 'summary') return '管理自动召回、只读模式、压缩提醒和检索权重。'
      if (!source.value) return h('p', {role:'status'}, source.status === 'loading' ? '正在读取记忆设置…' : '当前配置不可用，请确认插件已启用。')

      const value = draft?.value ?? source.value
      const writable = !!source.writable && !saving && !installing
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
        h('p',{style:{...muted,margin:'10px 0 0'}},'在会话中输入 ',h('code',null,'/memory'),' 查看笔记目录。召回的内容会随对话发送给当前模型。'),
        h(UpdatePanel,{key:sessionId,sessionId,setInstalling,readOnly:!source.writable||source.value.readOnly,
          dirty:saving||stale||changed.length>0}))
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
      if ((payload.token || payload.passphrase || payload.apiKey) && location.protocol==='http:' &&
          !['127.0.0.1','localhost','[::1]'].includes(location.hostname)) {
        throw new Error('请在桌面版、本机回环地址或 HTTPS 页面输入凭据。')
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

    function UpdatePanel({sessionId,setInstalling,readOnly,dirty}) {
      const [info,setInfo] = useState(null)
      const [busy,setBusy] = useState('')
      const [confirm,setConfirm] = useState(false)
      const [error,setError] = useState('')
      const [notice,setNotice] = useState('')
      const pending = useRef(null)
      const release = info?.release
      const restart = info?.restartRequired || (info?.installed && info.installed!==info.current)
      const available = !!release && info.available && !restart
      const blocked = !info?.supported || info.readOnly || readOnly || dirty
      async function run(action) {
        const install = action==='updateInstall'
        if (pending.current || (install && (!available || blocked || !confirm))) return
        const controller = new AbortController()
        pending.current=controller
        setBusy(action);setError('');setNotice('');setConfirm(false)
        const payload = {action,sessionId}
        if (install) {
          setInstalling(true)
          Object.assign(payload,{confirm:true,version:release.version,digest:release.digest})
        }
        try {
          const result = await request(payload,controller.signal)
          if (controller.signal.aborted) return
          setInfo(result)
          if (install) setNotice('已安装 v'+result.installed+'。')
          else if (action==='updateCheck' && !result.available && !result.restartRequired)
            setNotice('没有可用更新。')
        } catch(e) {
          if (controller.signal.aborted) return
          setInfo(old=>old && {...old,release:undefined,available:false})
          setError(/^[\u3400-\u9fff]/u.test(e.message) ? e.message : install
            ? '暂时无法确认安装结果，请重新打开记忆设置核对版本。' : '无法读取版本信息，请稍后重试。')
        } finally {
          if (!controller.signal.aborted) {
            pending.current=null
            setBusy('')
            if (install) setInstalling(false)
          }
        }
      }
      useEffect(()=>{
        run('updateStatus')
        return ()=>{pending.current?.abort();pending.current=null;setInstalling(false)}
      },[])
      const note = !info ? '' : restart ? '请在方便时手动重启 Harness，让已安装版本生效。'
        : !info.supported ? '当前安装方式不支持直接更新，可在发布说明中下载安装包。'
        : info.readOnly || readOnly ? '只读或计划模式下无法安装更新。'
        : dirty ? '更新前请先保存或取消上方的更改。' : ''
      return h('section',{'aria-label':'插件更新',style:{...syncGrid,gap:9,borderTop:line,marginTop:18,paddingTop:15}},
        h('div',{style:flex},
          h('strong',{style:{fontSize:16}},'插件更新'),h('span',{style:{flex:1}}),
          actionButton(busy==='updateCheck'?'正在检查…':'检查更新',()=>run('updateCheck'),busy||confirm)),
        info ? h('div',{style:{...flex,...muted,gap:16}},
          h('span',null,'运行版本 · v'+info.current),
          h('span',null,'已安装 · '+(info.installed?'v'+info.installed:'未知'))) : null,
        release ? h('div',{style:flex},
          h('strong',{style:{color:accent}},'最新版本 · v'+release.version),
          release.source==='page' ? h('span',{style:muted},'已通过公开发布页核对') : null,
          h('a',{href:release.url,target:'_blank',rel:'noopener noreferrer',style:{fontSize:13,color:accent,textDecoration:'underline'}},'发布说明'),
          h('span',{style:{flex:1}}),
          available && !confirm ? actionButton('更新至 v'+release.version,()=>setConfirm(true),busy||blocked,primary) : null) : null,
        confirm && available ? h('div',{style:card},
          h('strong',null,'确认安装 v'+release.version+'？'),
          syncNote('将从 GitHub 下载插件包（'+Math.ceil(release.size/1024)+' KiB），校验 SHA-256 后仅更新本插件。不会自动重启 Harness。'),
          h('div',{style:{...flex,justifyContent:'flex-end'}},
            actionButton('取消',()=>setConfirm(false),busy),
            actionButton('确认安装',()=>run('updateInstall'),busy||blocked,primary))) : null,
        note ? syncNote(note) : null,
        error ? h('div',{role:'alert',style:{color:danger}},error) : null,
        busy || notice ? h('div',{role:'status',style:{...muted,color:accent}},
          busy==='updateInstall'?'正在下载、校验并安装，请保持 Harness 运行…':
          busy==='updateStatus'?'正在读取本机版本…':busy?'正在查询 GitHub 发布版本…':notice) : null)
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

    function WorkspacePanel({sessionId,useSettings,tab,title}) {
      const settings = useSettings(s=>s)
      const sync = tab==='sync'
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
      return h('section',{'aria-label':title,style:{...syncGrid,fontSize:14,lineHeight:1.55}},
        h('div',{style:flex},
          h('strong',{style:{fontSize:16}},sync?'GitHub Gist 多端同步':tab==='dream'?'从日记提炼全局记忆':'Embedding 模型'),
          h('span',{style:{flex:1}}),
          actionButton('刷新状态',()=>{setSpaces(null);setRefresh(n=>n+1)},busy)),
        sync ? syncNote('仅同步所选范围内可编辑的单行记忆。内容在本机加密，保存到 GitHub Secret Gist。') : null,
        h('div',{style:flex},
          sync ? syncField('同步范围',h('select',{'aria-label':'同步范围',style:inputStyle,disabled:busy,value:range,
            onChange:e=>setRange(e.target.value)},
            h('option',{value:'global'},'全局记忆'),h('option',{value:'workspace'},'工作区记忆'))) : null,
          (!sync || range==='workspace') && current ? syncField('工作区',
            h('select',{'aria-label':'工作区',style:inputStyle,value:workspaceId,disabled:busy,
              onChange:e=>setSelected(e.target.value)},
              ...spaces.map(w=>h('option',{key:w.id,value:w.id},w.title==='default-workspace'?'默认工作区':w.title||w.cwd)))) : null),
        error ? h('div',{role:'alert',style:{color:danger}},error)
          : !current ? syncNote(spaces?'请先在 Harness 打开一个本地工作区。':'正在读取工作区…')
          : h(sync ? SyncForm : WorkspaceForm,{key:JSON.stringify([sessionId,workspaceId,range,refresh]),tab,range,workspaceId,sessionId,
              busy,setBusy,readOnly:!settings.writable || settings.value?.readOnly}))
    }

    // A new form is mounted on every workspace or session change. Never reuse
    // a preview, a pending request, or the contents of a password field.
    function WorkspaceForm({workspaceId,sessionId,tab,busy,setBusy,readOnly}) {
      const target = {workspaceId,sessionId}
      const [status,setStatus] = useState(null)
      const [error,setError] = useState('')
      const [notice,setNotice] = useState('')
      const controller = useRef(null)
      const pending = useRef(false)
      useEffect(()=>{
        const active = new AbortController()
        controller.current=active
        request({action:tab+'Status',...target},active.signal)
          .then(data=>{if(!active.signal.aborted) setStatus(data)})
          .catch(e=>{if(!active.signal.aborted) setError(e.message)})
        return ()=>active.abort()
      },[])
      if (!status) return error ? h('div',{role:'alert',style:{color:danger}},error) : syncNote('正在读取设置…')
      const blocked = readOnly || status.readOnly
      function reset() { setError('');setNotice('') }
      async function submit(action,data,done) {
        const signal = controller.current.signal
        if (pending.current || signal.aborted || (blocked && !['dreamPreview','embeddingLock'].includes(action))) return
        pending.current=true
        setBusy(true)
        reset()
        try {
          const result = await request({action,...target,scope:status.scope,...data},signal)
          if (signal.aborted) return
          if (action!=='embeddingTest') setStatus(result)
          setNotice(done(result))
        } catch(e) {
          if (!signal.aborted) setError(e.message)
        } finally {
          pending.current=false
          if (!signal.aborted) setBusy(false)
        }
      }
      return h('div',{style:syncGrid},
        h('div',{style:{...muted,fontSize:12,overflowWrap:'anywhere',marginTop:-8}},status.cwd),
        blocked ? syncNote('当前处于只读或计划模式，暂时无法更改设置或写入记忆。') : null,
        h(tab==='dream'?DreamForm:EmbeddingForm,{status,submit,busy,disabled:blocked||busy,reset}),
        error ? h('div',{role:'alert',style:{color:danger,overflowWrap:'anywhere'}},error) : null,
        h('div',{role:'status','aria-live':'polite',style:{color:accent}},busy?'正在处理…':notice))
    }

    const card = {...syncGrid,gap:7,padding:12,borderRadius:9,background:tint}
    function check(title,checked,onChange,disabled) {
      return h('label',{style:{...flex,cursor:disabled?'default':'pointer',fontWeight:550}},
        h('input',{type:'checkbox','aria-label':title,checked,disabled,style:{margin:0,accentColor:'#168574'},
          onChange:e=>onChange(e.target.checked)}),title)
    }
    const dreamFields = [
      ['intervalHours','整理周期',1,720,'小时'],['lookbackDays','回看日记',1,90,'天'],
      ['minDays','最少重复天数',2,30,'天'],['minImportance','最低重要度',1,10,'分']
    ]
    function DreamForm({status,submit,busy,disabled,reset}) {
      const [draft,setDraft] = useState(null)
      const [ids,setIds] = useState([])
      const settings = draft ?? status.settings
      const changed = Object.keys(settings).some(key=>settings[key]!==status.settings[key])
      const invalid = dreamFields.find(([key,,min,max])=>!Number.isInteger(settings[key]) || settings[key]<min || settings[key]>max)
      const candidates = status.candidates
      function edit(patch) {
        reset()
        setIds([])
        setDraft({...settings,...patch})
      }
      function save() {
        submit('dreamSave',{settings},result=>{
          setDraft(null)
          return result.settings.enabled ? '已保存，自动整理已开启。' : '已保存，仅手动整理。'
        })
      }
      function preview() {
        submit('dreamPreview',{},()=>{setIds([]);setDraft(null);return ''})
      }
      function run() {
        if (!ids.length || changed) return
        submit('dreamRun',{ids},result=>{
          setIds([])
          return '已新增 '+result.saved+' 条全局记忆，原日记保留。'
        })
      }
      const date = value => new Date(value).toLocaleString('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})
      return h('div',{style:syncGrid},
        h('div',{style:card},
          check('周期自动整理',settings.enabled,enabled=>edit({enabled}),disabled),
          syncNote('开启后会自动写入符合规则的日记。手动和自动写入的全局记忆对所有工作区可见，已连接全局 Gist 时也会参与同步。'),
          h('div',{style:{...flex,fontSize:12,color:accent}},
            h('span',null,'上次整理 · '+(status.lastRunAt?date(status.lastRunAt):'尚未运行')),
            h('span',null,'下次整理 · '+(status.nextRunAt?date(status.nextRunAt):'仅手动')))),
        h('div',{style:{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%, 205px),1fr))',gap:10}},
          ...dreamFields.map(([key,title,min,max,unit])=>h('label',{key,style:{display:'grid',gap:4,minWidth:0}},
            title,h('span',{style:flex},
              h('input',{type:'number',step:1,min,max,'aria-label':title,style:{...inputStyle,flex:1},
                value:settings[key],disabled,onChange:e=>edit({[key]:e.target.value===''?'':Number(e.target.value)})}),
              h('span',{style:muted},unit))))),
        syncNote('本机筛选跨天重复、达到重要度门槛或以 [全局] 开头的日记。符合一项即可，保留原文。'),
        invalid ? h('div',{role:'alert',style:{color:danger}},invalid[1]+'需为 '+invalid[2]+' 至 '+invalid[3]+' 的整数。')
          : changed ? syncNote('请先保存更改，再预览候选。首次启用或调整周期后，下一次整理从保存时起算。') : null,
        h('div',{style:flex},
          actionButton('预览候选',preview,busy||changed),
          h('span',{style:{flex:1}}),
          changed ? actionButton('取消',()=>{reset();setDraft(null)},busy) : null,
          actionButton('保存梦境设置',save,disabled||!!invalid||!changed,primary)),
        !candidates || changed ? null : h('div',{style:{...syncGrid,gap:9,borderTop:line,paddingTop:12}},
          h('div',{style:flex},
            h('strong',null,'候选记忆 · '+(status.total ?? candidates.length)+' 条'),
            status.total>candidates.length ? syncNote('显示前 '+candidates.length+' 条') : null,
            h('span',{style:{flex:1}}),
            candidates.length ? actionButton(ids.length===candidates.length?'取消全选':'全选',
              ()=>setIds(ids.length===candidates.length?[]:candidates.map(item=>item.id)),disabled,minor) : null),
          !candidates.length ? syncNote('这段时间内没有可提炼的新记忆。') : h('div',{style:{overflowY:'auto',maxHeight:310}},
            ...candidates.map(({id,content,dates,importance,reason})=>h('label',{key:id,style:{display:'flex',alignItems:'start',gap:9,
              padding:'10px 6px',borderBottom:line,cursor:disabled?'default':'pointer',background:ids.includes(id)?tint:'transparent'}},
              h('input',{type:'checkbox',checked:ids.includes(id),disabled,'aria-label':content,style:{marginTop:4,accentColor:'#168574'},
                onChange:e=>setIds(e.target.checked?[...ids,id]:ids.filter(item=>item!==id))}),
              h('span',{style:{minWidth:0,overflowWrap:'anywhere'}},content,
                h('span',{title:dates.join('、'),style:{...muted,display:'block',marginTop:4}},
                  reason+' · '+(importance?'重要度 '+importance+' · ':'')+(dates.length>1?dates.length+' 天 · ':'')+'最近 '+dates[0]))))),
          candidates.length ? h('div',{style:flex},
            h('span',{style:{...muted,flex:'1 1 160px'}},'已选 '+ids.length+' 条'+(settings.enabled?'，未选条目仍可能在下次自动整理时写入。':'，仅写入勾选的条目。')),
            actionButton('写入全局记忆',run,disabled||!ids.length,primary)) : null))
    }

    function EmbeddingForm({status,submit,busy,disabled,reset}) {
      const [draft,setDraft] = useState(null)
      const keyInput = useRef(null)
      const settings = draft ?? status.settings
      const {enabled,includeGlobal,baseUrl,model,weight} = settings
      const sameService = baseUrl.trim().replace(/\/+$/,'')===status.settings.baseUrl.replace(/\/+$/,'')
      const locked = sameService && status.requiresKey && !status.hasKey
      function clear() { if (keyInput.current) keyInput.current.value='' }
      function edit(patch) {
        if ('baseUrl' in patch) clear()
        reset()
        setDraft({...settings,...patch})
      }
      function send(action) {
        const apiKey = keyInput.current?.value.trim()
        submit(action,{settings,apiKey},result=>{
          if (action==='embeddingTest') return '连接成功，向量维度为 '+result.dimensions+'。测试未更改已保存的配置。'
          clear()
          setDraft(null)
          if (!result.settings.enabled) return '设置已保存，当前仅使用关键词检索。'
          return result.requiresKey && !result.hasKey ? '设置已保存，重新输入密钥并保存后恢复向量检索。' : '已为此工作区启用混合检索。'
        })
      }
      function lock() {
        clear()
        submit('embeddingLock',{},()=> '密钥已清除，当前仅使用关键词检索。')
      }
      const field = (title,attrs)=>syncField(title,h('input',{style:inputStyle,'aria-label':title,disabled,
        autoComplete:'off',spellCheck:false,...attrs}))
      const invalid = !model.trim() || !baseUrl.trim()
      const percent = Math.round(weight*100)
      return h('div',{style:syncGrid},
        h('div',{style:card},
          check('启用向量检索',enabled,enabled=>edit({enabled}),disabled),
          syncNote('搜索与历史召回会把查询内容和当前工作区的记忆片段发送给下方服务。模型不可用时自动回退到关键词检索。'),
          check('允许发送全局记忆',includeGlobal,includeGlobal=>edit({includeGlobal}),disabled),
          !includeGlobal ? syncNote('全局记忆仍可通过关键词检索。') : null),
        h('div',{style:{...syncGrid,gap:5}},
          field('服务基址',{type:'url',maxLength:1024,placeholder:'http://127.0.0.1:11434/v1',
            value:baseUrl,onChange:e=>edit({baseUrl:e.target.value})}),
          syncNote('填写 OpenAI 兼容基址，通常以 /v1 结尾。仅支持 HTTPS 或本机回环 HTTP。')),
        h('div',{style:flex},
          field('Embedding 模型',{maxLength:200,placeholder:'nomic-embed-text',value:model,onChange:e=>edit({model:e.target.value})}),
          field('API 密钥',{type:'password',ref:keyInput,autoComplete:'new-password',maxLength:4096,onChange:reset,
            placeholder:sameService && status.hasKey?'留空沿用本次密钥':locked?'请重新填写密钥':'可选'})),
        h('div',{style:{...flex,marginTop:-6}},
          h('div',{style:{...muted,flex:'1 1 180px'}},locked?'密钥已锁定。重新填写并保存前仅使用关键词检索。':
            '密钥仅存于本次运行的内存中。重启后需重新填写并保存。'),
          status.hasKey ? actionButton('清除密钥',lock,busy,minor) : null),
        h('label',{style:{...syncGrid,gap:5}},
          h('span',{style:{...flex,justifyContent:'space-between'}},
            h('strong',{style:{color:accent}},'向量权重 '+percent+'%'),h('span',{style:muted},'关键词 '+(100-percent)+'%')),
          h('input',{type:'range','aria-label':'向量权重',style:{width:'100%',margin:0,accentColor:'#168574'},disabled,
            min:0.1,max:0.9,step:0.05,value:weight,onChange:e=>edit({weight:Number(e.target.value)})})),
        syncNote('测试连接仅发送示例文字。保存后，设置只对所选工作区生效。'),
        h('div',{style:flex},
          actionButton('测试连接',()=>send('embeddingTest'),disabled||invalid),
          h('span',{style:{flex:1}}),
          draft ? actionButton('取消',()=>{clear();reset();setDraft(null)},busy) : null,
          actionButton('保存向量设置',()=>send('embeddingSave'),disabled||invalid,primary)))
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

    const pages = {manage:'记忆管理',settings:'记忆设置',dream:'梦境整理',embedding:'向量检索',sync:'Gist 同步'}
    function MemoryPanel(props) {
      const [tab,setTab] = useState('manage')
      if (props.view==='summary') return '管理记忆、自动召回、梦境整理、向量检索和加密的 Gist 多端同步。'
      return h('div',null,
        h('nav',{'aria-label':'工作区记忆页面',style:{...flex,gap:3,marginBottom:16}},
          ...Object.entries(pages).map(([id,title]) =>
            actionButton(title,()=>setTab(id),false,{padding:'7px 9px',fontWeight:550,
              ...(tab===id?primary:{borderColor:'transparent'})},{key:id,'aria-pressed':tab===id}))),
        tab==='manage' ? h(Manager,props) : tab==='settings' ? h(MemorySettings,props)
          : h(WorkspacePanel,{...props,key:JSON.stringify([tab,props.sessionId]),tab,title:pages[tab]}))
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
