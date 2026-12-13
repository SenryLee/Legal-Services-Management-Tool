import { useEffect, useState } from 'react'
import { NotebookPen, Plus } from 'lucide-react'
import { NotesSidebar } from './NotesSidebar'
import { NotesList } from './NotesList'
import { NotesEditor, type EditingNote } from './NotesEditor'
import { listNotes, saveNote, updateNote, deleteNote, loadNoteBody, searchNotes, type NoteSummary } from '../../storage/notes'
import type { RecordSummary } from '../../domain'
import { confirmAction, friendlyError } from '../../shared/utils'
import './notes.css'

export type FolderKey = string

export function NotesPage({ workspacePath, allRecords, setStatus, onDirtyChange }: {
  workspacePath: string
  allRecords: RecordSummary[]
  setStatus: (message: string) => void
  onDirtyChange: (dirty: boolean) => void
}) {
  const [notes, setNotes] = useState<NoteSummary[]>([])
  const [weekAgo] = useState(() => Date.now() - 7 * 86400000)
  const [folder, setFolder] = useState('all')
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState<EditingNote | null>(null)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [matches, setMatches] = useState<NoteSummary[]>([])
  const matters = allRecords.filter(r => r.module === 'litigation' || r.module === 'non_litigation')

  useEffect(() => {
    let current = true
    listNotes(workspacePath).then(items => { if (current) setNotes(items) }).catch(e => setStatus(friendlyError(e)))
    return () => { current = false }
  }, [workspacePath, setStatus])
  useEffect(() => {
    if (!query.trim()) return
    let current = true
    const timer = setTimeout(() => {
      searchNotes(workspacePath, query.trim()).then(results => { if (current) setMatches(results) })
        .catch(e => setStatus(friendlyError(e)))
    }, 180)
    return () => { current = false; clearTimeout(timer) }
  }, [query, workspacePath, setStatus, notes])

  const change = (next: EditingNote | null, modified = false) => {
    setDraft(next)
    setDirty(modified)
    onDirtyChange(modified)
  }
  const leave = async () => !busy && (!dirty || await confirmAction('笔记尚未保存，确认放弃修改吗？'))
  const create = async () => {
    if (!await leave()) return
    change({ id:'', path:'', title:'', body:'', tagText:'', bodyPreview:'', createdAt:'', updatedAt:'', tags:[],
      relatedRecords: ['all','recent'].includes(folder) ? [] : [folder] })
  }
  const select = async (item: NoteSummary) => {
    if (item.path === draft?.path || !await leave()) return
    setBusy(true)
    try {
      const body = await loadNoteBody(workspacePath, item.path, item.revision)
      change({ ...item, body, tagText:item.tags.join('，') })
    } catch (e) { setStatus('笔记打开失败：' + friendlyError(e)) }
    finally { setBusy(false) }
  }
  const save = async () => {
    if (!draft || busy) return
    if (!draft.title.trim()) { setStatus('请填写笔记标题。'); return }
    const related = draft.relatedRecords[0]
    const module = matters.find(r => r.id === related)?.module
    const tags = draft.tagText.split(/[,，、]/).map(t => t.trim()).filter(Boolean)
    setBusy(true)
    try {
      const path = draft.path
        ? await updateNote(workspacePath, draft.path, draft.title.trim(), draft.body, tags, related, module, draft.revision)
        : await saveNote(workspacePath, draft.title.trim(), draft.body, tags, related, module)
      const items = await listNotes(workspacePath)
      setNotes(items)
      const saved = items.find(n => n.path === path)
      if (!saved) throw new Error('文件已写入，请重新打开笔记核对。')
      change({ ...saved, body:draft.body, tagText:tags.join('，') })
      setStatus('笔记已保存。')
    } catch (e) { setStatus('保存失败：' + friendlyError(e)) }
    finally { setBusy(false) }
  }
  const remove = async () => {
    if (!draft || busy || !await confirmAction('确认删除笔记“' + draft.title + '”吗？')) return
    setBusy(true)
    try {
      await deleteNote(workspacePath, draft.path, draft.revision)
      change(null)
      setNotes(await listNotes(workspacePath))
    } catch (e) { setStatus(friendlyError(e)) }
    finally { setBusy(false) }
  }
  const visible = (query.trim() ? matches : notes).filter(n => folder === 'all' || (folder === 'recent'
    ? new Date(n.updatedAt).getTime() > weekAgo : n.relatedRecords.includes(folder)))
  return <div className="notes-page">
    <NotesSidebar activeFolder={folder} onFolderChange={setFolder} notes={notes}/>
    <NotesList notes={visible} selectedNoteId={draft?.id ?? null} onSelectNote={select} onSearchChange={setQuery}
      searchQuery={query} onCreateNote={create}/>
    {draft ? <NotesEditor key={draft.path} note={draft} dirty={dirty} busy={busy} matters={matters}
      update={patch => change({ ...draft, ...patch }, true)} save={save} remove={remove} close={async () => { if (await leave()) change(null) }}/> :
      <div className="empty-state"><NotebookPen size={32}/><h2>{notes.length ? '选择笔记开始编辑' : '记录工作笔记'}</h2>
        <p>支持 Markdown 格式，可关联诉讼或非诉事项。</p>
        <button className="primary" onClick={create}><Plus size={15}/>写笔记</button>
      </div>}
  </div>
}
