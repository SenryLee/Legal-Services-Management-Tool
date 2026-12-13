import { useEffect, useState } from 'react'
import { ArchiveRestore, Trash2 } from 'lucide-react'
import { listTrash, restoreRecord, type TrashEntry } from '../../storage/records'
import { confirmAction, friendlyError } from '../../shared/utils'
import type { WorkspaceSnapshot } from '../../domain'

export default function TrashTab({snapshot, onSnapshot, setStatus}: {
  snapshot: WorkspaceSnapshot
  onSnapshot: (snapshot: WorkspaceSnapshot) => void
  setStatus: (message: string) => void
}) {
  const [rows, setRows] = useState<TrashEntry[]>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let current = true
    listTrash(snapshot.workspacePath).then(next => { if (current) setRows(next) }).catch(e => setError(friendlyError(e)))
    return () => { current = false }
  }, [snapshot.workspacePath])

  const restore = async (row: TrashEntry) => {
    if (!await confirmAction('确认将“' + row.title + '”恢复到原位置吗？')) return
    setBusy(true)
    setError('')
    try {
      const updated = await restoreRecord(snapshot, row.trashId)
      onSnapshot(updated)
      setRows(items => items?.filter(r => r.trashId !== row.trashId))
      setStatus('记录已恢复。')
    } catch (e) { setError(friendlyError(e)) }
    finally { setBusy(false) }
  }
  return <section className="panel trash-panel">
    <h2>回收站</h2>
    <p className="muted">恢复业务记录及一同回收的文件。早期版本没有还原清单的文件仍保存在 .legalbiz/trash 目录。</p>
    {error && <p role="alert">{error}</p>}
    {!rows?.length && !error && <div className="empty-state"><Trash2 size={24}/>{rows ? '没有可恢复的记录' : '正在读取…'}</div>}
    {rows?.map(row => <div className="trash-line" key={row.trashId}>
      <span>{row.title}<small>{row.id}</small></span>
      <button disabled={busy} onClick={() => restore(row)}><ArchiveRestore size={15}/>恢复</button>
    </div>)}
  </section>
}
