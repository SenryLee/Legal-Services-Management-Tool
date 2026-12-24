import { logWarn } from '../../shared/logger'
import { useCallback, useEffect, useState } from 'react'
import { Check, ChevronDown, ChevronRight, Loader2, Pencil, Plus, Sparkles, Trash2, X } from 'lucide-react'
import type { AISettings, ModuleKey, RecordSummary } from '../../domain'
import { aiChat, isAiReady } from '../../storage/ai'
import { deleteNote, listNotes, loadNoteBody, saveNote, updateNote, type NoteSummary } from '../../storage/notes'
import { loadQuickTodos, saveQuickTodos } from '../../storage/ui-prefs'
import { confirmAction, friendlyError } from '../../shared/utils'
import { todayIso } from '../../shared/constants'
import MarkdownEditor from '../../components/MarkdownEditor'

interface ParsedNoteView {
  points: string[]
  todos: string[]
  raw: string
  plain: string
}

interface StructuredDraft {
  title: string
  tag: string
  points: string[]
  todos: string[]
}

const RAW_BLOCK_RE = /<details>\s*<summary>原始口述<\/summary>\s*([\s\S]*?)\s*<\/details>/i

function parseNoteMarkdown(md: string): ParsedNoteView {
  const rawMatch = md.match(RAW_BLOCK_RE)
  const raw = rawMatch ? rawMatch[1].trim() : ''
  const main = md.replace(RAW_BLOCK_RE, '').trim()
  const lines = main.split(/\r?\n/)
  const points: string[] = []
  const todos: string[] = []
  let section: 'none' | 'points' | 'todos' = 'none'

  for (const line of lines) {
    const t = line.trim()
    if (!t) continue
    if (/^##\s*(核心要点|事实要点|进展要点)/.test(t)) {
      section = 'points'
      continue
    }
    if (/^##\s*(待办|行动项|下一步)/.test(t)) {
      section = 'todos'
      continue
    }
    const todoMatch = t.match(/^[-*]\s*\[\s*[xX ]?\s*\]\s*(.+)$/)
    if (todoMatch) {
      todos.push(todoMatch[1].trim())
      continue
    }
    const bulletMatch = t.match(/^[-*•]\s+(.+)$/)
    if (bulletMatch) {
      if (section === 'todos') todos.push(bulletMatch[1].trim())
      else points.push(bulletMatch[1].trim())
      continue
    }
    if (!t.startsWith('#')) {
      if (section === 'todos') todos.push(t)
      else points.push(t)
    }
  }
  return { points, todos, raw, plain: main }
}

function formatStructuredMarkdown(draft: StructuredDraft, rawInput: string): string {
  const parts: string[] = ['## 核心要点']
  for (const p of draft.points.length ? draft.points : [rawInput.trim()]) {
    parts.push(`- ${p}`)
  }
  if (draft.todos.length) {
    parts.push('', '## 行动项与待办')
    for (const todo of draft.todos) {
      parts.push(`- [ ] ${todo}`)
    }
  }
  if (rawInput.trim()) {
    parts.push('', '<details>', '<summary>原始口述</summary>', '', rawInput.trim(), '', '</details>')
  }
  return parts.join('\n')
}

function localStructure(raw: string): StructuredDraft {
  const cleaned = raw.trim()
  const tag = /法官|书记员|开庭|传票|庭审|法院/.test(cleaned)
    ? '法官沟通'
    : /证据|公证|举证|质证|鉴定/.test(cleaned)
      ? '证据动态'
      : /和解|调解|谈判|底线/.test(cleaned)
        ? '和解沟通'
        : /客户|委托人|法务|当事/.test(cleaned)
          ? '客户谈话'
          : '办案记录'

  const clauses = cleaned
    .split(/[。！？；\n]+/)
    .map(s => s.trim())
    .filter(Boolean)

  const todos = clauses.filter(c => /需要|需在|之前|前补|前提交|待|尽快|准备|跟进|核对|确认/.test(c)).slice(0, 3)
  const first = clauses[0] || cleaned
  const title = first.length > 28 ? first.slice(0, 28) + '…' : first
  return {
    title,
    tag,
    points: clauses.length ? clauses : [cleaned],
    todos,
  }
}

