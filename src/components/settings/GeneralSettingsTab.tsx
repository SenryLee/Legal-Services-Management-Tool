import { useEffect, useState } from 'react'
import { FolderOpen, Plus, RotateCcw, Save, Trash2 } from 'lucide-react'
import type { WorkspaceSnapshot } from '../../domain'
import { getDefaultWorkspaceRoot, isTauri, openInFinder, saveConfig } from '../../storage'
import { getTemplateDir, listTemplates, syncTemplates, type TemplateListItem } from '../../storage/drafting'
import { friendlyError } from '../../shared/utils'
import {
  ALL_DOCK_NAV,
  DEFAULT_SHORTCUTS,
  type DockNavKey,
  type ThemeMode,
  type UiPrefs,
} from '../../storage/ui-prefs'

export default function GeneralSettingsTab({
  config,
  workspacePath,
  recents,
  onClearRecents,
  onConfigSaved,
  setStatus,
  uiPrefs,
  onUpdateUiPrefs,
}: {
  config: WorkspaceSnapshot['config']
  workspacePath: string
  recents: string[]
  onClearRecents: () => void
  onConfigSaved: (config: WorkspaceSnapshot['config']) => void
  setStatus: (status: string) => void
  uiPrefs?: UiPrefs
  onUpdateUiPrefs?: (patch: Partial<UiPrefs> | ((prev: UiPrefs) => UiPrefs)) => void
}) {
  const [defaultRoot, setDefaultRoot] = useState('')
  const [templates, setTemplates] = useState<TemplateListItem[]>([])
  const [templateDir, setTemplateDir] = useState('')
  const [defaultTemplateId, setDefaultTemplateId] = useState(config.drafting?.defaultFreeTemplateId ?? '')
  const [autoScanTemplates, setAutoScanTemplates] = useState(config.drafting?.autoScanTemplates ?? true)
  const [workspaceName, setWorkspaceName] = useState(config.workspaceName ?? '')
  const [newShortcutLabel, setNewShortcutLabel] = useState('')
  const [newShortcutPrompt, setNewShortcutPrompt] = useState('')

  useEffect(() => {
    getDefaultWorkspaceRoot().then(setDefaultRoot).catch(() => setDefaultRoot(''))
  }, [])

  useEffect(() => {
    setDefaultTemplateId(config.drafting?.defaultFreeTemplateId ?? '')
    setAutoScanTemplates(config.drafting?.autoScanTemplates ?? true)
    setWorkspaceName(config.workspaceName ?? '')
  }, [config])

  useEffect(() => {
    if (!workspacePath) {
      setTemplates([])
      return
    }
    getTemplateDir(workspacePath).then(setTemplateDir).catch(() => setTemplateDir(''))
    const loader =
      config.drafting?.autoScanTemplates ?? true
        ? syncTemplates(workspacePath).then(result => result.templates)
        : listTemplates(workspacePath)
    loader.then(setTemplates).catch(() => setTemplates([]))
  }, [config.drafting?.autoScanTemplates, workspacePath])

  const persistDefaultTemplate = async () => {
    try {
      const selected = templates.find(template => template.id === defaultTemplateId)
      if (selected && !selected.supportsFreeDraft) {
        setStatus('默认模板需要包含 {draft_body} 占位符。')
        return
      }
      const saved = await saveConfig(workspacePath, {
        ...config,
        drafting: {
          ...config.drafting,
          defaultFreeTemplateId: defaultTemplateId,
          autoScanTemplates,
        },
      })
      onConfigSaved(saved)
      setStatus(defaultTemplateId ? '自由起草默认模板已保存。' : '已清空自由起草默认模板，将使用内置基础版式。')
    } catch (error) {
      setStatus(`保存失败：${friendlyError(error)}`)
    }
  }

  const persistWorkspaceName = async () => {
    try {
      const saved = await saveConfig(workspacePath, {
        ...config,
        workspaceName: workspaceName.trim() || '法律业务工作区',
      })
      onConfigSaved(saved)
      setStatus('工作区名称已保存。')
    } catch (error) {
      setStatus(`保存失败：${friendlyError(error)}`)
    }
  }

  const togglePinnedNav = (key: DockNavKey) => {
    if (!uiPrefs || !onUpdateUiPrefs) return
    const exists = uiPrefs.pinnedNav.includes(key)
    const next = exists ? uiPrefs.pinnedNav.filter(k => k !== key) : [...uiPrefs.pinnedNav, key]
    if (!next.length) {
      setStatus('侧栏至少保留一个固定模块。')
      return
    }
    onUpdateUiPrefs({ pinnedNav: next })
  }

  const addShortcut = () => {
    if (!uiPrefs || !onUpdateUiPrefs) return
    const label = newShortcutLabel.trim()
    const value = newShortcutPrompt.trim()
    if (!label || !value) return
    onUpdateUiPrefs({
      shortcuts: [...uiPrefs.shortcuts, { id: 'sc-' + Date.now(), label, kind: 'prompt', value }],
    })
    setNewShortcutLabel('')
    setNewShortcutPrompt('')
    setStatus(`已添加快捷方式「${label}」。`)
  }

  return (
    <div className="settings-stack">
      {/* 1. Appearance & Profile */}
      {uiPrefs && onUpdateUiPrefs && (
        <>
          <section className="settings-section">
            <div className="section-title">
              <h2>外观主题</h2>
              <span>纯白纸面与碳黑静谧双主题</span>
            </div>
            <div className="settings-row">
              <div>
                <strong>界面主题</strong>
                <small>实时切换，自动持久保存</small>
              </div>
              <div className="theme-segmented" role="group" aria-label="选择主题">
                {(
                  [
                    ['light', '纯白'],
                    ['dark', '纯黑'],
                    ['system', '跟随系统'],
                  ] as Array<[ThemeMode, string]>
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    className={uiPrefs.theme === mode ? 'primary' : ''}
                    onClick={() => onUpdateUiPrefs({ theme: mode })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="settings-row">
              <div>
                <strong>执业称呼</strong>
                <small>用于工作台欢迎语（如「下午好，李律师」）</small>
              </div>
              <input
                style={{ width: 220 }}
                value={uiPrefs.profile.name}
                onChange={e => onUpdateUiPrefs({ profile: { ...uiPrefs.profile, name: e.target.value } })}
                placeholder="如：李律师"
              />
            </div>

            <div className="settings-row">
              <div>
                <strong>执业律所（选填）</strong>
                <small>用于文书落款参考</small>
              </div>
              <input
                style={{ width: 220 }}
                value={uiPrefs.profile.firm}
                onChange={e => onUpdateUiPrefs({ profile: { ...uiPrefs.profile, firm: e.target.value } })}
                placeholder="如：上海某某律师事务所"
              />
            </div>
          </section>

          {/* 2. Customizable Sidebar Bottom Dock */}
          <section className="settings-section">
            <div className="section-title">
              <h2>左侧栏自定义导航</h2>
              <span>开启则固定在侧栏底部，关闭则收纳进「…更多」</span>
            </div>
            {ALL_DOCK_NAV.map(item => {
              const pinned = uiPrefs.pinnedNav.includes(item.key)
              return (
                <div key={item.key} className="settings-row">
                  <div>
                    <strong>{item.label}</strong>
                    <small>{item.hint}</small>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={pinned}
                    aria-label={`固定 ${item.label}`}
                    className={'mono-switch' + (pinned ? ' on' : '')}
                    onClick={() => togglePinnedNav(item.key)}
                  />
                </div>
              )
            })}
          </section>

          {/* 3. Home Horizontally Scrollable Shortcuts */}
          <section className="settings-section">
            <div className="section-title">
              <h2>工作台快捷方式</h2>
              <button
                type="button"
                className="ghost"
                onClick={() => {
                  onUpdateUiPrefs({ shortcuts: DEFAULT_SHORTCUTS })
                  setStatus('已恢复默认快捷方式。')
                }}
              >
                <RotateCcw size={13} /> 恢复默认
              </button>
            </div>
            <div className="shortcut-manage-list">
              {uiPrefs.shortcuts.map(item => (
                <div key={item.id} className="settings-row">
                  <div>
                    <strong>{item.label}</strong>
                    <small>{item.kind === 'prompt' ? item.value : `快捷入口 · ${item.value || '新建项目'}`}</small>
                  </div>
                  <button
                    type="button"
                    className="icon-ctl-sm"
                    title="移除快捷方式"
                    onClick={() =>
                      onUpdateUiPrefs({ shortcuts: uiPrefs.shortcuts.filter(s => s.id !== item.id) })
                    }
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>
            <div className="shortcut-add-row">
              <input
                placeholder="快捷名称（如：审查买卖合同）"
                value={newShortcutLabel}
                onChange={e => setNewShortcutLabel(e.target.value)}
              />
              <input
                placeholder="点击后填入的指令内容…"
                value={newShortcutPrompt}
                onChange={e => setNewShortcutPrompt(e.target.value)}
              />
              <button
                type="button"
                disabled={!newShortcutLabel.trim() || !newShortcutPrompt.trim()}
                onClick={addShortcut}
              >
                <Plus size={13} /> 添加
              </button>
            </div>
          </section>
        </>
      )}

      {/* 4. Workspace Settings */}
      <section className="settings-section">
        <div className="section-title">
          <h2>工作区与卷宗目录</h2>
          <span>本地 Markdown 存储</span>
        </div>
        <div className="settings-row">
          <div>
            <strong>当前工作区路径</strong>
            <small>
              <code>{workspacePath || '（未选择）'}</code>
            </small>
          </div>
          <button
            type="button"
            disabled={!isTauri() || !workspacePath}
            onClick={async () => {
              if (workspacePath) await openInFinder(workspacePath)
            }}
          >
            <FolderOpen size={14} /> 打开文件夹
          </button>
        </div>

        <div className="settings-row">
          <div>
            <strong>侧栏显示名称</strong>
            <small>默认新建位置：{defaultRoot || '~/LegalVault'}</small>
          </div>
          <div className="button-row">
            <input
              style={{ width: 200 }}
              value={workspaceName}
              onChange={event => setWorkspaceName(event.target.value)}
              placeholder="法律业务工作区"
              disabled={!workspacePath}
            />
            <button type="button" className="primary" onClick={persistWorkspaceName} disabled={!workspacePath}>
              <Save size={13} /> 保存
            </button>
          </div>
        </div>

        <div className="settings-row">
          <div>
            <strong>最近打开的工作区（{recents.length}）</strong>
            <small>{recents.length ? recents.join(' · ') : '暂无最近记录'}</small>
          </div>
          <button type="button" onClick={onClearRecents} disabled={recents.length === 0}>
            <Trash2 size={13} /> 清空
          </button>
        </div>
      </section>

      {/* 5. Document Drafting Default Template */}
      <section className="settings-section">
        <div className="section-title">
          <h2>文书起草默认模板</h2>
          <span>需包含 {'{draft_body}'} 占位符</span>
        </div>
        <div className="settings-row">
          <div>
            <strong>自由起草默认模板</strong>
            <small>
              模板目录：<code>{templateDir || '当前工作区/.legalbiz/templates/docx'}</code>
            </small>
          </div>
          <select
            style={{ width: 240 }}
            value={defaultTemplateId}
            onChange={event => setDefaultTemplateId(event.target.value)}
            disabled={!workspacePath}
          >
            <option value="">内置基础版式</option>
            {templates.map(template => (
              <option key={template.id} value={template.id} disabled={!template.supportsFreeDraft}>
                {template.title}
                {template.supportsFreeDraft ? '' : '（缺少 draft_body）'}
              </option>
            ))}
          </select>
        </div>

        <div className="settings-row">
          <div>
            <strong>自动扫描本地模板文件夹</strong>
            <small>打开起草页时自动同步新增的 .docx 模板</small>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={autoScanTemplates}
            className={'mono-switch' + (autoScanTemplates ? ' on' : '')}
            disabled={!workspacePath}
            onClick={() => setAutoScanTemplates(v => !v)}
          />
        </div>

        <div className="button-row end" style={{ marginTop: 12 }}>
          <button
            type="button"
            onClick={async () => {
              if (!templateDir) {
                setStatus('模板目录还未准备好。')
                return
              }
              await openInFinder(templateDir)
            }}
            disabled={!workspacePath || !isTauri()}
          >
            <FolderOpen size={14} /> 打开模板目录
          </button>
          <button type="button" className="primary" onClick={persistDefaultTemplate} disabled={!workspacePath}>
            <Save size={14} /> 保存默认模板
          </button>
        </div>
      </section>
    </div>
  )
}
