import type { RefObject } from 'react'
import {
  ChevronsUpDown,
  FolderOpen,
  Moon,
  MoreHorizontal,
  PanelLeft,
  Plus,
  RefreshCw,
  Settings2,
  Sun,
  type LucideIcon,
} from 'lucide-react'
import type { RecordSummary, WorkspaceSnapshot } from '../domain'
import { ALL_DOCK_NAV, type DockNavKey, type UiPrefs } from '../storage/ui-prefs'
import { BrandLogo } from './BrandLogo'
import NavButton from './NavButton'
import ProjectTree from '../features/projects/ProjectTree'
import { WorkspaceSearch } from './WorkspaceSearch'

interface Props {
  collapsed: boolean
  busy: boolean
  workspace: string
  snapshot: WorkspaceSnapshot
  records: RecordSummary[]
  sidebarFilter: string
  activeTreeId?: string
  activePage: string
  moreOpen: boolean
  dockRef: RefObject<HTMLDivElement | null>
  uiPrefs: UiPrefs
  unpinnedNav: Array<{ key: DockNavKey; label: string }>
  dockIcons: Record<DockNavKey, LucideIcon>
  resolvedTheme: 'light' | 'dark'
  userInitial: string
  isDockActive: (key: DockNavKey) => boolean
  onGoHome: () => void
  onReload: () => void
  onToggleCollapse: () => void
  onOpenWorkspaceSwitcher: () => void
  onSidebarFilterChange: (value: string) => void
  onOpenRecord: (record: RecordSummary) => void
  onOpenAddProject: () => void
  onOpenDockKey: (key: DockNavKey) => void
  onTogglePin: (key: DockNavKey) => void
  onToggleMore: () => void
  onQuickCreate: () => void
  onOpenGeneralSettings: () => void
  onOpenSettings: () => void
  onToggleTheme: () => void
}

export function AppSidebar({
  collapsed,
  busy,
  workspace,
  snapshot,
  records,
  sidebarFilter,
  activeTreeId,
  activePage,
  moreOpen,
  dockRef,
  uiPrefs,
  unpinnedNav,
  dockIcons,
  resolvedTheme,
  userInitial,
  isDockActive,
  onGoHome,
  onReload,
  onToggleCollapse,
  onOpenWorkspaceSwitcher,
  onSidebarFilterChange,
  onOpenRecord,
  onOpenAddProject,
  onOpenDockKey,
  onTogglePin,
  onToggleMore,
  onQuickCreate,
  onOpenGeneralSettings,
  onOpenSettings,
  onToggleTheme,
}: Props) {
  return (
    <aside className="sidebar">
      <div className="sidebar-brand" data-tauri-drag-region>
        <div className="brand-row">
          <button type="button" className="brand-home" title="返回工作台" onClick={onGoHome}>
            <BrandLogo size={collapsed ? 'sm' : 'md'} />
            <span className="brand-title">法律工作站</span>
          </button>
          <div className="brand-tools">
            {!collapsed && (
              <button
                type="button"
                className="icon-ctl-sm"
                aria-label="重读工作区"
                title="重读工作区 Markdown"
                disabled={busy}
                onClick={onReload}
              >
                <RefreshCw className={busy ? 'spinning' : ''} size={14} />
              </button>
            )}
            <button
              type="button"
              className="icon-ctl-sm"
              title={collapsed ? '展开侧边栏 (⌘\\)' : '收起侧边栏 (⌘\\)'}
              aria-label="切换侧边栏"
              onClick={onToggleCollapse}
            >
              <PanelLeft size={14} />
            </button>
          </div>
        </div>
      </div>

      {!collapsed && (
        <div className="sidebar-workspace">
          <button
            type="button"
            className="workspace-switch"
            disabled={busy}
            onClick={onOpenWorkspaceSwitcher}
            title={'切换工作区 · ' + workspace}
          >
            <span className="workspace-switch-left">
              <FolderOpen size={14} />
              <span>{snapshot.config.workspaceName}</span>
            </span>
            <ChevronsUpDown size={13} />
          </button>
          <WorkspaceSearch
            snapshot={snapshot}
            onSelect={onOpenRecord}
            filterValue={sidebarFilter}
            onFilterChange={onSidebarFilterChange}
          />
        </div>
      )}

      {!collapsed && (
        <ProjectTree
          records={records}
          filterQuery={sidebarFilter}
          activeId={activeTreeId}
          onOpen={onOpenRecord}
          onAdd={onOpenAddProject}
        />
      )}

      <div ref={dockRef} className="sidebar-dock">
        {moreOpen && (
          <div className="more-popover" role="menu" aria-label="更多模块与自定义">
            <div className="more-popover-title">更多模块（点击固定到侧栏）</div>
            {unpinnedNav.map(item => {
              const Icon = dockIcons[item.key]
              return (
                <div className="more-popover-row" key={item.key}>
                  <button type="button" className="ghost more-open" onClick={() => onOpenDockKey(item.key)}>
                    <Icon size={14} />
                    <span>{item.label}</span>
                  </button>
                  <button
                    type="button"
                    className="more-pin"
                    title="固定到侧栏"
                    onClick={() => onTogglePin(item.key)}
                  >
                    固定
                  </button>
                </div>
              )
            })}
            {!unpinnedNav.length && (
              <div className="more-popover-title" style={{ color: 'var(--fg-secondary)' }}>
                全部模块已固定到侧栏
              </div>
            )}
            <div className="more-popover-divider" />
            <div className="more-popover-row">
              <button type="button" className="ghost more-open" onClick={onQuickCreate}>
                <Plus size={14} />
                <span>快速新建记录…</span>
              </button>
            </div>
            <div className="more-popover-row">
              <button type="button" className="ghost more-open" onClick={onOpenGeneralSettings}>
                <Settings2 size={14} />
                <span>自定义侧栏与外观…</span>
              </button>
            </div>
          </div>
        )}

        {uiPrefs.pinnedNav.map(key => {
          const meta = ALL_DOCK_NAV.find(item => item.key === key)
          if (!meta) return null
          return (
            <NavButton
              key={key}
              active={isDockActive(key)}
              icon={dockIcons[key]}
              label={meta.label}
              onClick={() => onOpenDockKey(key)}
            />
          )
        })}

        <button
          type="button"
          className={'nav-item dock-more-btn' + (moreOpen ? ' active' : '')}
          title="更多模块与自定义"
          onClick={onToggleMore}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
            <MoreHorizontal size={15} />
            <span>更多</span>
          </span>
          <span className="dock-more-hint">自定义</span>
        </button>

        <div className="sidebar-user-row">
          <button type="button" className="user-pill" title="执业资料与称呼" onClick={onOpenGeneralSettings}>
            <span className="user-avatar" aria-hidden="true">
              {userInitial}
            </span>
            <span className="user-name">{uiPrefs.profile.name}</span>
          </button>
          <div className="footer-actions">
            <button
              type="button"
              className="icon-ctl-sm"
              title={resolvedTheme === 'dark' ? '切换为白底主题' : '切换为黑底主题'}
              aria-label="切换黑白主题"
              onClick={onToggleTheme}
            >
              {resolvedTheme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
            </button>
            <button
              type="button"
              className={'icon-ctl-sm' + (activePage === 'settings' ? ' active' : '')}
              title="设置"
              aria-label="设置"
              onClick={onOpenSettings}
            >
              <Settings2 size={14} />
            </button>
          </div>
        </div>
      </div>
    </aside>
  )
}