async function aiStructure(raw: string, caseTitle: string, aiSettings: AISettings): Promise<StructuredDraft> {
  if (!isAiReady(aiSettings)) return localStructure(raw)
  try {
    const prompt = [
      `你是资深中国律师办案助理。请将律师对案件「${caseTitle}」的一段口述/原始记录整理为结构化办案笔记。`,
      '只输出严格 JSON，不要 Markdown 代码块外的多余文字，格式如下：',
      '{"title":"不超过24字的精炼标题","tag":"法官沟通|客户谈话|证据动态|庭审纪要|和解沟通|办案记录 六选一","points":["要点1","要点2"],"todos":["如有明确行动项或期限则提取，无则空数组"]}',
      '严格忠于原话，禁止编造未提及的日期、金额或人名。',
    ].join('\n')
    const result = await aiChat(aiSettings, [
      { role: 'system', content: prompt },
      { role: 'user', content: raw },
    ])
    const jsonMatch = result.content.match(/\{[\s\S]*\}/)
    if (!jsonMatch) return localStructure(raw)
    const parsed = JSON.parse(jsonMatch[0]) as Partial<StructuredDraft>
    const fallback = localStructure(raw)
    return {
      title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim() : fallback.title,
      tag: typeof parsed.tag === 'string' && parsed.tag.trim() ? parsed.tag.trim() : fallback.tag,
      points:
        Array.isArray(parsed.points) && parsed.points.filter(Boolean).length
          ? parsed.points.map(String)
          : fallback.points,
      todos: Array.isArray(parsed.todos) ? parsed.todos.map(String).filter(Boolean) : fallback.todos,
    }
  } catch (error) {
    logWarn('CaseNotesPane.structure', 'AI 结构化笔记失败，已降级为本地解析', error)
    return localStructure(raw)
  }
}

