import { useRef } from 'react'
import TrashTab from './TrashTab'
import { Trash2, ClipboardList, KeyRound, FolderOpen, Settings2, Sparkles } from 'lucide-react'
import type { AISettings, WorkspaceSnapshot } from '../../domain'
import { useSlidingLens } from '../../liquid-glass/useSlidingLens'
import AiSettingsTab from './AiSettingsTab'
import GeneralSettingsTab from './GeneralSettingsTab'
import FieldSettingsTab from './FieldSettingsTab'
import AboutTab from './AboutTab'
import ProjectFoldersTab from './ProjectFoldersTab'

type SettingsTab = 'general' | 'fields' | 'projects' | 'ai' | 'trash' | 'about'

export default function SettingsPage({
  snapshot,
  onSnapshot,
  tab,
  setTab,
  config,
  workspacePath,
  aiSettings,
  onAiSettings,
  onConfigSaved,
  recents,
  onClearRecents,
  setStatus,
}: {
  snapshot: WorkspaceSnapshot
  onSnapshot: (next: WorkspaceSnapshot) => void
  tab: SettingsTab
  setTab: (value: SettingsTab) => void
  config: WorkspaceSnapshot['config']
  workspacePath: string
  aiSettings: AISettings
  onAiSettings: (next: AISettings) => void
  onConfigSaved: (config: WorkspaceSnapshot['config']) => void
  recents: string[]
  onClearRecents: () => void
  setStatus: (status: string) => void
}) {
  const tabsRef = useRef<HTMLElement>(null)
  const tabsLensRef = useSlidingLens(tabsRef, 'button.active', [tab], 'horizontal')

  return (
    <div className="settings-page">
      <nav ref={tabsRef} className="settings-tabs lg-lens-track" aria-label="设置分类">
        <div ref={tabsLensRef} className="lg-sliding-lens lg-lens-tab" aria-hidden="true" />
        {([
          ['general','通用',Settings2], ['fields','业务字段',ClipboardList], ['projects','项目文件夹',FolderOpen],
          ['ai','AI 配置',KeyRound], ['trash','回收站',Trash2], ['about','关于',Sparkles],
        ] as const).map(([key,label,Icon]) => <button type="button" className={tab === key ? 'active' : ''} key={key}
          onClick={() => setTab(key)}><Icon size={15}/>{label}</button>)}
      </nav>

      <div className="settings-body">
        {tab === 'ai' ? (
          <AiSettingsTab
            settings={aiSettings}
            onChange={onAiSettings}
            setStatus={setStatus}
            config={config}
          />
        ) : tab === 'general' ? (
          <GeneralSettingsTab
            config={config}
            workspacePath={workspacePath}
            recents={recents}
            onClearRecents={onClearRecents}
            onConfigSaved={onConfigSaved}
            setStatus={setStatus}
          />
        ) : tab === 'projects' ? (
          <ProjectFoldersTab
            snapshot={snapshot}
            workspacePath={workspacePath}
            config={config}
            onConfigSaved={onConfigSaved}
            onSnapshot={onSnapshot}
            setStatus={setStatus}
          />
        ) : tab === 'fields' ? (
          <FieldSettingsTab
            config={config}
            workspacePath={workspacePath}
            onSaved={onConfigSaved}
            setStatus={setStatus}
          />
        ) : tab === 'trash' ? (
          <TrashTab snapshot={snapshot} onSnapshot={onSnapshot} setStatus={setStatus}/>
        ) : (
          <AboutTab />
        )}
      </div>
    </div>
  )
}
