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
    if (days <= 14) result.set(id, { label: type, date, days, tone: days < 0 ? 'late' : 'soon' })
  }
  return result
}

function TreeRow({ record, activeId, onOpen, urgency }: {
  urgency?: Urgency
  record: RecordSummary
  activeId?: string
  onOpen: (record: RecordSummary) => void
}) {
  const external = record.path?.startsWith('@')
  return (
    <button
      type="button"
      className={'project-row' + (record.id === activeId ? ' chosen' : '')}
      title={record.title}
      onClick={() => onOpen(record)}
    >
      <span className="project-name">
        {external && <span className="ext-mark" title="工作区之外的文件夹" aria-label="工作区之外的文件夹"><FolderInput size={13} /></span>}
        {record.title}
      </span>
      {urgency && (
        <span className={'row-urgency ' + urgency.tone} title={`${urgency.label} ${urgency.date}`}>
          {urgency.tone === 'late' ? `逾期${-urgency.days}天` : urgency.label}
        </span>
      )}
    </button>
  )
}

export default function ProjectTree({ records, activeId, onOpen, onAdd }: {
  records: RecordSummary[]
  activeId?: string
  onOpen: (record: RecordSummary) => void
  onAdd: () => void
}) {
  const urgencies = projectUrgencies(records)
  const litigation = records.filter(record => record.module === 'litigation' && !isClosedStatus(record.status))
  const nonLitigation = records.filter(record => record.module === 'non_litigation' && !isClosedStatus(record.status))
  const closed = records.filter(
    record => (record.module === 'litigation' || record.module === 'non_litigation') && isClosedStatus(record.status),
  )
  return (
    <div className="project-tree" aria-label="项目文件夹">
      {[
        { label: '诉讼', items: litigation },
        { label: '非诉', items: nonLitigation },
        { label: '已结案', items: closed },
      ].map(group => !group.items.length ? null : (
        <div key={group.label} className="tree-group">
          <h4>{group.label}<span className="tree-count">{group.items.length}</span></h4>
          {group.items.map(record => (
            <TreeRow urgency={urgencies.get(record.id)} key={record.path ?? record.id} record={record} activeId={activeId} onOpen={onOpen} />
          ))}
        </div>
      ))}
      <button type="button" className="tree-add" onClick={onAdd}>
        <Plus size={14} />
        添加项目文件夹
      </button>
    </div>
  )
}
