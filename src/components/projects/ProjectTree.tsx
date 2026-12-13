import { FolderInput, Plus } from 'lucide-react'
import type { RecordSummary } from '../../domain'
import { isClosedStatus, textValue } from '../../shared/utils'
import { todayIso } from '../../shared/constants'

interface Urgency {
  label: string
  date: string
  days: number
  tone: 'late' | 'soon'
}

const URGENCY_KEYS: Partial<Record<string, Array<[string, string]>>> = {
  litigation: [['hearing_date', '开庭'], ['limitation_deadline', '期限'], ['next_task_due', '任务']],
  non_litigation: [['delivery_deadline', '交付']],
}

const urgencyOf = (record: RecordSummary): Urgency | null => {
  const today = todayIso()
  let best: { label: string; date: string } | null = null
  for (const [key, label] of URGENCY_KEYS[record.module] ?? []) {
    const date = textValue(record.fields[key]).slice(0, 10)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
    if (!best || date < best.date) best = { label, date }
  }
  if (!best) return null
  const days = Math.round(
    (new Date(`${best.date}T00:00:00`).getTime() - new Date(`${today}T00:00:00`).getTime()) / 86_400_000,
  )
  if (days < 0) return { ...best, days, tone: 'late' }
  if (days <= 14) return { ...best, days, tone: 'soon' }
  return null
}

function TreeRow({ record, activeId, onOpen }: {
  record: RecordSummary
  activeId?: string
  onOpen: (record: RecordSummary) => void
}) {
  // 已结案的项目不再挂期限角标。
  const urgency = isClosedStatus(record.status) ? null : urgencyOf(record)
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
            <TreeRow key={record.path ?? record.id} record={record} activeId={activeId} onOpen={onOpen} />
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
