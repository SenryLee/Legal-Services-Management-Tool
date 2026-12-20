import type { ModuleKey, RecordSummary } from '../domain'
import { isClosedStatus, textValue } from './utils.ts'

// 旧版自动日程只有来源编号和类型，手动日程即使同名同日也独立保留。
export const eventRules = (module: ModuleKey) => {
  if (module === 'litigation') return [
    ['hearing_date', '开庭', '开庭'], ['limitation_deadline', '期限', '关键期限'], ['next_task_due', '任务', '下一步任务'],
  ]
  if (module === 'non_litigation') return [['received_at', '任务', '接收日期'], ['delivery_deadline', '期限', '交付期限']]
  return []
}

export function sourceField(event: RecordSummary, source: ModuleKey) {
  if (event.module !== 'calendar_event' || !event.fields.source_record_id) return ''
  return String(event.fields.source_field || eventRules(source).find(([, kind]) => kind === event.fields.event_type)?.[0] || '')
}

export const hearingStatus = (status: unknown) => {
  if (status === '取消') return '已取消'
  if (status === '延期') return '已延期'
  if (status === '已开庭') return '已完成'
}

export interface ScheduleItem {
  key: string
  title: string
  date: string
  time: string
  type: string
  record: RecordSummary
}

/** 汇总开庭、期限、任务与日程，工作台和日程页共用。 */
export function collectSchedules(records: RecordSummary[]): ScheduleItem[] {
  const items: ScheduleItem[] = []
  const linked = new Set<string>()
  const byId = new Map(records.map(r => [r.id, r]))
  for (const r of records) {
    if (r.module !== 'calendar_event') continue
    const source = byId.get(textValue(r.fields.source_record_id))
    const field = source ? sourceField(r, source.module) : ''
    if (source && field) linked.add(source.id + field)
    if (field === 'hearing_date' && hearingStatus(source?.fields.hearing_status)) continue
    if (field === 'received_at') continue // 接收日留在日历里，不把历史接收日期列为逾期任务。
    const date = textValue(r.fields.date ?? r.date)
    if (!date || (r.status ?? r.fields.status) === '已延期' || isClosedStatus(r.status ?? r.fields.status) || isClosedStatus(source?.status)) continue
    items.push({ key: r.path ?? r.id, date, title: r.title, time: textValue(r.fields.time), type: textValue(r.fields.event_type) || '日程', record: r })
  }
  for (const r of records) {
    if (isClosedStatus(r.status)) continue
    const add = (key: string, type: string, title = r.title) => {
      const date = textValue(r.fields[key])
      if (linked.has(r.id + key) || (!date && key !== 'next_task_due')) return
      items.push({ key: (r.path ?? r.id) + key, date, type, title, time: '', record: r })
    }
    if (r.module === 'litigation') {
      if (!hearingStatus(r.fields.hearing_status)) add('hearing_date', '开庭')
      add('limitation_deadline', '期限')
      if (r.fields.next_task || r.fields.next_task_due) add('next_task_due', '任务', textValue(r.fields.next_task) || r.title)
    }
    if (r.module === 'non_litigation') add('delivery_deadline', '交付')
  }
  return items.sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999') || a.time.localeCompare(b.time))
}
