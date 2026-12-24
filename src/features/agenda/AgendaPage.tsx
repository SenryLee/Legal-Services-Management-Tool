import '../../styles/ledger.css'
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { CalendarDays, Loader2, Plus, Save, X } from 'lucide-react'
import type { RecordSummary, WorkspaceSnapshot } from '../../domain'
import { collectSchedules } from '../../shared/calendar'
import { todayIso } from '../../shared/constants'
import { confirmAction, formatDateLabel, friendlyError } from '../../shared/utils'
import { createRecord, deleteRecord, getRecordDetail, updateRecord } from '../../storage/records'
import { buildRelationIndex, prepareRecord, type RelationTarget } from '../../shared/relations'
import DynamicForm from '../../components/DynamicForm'
import CalendarMonthView from './CalendarMonthView'
import Tasks from '../automations/Tasks'

export default function AgendaPage({
  intent,
  onDirtyChange,
  snapshot,
  month,
  setMonth,
  onOpen,
  onOpenReference,
  setStatus,
  onSnapshot,
  aiReady = false,
  onConfigureAi = () => {},
}: {
  intent?: { action: 'create' | 'edit'; id?: string }
  onDirtyChange: (dirty: boolean) => void
  snapshot: WorkspaceSnapshot
  month: string
  setMonth: (month: string) => void
  onOpen: (record: RecordSummary) => void
  onOpenReference: (target: RelationTarget) => void
  setStatus: (status: string) => void
  onSnapshot: (snapshot: WorkspaceSnapshot) => void
  aiReady?: boolean
  onConfigureAi?: () => void
}) {
  const records = snapshot.records
  const [overdue, setOverdue] = useState(false)
  const today = todayIso()
  const [selectedDate, setSelectedDate] = useState(today)
  const [editor, setEditor] = useState<'new' | 'selected' | RecordSummary | null>(null)
  const items = useMemo(() => collectSchedules(records), [records])
  const late = items.filter(item => item.date && item.date < today)
  const list = overdue ? late : items.filter(item => !item.date || item.date >= today)
  const events = records.filter(record => record.module === 'calendar_event')

  const request = useRef(0)
  const openEvent = async (event: RecordSummary | 'new' | 'selected') => {
    const current = ++request.current
    if (typeof event === 'string') return setEditor(event)
    if (event.module !== 'calendar_event') return onOpen(event)
    try {
      const detail = await getRecordDetail(snapshot.workspacePath, event)
      if (current !== request.current) return
      if (detail.module !== 'calendar_event' || detail.id !== event.id || !detail.path) {
        throw new Error('日程档案已变化，请重读工作区。')
      }
      setEditor(detail)
    } catch (error) {
      if (current === request.current) setStatus(friendlyError(error))
    }
  }
  const handleIntent = useEffectEvent(() => {
    if (!intent) return
    if (intent.action === 'create') return void openEvent('new')
    const matches = events.filter(event => event.id === intent.id)
    if (matches.length === 1) void openEvent(matches[0])
    else setStatus('无法确定唯一日程，请重读工作区。')
  })
  useEffect(() => {
    handleIntent()
    const invalidate = () => { request.current++ }
    return invalidate
  }, [intent])

  return <div className="agenda-page">
    <section className="agenda-calendar">
      <CalendarMonthView records={events} month={month || today.slice(0, 7)} setMonth={setMonth} onSelectedDateChange={setSelectedDate} onEdit={record => void openEvent(record)} />
    </section>

    <aside className="agenda-side">
      <section className="agenda overview-card">
        <div className="home-heading">
          <h2>{overdue ? `已逾期 ${late.length} 项` : '近期日程'}</h2>
          <div className="home-tabs">
            <button type="button" className={!overdue ? 'chosen' : ''} onClick={() => setOverdue(false)}>近期</button>
            <button type="button" className={overdue ? 'chosen' : ''} onClick={() => setOverdue(true)}>逾期 <span>{late.length}</span></button>
          </div>
          <button type="button" className="primary" onClick={() => void openEvent('selected')}><Plus size={14} />新建</button>
        </div>
        {!list.length && <div className="empty-state"><CalendarDays size={22} />
          {overdue ? '没有逾期日程' : '暂时没有近期日程'}
        </div>}
        {list.map(item =>
          <button key={item.key} className="agenda-row" onClick={() => void openEvent(item.record)}>
            <time>{item.date ? item.date.slice(5).replace('-', '/') : '待定'}<small>{item.time || '全天'}</small></time>
            <span className="activity-type" data-type={item.type}>{item.type}</span>
            <span className="agenda-name">{item.title}</span>
            <span className={item.date && item.date < today ? 'late' : 'muted'}>{formatDateLabel(item.date)}</span>
          </button>)}
      </section>

      <section className="agenda-tasks-block" style={{ paddingTop: 18, borderTop: '1px solid var(--hairline)' }}>
        <Tasks
          root={snapshot.workspacePath}
          request={null}
          ready={aiReady}
          configure={onConfigureAi}
          records={records}
          onOpen={onOpen}
          onChat={() => setStatus('可在工作台指令框继续处理定时任务结果。')}
        />
      </section>
    </aside>

    {editor && (
      <EventEditor onDirtyChange={onDirtyChange} key={typeof editor === 'string' ? editor : editor.id}
        defaultDate={editor === 'selected' ? selectedDate : today}
        snapshot={snapshot} record={typeof editor === 'string' ? null : editor}
        records={records} onOpenReference={onOpenReference}
        onClose={() => setEditor(null)} onSnapshot={onSnapshot} setStatus={setStatus} />
    )}
  </div>
}

