import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  CalendarDays, ChevronLeft, ChevronRight, Columns3, Download, FileSpreadsheet, FolderKanban,
  List, Paperclip, Pencil, Plus, Save, Search, ShieldCheck, SlidersHorizontal, Trash2, Undo2, X,
} from 'lucide-react'
import { useSlidingLens } from '../../liquid-glass/useSlidingLens'
import type { AISettings, FieldDefinition, ModuleKey, RecordSummary, WorkspaceSnapshot } from '../../domain'
import { emptyRecordFor } from '../../domain'
import { createRecord, deleteRecord, exportRowsToCsv, generateLedgerSnapshot, openWorkspace, restoreRecord, updateRecord } from '../../storage'
import { getRecordDetail } from '../../storage/records'
import {
  buildRelationIndex, prepareRecord, relationIdKey, relationTargetForField,
  type RelationIndex, type RelationTarget,
} from '../../shared/relations'
import { confirmAction, friendlyError, textValue, isClosedStatus } from '../../shared/utils'
import { todayIso } from '../../shared/constants'
import AiAssistant from '../../components/AiAssistant'
import ConflictAnalyzer from '../../components/ConflictAnalyzer'
import DynamicForm from '../../components/DynamicForm'
import AttachmentDrawer from '../../components/AttachmentDrawer'
import LitigationCaseOrganizer from './LitigationCaseOrganizer'
import WordStatsAutofill from './WordStatsAutofill'
import CalendarMonthView from '../agenda/CalendarMonthView'
import MarkdownEditor from '../../components/MarkdownEditor'
import '../../styles/ledger.css'

const labels: Record<ModuleKey, string> = {
  client: '客户', service_contract: '服务合同', conflict_check: '利冲检查', invoice: '开票记录',
  litigation: '诉讼案件', non_litigation: '非诉事项', calendar_event: '日程',
}

const mainColumns: Record<ModuleKey, string[]> = {
  client: ['client_type', 'contacts', 'owner', 'status'],
  service_contract: ['client_name', 'amount', 'paid_amount', 'status'],
  litigation: ['client_name', 'case_number', 'limitation_deadline', 'status'],
  non_litigation: ['client_name', 'business_type', 'delivery_deadline', 'status'],
  conflict_check: ['client_name', 'opposing_parties', 'check_date', 'conclusion'],
  invoice: ['client_name', 'receivable_amount', 'paid_amount', 'invoice_status'],
  calendar_event: ['date', 'time', 'related_matter', 'status'],
}

interface Props {
  moduleKey: ModuleKey
  records: RecordSummary[]
  allRecords: RecordSummary[]
  snapshot: WorkspaceSnapshot
  month: string
  setMonth: (month: string) => void
  query: string
  setQuery: (query: string) => void
  fieldFilters: Record<string, string>
  onFieldFilter: (fieldKey: string, value: string) => void
  onSnapshot: (snapshot: WorkspaceSnapshot) => void
  setStatus: (status: string) => void
  aiSettings: AISettings
  onConfigureAi: () => void
  onOpenReference: (target: RelationTarget) => void
  onOpenCase?: (record: RecordSummary) => void
  intent?: { action: 'create' | 'edit'; id?: string }
  onDirtyChange?: (dirty: boolean) => void
}

