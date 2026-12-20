import { AlertTriangle, CalendarDays, ChevronsUpDown, FileText, FolderOpen, Inbox, KeyRound, LayoutDashboard, LogOut, PanelLeft, Plus, RefreshCw, Settings2, Sparkles, StickyNote, X } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import './App.css'
import './projects.css'
import { BrandLogo } from './components/BrandLogo'
import { useSlidingLens } from './liquid-glass/useSlidingLens'
import { defaultAiSettings, MODULE_ORDER, type ModuleKey, type RecordSummary, type WorkspaceSnapshot } from './domain'
import {
  checkWorkspaceExists, clearLastWorkspace, createWorkspace, forgetWorkspace, getDefaultWorkspaceRoot,
  getRecentWorkspacesSync, isAiReady, isTauri, loadAiSettings, loadAppState, openWorkspace, pickWorkspaceDirectory, seedDemoRecords,
} from './storage'
import { mergeChanges, type RecordChanges } from './storage/changes'
import { refreshChanges } from './storage/records'
import { emptyRecords, moduleIcons } from './shared/constants'
import { confirmAction, friendlyError } from './shared/utils'
import { matchesText, useBodyMatches } from './shared/search'
import { WorkspaceSearch } from './components/WorkspaceSearch'
import NavButton from './components/NavButton'
import Onboarding, { WorkspaceChooser } from './components/Onboarding'
import { automation } from './storage/automations'
import Home from './components/Home'
import ProjectTree from './components/projects/ProjectTree'
import AddProjectDialog from './components/projects/AddProjectDialog'
import { autoEnsureProjectIndexes, undoProjectAction } from './storage/projects'

const NotesPage = lazy(() => import('./components/notes/NotesPage').then(m => ({ default: m.NotesPage })))
const InboxPanel = lazy(() => import('./components/InboxPanel'))
const ModulePanel = lazy(() => import('./components/ModulePanel'))
const AiSettingsTab = lazy(() => import('./components/settings/AiSettingsTab'))
const SettingsPage = lazy(() => import('./components/settings/SettingsPage'))
const DocumentDrafter = lazy(() => import('./components/DocumentDrafter'))
const SkillsPage = lazy(() => import('./components/skills/SkillsPage'))
const ProjectPage = lazy(() => import('./components/projects/ProjectPage'))
const AgendaPage = lazy(() => import('./components/agenda/AgendaPage'))

const pages = { home: '工作台', project: '项目', inbox: '收件箱', notes: '随手笔记', drafting: '文书起草', skills: '技能', settings: '设置' }
type Page = ModuleKey | keyof typeof pages
type Intent = { action: 'create' | 'edit'; id?: string }
const emptyFilters: Record<string, string> = {}
const lost = (message: string) => /不存在|已移动|不是文件夹|缺少 .*config.json|未初始化/.test(message)

