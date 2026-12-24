import { useEffect, useState } from 'react'
import { Loader2, MapPin, RotateCcw, Save, Unlink } from 'lucide-react'
import type { WorkspaceSnapshot } from '../../domain'
import { openWorkspace, pickWorkspaceDirectory, saveConfig } from '../../storage'
import {
  listProjectLinks, readIndexTemplate, relocateProjectLink, removeProjectLink,
  resetIndexTemplate, saveIndexTemplate, type ProjectLinkInfo,
} from '../../storage/projects'
import { mergeChanges } from '../../storage/changes'
import { confirmAction, friendlyError } from '../../shared/utils'
import MarkdownEditor from '../../components/MarkdownEditor'

const moduleLabel = (module: string) => (module === 'litigation' ? '诉讼' : '非诉')

export default function ProjectFoldersTab({ snapshot, workspacePath, config, onConfigSaved, onSnapshot, setStatus }: {
  snapshot: WorkspaceSnapshot
  workspacePath: string
  config: WorkspaceSnapshot['config']
  onConfigSaved: (config: WorkspaceSnapshot['config']) => void
  onSnapshot: (next: WorkspaceSnapshot) => void
  setStatus: (status: string) => void
}) {
  const [links, setLinks] = useState<ProjectLinkInfo[] | null>(null)
  const [template, setTemplate] = useState('')
  const [busy, setBusy] = useState(false)
  const autoEnsure = config.projects?.autoEnsureIndex ?? true

  const reloadLinks = () => listProjectLinks(workspacePath)
    .then(setLinks)
    .catch(error => setStatus(friendlyError(error)))

  useEffect(() => {
    void reloadLinks()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspacePath])

  useEffect(() => {
    readIndexTemplate(workspacePath).then(setTemplate)
      .catch(error => setStatus('读取模板失败：' + friendlyError(error)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspacePath])

  const toggleAutoEnsure = async (checked: boolean) => {
    try {
      const saved = await saveConfig(workspacePath, {
        ...config,
        projects: { autoEnsureIndex: checked, watchDirs: config.projects?.watchDirs ?? [] },
      })
      onConfigSaved(saved)
      setStatus(checked ? '已开启自动建档。' : '已关闭自动建档。')
    } catch (error) {
      setStatus('保存失败：' + friendlyError(error))
    }
  }

  const relocate = async (link: ProjectLinkInfo) => {
    try {
      const dir = await pickWorkspaceDirectory()
      if (!dir) return
      await relocateProjectLink(workspacePath, link.id, dir)
      onSnapshot(await openWorkspace(workspacePath))
      await reloadLinks()
      setStatus(`已把「${link.name}」指向新位置。`)
    } catch (error) {
      setStatus(friendlyError(error))
    }
  }

  const remove = async (link: ProjectLinkInfo) => {
    if (busy) return
    if (!await confirmAction(`解除「${link.name}」的链接？文件夹和文件都会保留在原地。`)) return
    setBusy(true)
    try {
      const changes = await removeProjectLink(workspacePath, link.id)
      onSnapshot(mergeChanges(snapshot, changes))
      await reloadLinks()
      setStatus('已解除项目链接，文件保留在原地。')
    } catch (error) {
      setStatus(friendlyError(error))
    } finally {
      setBusy(false)
    }
  }

  const saveTemplate = async () => {
    if (busy) return
    setBusy(true)
    try {
      await saveIndexTemplate(workspacePath, template)
      setStatus('档案模板已保存，之后新建的项目文件夹会按它生成 index.md。')
    } catch (error) {
      setStatus(friendlyError(error))
    } finally {
      setBusy(false)
    }
  }

  const resetTemplate = async () => {
    if (busy) return
    if (!await confirmAction('恢复内置默认模板？当前编辑的内容会被丢弃。')) return
    setBusy(true)
    try {
      await resetIndexTemplate(workspacePath)
      setTemplate(await readIndexTemplate(workspacePath))
      setStatus('已恢复内置默认模板。')
    } catch (error) {
      setStatus(friendlyError(error))
    } finally {
      setBusy(false)
    }
  }

  return <div className="settings-grid">
    <section className="settings-card">
      <h2>自动建档</h2>
      <label className="switch-row">
        <input type="checkbox" checked={autoEnsure} onChange={event => void toggleAutoEnsure(event.target.checked)} />
        打开或重读工作区时，自动给项目文件夹补建档案
      </label>
      <p className="muted">
        范围是 <code>matters/诉讼</code>、<code>matters/非诉</code> 和配置里登记的分类文件夹；文件夹里已有 index.md 的不动。
        自动建档后状态栏会出现「撤销」提示。
      </p>
    </section>

    <section className="settings-card">
      <h2>项目文件夹链接</h2>
      <p className="muted">登记的是工作区外的项目文件夹（或工作区内非标准位置）：文件留在原地，只记住位置。</p>
      {links === null && <p className="muted"><Loader2 className="spinning" size={14} /> 读取中…</p>}
      {links?.length === 0 && <p className="muted">还没有登记任何项目文件夹。</p>}
      {links?.map(link => (
        <div key={link.id} className="pf-link-row">
          <div className="pf-link-copy">
            <strong>{link.name}<span className="tag">{moduleLabel(link.module)}</span>
              {link.missing && <span className="tag tag-ext">已移走</span>}
            </strong>
            <small title={link.dir}>{link.dir}</small>
          </div>
          <div className="skill-ops">
            <button type="button" className="ghost icon-ctl-sm" title="重新定位" disabled={busy} onClick={() => void relocate(link)}>
              <MapPin size={14} />
            </button>
            <button type="button" className="ghost icon-ctl-sm danger-hover" title="解除链接" disabled={busy} onClick={() => void remove(link)}>
              <Unlink size={14} />
            </button>
          </div>
        </div>
      ))}
    </section>

    <section className="settings-card">
      <h2>档案模板</h2>
      <p className="muted">
        新建项目文件夹生成的 <code>index.md</code> 正文。<code>{'{{title}}'}</code> 会替换成项目名；
        保存在 <code>{'{工作区}'}/.legalbiz/templates/index.md</code>。
      </p>
      <MarkdownEditor value={template} onChange={setTemplate}
        placeholder={'# {{title}}\n\n（办案记录：按时间倒序追加。）'} />
      <div className="button-row end">
        <button type="button" className="ghost" disabled={busy} onClick={() => void resetTemplate()}>
          <RotateCcw size={15} />恢复默认
        </button>
        <button type="button" className="primary" disabled={busy || !template.trim()} onClick={() => void saveTemplate()}>
          {busy ? <Loader2 className="spinning" size={15} /> : <Save size={15} />}保存模板
        </button>
      </div>
    </section>
  </div>
}