export default function CaseNotesPane({
  workspacePath,
  record,
  moduleKey,
  aiSettings,
  legacyBody,
  onLegacyBodyChange,
  setStatus,
}: {
  workspacePath: string
  record: RecordSummary
  moduleKey: ModuleKey
  aiSettings: AISettings
  legacyBody: string
  onLegacyBodyChange: (next: string) => void
  setStatus: (msg: string) => void
}) {
  const [items, setItems] = useState<Array<NoteSummary & { fullBody?: string }>>([])
  const [loading, setLoading] = useState(true)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [expandedRaw, setExpandedRaw] = useState<Record<string, boolean>>({})
  const [addedTodos, setAddedTodos] = useState<Record<string, boolean>>({})
  const [editing, setEditing] = useState<{ note: NoteSummary | null; title: string; tag: string; body: string } | null>(
    null,
  )
  const [showLegacy, setShowLegacy] = useState(false)

  const reload = useCallback(async () => {
    setLoading(true)
    try {
      const all = await listNotes(workspacePath)
      const related = all.filter(n => n.relatedRecords.includes(record.id))
      const withBody = await Promise.all(
        related.map(async note => {
          try {
            const fullBody = await loadNoteBody(workspacePath, note.path, note.revision)
            return { ...note, fullBody }
          } catch (error) {
            logWarn('CaseNotesPane.loadNoteBody', '加载笔记正文失败，已降级显示预览', error)
            return { ...note, fullBody: note.bodyPreview }
          }
        }),
      )
      setItems(withBody)
    } catch (e) {
      setStatus('读取办案笔记失败：' + friendlyError(e))
    } finally {
      setLoading(false)
    }
  }, [workspacePath, record.id, setStatus])

  useEffect(() => {
    void reload()
  }, [reload])

  const submitNatural = async () => {
    const raw = input.trim()
    if (!raw || busy) return
    setBusy(true)
    try {
      const structured = await aiStructure(raw, record.title, aiSettings)
      const md = formatStructuredMarkdown(structured, raw)
      await saveNote(workspacePath, structured.title, md, [structured.tag], record.id, moduleKey)
      setInput('')
      await reload()
      setStatus(isAiReady(aiSettings) ? 'AI 已整理并写入办案笔记。' : '已按规则结构化并写入办案笔记。')
    } catch (e) {
      setStatus('保存办案笔记失败：' + friendlyError(e))
    } finally {
      setBusy(false)
    }
  }

  const saveEdited = async () => {
    if (!editing || busy) return
    if (!editing.title.trim()) {
      setStatus('请填写笔记标题。')
      return
    }
    setBusy(true)
    try {
      const tags = editing.tag
        .split(/[,，、]/)
        .map(t => t.trim())
        .filter(Boolean)
      if (editing.note) {
        await updateNote(
          workspacePath,
          editing.note.path,
          editing.title.trim(),
          editing.body,
          tags.length ? tags : ['办案记录'],
          record.id,
          moduleKey,
          editing.note.revision,
        )
      } else {
        await saveNote(
          workspacePath,
          editing.title.trim(),
          editing.body,
          tags.length ? tags : ['办案记录'],
          record.id,
          moduleKey,
        )
      }
      setEditing(null)
      await reload()
      setStatus('办案笔记已保存。')
    } catch (e) {
      setStatus('保存失败：' + friendlyError(e))
    } finally {
      setBusy(false)
    }
  }

  const removeItem = async (note: NoteSummary) => {
    if (busy || !(await confirmAction(`确认删除办案笔记「${note.title}」吗？`))) return
    setBusy(true)
    try {
      await deleteNote(workspacePath, note.path, note.revision)
      await reload()
      setStatus('已删除该条办案笔记。')
    } catch (e) {
      setStatus(friendlyError(e))
    } finally {
      setBusy(false)
    }
  }

  const addTodoToHome = (key: string, text: string) => {
    const current = loadQuickTodos(workspacePath)
    const next = [
      { id: crypto.randomUUID(), text: `${record.title}：${text}`, done: false, caseId: record.id, createdAt: todayIso() },
      ...current,
    ]
    saveQuickTodos(workspacePath, next)
    setAddedTodos(prev => ({ ...prev, [key]: true }))
    setStatus('已加入工作台待办清单。')
  }

  return (
    <div className="case-notes-pane">
      <div className="case-notes-scroll">
        <div className="case-notes-bar">
          <span className="muted">按时间倒序 · 逐条独立 Markdown 落盘，自动同步至「随手记」</span>
          <button
            type="button"
            className="ghost"
            onClick={() => setEditing({ note: null, title: '', tag: '办案记录', body: '## 核心要点\n- ' })}
          >
            <Plus size={13} />
            手动新建一条
          </button>
        </div>

        {editing && (
          <div className="case-note-editor">
            <div className="case-note-editor-row">
              <input
                autoFocus
                placeholder="笔记标题…"
                value={editing.title}
                onChange={e => setEditing({ ...editing, title: e.target.value })}
              />
              <input
                className="tag-input"
                placeholder="标签（如 法官沟通）"
                value={editing.tag}
                onChange={e => setEditing({ ...editing, tag: e.target.value })}
              />
            </div>
            <MarkdownEditor value={editing.body} onChange={body => setEditing({ ...editing, body })} placeholder="输入办案进展…" />
            <div className="case-note-editor-actions">
              <button type="button" className="ghost" onClick={() => setEditing(null)}>
                <X size={13} />
                取消
              </button>
              <button type="button" className="primary" disabled={busy} onClick={() => void saveEdited()}>
                {busy ? <Loader2 size={13} className="spinning" /> : <Check size={13} />}
                保存条目
              </button>
            </div>
          </div>
        )}

        {loading && <p className="muted" style={{ padding: '20px 0' }}>正在加载办案笔记…</p>}

        {!loading && !items.length && !editing && (
          <div className="case-notes-empty">
            <p>还没有逐条办案记录</p>
            <span>在下方直接输入口述进展，AI 会自动提炼分类标签、核心要点与行动项。</span>
          </div>
        )}

        <div className="case-notes-list">
          {items.map(note => {
            const parsed = parseNoteMarkdown(note.fullBody ?? note.bodyPreview)
            const tag = note.tags[0] || '办案记录'
            const isRawOpen = Boolean(expandedRaw[note.id])
            return (
              <article key={note.id} className="case-note-item">
                <div className="case-note-head">
                  <div className="case-note-title-row">
                    <span className="note-tag-chip">{tag}</span>
                    <strong>{note.title}</strong>
                  </div>
                  <div className="case-note-meta">
                    <time>{(note.updatedAt || note.createdAt).slice(0, 16).replace('T', ' ')}</time>
                    <button
                      type="button"
                      className="icon-ctl-sm"
                      title="编辑"
                      onClick={() =>
                        setEditing({
                          note,
                          title: note.title,
                          tag: note.tags.join('、'),
                          body: note.fullBody ?? note.bodyPreview,
                        })
                      }
                    >
                      <Pencil size={12} />
                    </button>
                    <button
                      type="button"
                      className="icon-ctl-sm"
                      title="删除"
                      onClick={() => void removeItem(note)}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>

                {parsed.points.length > 0 && (
                  <ul className="case-note-points">
                    {parsed.points.map((pt, idx) => (
                      <li key={idx}>{pt}</li>
                    ))}
                  </ul>
                )}

                {parsed.todos.length > 0 && (
                  <div className="case-note-actions">
                    {parsed.todos.map((todo, idx) => {
                      const key = `${note.id}-${idx}`
                      const done = Boolean(addedTodos[key])
                      return (
                        <button
                          key={key}
                          type="button"
                          className={'note-action-chip' + (done ? ' applied' : '')}
                          disabled={done}
                          onClick={() => addTodoToHome(key, todo)}
                        >
                          {done ? '✓ 已加入待办：' : '+ 加入待办：'}
                          {todo}
                        </button>
                      )
                    })}
                  </div>
                )}

                {parsed.raw && (
                  <div className="case-note-raw">
                    <button
                      type="button"
                      className="raw-toggle"
                      onClick={() => setExpandedRaw(prev => ({ ...prev, [note.id]: !prev[note.id] }))}
                    >
                      {isRawOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                      {isRawOpen ? '收起原始口述' : '查看原始口述'}
                    </button>
                    {isRawOpen && <blockquote>{parsed.raw}</blockquote>}
                  </div>
                )}
              </article>
            )
          })}
        </div>

        {/* Backwards compatibility with legacy project index.md body */}
        {legacyBody.trim() && (
          <div className="legacy-body-section">
            <button type="button" className="raw-toggle" onClick={() => setShowLegacy(v => !v)}>
              {showLegacy ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              历史档案正文（index.md · 点击展开编辑）
            </button>
            {showLegacy && (
              <div style={{ marginTop: 10 }}>
                <MarkdownEditor
                  value={legacyBody}
                  onChange={onLegacyBodyChange}
                  placeholder="历史办案正文…"
                />
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom Natural-Language Structuring Composer */}
      <div className="case-notes-composer-wrap">
        <div className="case-notes-composer">
          <textarea
            rows={2}
            disabled={busy}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void submitNatural()
              }
            }}
            placeholder="直接口述或粘贴案件进展，如「刚和张法官通电话，开庭改期至下周三 9:30，周五前需补交公证书」… AI 自动整理为结构化条目并提取待办"
          />
          <div className="case-notes-composer-bar">
            <span className="muted" style={{ fontSize: 11.5 }}>
              自动提炼：分类标签 · 事实要点 · 待办联动（⌘Enter 快速记入）
            </span>
            <button
              type="button"
              className="primary"
              disabled={busy || !input.trim()}
              onClick={() => void submitNatural()}
            >
              {busy ? <Loader2 size={13} className="spinning" /> : <Sparkles size={13} />}
              {busy ? '整理中…' : 'AI 整理并记入'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
