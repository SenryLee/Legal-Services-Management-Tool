import { useEffect, useRef, useState } from 'react'
import { FilePlus2, Loader2, Pencil, Save, Sparkles, Trash2, Upload, X } from 'lucide-react'
import { deleteSkill, listSkills, readSkill, saveSkill, toggleSkill, type SkillInfo } from '../../storage/skills'
import { friendlyError } from '../../shared/utils'
import MarkdownEditor from '../MarkdownEditor'

export default function SkillsPage({ workspacePath, isTauriApp, setStatus }: {
  workspacePath: string
  isTauriApp: boolean
  setStatus: (status: string) => void
}) {
  const [skills, setSkills] = useState<SkillInfo[] | null>(null)
  const [editing, setEditing] = useState<{ id: string | null; name: string; body: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const importRef = useRef<HTMLInputElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)

  const reload = () => listSkills(workspacePath).then(setSkills).catch(e => setStatus(friendlyError(e)))
  useEffect(() => {
    void reload()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspacePath])

  useEffect(() => {
    if (editing) dialog.current?.showModal()
    else dialog.current?.close()
  }, [editing])

  const openNew = (prefill?: { name: string; body: string }) =>
    setEditing({ id: null, name: prefill?.name ?? '', body: prefill?.body ?? '# 新技能\n\n描述这个技能做什么、怎么做。\n' })

  const openEdit = async (skill: SkillInfo) => {
    setBusy(true)
    try {
      setEditing({ id: skill.id, name: skill.name, body: await readSkill(workspacePath, skill.id) })
    } catch (e) {
      setStatus(friendlyError(e))
    } finally {
      setBusy(false)
    }
  }

  const submit = async () => {
    if (!editing || busy) return
    setBusy(true)
    setError('')
    try {
      await saveSkill(workspacePath, editing.id, editing.name, editing.body)
      setEditing(null)
      setStatus('技能已保存。')
      await reload()
    } catch (e) {
      setError(friendlyError(e))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (skill: SkillInfo) => {
    if (busy) return
    if (!window.confirm(`删除技能「${skill.name}」？`)) return
    try {
      await deleteSkill(workspacePath, skill.id)
      setStatus(`已删除技能「${skill.name}」。`)
      await reload()
    } catch (e) {
      setStatus(friendlyError(e))
    }
  }

  const importFile = async (file: File | null) => {
    if (!file) return
    try {
      const text = await file.text()
      openNew({ name: file.name.replace(/\.md$/i, ''), body: text })
    } catch (e) {
      setStatus('读取文件失败：' + friendlyError(e))
    } finally {
      if (importRef.current) importRef.current.value = ''
    }
  }

  return <div className="skills-page">
    <div className="skills-list overview-card">
      <div className="home-heading">
        <h2>技能</h2>
        <div className="skills-toolbar">
          <button type="button" className="ghost" onClick={() => importRef.current?.click()}><Upload size={15} />导入 SKILL.md</button>
          <button type="button" className="primary" onClick={() => openNew()}><FilePlus2 size={15} />新建技能</button>
        </div>
      </div>
      <input ref={importRef} type="file" accept=".md,.markdown,text/markdown" className="hidden-file" onChange={e => void importFile(e.target.files?.[0] ?? null)} />
      {skills === null && <p className="pp-hint"><Loader2 className="spinning" size={14} /> 读取中…</p>}
      {skills?.length === 0 && (
        <div className="empty-state"><Sparkles size={24} />还没有技能
          <small>技能是一份 SKILL.md 说明书，助手按需加载。</small>
        </div>
      )}
      {skills?.map(skill => (
        <div key={skill.id} className="skill-row">
          <label className="skill-toggle" title={skill.enabled ? '已启用' : '已停用'}>
            <input type="checkbox" checked={skill.enabled}
              onChange={event => {
                toggleSkill(workspacePath, skill.id, event.target.checked)
                  .then(reload)
                  .catch(e => setStatus(friendlyError(e)))
              }} />
          </label>
          <div className="skill-copy">
            <strong>{skill.name}{skill.builtin && <span className="tag">内置</span>}</strong>
            <small>{skill.description}</small>
          </div>
          <div className="skill-ops">
            <button type="button" className="ghost icon-ctl-sm" title="编辑" disabled={busy} onClick={() => void openEdit(skill)}><Pencil size={14} /></button>
            <button type="button" className="ghost icon-ctl-sm danger-hover" title="删除" disabled={busy} onClick={() => void remove(skill)}><Trash2 size={14} /></button>
          </div>
        </div>
      ))}
      {isTauriApp && <p className="skills-note">技能保存在 <code>{'{工作区}'}/.legalbiz/skills/&lt;名称&gt;/SKILL.md</code>，可跨设备随工作区复制。</p>}
      {!isTauriApp && <p className="skills-note">浏览器演示模式：技能列表仅作展示，桌面应用里会落盘为 SKILL.md。</p>}
    </div>

    <dialog className="app-dialog skill-editor" ref={dialog} aria-label="编辑技能"
      onClick={event => { if (event.target === event.currentTarget) setEditing(null) }}>
      {editing && <>
        <div className="dialog-head">
          <h2>{editing.id ? '编辑技能' : '新建技能'}</h2>
          <button type="button" aria-label="取消" className="ghost icon-ctl-sm" disabled={busy} onClick={() => setEditing(null)}><X size={16} /></button>
        </div>
        <div className="np-field">
          <label>技能名称</label>
          <input value={editing.name} onChange={event => setEditing({ ...editing, name: event.target.value })} placeholder="例如：庭后复盘" />
        </div>
        <div className="np-field">
          <label>说明书（Markdown）</label>
          <MarkdownEditor value={editing.body} onChange={value => setEditing({ ...editing, body: value })}
            placeholder={'# 技能名\n\n什么时候用、按什么步骤做、注意事项。'} />
        </div>
        {error && <p className="np-error" role="alert">{error}</p>}
        <div className="dlg-foot">
          <button type="button" disabled={busy} onClick={() => setEditing(null)}>取消</button>
          <button type="button" className="primary" disabled={busy || !editing.name.trim()} onClick={() => void submit()}>
            {busy ? <Loader2 className="spinning" size={15} /> : <Save size={15} />}
            保存技能
          </button>
        </div>
      </>}
    </dialog>
  </div>
}
