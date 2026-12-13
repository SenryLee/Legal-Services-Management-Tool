import { AlertTriangle, CalendarDays, ChevronsUpDown, FileText, FolderOpen, Inbox, LayoutDashboard, LogOut, PanelLeft, Plus, RefreshCw, Search, Settings2, StickyNote, X } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import './App.css'
import { BrandLogo } from './components/BrandLogo'
import { useSlidingLens } from './liquid-glass/useSlidingLens'
import { defaultAiSettings, MODULE_ORDER, type ModuleKey, type RecordSummary, type WorkspaceSnapshot } from './domain'
import {
  checkWorkspaceExists, clearLastWorkspace, createWorkspace, forgetWorkspace, getDefaultWorkspaceRoot,
  getRecentWorkspacesSync, isTauri, loadAiSettings, loadAppState, openWorkspace, pickWorkspaceDirectory, seedDemoRecords,
} from './storage'
import { mergeChanges, type RecordChanges } from './storage/changes'
import { refreshChanges } from './storage/records'
import { emptyRecords, moduleIcons } from './shared/constants'
import { confirmAction, friendlyError } from './shared/utils'
import { matchesText, useBodyMatches } from './shared/search'
import { WorkspaceSearch } from './components/WorkspaceSearch'
import NavButton from './components/NavButton'
import Onboarding, { WorkspaceChooser } from './components/Onboarding'
import Dashboard from './components/Dashboard'

const NotesPage = lazy(() => import('./components/notes/NotesPage').then(m => ({ default: m.NotesPage })))
const InboxPanel = lazy(() => import('./components/InboxPanel'))
const ModulePanel = lazy(() => import('./components/ModulePanel'))
const SettingsPage = lazy(() => import('./components/settings/SettingsPage'))
const DocumentDrafter = lazy(() => import('./components/DocumentDrafter'))

const pages = { dashboard: '工作台', inbox: '收件箱', notes: '随手笔记', drafting: '文书起草', settings: '设置' }
type Page = ModuleKey | keyof typeof pages
type Intent = { action: 'create' | 'edit'; id?: string }
const emptyFilters: Record<string, string> = {}
const lost = (message: string) => /不存在|已移动|不是文件夹|缺少 .*config.json|未初始化/.test(message)