export default function App() {
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null)
  const [active, setActive] = useState<Page>('home')
  const [intent, setIntent] = useState<Intent>()
  const [project, setProject] = useState<RecordSummary | null>(null)
  const [month, setMonth] = useState('')
  const [query, setQuery] = useState('')
  const [fieldFilters, setFilters] = useState<Partial<Record<ModuleKey, Record<string, string>>>>({})
  const [busy, setBusy] = useState(false)
  const [workspaceLost, setLost] = useState(false)
  const [recents, setRecents] = useState<string[]>([])
  const [available, setAvailable] = useState<Record<string, boolean>>({})
  const [path, setPath] = useState('')
  const [ai, setAi] = useState(defaultAiSettings)
  const [tab, setTab] = useState<'general' | 'fields' | 'projects' | 'ai' | 'trash' | 'about'>('general')
  const [ledgerTab, setLedgerTab] = useState<ModuleKey>('litigation')
  const [collapsed, setCollapsed] = useState(false)
  const [status, setStatus] = useState('')
  const currentWorkspace = useRef('')
  const [autoNotice, setAutoNotice] = useState<{ count: number; token: string | null } | null>(null)
  const [dirty, setDirty] = useState(false)
  const switching = useRef<HTMLDialogElement>(null)
  const creating = useRef<HTMLDialogElement>(null)
  const adding = useRef<HTMLDialogElement>(null)
  const navRef = useRef<HTMLElement>(null)
  const tabsRef = useRef<HTMLDivElement>(null)
  const started = useRef(false)
  const navLensRef = useSlidingLens(navRef, '.nav-item.active', [active, collapsed, Boolean(snapshot)], 'vertical')
  const tabsLensRef = useSlidingLens(tabsRef, 'button.chosen', [active], 'horizontal')
  const workspace = snapshot?.workspacePath ?? ''
  useEffect(() => {
    if (!workspace || !isTauri() || workspaceLost) return
    void automation(workspace, 'activate').catch(e => setStatus(friendlyError(e)))
    return () => { void automation(workspace, 'close').catch(() => {}) }
  }, [workspace, workspaceLost])
  const records = snapshot?.records ?? emptyRecords
  const config = snapshot?.config
  const moduleKey = active as ModuleKey
  const inModule = Boolean(config && moduleKey in config.modules)
  const inLedger = inModule && moduleKey !== 'calendar_event'
  const definition = inModule ? config?.modules[moduleKey] : undefined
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
  const openProject = async (record: RecordSummary) => {
    if (active === 'project' && project?.path === record.path) return
    if (!await mayLeave()) return
    if (!record.path || records.filter(r => r.path === record.path).length !== 1) {
      setStatus('无法确定唯一的项目档案，请重读工作区。')
      return
    }
    setProject(record)
    setDirty(false)
    setQuery('')
    setMonth('')
    setIntent(undefined)
    setActive('project')
  }
  const openRecord = (record: RecordSummary) =>
    record.module === 'litigation' || record.module === 'non_litigation' ? void openProject(record) : edit(record)
  const openLedger = () => {
    if (inLedger) return
    void go(ledgerTab)
  }
  const [showAiSetup, setShowAiSetup] = useState(false)
  const openAI = () => setShowAiSetup(true)
  const remember = () => setRecents(getRecentWorkspacesSync())
  const enter = useCallback((next: WorkspaceSnapshot) => {
    switching.current?.close()
    currentWorkspace.current = next.workspacePath
    setAutoNotice(null)
    setProject(null)
    setShowAiSetup(false)
    setSnapshot(next)
    setLost(false)
    setDirty(false)
    setActive('home')
    setIntent(undefined)
    setQuery('')
    setFilters({})
    setMonth('')
    setPath('')
    setLedgerTab('litigation')
    remember()
  }, [])

  const applyProjectChanges = (changes: RecordChanges, target = workspace) => {
    if (!changes.upserted.length && !changes.removed.length) return
    setSnapshot(prev => prev && prev.workspacePath === target ? mergeChanges(prev, changes) : prev)
  }

  // 打开/重读工作区后跑一次自动建档；失败静默，不打断主流程。
  const runAutoEnsure = async (wsPath: string) => {
    try {
      const result = await autoEnsureProjectIndexes(wsPath)
      if (!result.ensured.length || currentWorkspace.current !== wsPath) return
      applyProjectChanges(result.changes, wsPath)
      setAutoNotice({ count: result.ensured.length, token: result.undoToken })
    } catch { /* 静默 */ }
  }
  const undoAutoEnsure = async () => {
    const notice = autoNotice
    setAutoNotice(null)
    if (!notice?.token) return
    try {
      applyProjectChanges(await undoProjectAction(workspace, notice.token))
      setStatus('已撤销本次自动建档。')
    } catch (error) {
      setStatus(friendlyError(error))
    }
  }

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
      void runAutoEnsure(next.workspacePath || target)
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
      if (state.lastWorkspace && await checkWorkspaceExists(state.lastWorkspace)) { const next = await openWorkspace(state.lastWorkspace); enter(next); void runAutoEnsure(next.workspacePath) }
    }).catch(err => setStatus(friendlyError(err))).finally(() => setBusy(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在启动时跑一次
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
    if (dirty && !await confirmAction('当前有未保存的修改，确定重新读取磁盘内容？项目草稿将保留，发生冲突时请核对后再处理。')) return
    setBusy(true)
    try {
      const next = await openWorkspace(workspace)
      setSnapshot(prev => prev?.workspacePath === workspace ? next : prev)
      setLost(false)
      setStatus('已重新读取工作区。')
      void runAutoEnsure(workspace)
      return next.records
    } catch (error) {
      const msg = friendlyError(error)
      if (lost(msg)) setLost(true)
      else setStatus('重读失败：' + msg)
    } finally { setBusy(false) }
  }
  const close = async () => {
    if (!await mayLeave()) return
    await clearLastWorkspace()
    switching.current?.close()
    currentWorkspace.current = ''
    setAutoNotice(null)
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
  const autoToast = autoNotice && (
    <div className="app-toast auto-ensure-toast" role="status">
      <span className="toast-dot" aria-hidden="true" />
      <span className="toast-text">已自动建档 {autoNotice.count} 个文件夹</span>
      {autoNotice.token
        ? <button type="button" className="ghost" onClick={() => void undoAutoEnsure()}>撤销</button>
        : null}
      <button type="button" className="icon-ctl-sm" aria-label="知道了" onClick={() => setAutoNotice(null)}><X size={15} /></button>
    </div>
  )

  if (!snapshot || !config) return <><Onboarding>{chooser}</Onboarding>{autoToast}{toast}</>
  const nav = (label: string, icon: typeof Sparkles, onClick: () => void, isActive: boolean) =>
    <NavButton key={label} active={isActive} icon={icon} label={label} onClick={onClick}/>
  return <main className={'app-shell' + (collapsed ? ' compact' : '')}>
    <aside className="sidebar">
      <div className="brand">
        <BrandLogo size={collapsed ? 'sm' : 'md'} />
        <div className="brand-copy">
          <strong>法律人业务管理</strong>
          <small>LEGAL WORKSTATION</small>
        </div>
      </div>
      <nav ref={navRef} className="lg-lens-track primary-nav" aria-label="主导航">
        <div ref={navLensRef} className="lg-sliding-lens lg-lens-crimson" aria-hidden="true" />
        {nav(pages.home, LayoutDashboard, () => go('home'), active === 'home')}
      </nav>
      {!collapsed && <ProjectTree records={records} activeId={active === 'project' ? project?.id : intent?.action === 'edit' && inModule ? intent.id : undefined}
        onOpen={openRecord} onAdd={() => adding.current?.showModal()}/>}
      <nav className="lg-lens-track tools-nav" aria-label="工作工具">
        <h3>工具</h3>
        {nav(pages.inbox, Inbox, () => go('inbox'), active === 'inbox')}
        {nav(pages.notes, StickyNote, () => go('notes'), active === 'notes')}
        {nav(pages.drafting, FileText, () => go('drafting'), active === 'drafting')}
      </nav>
      <div className="sidebar-footer">
        {nav('台账', moduleIcons[ledgerTab], openLedger, inLedger)}
        {nav('日程', CalendarDays, () => go('calendar_event'), active === 'calendar_event')}
        {nav(pages.skills, Sparkles, () => go('skills'), active === 'skills')}
        {nav(pages.settings, Settings2, () => go('settings'), active === 'settings')}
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
          <WorkspaceSearch snapshot={snapshot} onSelect={openRecord}/>
          {!(active === 'settings' && tab === 'ai') &&
            <button type="button" className="icon-ctl" aria-label="AI 配置" title="AI 配置与密钥" onClick={openAI}>
              <KeyRound size={16}/>
            </button>}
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
          {active === 'home' ? <Home records={records} onOpen={openRecord} onNavigate={go}
            workspacePath={workspace}
            onAddProject={() => adding.current?.showModal()} onSeedDemo={() => load('demo', workspace)}
            onChanges={applyProjectChanges} onRefresh={reload}
            setStatus={setStatus} aiReady={isAiReady(ai)} onConfigureAi={openAI}/> :
          active === 'settings' ? <SettingsPage snapshot={snapshot} onSnapshot={onSnapshot} tab={tab} setTab={setTab} config={config} workspacePath={workspace}
            aiSettings={ai} onAiSettings={setAi} onConfigSaved={onConfigSaved} recents={recents}
            onClearRecents={async () => { for (const item of recents) await forgetWorkspace(item); remember() }}
            setStatus={setStatus}/> :
          active === 'inbox' ? <InboxPanel workspacePath={workspace} records={records} config={config} aiSettings={ai}
            onSnapshot={onSnapshot} setStatus={setStatus} onConfigureAi={openAI} onDirtyChange={setDirty}/> :
          active === 'notes' ? <NotesPage workspacePath={workspace} allRecords={records} setStatus={setStatus} onDirtyChange={setDirty}/> :
          active === 'drafting' ? <DocumentDrafter initialRecordId={intent?.id} snapshot={snapshot} aiSettings={ai} onConfigSaved={onConfigSaved}
            onConfigureAi={openAI} onDirtyChange={setDirty} setStatus={setStatus}/> :
          active === 'skills' ? <SkillsPage workspacePath={workspace} isTauriApp={isTauri()} setStatus={setStatus}/> :
          active === 'calendar_event' ? <AgendaPage intent={intent} onDirtyChange={setDirty} snapshot={snapshot} month={month} setMonth={setMonth}
            onOpen={openRecord} onOpenReference={target => go(target.module, {action: 'edit', id: target.id})}
            setStatus={setStatus} onSnapshot={onSnapshot}/> :
          active === 'project' && project?.path ? <ProjectPage key={project.path} snapshot={snapshot} recordPath={project.path}
            aiSettings={ai} onSnapshot={onSnapshot} setStatus={setStatus} onConfigureAi={openAI}
            onOpenReference={target => go(target.module, {action: 'edit', id: target.id})}
            onNavigate={page => go(page, page === 'drafting' ? { action: 'edit', id: project.id } : undefined)} onClose={() => go('home')} onDirtyChange={setDirty}/> :
          <>
            {inLedger && (
              <div ref={tabsRef} className="ledger-tabs lg-lens-track">
                <div ref={tabsLensRef} className="lg-sliding-lens lg-lens-tab" aria-hidden="true" />
                {MODULE_ORDER.filter(key => key !== 'calendar_event').map(key => (
                  <button key={key} type="button" className={active === key ? 'chosen' : ''}
                    onClick={() => { setLedgerTab(key); void go(key) }}>
                    {config.modules[key].label.replace('管理', '')}
                  </button>
                ))}
              </div>
            )}
            <ModulePanel moduleKey={moduleKey} records={filtered} allRecords={records} snapshot={snapshot} month={month}
              setMonth={setMonth} query={query} setQuery={setQuery} fieldFilters={filters} intent={intent}
              onDirtyChange={setDirty} onFieldFilter={(key, value) => setFilters(prev => ({ ...prev, [moduleKey]: { ...prev[moduleKey], [key]: value } }))}
              onSnapshot={onSnapshot} setStatus={setStatus} aiSettings={ai} onConfigureAi={openAI}
              onOpenCase={openRecord}
              onOpenReference={target => go(target.module, {action: 'edit', id: target.id})}/>
          </>}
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
    <dialog className="app-dialog add-project-dialog" ref={adding} aria-label="添加项目文件夹" onClick={e => { if (e.target === e.currentTarget) adding.current?.close() }}>
      <button aria-label="取消添加" className="ghost dismiss" onClick={() => adding.current?.close()}><X size={17}/></button>
      <div className="dialog-head">
        <h2>添加项目文件夹</h2>
      </div>
      <AddProjectDialog key={workspace} snapshot={snapshot} onApplied={applyProjectChanges}/>
    </dialog>
    {showAiSetup && <Suspense fallback={null}>
      <AiSettingsTab settings={ai} config={config} onChange={setAi} setStatus={setStatus}
        onClose={() => setShowAiSetup(false)} />
    </Suspense>}
    {autoToast}
    {toast}
  </main>
}
