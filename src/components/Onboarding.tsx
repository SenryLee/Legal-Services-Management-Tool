import { version } from '../../package.json'
import { ArrowUpRight, ChevronRight, FolderOpen, FolderPlus, HardDrive, X } from 'lucide-react'
import { isTauri } from '../storage'
import { BrandLogo } from './BrandLogo'

export function WorkspaceChooser({ busy, path, onPath, onOpen, onCreate, onDemo, recents, availability, onForget }: {
  busy: boolean
  path: string
  onPath: (path: string) => void
  onOpen: (path?: string) => void
  onCreate: () => void
  onDemo: () => void
  recents: string[]
  availability: Record<string, boolean>
  onForget: (path: string) => void
}) {
  return (
    <div className="workspace-chooser">
      <div className="chooser-heading">
        <h2>选择工作区</h2>
        <p className="muted">本地 Markdown 卷宗目录，数据完全掌握在你手中</p>
      </div>
      {!isTauri() && (
        <input
          aria-label="工作区名称"
          value={path}
          onChange={e => onPath(e.target.value)}
          placeholder="输入浏览器工作区名称"
        />
      )}
      <div className="work-actions">
        <button type="button" disabled={busy} className="primary" onClick={() => onOpen()}>
          <FolderOpen size={17} />打开工作区
        </button>
        <button type="button" disabled={busy} onClick={onCreate}>
          <FolderPlus size={17} />新建工作区
        </button>
      </div>
      {recents.length > 0 && (
        <div className="recent-list">
          <h3>最近打开</h3>
          {recents.map(item => (
            <div key={item} className="recent-item">
              <button
                type="button"
                disabled={busy || (isTauri() && availability[item] === false)}
                title={item}
                className="ghost"
                onClick={() => onOpen(item)}
              >
                <span className="recent-icon" aria-hidden="true"><HardDrive size={15} /></span>
                <span>
                  <strong>{item.split(/[\\/]/).filter(Boolean).pop()}</strong>
                  <small>{isTauri() && availability[item] === false ? '路径失效 · ' : ''}{item}</small>
                </span>
                <ChevronRight size={14} />
              </button>
              <button
                type="button"
                title="从最近列表移除"
                aria-label="从最近列表移除"
                className="ghost icon-ctl-sm"
                onClick={() => onForget(item)}
              >
                <X size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
      <button className="demo-link ghost" type="button" onClick={onDemo} disabled={busy}>
        使用示例数据体验 <ArrowUpRight size={15} />
      </button>
    </div>
  )
}

export default function Onboarding({ children }: { children: React.ReactNode }) {
  return (
    <div className="welcome">
      <section className="launch">
        <div className="welcome-cover">
          <div className="welcome-orb welcome-orb-a" aria-hidden="true" />
          <div className="welcome-orb welcome-orb-b" aria-hidden="true" />
          <div className="welcome-top">
            <span className="welcome-pill">法律人业务管理 · v{version}</span>
          </div>
          <div className="welcome-hero">
            <div className="welcome-mascot">
              <BrandLogo size="hero" />
            </div>
            <h1>法律工作站</h1>
            <p>{isTauri() ? '选择本地卷宗文件夹，一站式管理客户、利冲、案件与法律文书。' : '浏览器演示 · 体验案件台账、日程提醒与 AI 文书起草工作流'}</p>
          </div>
          <div className="welcome-tags" aria-hidden="true">
            <span>本地 Markdown</span>
            <span>离线隐私</span>
            <span>AI 协办</span>
          </div>
        </div>
        {children}
      </section>
    </div>
  )
}
