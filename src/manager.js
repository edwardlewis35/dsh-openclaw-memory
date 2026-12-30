import { basename } from 'node:path'
import { MemoryStore } from './store.js'
import { SyncController } from './sync.js'

const endpoint = '/api/openclaw-memory/manage'
const maxBytes = 16 * 1024
const reply = (data, status = 200) => Response.json(data, {status, headers:{'cache-control':'no-store'}})

// The UI supplies only registry identifiers. Never accept a filesystem root from a request.
function targetOf(ctx, registry, workspace, sessionId, config, canWrite) {
  const owns = sessionId && workspace.sessionIds.includes(sessionId)
  const session = owns ? ctx.get('sessions')?.get(sessionId) : undefined
  const agent = session && ctx.get('agents')?.get(sessionId)
  const remote = session && ctx.workingDirectory.host(session)
  const local = session && !remote && !session.header?.delegationDepth
  const cwd = local ? ctx.workingDirectory.get(session) : registry.environments.mainDirectory(workspace.defaultEnvironmentId)
  const store = new MemoryStore(cwd)
  let readOnly = config.readOnly || !!remote || (session && !local)
  if (!readOnly) {
    if (agent) readOnly = !canWrite(agent)
    else {
      const policy = ctx.sandboxPolicy.resolve(session ? {session} : {})
      readOnly = !['workspace-write','danger-full-access'].includes(policy.mode)
      if (session && session.snapshotEvents().findLast(e => e.type === 'plan/mode')?.data.active) readOnly = true
    }
  }
  return {store, cwd, scope:basename(store.root), readOnly:!!readOnly}
}

// Timers retain only registry identifiers, not the request containing secrets.
function permission(ctx, config, canWrite, workspaceId, sessionId, expected) {
  return () => {
    const registry = ctx.workspaceRegistry
    const workspace = registry.get(workspaceId)
    if (!workspace) throw new Error('工作区已不可用，已暂停同步。')
    const target = targetOf(ctx, registry, workspace, sessionId, config, canWrite)
    if (target.scope !== expected) throw new Error('工作目录已变化，请重新确认同步范围。')
    if (target.readOnly) throw new Error('当前处于只读或计划模式，已暂停同步。')
  }
}

export async function manage(ctx, config, canWrite, input, signal, sync) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('无效的管理请求')
  const {action, workspaceId, sessionId, scope, path, line, revision, content, trigger, importance} = input
  const registry = ctx.workspaceRegistry
  if (sessionId !== undefined && typeof sessionId !== 'string') throw new Error('无效会话')
  if (action === 'workspaces') {
    return {spaces:registry.list().map(w => ({
      id:w.id, title:w.title, cwd:registry.environments.mainDirectory(w.defaultEnvironmentId),
      current:!!sessionId && w.sessionIds.includes(sessionId)
    }))}
  }
  const workspace = typeof workspaceId === 'string' && registry.get(workspaceId)
  if (!workspace) throw new Error('工作区已不可用，请刷新列表')
  const target = targetOf(ctx, registry, workspace, sessionId, config, canWrite)
  const {cwd, readOnly} = target
  if (['syncStatus','syncConnect','syncRun','syncLock','syncDisconnect'].includes(action)) {
    if (!sync || !['workspace','global'].includes(input.range)) throw new Error('请选择要同步的范围')
    if (action !== 'syncStatus' && scope !== target.scope) throw new Error('工作目录已变化，请刷新后重试')
    const guard = permission(ctx, config, canWrite, workspaceId, sessionId, target.scope)
    const status = await sync.run(target.store.selectScope(input.range), input, guard, signal)
    return {...status, cwd, readOnly, scope:target.scope}
  }
  // scope is the 1.2 workspace identity guard. range is the selected notebook.
  const {range = 'workspace'} = input
  if (action === 'list') {
    const {kind, page, query} = input
    return {...await target.store.listEntries({kind, page, query, range}), cwd, readOnly, scope:target.scope}
  }
  if (readOnly) throw new Error('当前处于只读或计划模式，记忆未修改')
  if (scope !== target.scope) throw new Error('工作目录已变化，请刷新后重试')
  signal?.throwIfAborted()
  const store = target.store.selectScope(range)
  if (action === 'create') {
    if (!['user','long','daily'].includes(input.kind)) throw new Error('请选择记忆类型')
    return store.write({target:input.kind, content, trigger:trigger || undefined, importance:importance ?? undefined}, signal)
  }
  if (action === 'delete' && input.confirm === true)
    return store.changeEntry({action, path, line, revision}, signal)
  if (action === 'edit' && typeof content === 'string')
    return store.changeEntry({action, path, line, revision, content, trigger, importance}, signal)
  throw new Error('无效操作或尚未确认删除')
}

export function installManager(ctx, config, canWrite) {
  // Exact routes on the shared DSH connection are authenticated and owner-only.
  // The optional injection leaves headless profiles independent of the Web UI.
  ctx.inject(['connection','workspaceRegistry'], scope => {
    scope.effect(() => {
      const sync = new SyncController()
      const unregister = scope.connection.fetch.register({
        path:endpoint, methods:['POST'], requestBody:'buffered',
        async fetch(request) {
          if (request.method !== 'POST') return reply({error:'请求方式错误'},405)
          if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
            return reply({error:'需要 JSON 请求'},415)
          if (Number(request.headers.get('content-length')) > maxBytes) return reply({error:'内容太长'},413)
          let input
          try {
            const raw = await request.arrayBuffer()
            if (raw.byteLength > maxBytes) return reply({error:'内容太长'},413)
            input = JSON.parse(new TextDecoder().decode(raw))
          } catch { return reply({error:'无法读取请求'},400) }
          try {
            return reply(await manage(scope, config, canWrite, input, request.signal, sync))
          } catch (error) {
            // Never log a memory payload, or surface OS error paths to the client.
            const safe = !error.code && /^[\u3400-\u9fff]/u.test(error.message)
            return reply({error:safe ? error.message : '无法访问记忆，请检查工作区及文件权限。'},409)
          }
        }
      })
      return () => { sync.close(); unregister() }
    }, 'openclaw-memory: management')
  })
}
