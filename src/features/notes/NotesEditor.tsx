import { Save, Trash2, X } from 'lucide-react'
import type { NoteSummary } from '../../storage/notes'
import type { RecordSummary } from '../../domain'
import MarkdownEditor from '../../components/MarkdownEditor'

export type EditingNote = NoteSummary & { body: string; tagText: string }

export function NotesEditor({ note, update, save, remove, close, matters, dirty, busy }: {
  note: EditingNote
  update: (patch: Partial<EditingNote>) => void
  save: () => void
  remove: () => void
  close: () => void
  matters: RecordSummary[]
  dirty: boolean
  busy: boolean
}) {
  return <div className="notes-editor-panel" onKeyDown={e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      if (!busy && dirty) save()
    }
  }}>
    <div className="note-head">
      <input aria-label="笔记标题" placeholder="输入笔记标题" value={note.title}
        autoFocus={!note.path} disabled={busy} onChange={e => update({title:e.target.value})}/>
      <button className="primary" onClick={save} disabled={busy || !dirty} title="保存笔记 (⌘/Ctrl + S)"><Save size={15}/>{busy ? '保存中' : '保存'}</button>
      {note.path && <button className="ghost" title="删除笔记" aria-label="删除笔记" disabled={busy} onClick={remove}><Trash2 size={16}/></button>}
      <button className="ghost" title="关闭笔记" aria-label="关闭笔记" disabled={busy} onClick={close}><X size={17}/></button>
    </div>
    <div className="note-props">
      <label>关联事项<select value={note.relatedRecords[0] ?? ''} disabled={busy}
        onChange={e => update({relatedRecords:e.target.value ? [e.target.value] : []})}>
        <option value="">未关联</option>
        {note.relatedRecords[0] && !matters.some(r => r.id === note.relatedRecords[0]) &&
          <option value={note.relatedRecords[0]}>{note.relatedRecords[0]} · 原关联</option>}
        {matters.map(r => <option key={r.path} value={r.id}>{r.title} · {r.id}</option>)}
      </select></label>
      <label>标签<input placeholder="用逗号分隔" value={note.tagText} disabled={busy} onChange={e => update({tagText:e.target.value})}/></label>
    </div>
    <div className="note-writing" inert={busy}>
      <MarkdownEditor value={note.body} onChange={body => update({body})} placeholder="记录案情、沟通要点或下一步计划…"/>
    </div>
    <div className="note-footer"><span>{dirty ? '尚未保存' : note.path || '新笔记'}</span><span>{note.body.replace(/\s/g,'').length} 字</span></div>
  </div>
}
