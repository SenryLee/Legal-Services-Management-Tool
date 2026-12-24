import { FolderInput, Plus } from 'lucide-react'
import type { RecordSummary } from '../../domain'
import { collectSchedules } from '../../shared/calendar'
import { isClosedStatus } from '../../shared/utils'
import { todayIso } from '../../shared/constants'

interface Urgency {
  label: string
  date: string
  days: number
  tone: 'late' | 'soon'
}

const projectUrgencies = (records: RecordSummary[]) => {
  const result = new Map<string, Urgency>()
  const today = todayIso()
  for (const { date, record, type } of collectSchedules(records)) {
    const id = String(record.fields.source_record_id || record.id)
    if (!date || result.has(id)) continue
    const days = Math.round((Date.parse(date) - Date.parse(today)) / 86_400_000)
    if (days <= 14) result.set(id, { label: type, date, days, tone: days <= 0 ? 'late' : 'soon' })
  }
  return result
}

function TreeRow({
  record,
  activeId,
  onOpen,
  urgency,
  closed = false,
}: {
  urgency?: Urgency
  record: RecordSummary
  activeId?: string
  onOpen: (record: RecordSummary) => void
  closed?: boolean
}) {
  const external = record.path?.startsWith('@')
  const tip = urgency
    ? `${record.title} · ${urgency.days < 0 ? `已逾期 ${-urgency.days} 天` : urgency.days === 0 ? `今日${urgency.label}` : `${urgency.label} ${urgency.date}`}`
    : record.title

  return (
    <button
      type="button"
      className={'project-row' + (record.id === activeId ? ' chosen' : '') + (closed ? ' is-closed' : '')}
      title={tip}
      onClick={() => onOpen(record)}
    >
      <span className="project-name">
        {external && (
          <span className="ext-mark" title="工作区之外的文件夹" aria-label="工作区之外的文件夹">
            <FolderInput size={12} />
          </span>
        )}
        <span className="project-name-text">{record.title}</span>
      </span>
      {urgency && !closed && (
        <span
          className={`sem-dot ${urgency.tone === 'late' ? 'red' : 'amber'}`}
          title={tip}
          aria-label={tip}
        />
      )}
    </button>
  )
}

export default function ProjectTree({
  records,
  activeId,
  filterQuery = '',
  onOpen,
  onAdd,
}: {
  records: RecordSummary[]
  activeId?: string
  filterQuery?: string
  onOpen: (record: RecordSummary) => void
  onAdd: () => void
}) {
  const urgencies = projectUrgencies(records)
  const q = filterQuery.trim().toLowerCase()
  const matches = (record: RecordSummary) => {
    if (!q) return true
    const hay = [
      record.title,
      record.id,
      String(record.fields.case_number ?? ''),
      String(record.fields.client_name ?? ''),
      String(record.fields.opposing_parties ?? ''),
    ]
      .join(' ')
      .toLowerCase()
    return hay.includes(q)
  }

  const litigation = records.filter(r => r.module === 'litigation' && !isClosedStatus(r.status) && matches(r))
  const nonLitigation = records.filter(r => r.module === 'non_litigation' && !isClosedStatus(r.status) && matches(r))
  const closed = records.filter(
    r => (r.module === 'litigation' || r.module === 'non_litigation') && isClosedStatus(r.status) && matches(r),
  )

  const groups = [
    { label: '诉讼', items: litigation, closed: false, showAdd: true },
    { label: '非诉', items: nonLitigation, closed: false, showAdd: false },
    { label: '已结案', items: closed, closed: true, showAdd: false },
  ]
  const hasAny = litigation.length + nonLitigation.length + closed.length > 0

  return (
    <div className="project-tree" aria-label="项目文件夹">
      {!hasAny && (
        <div className="tree-group-head">
          <h4>项目文件夹</h4>
          <button type="button" className="tree-head-add" title="添加项目文件夹" onClick={onAdd}>
            <Plus size={13} />
          </button>
        </div>
      )}
      {groups.map((group, idx) =>
        !group.items.length ? null : (
          <div key={group.label} className="tree-group">
            <div className="tree-group-head">
              <h4>
                {group.label}
                <span className="tree-count">· {group.items.length}</span>
              </h4>
              {(group.showAdd || (idx === 1 && !litigation.length)) && (
                <button type="button" className="tree-head-add" title="添加项目文件夹" onClick={onAdd}>
                  <Plus size={13} />
                </button>
              )}
            </div>
            {group.items.map(record => (
              <TreeRow
                key={record.path ?? record.id}
                urgency={urgencies.get(record.id)}
                record={record}
                activeId={activeId}
                onOpen={onOpen}
                closed={group.closed}
              />
            ))}
          </div>
        ),
      )}
      {!hasAny && q && (
        <p className="muted" style={{ fontSize: 12, padding: '8px 6px' }}>
          未匹配到项目，按回车全局检索
        </p>
      )}
      {!hasAny && !q && (
        <button type="button" className="tree-add" onClick={onAdd}>
          <Plus size={13} />
          添加项目文件夹
        </button>
      )}
    </div>
  )
}