export default function ModulePanel(props: Props) {
  const { moduleKey, records, allRecords, snapshot, month, setMonth, query, setQuery, fieldFilters,
    onFieldFilter, onSnapshot, setStatus, onOpenReference, intent } = props
  const definition = snapshot.config.modules[moduleKey]
  const [editor, setEditor] = useState<RecordSummary | 'new' | null>(null)
  const [inspected, setInspected] = useState<RecordSummary | null>(null)
  const [attachmentRecord, setAttachmentRecord] = useState<RecordSummary | null>(null)
  const [organizerRecord, setOrganizerRecord] = useState<RecordSummary | null>(null)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [deadline, setDeadline] = useState('all')
  const [showFilters, setShowFilters] = useState(false)
  const [allColumns, setAllColumns] = useState(false)
  const [calendar, setCalendar] = useState(false)
  const [undo, setUndo] = useState<{ id: string; title: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const detailRequest = useRef(0)
  const handledIntent = useRef<Props['intent']>(undefined)
  const deadlineTabsRef = useRef<HTMLDivElement>(null)
  const deadlineLensRef = useSlidingLens(deadlineTabsRef, 'button[aria-pressed="true"]', [deadline, moduleKey], 'horizontal')

  const relationIndex = useMemo(() => buildRelationIndex(allRecords), [allRecords])
  const columns = definition.fields.filter((f) => f.ledger && !['name', 'title'].includes(f.key))
  const selected = mainColumns[moduleKey].flatMap((key) => columns.filter((f) => f.key === key))
  const ledgerFields = allColumns || !selected.length ? columns : selected
  const filterable = definition.fields.filter((f) => f.filterable)
  const filterCount = Object.values(fieldFilters).filter(Boolean).length
  const filterMonth = moduleKey !== 'client' && moduleKey !== 'conflict_check'
  const hasFilters = Boolean(query || filterCount || (month && filterMonth) || deadline !== 'all')
  const isCase = moduleKey === 'litigation' || moduleKey === 'non_litigation'
  const months = useMemo(() => {
    const entries = new Set([todayIso().slice(0, 7)])
    if (month) entries.add(month)
    for (const record of allRecords) {
      if (record.module === moduleKey && record.date) entries.add(record.date.slice(0, 7))
    }
    return [...entries].sort().reverse()
  }, [allRecords, moduleKey, month])
  const stats = useMemo(() => {
    if (moduleKey !== 'litigation') return null
    const all = allRecords.filter((r) => r.module === 'litigation')
    const active = all.filter((r) => !isClosedStatus(r.fields.status ?? r.status))
    const pending = active.filter((r) => ['已排期未开庭', '未安排'].includes(textValue(r.fields.hearing_status)))
    return { total: all.length, active: active.length, closed: all.length - active.length, pending: pending.length }
  }, [allRecords, moduleKey])

  const today = todayIso()
  const filtered = useMemo(() => {
    if (moduleKey !== 'litigation' || deadline === 'all') return records
    return records.filter((r) => {
      if (isClosedStatus(r.fields.status ?? r.status)) return false
      const value = textValue(r.fields.limitation_deadline)
      if (!value) return deadline === 'normal'
      const days = (Date.parse(value) - Date.parse(today)) / 86_400_000
      if (deadline === 'overdue') return days < 0
      return deadline === 'urgent' ? days >= 0 && days <= 7 : days > 7
    })
  }, [records, moduleKey, deadline, today])
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const currentPage = Math.min(page, totalPages)
  const pagedRecords = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize)

  useEffect(() => {
    setPage(1)
  }, [query, month, fieldFilters, deadline, pageSize])

  const edit = useCallback(async (record: RecordSummary) => {
    const request = ++detailRequest.current
    setBusy(true)
    try {
      const detail = await getRecordDetail(snapshot.workspacePath, record)
      if (request !== detailRequest.current) return
      if (detail.id !== record.id || detail.module !== record.module) {
        setStatus('记录编号或模块已变更，请重新读取工作区。')
        return
      }
      setEditor(detail)
    } catch (error) {
      if (request === detailRequest.current) setStatus(`读取记录失败：${friendlyError(error)}`)
    } finally {
      if (request === detailRequest.current) setBusy(false)
    }
  }, [snapshot.workspacePath, setStatus])

  useEffect(() => {
    if (!intent || handledIntent.current === intent) return
    handledIntent.current = intent
    if (intent.action === 'create') {
      detailRequest.current++
      setBusy(false)
      setEditor('new')
    } else {
      const record = allRecords.find((item) => item.id === intent.id && item.module === moduleKey)
      if (record) void edit(record)
      else setStatus('记录已不存在，请刷新台账。')
    }
  }, [intent, edit, moduleKey, allRecords, setStatus])

  const handleDelete = async (record: RecordSummary) => {
    if (!record.path || busy) return
    if (!await confirmAction(`将「${record.title}」和随附资料移至回收站？`)) return
    setBusy(true)
    try {
      const next = await deleteRecord(snapshot, record.path, record.revision)
      onSnapshot(next)
      setUndo(next.trashId ? { id: next.trashId, title: record.title } : null)
      if (!next.trashId) setStatus(`已删除记录 ${record.id}。`)
    } catch (error) {
      setStatus(`删除失败：${friendlyError(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const restore = async () => {
    if (!undo || busy) return
    setBusy(true)
    try {
      onSnapshot(await restoreRecord(snapshot, undo.id))
      setStatus(`已恢复「${undo.title}」。`)
      setUndo(null)
    } catch (error) {
      setStatus(`恢复失败：${friendlyError(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const exportLedger = async (csv: boolean) => {
    try {
      if (csv) {
        exportRowsToCsv(filtered, `${filterMonth && month ? month : '全部'}-${labels[moduleKey]}.csv`)
        setStatus(`已导出 ${filtered.length} 条筛选记录。`)
      } else {
        const output = await generateLedgerSnapshot(snapshot.workspacePath, month, moduleKey, allRecords)
        setStatus(`已生成月度台账：${output}`)
      }
    } catch (error) {
      setStatus(`导出失败：${friendlyError(error)}`)
    }
  }

  const clearFilters = () => {
    setQuery('')
    if (filterMonth && !calendar) setMonth('')
    for (const key of Object.keys(fieldFilters)) onFieldFilter(key, '')
    setDeadline('all')
  }

  return (
    <div className="ledger">
      <div className="ledger-tools">
        <label className="ledger-search">
          <Search size={16} />
          <input type="search" aria-label="搜索台账" value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder={moduleKey === 'litigation' ? '搜索案件、案号或当事人' : `搜索${labels[moduleKey]}`} />
        </label>
        {filterMonth && !calendar && (
          <select aria-label="筛选月份" value={month} onChange={(e) => setMonth(e.target.value)}>
            <option value="">全部月份</option>
            {months.map((m) => <option value={m} key={m}>{m.replace('-', ' 年 ')} 月</option>)}
          </select>
        )}
        <button aria-expanded={showFilters} onClick={() => setShowFilters(!showFilters)}>
          <SlidersHorizontal size={15} />筛选{filterCount > 0 && ` (${filterCount})`}
        </button>
        <div className="ledger-tool-end">
          {moduleKey === 'calendar_event' && (
            <button onClick={() => {
              if (!month) setMonth(today.slice(0, 7))
              setCalendar(!calendar)
            }}>{calendar ? <><List size={15} />列表</> : <><CalendarDays size={15} />月历</>}</button>
          )}
          <details className="ledger-export" onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false
          }}>
            <summary><Download size={15} />导出</summary>
            <div>
              <button disabled={!filtered.length} onClick={(e) => {
                e.currentTarget.closest('details')!.open = false
                void exportLedger(true)
              }}><FileSpreadsheet size={15} />当前结果 CSV</button>
              {!filterMonth && <input aria-label="台账月份" type="month" value={month} onChange={(e) => setMonth(e.target.value)} />}
              <button disabled={!month} title={!month ? '请先选择月份' : '包含所选月份的全部记录'} onClick={(e) => {
                e.currentTarget.closest('details')!.open = false
                void exportLedger(false)
              }}><Save size={15} />月度台账 MD</button>
            </div>
          </details>
          <button className="primary" disabled={busy} onClick={() => setEditor('new')}><Plus size={16} />新建{labels[moduleKey]}</button>
        </div>
      </div>

      {showFilters && (
        <section className="ledger-filters">
          {filterable.map((field) => (
            <label className="field" key={field.key}>
              {field.label}
              {field.type === 'boolean' || (field.type === 'single_select' && field.options?.length) ? (
                <select value={fieldFilters[field.key] ?? ''} onChange={(e) => onFieldFilter(field.key, e.target.value)}>
                  <option value="">全部</option>
                  {field.type === 'boolean'
                    ? <><option value="true">是</option><option value="false">否</option></>
                    : field.options?.map((item) => <option key={item}>{item}</option>)}
                </select>
              ) : (
                <input value={fieldFilters[field.key] ?? ''} placeholder={`筛选${field.label}`}
                  onChange={(e) => onFieldFilter(field.key, e.target.value)} />
              )}
            </label>
          ))}
          <button className="ghost" onClick={clearFilters}>清空筛选</button>
          <button onClick={() => setShowFilters(false)}>收起筛选</button>
        </section>
      )}
      {stats && (
        <div className="ledger-stats">
          <div className="stat-counts">
            <span>全部案件 <b>{stats.total}</b></span><span>进行中 <b>{stats.active}</b></span>
            <span>待开庭 <b>{stats.pending}</b></span><span>已结案 <b>{stats.closed}</b></span>
          </div>
          <div ref={deadlineTabsRef} className="deadline-tabs lg-lens-track">
            <div ref={deadlineLensRef} className="lg-sliding-lens" aria-hidden="true" />
            {[['all', '全部'], ['overdue', '已逾期'], ['urgent', '7 天内到期'], ['normal', '正常']].map(([key, label]) =>
              <button type="button" key={key} aria-pressed={deadline === key} onClick={() => setDeadline(key)}>{label}</button>
            )}
          </div>
        </div>
      )}
      {undo && (
        <div className="ledger-undo" role="status">
          <span>「{undo.title}」已移至回收站</span>
          <button className="ghost" disabled={busy} onClick={restore}><Undo2 size={14} /> 撤销删除</button>
          <button className="ghost" title="关闭提示" onClick={() => setUndo(null)}><X size={14} /></button>
        </div>
      )}

      {calendar ? (
        <CalendarMonthView records={filtered} month={month} setMonth={setMonth} onEdit={edit} />
      ) : (
        <div className={'ledger-split' + (inspected ? ' has-inspector' : '')}>
          <section className="ledger-sheet">
            <div className="ledger-scroll">
              <table className={allColumns ? 'expanded' : ''}>
                <thead>
                  <tr>
                    <th>{definition.fields.find((f) => f.key === 'name' || f.key === 'title')?.label || '标题'}</th>
                    {ledgerFields.map((field) => (
                      <th key={field.key} className={`${field.type} col-${field.key}`}>{field.label}</th>
                    ))}
                    <th className="ledger-actions">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedRecords.map((record) => (
                    <tr
                      key={record.path ?? record.id}
                      className={inspected?.id === record.id ? 'inspected' : ''}
                      onClick={() => setInspected(record)}
                    >
                      <td>
                        <button
                          className="ledger-title"
                          title={record.title}
                          disabled={busy || !record.path}
                          onClick={(e) => {
                            e.stopPropagation()
                            if (isCase && props.onOpenCase) props.onOpenCase(record)
                            else edit(record)
                          }}
                        >
                          <strong>{record.title}</strong><small>{record.id}</small>
                        </button>
                      </td>
                      {ledgerFields.map((field) => (
                        <td key={field.key} className={`${field.type} col-${field.key}`}>
                          <RelationCell field={field} record={record} relationIndex={relationIndex} onOpenReference={onOpenReference} />
                        </td>
                      ))}
                      <td className="ledger-actions" onClick={(e) => e.stopPropagation()}>
                        <div>
                          <button title="修改记录" disabled={busy || !record.path} onClick={() => edit(record)}><Pencil size={14} /></button>
                          <button title="附件" disabled={!record.path} onClick={() => setAttachmentRecord(record)}><Paperclip size={14} /></button>
                          {moduleKey === 'litigation' && <button title="案件文件整理" disabled={!record.path} onClick={() => setOrganizerRecord(record)}><FolderKanban size={14} /></button>}
                          <button className="danger" title="删除记录" disabled={busy || !record.path} onClick={() => handleDelete(record)}><Trash2 size={14} /></button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!pagedRecords.length && (
                <div className="ledger-empty">
                  <strong>{hasFilters ? '没有匹配的记录' : `暂无${labels[moduleKey]}`}</strong>
                  {hasFilters ? <button onClick={clearFilters}>清空筛选，显示全部</button> :
                    <button className="ghost" onClick={() => setEditor('new')}><Plus size={15} />新建{labels[moduleKey]}</button>}
                </div>
              )}
            </div>
            <footer>
              <span>共 {filtered.length} 条</span>
              {columns.length > selected.length && selected.length > 0 && (
                <button className="ghost" aria-pressed={allColumns} onClick={() => setAllColumns(!allColumns)}>
                  <Columns3 size={14} />{allColumns ? '精简列' : '全部列'}
                </button>
              )}
              <select aria-label="每页条数" value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))}>
                {[10, 20, 50].map((size) => <option key={size} value={size}>每页 {size} 条</option>)}
              </select>
              <button title="上一页" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}><ChevronLeft size={15} /></button>
              <span>{currentPage} / {totalPages}</span>
              <button title="下一页" disabled={currentPage >= totalPages} onClick={() => setPage(currentPage + 1)}><ChevronRight size={15} /></button>
            </footer>
          </section>

          {inspected && (
            <aside className="ledger-inspector" aria-label="快速检视">
              <div className="inspector-head">
                <span>快速检视 · {inspected.id}</span>
                <button type="button" className="icon-ctl-sm" aria-label="关闭检视" onClick={() => setInspected(null)}>
                  <X size={13} />
                </button>
              </div>
              <div className="inspector-title">{inspected.title}</div>
              <div className="inspector-kv">
                {columns.slice(0, 8).map((field) => {
                  const val = textValue(inspected.fields[field.key])
                  if (!val) return null
                  return (
                    <div key={field.key}>
                      <span>{field.label}</span>
                      <strong>{val}</strong>
                    </div>
                  )
                })}
              </div>
              <div className="inspector-actions">
                {isCase && props.onOpenCase && (
                  <button type="button" className="primary" onClick={() => props.onOpenCase?.(inspected)}>
                    打开项目
                  </button>
                )}
                <button type="button" onClick={() => edit(inspected)}>
                  编辑字段
                </button>
              </div>
            </aside>
          )}
        </div>
      )}

      {editor && (
        <RecordEditor {...props} key={editor === 'new' ? 'new' : editor.id}
          record={editor === 'new' ? null : editor} relationIndex={relationIndex} onClose={() => setEditor(null)} />
      )}
      {attachmentRecord && (
        <AttachmentDrawer workspacePath={snapshot.workspacePath} record={attachmentRecord}
          onClose={() => setAttachmentRecord(null)} setStatus={setStatus} />
      )}
      {organizerRecord && (
        <LitigationCaseOrganizer workspacePath={snapshot.workspacePath} record={organizerRecord}
          onClose={() => setOrganizerRecord(null)} setStatus={setStatus}
          onAfterExecute={async () => onSnapshot(await openWorkspace(snapshot.workspacePath))} />
      )}
    </div>
  )
}

