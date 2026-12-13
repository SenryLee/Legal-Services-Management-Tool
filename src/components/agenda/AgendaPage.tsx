import { useEffect, useMemo, useRef, useState } from 'react'
import { CalendarDays, Loader2, Plus, Save, X } from 'lucide-react'
import type { RecordSummary, WorkspaceSnapshot } from '../../domain'
import { collectSchedules } from '../../shared/calendar'
import { todayIso } from '../../shared/constants'
import { formatDateLabel, friendlyError } from '../../shared/utils'
import { createRecord, getRecordDetail, updateRecord } from '../../storage/records'
import { buildRelationIndex, prepareRecord, type RelationTarget } from '../../shared/relations'
import DynamicForm from '../DynamicForm'
import CalendarMonthView from '../CalendarMonthView'

export default function AgendaPage({ snapshot, month, setMonth, onOpen, onOpenReference, setStatus, onSnapshot }: {
  snapshot: WorkspaceSnapshot
  month: string
  setMonth: (month: string) => void
  onOpen: (record: RecordSummary) => void
  onOpenReference: (target: RelationTarget) => void
  setStatus: (status: string) => void
  onSnapshot: (snapshot: WorkspaceSnapshot) => void
}) {
  const records = snapshot.records
  const [overdue, setOverdue] = useState(false)
  const [editor, setEditor] = useState<'new' | RecordSummary | null>(null)
  const today = todayIso()
  const items = useMemo(() => collectSchedules(records), [records])
  const late = items.filter(item => item.date && item.date < today)
  const list = overdue ? late : items.filter(item => !item.date || item.date >= today)
  const events = records.filter(record => record.module === 'calendar_event')

  const openEvent = async (event: RecordSummary) => {
    const sourceId = String(event.fields.source_record_id ?? '')
    const source = sourceId
      ? records.find(record => record.id === sourceId && (record.module === 'litigation' || record.module === 'non_litigation'))
      : undefined
    if (source) onOpen(source)
    else setEditor(await getRecordDetail(snapshot.workspacePath, event).catch(() => event))
  }

  return <div className="agenda-page">
    <section className="agenda overview-card">
      <div className="home-heading">
        <h2>{overdue ? `已逾期 ${late.length} 项` : '近期日程'}</h2>
        <div className="home-tabs lg-lens-track">
          <button type="button" className={!overdue ? 'chosen' : ''} onClick={() => setOverdue(false)}>近期</button>
          <button type="button" className={overdue ? 'chosen' : ''} onClick={() => setOverdue(true)}>逾期 <span>{late.length}</span></button>
        </div>
        <button type="button" className="primary" onClick={() => setEditor('new')}><Plus size={15} />新建日程</button>
      </div>
      {!list.length && <div className="empty-state"><CalendarDays size={26} />
        {overdue ? '没有逾期日程' : '暂时没有近期日程'}
      </div>}
      {list.slice(0, 12).map(item =>
        <button key={item.key} className="agenda-row" onClick={() => void openEvent(item.record)}>
          <time>{item.date ? item.date.slice(5).replace('-', '/') : '待定'}<small>{item.time || '全天'}</small></time>
          <span className="activity-type" data-type={item.type}>{item.type}</span>
          <span className="agenda-name">{item.title}</span>
          <span className={item.date && item.date < today ? 'late' : 'muted'}>{formatDateLabel(item.date)}</span>
        </button>)}
      {list.length > 12 && <p className="muted agenda-more">仅显示前 12 项，共 {list.length} 项。</p>}
    </section>

    <section className="agenda-calendar overview-card">
      <CalendarMonthView records={events} month={month} setMonth={setMonth} onEdit={record => void openEvent(record)} />
    </section>

    {editor && (
      <EventEditor key={editor === 'new' ? 'new' : editor.id}
        snapshot={snapshot} record={editor === 'new' ? null : editor}
        records={records} onOpenReference={onOpenReference}
        onClose={() => setEditor(null)} onSnapshot={onSnapshot} setStatus={setStatus} />
    )}
  </div>
}

function EventEditor({ snapshot, record, records, onClose, onSnapshot, setStatus, onOpenReference }: {
  snapshot: WorkspaceSnapshot
  record: RecordSummary | null
  records: RecordSummary[]
  onClose: () => void
  onSnapshot: (snapshot: WorkspaceSnapshot) => void
  setStatus: (status: string) => void
  onOpenReference: (target: RelationTarget) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const definition = snapshot.config.modules.calendar_event
  const relationIndex = useMemo(() => buildRelationIndex(records), [records])
  const [form, setForm] = useState<Record<string, unknown>>({
    title: '',
    date: todayIso(),
    time: '',
    event_type: '其他',
    status: '待处理',
    ...(record?.module === 'calendar_event' ? record.fields : {}),
  })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    element.querySelector<HTMLInputElement>('.dynamic-form input')?.focus()
    return () => element.close()
  }, [])

  const save = async () => {
    if (saving) return
    const { fields, issues } = prepareRecord('calendar_event', definition.fields, form, relationIndex)
    if (Object.keys(issues).length) {
      setError('请填写日程标题等必填字段。')
      return
    }
    setSaving(true)
    try {
      onSnapshot(record
        ? await updateRecord(snapshot, record.path ?? '', 'calendar_event', fields, record.body ?? '', record.revision)
        : await createRecord(snapshot, 'calendar_event', fields, ''))
      setStatus(record ? '日程已更新。' : '日程已新建。')
      onClose()
    } catch (e) {
      setError(`保存失败：${friendlyError(e)}`)
    } finally {
      setSaving(false)
    }
  }

  return <dialog className="app-dialog event-editor" ref={dialog} aria-label={record ? '编辑日程' : '新建日程'}>
    <div className="dialog-head">
      <h2>{record ? '编辑日程' : '新建日程'}</h2>
      <button type="button" aria-label="取消" className="ghost icon-ctl-sm" disabled={saving} onClick={onClose}><X size={16} /></button>
    </div>
    <DynamicForm fields={definition.fields} value={form} onChange={next => { setForm(next); setError('') }}
      moduleKey="calendar_event" relationIndex={relationIndex} onOpenReference={onOpenReference} fieldErrors={{}} />
    {error && <p className="np-error" role="alert">{error}</p>}
    <div className="dlg-foot">
      <button type="button" disabled={saving} onClick={onClose}>取消</button>
      <button type="button" className="primary" disabled={saving} onClick={save}>
        {saving ? <Loader2 className="spinning" size={15} /> : <Save size={15} />}
        {record ? '保存修改' : '保存日程'}
      </button>
    </div>
  </dialog>
}