function EventEditor({ defaultDate, onDirtyChange, snapshot, record, records, onClose, onSnapshot, setStatus, onOpenReference }: {
  snapshot: WorkspaceSnapshot
  onDirtyChange: (dirty: boolean) => void
  defaultDate: string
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
    date: defaultDate,
    time: '',
    event_type: '其他',
    status: '待处理',
    ...(record?.module === 'calendar_event' ? record.fields : {}),
  })
  const [dirty, setDirty] = useState(false)
  useEffect(() => {
    onDirtyChange(dirty)
    return () => onDirtyChange(false)
  }, [dirty, onDirtyChange])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    element.querySelector<HTMLInputElement>('.dynamic-form input')?.focus()
    return () => element.close()
  }, [])

  const cancel = async () => {
    if (!saving && (!dirty || await confirmAction('放弃未保存的日程修改？'))) onClose()
  }
  const remove = async () => {
    if (!record?.path || record.fields.source_record_id || saving) return
    if (!await confirmAction('将该日程移入回收站？可在设置中恢复。')) return
    setSaving(true)
    try {
      onSnapshot(await deleteRecord(snapshot, record.path, record.revision))
      setStatus('日程已移入回收站。')
      onClose()
    } catch (error) {
      setError(friendlyError(error))
    } finally { setSaving(false) }
  }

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

  return <dialog className="app-dialog event-editor" ref={dialog} onCancel={event => { event.preventDefault(); void cancel() }} aria-label={record ? '编辑日程' : '新建日程'}>
    <div className="dialog-head">
      <h2>{record ? '编辑日程' : '新建日程'}</h2>
      <button type="button" aria-label="取消" className="ghost icon-ctl-sm" disabled={saving} onClick={cancel}><X size={16} /></button>
    </div>
    <DynamicForm fields={definition.fields} value={form} onChange={next => { setDirty(true); setForm(next); setError('') }}
      moduleKey="calendar_event" relationIndex={relationIndex} onOpenReference={onOpenReference} fieldErrors={{}} />
    {error && <p className="np-error" role="alert">{error}</p>}
    <div className="dlg-foot">
      {record && !record.fields.source_record_id && <button type="button" disabled={saving} onClick={remove}>删除日程</button>}
      <button type="button" disabled={saving} onClick={cancel}>取消</button>
      <button type="button" className="primary" disabled={saving} onClick={save}>
        {saving ? <Loader2 className="spinning" size={15} /> : <Save size={15} />}
        {record ? '保存修改' : '保存日程'}
      </button>
    </div>
  </dialog>
}