export default function App() {
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null)
  const [active, setActive] = useState<Page>('dashboard')
  const [intent, setIntent] = useState<Intent>()
  const [month, setMonth] = useState('')
  const [query, setQuery] = useState('')
  const [fieldFilters, setFilters] = useState<Partial<Record<ModuleKey, Record<string, string>>>>({})
  const [busy, setBusy] = useState(false)
  const [workspaceLost, setLost] = useState(false)
  const [recents, setRecents] = useState<string[]>([])
  const [available, setAvailable] = useState<Record<string, boolean>>({})
  const [path, setPath] = useState('')
  const [ai, setAi] = useState(defaultAiSettings)
  const [tab, setTab] = useState<'ai' | 'general' | 'fields' | 'trash' | 'about'>('general')
  const [collapsed, setCollapsed] = useState(false)
  const [status, setStatus] = useState('')
  const [dirty, setDirty] = useState(false)
  const switching = useRef<HTMLDialogElement>(null)
  const creating = useRef<HTMLDialogElement>(null)
  const navRef = useRef<HTMLElement>(null)
  const started = useRef(false)
  const navLensRef = useSlidingLens(navRef, '.nav-item.active', [active, collapsed, Boolean(snapshot)], 'vertical')
  const workspace = snapshot?.workspacePath ?? ''
  const records = snapshot?.records ?? emptyRecords
  const config = snapshot?.config
  const moduleKey = active as ModuleKey
  const definition = config?.modules[moduleKey]
  const filters = fieldFilters[moduleKey] ?? emptyFilters
  const search = query.trim().toLowerCase()
  const { matches, error: searchError } = useBodyMatches(snapshot, search)
  const filtered = useMemo(() => {
    if (!definition) return emptyRecords
    const fields = definition.fields.filter(field => field.filterable && filters[field.key]?.trim())
    return records.filter(record => {
      if (record.module !== active) return false
      if (month && active !== 'client' && active !== 'conflict_check' && !record.date?.startsWith(month)) return false
      if (!matchesText(record, search, matches)) return false
      return fields.every(field => {
        const filter = filters[field.key].trim()
        const value = record.fields[field.key]
        if (field.type === 'boolean') {
          const checked = ['true', '是'].includes(String(value).toLowerCase())
          return checked === (filter === 'true')
        }
        if (field.type === 'single_select') return String(value ?? '') === filter
        return String(value ?? '').toLowerCase().includes(filter.toLowerCase())
      })
    })
  }, [active, definition, filters, matches, month, records, search])

  const mayLeave = () => !dirty || confirmAction('当前有未保存的内容。确认放弃修改并离开吗？')
  const go = async (page: Page, request?: Intent) => {
    if (active === page && !request) return
    if (!await mayLeave()) return
    setDirty(false)
    setQuery('')
    setMonth('')
    setIntent(request)
    setActive(page)
  }
  const edit = (record: RecordSummary) => {
    if (!config?.modules[record.module] || records.filter(r => r.id === record.id).length !== 1) {
      setStatus('无法确定唯一记录，请检查模块和编号。')
      return
    }
    void go(record.module, { action: 'edit', id: record.id })
  }
  const openAI = () => { setTab('ai'); void go('settings') }
  const remember = () => setRecents(getRecentWorkspacesSync())
  const enter = useCallback((next: WorkspaceSnapshot) => {
    switching.current?.close()
    setSnapshot(next)
    setLost(false)
    setDirty(false)
    setActive('dashboard')
    setIntent(undefined)
    setQuery('')
    setFilters({})
    setMonth('')
    setPath('')
    remember()
  }, [])

  const load = async (action: 'open' | 'create' | 'demo', selected?: string) => {
    if (busy || !await mayLeave()) return
    setBusy(true)
    try {
      let target = selected || path.trim()
      if (!target && isTauri()) target = await pickWorkspaceDirectory(await getDefaultWorkspaceRoot()) ?? ''
      if (!target && !isTauri() && action === 'demo') target = '示例工作区'
      if (!target) {
        if (!isTauri()) setStatus('请输入工作区名称。')
        return
      }
      if (action === 'demo' && await checkWorkspaceExists(target) &&
        !await confirmAction(isTauri() ? '将向所选工作区写入示例记录，确认继续？' : '将重置该演示工作区的示例记录，确认继续？')) return
      const next = await (action === 'demo' ? seedDemoRecords : action === 'create' ? createWorkspace : openWorkspace)(target)
      enter(next)
    } catch (error) {
      setStatus('工作区操作失败：' + friendlyError(error))
    } finally { setBusy(false) }
  }

  useEffect(() => {
    if (started.current) return
    started.current = true
    loadAiSettings().then(setAi).catch(err => setStatus(friendlyError(err)))
    setBusy(true)
    loadAppState().then(async state => {
      setRecents(state.recentWorkspaces ?? [])
      if (state.lastWorkspace && await checkWorkspaceExists(state.lastWorkspace)) enter(await openWorkspace(state.lastWorkspace))
    }).catch(err => setStatus(friendlyError(err))).finally(() => setBusy(false))
  }, [enter])

  useEffect(() => {
    if (!isTauri()) return
    let cancelled = false
    Promise.all(recents.map(async item => [item, await checkWorkspaceExists(item)])).then(pairs => {
      if (!cancelled) setAvailable(Object.fromEntries(pairs))
    })
    return () => { cancelled = true }
  }, [recents])

  useEffect(() => {
    if (!status) return
    const timer = setTimeout(() => setStatus(''), 5000)
    return () => clearTimeout(timer)
  }, [status])

  const canClose = useEffectEvent(mayLeave)
  useEffect(() => {
    if (!isTauri()) return
    let disposed = false
    let off: (() => void) | undefined
    import('@tauri-apps/api/window').then(async ({ getCurrentWindow }) => {
      if (disposed) return
      const stop = await getCurrentWindow().onCloseRequested(async event => {
        try {
          if (!await canClose()) event.preventDefault()
        } catch (e) {
          event.preventDefault()
          setStatus(friendlyError(e))
        }
      })
      if (disposed) stop()
      else off = stop
    }).catch(error => setStatus('无法启用关闭提醒：' + friendlyError(error)))
    return () => { disposed = true; off?.() }
  }, [])

  useEffect(() => {
    if (!dirty || isTauri()) return
    const protect = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true }
    window.addEventListener('beforeunload', protect)
    return () => window.removeEventListener('beforeunload', protect)
  }, [dirty])

  // 聚焦时只合并变更。完整重读仍由用户手动触发。
  useEffect(() => {
    if (!workspace || !isTauri() || busy) return
    let disposed = false
    let checking = false
    const focus = async () => {
      if (checking) return
      checking = true
      try {
        const next = await refreshChanges(workspace)
        if (disposed) return
        setLost(false)
        if (next) setSnapshot(prev => !prev || prev.workspacePath !== workspace ? prev :
          'records' in next ? next : mergeChanges(prev, next))
      } catch (error) {
        if (!disposed) {
          const msg = friendlyError(error)
          if (lost(msg)) setLost(true)
          else setStatus('刷新失败：' + msg)
        }
      } finally { checking = false }
    }
    window.addEventListener('focus', focus)
    return () => { disposed = true; window.removeEventListener('focus', focus) }
  }, [busy, workspace])

  const reload = async () => {
    setBusy(true)
    try {
      const next = await openWorkspace(workspace)
      setSnapshot(prev => prev?.workspacePath === workspace ? next : prev)
      setLost(false)
      setStatus('已重新读取工作区。')
    } catch (error) {
      const msg = friendlyError(error)
      if (lost(msg)) setLost(true)
      setStatus('重读失败：' + msg)
    } finally { setBusy(false) }
  }
  const close = async () => {
    if (!await mayLeave()) return
    await clearLastWorkspace()
    switching.current?.close()
    setSnapshot(null)
    setDirty(false)
    setPath('')
    setLost(false)
    setStatus('')
  }
  const onSnapshot = (next: WorkspaceSnapshot & { changes?: RecordChanges }) => {
    setSnapshot(prev => {
      if (!prev || prev.workspacePath !== next.workspacePath) return prev
      // 写盘期间切回窗口可能已合并其他记录的外部编辑。
      return prev !== snapshot && next.changes ? mergeChanges(prev, next.changes) : next
    })
  }
  const onConfigSaved = (value: WorkspaceSnapshot['config']) =>
    setSnapshot(prev => prev?.workspacePath === workspace ? { ...prev, config: value } : prev)
  const chooser = <WorkspaceChooser busy={busy} path={path} onPath={setPath} onOpen={selected => load('open', selected)}
    onCreate={() => load('create')} onDemo={() => load('demo')} recents={recents} availability={available}
    onForget={async item => { await forgetWorkspace(item); remember() }}/>
  const toast = status && (
    <button type="button" className="app-toast" role="status" onClick={() => setStatus('')}>
      <span className="toast-dot" aria-hidden="true" />
      <span className="toast-text">{status}</span>
      <X size={15} />
    </button>
  )

  if (!snapshot || !config) return <><Onboarding>{chooser}</Onboarding>{toast}</>
  const nav = (key: Page, label: string, icon: typeof Search) =>
    <NavButton key={key} active={active === key} icon={icon} label={label} onClick={() => go(key)}/>
  return <main className={'app-shell' + (collapsed ? ' compact' : '')}>
    <aside className="sidebar">
      <div className="brand">
        <BrandLogo size={collapsed ? 'sm' : 'md'} />
        <div className="brand-copy">
          <strong>法律人业务管理</strong>
          <small>LEGAL WORKSTATION</small>
        </div>
      </div>
      <nav ref={navRef} className="lg-lens-track" aria-label="主导航">
        <div ref={navLensRef} className="lg-sliding-lens lg-lens-crimson" aria-hidden="true" />
        {nav('dashboard', pages.dashboard, LayoutDashboard)}
        {nav('calendar_event', '日程日历', CalendarDays)}
        {nav('inbox', pages.inbox, Inbox)}
        <h3>业务管理</h3>
        {MODULE_ORDER.filter(key => key !== 'calendar_event').map(key => nav(key, config.modules[key].label, moduleIcons[key]))}
        <h3>工作工具</h3>
        {nav('notes', pages.notes, StickyNote)}
        {nav('drafting', pages.drafting, FileText)}
      </nav>
      <div className="sidebar-footer">
        {nav('settings', pages.settings, Settings2)}
        <button type="button" className="workspace-switch" disabled={busy} onClick={() => { setPath(''); switching.current?.showModal() }} title={'切换工作区 · ' + workspace}>
          <span className="workspace-icon" aria-hidden="true"><FolderOpen size={16}/></span>
          <span>{config.workspaceName}<small>{isTauri() ? '本地工作区' : '浏览器演示'}</small></span>
          <ChevronsUpDown size={15}/>
        </button>
      </div>
    </aside>
    <section className="main-panel">
      <header className="topbar">
        <button type="button" className="ghost icon-ctl" title="切换侧边栏" aria-label="切换侧边栏" onClick={() => setCollapsed(!collapsed)}><PanelLeft size={18}/></button>
        <h1>{definition?.label ?? pages[active as keyof typeof pages]}</h1>
        <div className="topbar-actions">
          <WorkspaceSearch snapshot={snapshot} onSelect={edit}/>
          <button type="button" className="icon-ctl" aria-label="重读工作区" title="重读 Markdown" disabled={busy} onClick={reload}><RefreshCw className={busy ? 'spinning' : ''} size={16}/></button>
          <button type="button" className="primary topbar-cta" onClick={() => creating.current?.showModal()}><Plus size={17}/>快速新建</button>
        </div>
      </header>
      {workspaceLost && <div role="alert" className="app-alert">工作区路径已失效，请重新定位文件夹。
        <button onClick={() => load('open')}>重新定位</button><button disabled={busy} onClick={close}>关闭工作区</button></div>}
      {!!snapshot.diagnostics.length && <details className="app-alert">
        <summary><AlertTriangle size={14}/> 工作区有 {snapshot.diagnostics.length} 条提示</summary>
        {snapshot.diagnostics.map((d,i) => <p key={i}>{d.path} {d.message}</p>)}
      </details>}
      {searchError && <p role="alert">{searchError}</p>}
      <div className={'page-body page-' + active} key={workspace + ':' + active}>
        <Suspense fallback={<p className="empty-state">正在打开…</p>}>
          {active === 'dashboard' ? <Dashboard records={records} onOpen={edit} onNavigate={go}
            onSeedDemo={() => load('demo', workspace)} /> :
          active === 'settings' ? <SettingsPage snapshot={snapshot} onSnapshot={onSnapshot} tab={tab} setTab={setTab} config={config} workspacePath={workspace}
            aiSettings={ai} onAiSettings={setAi} onConfigSaved={onConfigSaved} recents={recents}
            onClearRecents={async () => { for (const item of recents) await forgetWorkspace(item); remember() }}
            setStatus={setStatus}/> :
          active === 'inbox' ? <InboxPanel workspacePath={workspace} records={records} config={config} aiSettings={ai}
            onSnapshot={onSnapshot} setStatus={setStatus} onConfigureAi={openAI} onDirtyChange={setDirty}/> :
          active === 'notes' ? <NotesPage workspacePath={workspace} allRecords={records} setStatus={setStatus} onDirtyChange={setDirty}/> :
          active === 'drafting' ? <DocumentDrafter snapshot={snapshot} aiSettings={ai} onConfigSaved={onConfigSaved}
            onConfigureAi={openAI} onDirtyChange={setDirty} setStatus={setStatus}/> :
          <ModulePanel moduleKey={active} records={filtered} allRecords={records} snapshot={snapshot} month={month}
            setMonth={setMonth} query={query} setQuery={setQuery} fieldFilters={filters} intent={intent}
            onDirtyChange={setDirty} onFieldFilter={(key, value) => setFilters(prev => ({ ...prev, [active]: { ...prev[active], [key]: value } }))}
            onSnapshot={onSnapshot} setStatus={setStatus} aiSettings={ai} onConfigureAi={openAI}
            onOpenReference={target => go(target.module, {action: 'edit', id: target.id})}/>}
        </Suspense>
      </div>
    </section>
    <dialog className="app-dialog" ref={switching} aria-label="切换工作区" onClick={e => { if (e.target === e.currentTarget) switching.current?.close() }}>
      <button aria-label="取消切换" className="ghost dismiss" onClick={() => switching.current?.close()}><X size={17}/></button>
      {chooser}
      <button className="ghost close-workspace" disabled={busy} onClick={close}><LogOut size={15}/>关闭当前工作区</button>
      {toast}
    </dialog>
    <dialog className="app-dialog create-dialog" ref={creating} aria-label="新建记录" onClick={e => { if (e.target === e.currentTarget) creating.current?.close() }}>
      <div className="dialog-head">
        <h2>快速新建记录</h2>
        <button type="button" aria-label="取消新建" className="ghost icon-ctl-sm" onClick={() => creating.current?.close()}><X size={16}/></button>
      </div>
      <div className="create-grid">
        {MODULE_ORDER.map(key => {
          const Icon = moduleIcons[key]
          return <button type="button" className="ghost create-choice" key={key} onClick={() => {
            creating.current?.close()
            void go(key, {action:'create'})
          }}>
            <span className="create-choice-icon" aria-hidden="true"><Icon size={17}/></span>
            <span>{config.modules[key].label}</span>
          </button>
        })}
      </div>
    </dialog>
    {toast}
  </main>
}