function RelationCell({ field, record, relationIndex, onOpenReference }: {
  field: FieldDefinition
  record: RecordSummary
  relationIndex: RelationIndex
  onOpenReference: (target: RelationTarget) => void
}) {
  const value = record.fields[field.key]
  const text = Array.isArray(value) ? value.join('、') : String(value ?? '')
  const target = relationTargetForField(record.module, field, value, relationIndex, record.fields)
  if (target) return <button className="ledger-reference" title={`${target.label} · ${target.id}`}
    onClick={() => onOpenReference(target)}>{target.label}</button>
  if (!text) return <span className="ledger-muted">—</span>
  if (field.type === 'money' && Number.isFinite(Number(value))) {
    return <span>¥{Number(value).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
  }
  if (['status', 'invoice_status', 'conclusion'].includes(field.key)) {
    return <span title={text} className={`ledger-status${isClosedStatus(text) ? ' closed' : ''}`}>{text}</span>
  }
  return <span title={text}>{field.type === 'boolean' ? (value ? '是' : '否') : text}</span>
}

function RecordEditor({
  moduleKey, snapshot, allRecords, record, relationIndex, setStatus, aiSettings,
  onConfigureAi, onOpenReference, onDirtyChange, onSnapshot, onClose,
}: Props & { record: RecordSummary | null; relationIndex: RelationIndex; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const definition = snapshot.config.modules[moduleKey]
  const [form, setForm] = useState<Record<string, unknown>>(() => ({ ...emptyRecordFor(definition), ...record?.fields }))
  const [body, setBody] = useState(record?.body ?? '')
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [message, setMessage] = useState('')
  const stale = record?.revision && record.revision !== allRecords.find((r) => r.path === record.path)?.revision

  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    element.querySelector<HTMLInputElement>('.dynamic-form input')?.focus()
    return () => element.close()
  }, [])

  useEffect(() => {
    onDirtyChange?.(dirty)
    return () => onDirtyChange?.(false)
  }, [dirty, onDirtyChange])

  const close = async () => {
    if (!saving && (!dirty || await confirmAction('放弃尚未保存的修改？'))) onClose()
  }
  const updateForm = (next: Record<string, unknown>) => {
    setForm(next)
    setDirty(true)
    setErrors({})
    setMessage('')
  }
  const applyPatch = (patch: Record<string, unknown>) => {
    const next = { ...form, ...patch }
    if (moduleKey === 'calendar_event' && record?.fields.source_record_id) {
      next.date = form.date
      next.related_matter = form.related_matter
    }
    for (const field of definition.fields) {
      const idKey = relationIdKey(field)
      if (idKey && next[field.key] !== form[field.key]) delete next[idKey]
    }
    updateForm(next)
  }

  const save = async () => {
    if (saving) return
    const { fields, issues } = prepareRecord(moduleKey, definition.fields, form, relationIndex)
    if (Object.keys(issues).length) {
      setErrors(issues)
      setMessage('请检查标注的字段。')
      requestAnimationFrame(() => dialog.current?.querySelector('.field-error')?.scrollIntoView({ block: 'center' }))
      return
    }
    setSaving(true)
    try {
      const next = record
        ? await updateRecord(snapshot, record.path ?? '', moduleKey, fields, body, record.revision)
        : await createRecord(snapshot, moduleKey, fields, body)
      onSnapshot(next)
      onClose()
      setStatus(record ? `已更新 ${record.id}。` : `已新建${labels[moduleKey]}。`)
    } catch (error) {
      setMessage(`保存失败：${friendlyError(error)}`)
    } finally {
      setSaving(false)
    }
  }

  return (
    <dialog className="ledger-editor" ref={dialog} aria-labelledby="editor-heading"
      onCancel={(e) => { e.preventDefault(); void close() }}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); void save() }
      }}>
      <header>
        <div>
          <h2 id="editor-heading">{record ? '编辑' : '新建'}{labels[moduleKey]}</h2>
          {record && <small>{record.id}</small>}
        </div>
        <button className="ghost" onClick={close} disabled={saving} aria-label="关闭编辑"><X size={18} /></button>
      </header>
      <div className="ledger-editor-body" inert={saving}>
        {stale && <p className="linked-event-note" role="alert">原文件已修改或移除。当前草稿已保留，请复制需要的内容后重新打开记录核对。</p>}
        <AiAssistant moduleKey={moduleKey} config={snapshot.config} aiSettings={aiSettings}
          onApply={applyPatch} onConfigure={onConfigureAi} setStatus={setMessage} />
        {moduleKey === 'calendar_event' && Boolean(record?.fields.source_record_id) && (
          <p className="linked-event-note">日程由关联事项生成。如需改期，请打开关联事项修改日期。</p>
        )}
        <DynamicForm fields={definition.fields} value={form} onChange={updateForm} moduleKey={moduleKey}
          relationIndex={relationIndex} onOpenReference={onOpenReference} fieldErrors={errors} />
        {moduleKey === 'non_litigation' && <WordStatsAutofill onApply={applyPatch} setStatus={setMessage} />}
        <section className="ledger-body-field">
          <h3>正文</h3>
          <MarkdownEditor value={body} onChange={(v) => { setBody(v); setDirty(true) }} placeholder="沟通纪要、事项背景、办理进展…" />
        </section>
        {['conflict_check', 'litigation', 'non_litigation', 'service_contract'].includes(moduleKey) && (
          <section className="conflict-box">
            <h3><ShieldCheck size={16} />利益冲突分析</h3>
            <ConflictAnalyzer records={allRecords} proposedClient={String(form.client_name ?? form.name ?? '')}
              opposingParties={textValue(form.opposing_parties)} relatedParties={textValue(form.related_parties)} />
          </section>
        )}
      </div>
      <footer>
        <span role="status">{message || (dirty ? '有未保存的修改' : '')}</span>
        <button onClick={close} disabled={saving}>取消</button>
        <button className="primary" onClick={save} disabled={saving}>
          <Save size={15} />{saving ? '保存中…' : record ? '保存修改' : '保存记录'}
        </button>
      </footer>
    </dialog>
  )
}
