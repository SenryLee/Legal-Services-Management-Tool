import type { ModuleKey, RecordSummary } from '../domain'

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
