import { useEffect, useRef, useState } from 'react'
import { Check, FilePlus2, Loader2, Pencil, Save, Search, Sparkles, Trash2, Upload, X } from 'lucide-react'
import { deleteSkill, listSkills, readSkill, saveSkill, toggleSkill, type SkillInfo } from '../../storage/skills'
import { friendlyError } from '../../shared/utils'
import { litigation, skillKinds } from '../../shared/routing'
import MarkdownEditor from '../../components/MarkdownEditor'

export default function SkillsPage({
  workspacePath,
  isTauriApp,
  setStatus,
}: {
  workspacePath: string
  isTauriApp: boolean
  setStatus: (status: string) => void
}) {
  const [skills, setSkills] = useState<SkillInfo[] | null>(null)
  const [editing, setEditing] = useState<{ id: string | null; name: string; body: string } | null>(null)
  const [query, setQuery] = useState('')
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
    setEditing({
      id: null,
      name: prefill?.name ?? '',
      body: prefill?.body ?? '# 新技能\n\n描述这个技能做什么、怎么做。\n',
    })

  const openEdit = async (skill: SkillInfo) => {
    setBusy(true)
    try {
      setEditing({ id: skill.id, name: skill.id, body: await readSkill(workspacePath, skill.id) })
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

  const groups = ['基础技能', ...new Set(litigation.map(item => item.group)), '我的技能']
  const groupOf = (s: SkillInfo) => (s.builtin ? litigation.find(t => t.id === s.id)?.group || '基础技能' : '我的技能')
  const q = query.trim().toLowerCase()
  const filtered = (skills ?? []).filter(s =>
    [s.id, s.name, s.description, groupOf(s), ...(skillKinds[s.id] ?? [])].join(' ').toLowerCase().includes(q),
  )

  const toggle = async (items: SkillInfo[], enabled: boolean) => {
    if (busy) return
    setBusy(true)
    try {
      for (const item of items) {
        if (item.enabled !== enabled) await toggleSkill(workspacePath, item.id, enabled)
      }
    } catch (e) {
      setStatus(friendlyError(e))
    } finally {
      await reload()
      setBusy(false)
    }
  }

  const enabledCount = skills?.filter(s => s.enabled).length ?? 0

  return (
    <div className="skills-page">
      <div className="skills-list">
        <header className="skills-header">
          <div className="skills-header-title">
            <h1>技能</h1>
            <span className="muted">
              已启用 {enabledCount} / {skills?.length ?? 0} · 点击卡片悬浮选中，对话时自动按需匹配
            </span>
          </div>
          <div className="skills-toolbar">
            <button type="button" className="ghost" onClick={() => importRef.current?.click()}>
              <Upload size={14} />
              导入 SKILL.md
            </button>
            <button type="button" className="primary" onClick={() => openNew()}>
              <FilePlus2 size={14} />
              新建技能
            </button>
          </div>
        </header>

        <input
          ref={importRef}
          type="file"
          accept=".md,.markdown,text/markdown"
          style={{ display: 'none' }}
          onChange={e => void importFile(e.target.files?.[0] ?? null)}
        />

        <div className="skills-search-bar">
          <Search size={14} />
          <input
            type="search"
            aria-label="搜索技能"
            placeholder="按技能名称、用途或关联文种搜索…"
            value={query}
            onChange={e => setQuery(e.target.value)}
          />
        </div>

        {skills === null && (
          <p className="muted" style={{ padding: '24px 0', display: 'flex', alignItems: 'center', gap: 8 }}>
            <Loader2 className="spinning" size={14} /> 读取中…
          </p>
        )}

        {skills?.length === 0 && (
          <div className="empty-state">
            <Sparkles size={22} />
            还没有技能
            <small>技能是一份 SKILL.md 说明书，助手按需加载。</small>
          </div>
        )}

        {skills && !filtered.length && query && <p className="empty-state">没有匹配的技能</p>}

        {groups.map(group => {
          const items = filtered.filter(s => groupOf(s) === group)
          if (!items.length) return null
          const count = items.filter(s => s.enabled).length
          return (
            <section key={group} className="skills-group-block">
              <div className="skills-group-head">
                <h2>
                  {group}
                  <span className="muted">
                    {' '}
                    · {count} / {items.length}
                  </span>
                </h2>
                <button
                  type="button"
                  className="ghost"
                  disabled={busy}
                  onClick={() => void toggle(items, count !== items.length)}
                >
                  {count === items.length ? '停用本组' : '启用本组'}
                </button>
              </div>

              <div className="skills-card-grid">
                {items.map(skill => {
                  const kindsList = skillKinds[skill.id]
                  return (
                    <article
                      key={skill.id}
                      role="button"
                      tabIndex={0}
                      aria-pressed={skill.enabled}
                      className={'skill-card' + (skill.enabled ? ' selected' : '')}
                      onClick={() => void toggle([skill], !skill.enabled)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          void toggle([skill], !skill.enabled)
                        }
                      }}
                    >
                      <div className="skill-card-top">
                        <div className="skill-card-heading">
                          <strong>{skill.name}</strong>
                          {skill.builtin && <span className="skill-badge">内置</span>}
                        </div>
                        <span className="skill-check" aria-hidden="true">
                          {skill.enabled && <Check size={11} strokeWidth={2.6} />}
                        </span>
                      </div>

                      <p className="skill-card-desc">{skill.description || '点击编辑查看技能说明。'}</p>

                      <div className="skill-card-foot">
                        {kindsList ? (
                          <span className="skill-card-kinds" title={kindsList.join('、')}>
                            {kindsList.slice(0, 2).join(' · ')}
                            {kindsList.length > 2 ? ` 等${kindsList.length}种` : ''}
                          </span>
                        ) : (
                          <span className="skill-card-kinds">{skill.enabled ? '已启用' : '未启用'}</span>
                        )}
                        <div className="skill-card-ops" onClick={e => e.stopPropagation()}>
                          <button
                            type="button"
                            className="icon-ctl-sm"
                            title="编辑技能"
                            disabled={busy}
                            onClick={() => void openEdit(skill)}
                          >
                            <Pencil size={13} />
                          </button>
                          <button
                            type="button"
                            className="icon-ctl-sm"
                            title="删除技能"
                            disabled={busy}
                            onClick={() => void remove(skill)}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                    </article>
                  )
                })}
              </div>
            </section>
          )
        })}

        <p className="skills-footer-note">
          {isTauriApp ? (
            <>
              技能保存在 <code>{'{工作区}'}/.legalbiz/skills/&lt;名称&gt;/SKILL.md</code>，可跨设备随工作区复制。
            </>
          ) : (
            '浏览器演示模式：技能列表仅作展示，桌面应用里会落盘为 SKILL.md。'
          )}
        </p>
      </div>

      <dialog
        className="app-dialog skill-editor"
        ref={dialog}
        aria-label="编辑技能"
        onClick={event => {
          if (event.target === event.currentTarget) setEditing(null)
        }}
      >
        {editing && (
          <>
            <div className="dialog-head">
              <h2>{editing.id ? '编辑技能' : '新建技能'}</h2>
              <button
                type="button"
                aria-label="取消"
                className="ghost icon-ctl-sm"
                disabled={busy}
                onClick={() => setEditing(null)}
              >
                <X size={16} />
              </button>
            </div>
            <div className="np-field">
              <label>技能名称</label>
              <input
                value={editing.name}
                onChange={event => setEditing({ ...editing, name: event.target.value })}
                placeholder="例如：庭后复盘"
              />
            </div>
            <div className="np-field">
              <label>说明书（Markdown）</label>
              <MarkdownEditor
                value={editing.body}
                onChange={value => setEditing({ ...editing, body: value })}
                placeholder={'# 技能名\n\n什么时候用、按什么步骤做、注意事项。'}
              />
            </div>
            {error && (
              <p className="field-error" role="alert">
                {error}
              </p>
            )}
            <div className="button-row end" style={{ marginTop: 14 }}>
              <button type="button" disabled={busy} onClick={() => setEditing(null)}>
                取消
              </button>
              <button
                type="button"
                className="primary"
                disabled={busy || !editing.name.trim()}
                onClick={() => void submit()}
              >
                {busy ? <Loader2 className="spinning" size={14} /> : <Save size={14} />}
                保存技能
              </button>
            </div>
          </>
        )}
      </dialog>
    </div>
  )
}
