import test from 'node:test'
import assert from 'node:assert/strict'
import type { RecordSummary } from '../domain'
import { collectSchedules, sourceField } from './calendar.ts'

test('旧日程按所属事项和类型识别来源，手工日程不合并，明确来源优先', () => {
  const event: RecordSummary = { id: 'CAL1', title: '交付', module: 'calendar_event', fields: { event_type: '期限' } }
  assert.equal(sourceField(event, 'non_litigation'), '')
  event.fields.source_record_id = 'NON1'
  assert.equal(sourceField(event, 'non_litigation'), 'delivery_deadline')
  assert.equal(sourceField(event, 'litigation'), 'limitation_deadline')
  event.fields.event_type = '任务'
  assert.equal(sourceField(event, 'non_litigation'), 'received_at')
  assert.equal(sourceField(event, 'litigation'), 'next_task_due')
  event.fields.source_field = 'hearing_date'
  assert.equal(sourceField(event, 'litigation'), 'hearing_date')
})

test('停止提醒历史开庭，重新排期只出现一次，已完成日程不从来源回填', () => {
  const source: RecordSummary = { id: 'A', title: '案件', module: 'litigation', fields: { hearing_date: '2026-06-01' } }
  const event: RecordSummary = { id: 'E', title: '开庭', module: 'calendar_event', fields: {
    event_type: '开庭', source_record_id: 'A', date: '2026-06-01',
  } }
  for (const state of ['取消', '延期', '已开庭']) {
    source.fields.hearing_status = state
    assert.equal(collectSchedules([source]).length, 0)
    assert.equal(collectSchedules([source, event]).length, 0)
  }
  source.fields.hearing_status = '已排期未开庭'
  assert.deepEqual(collectSchedules([source, event]).map(item => item.record.id), ['E'])
  event.status = '已完成'
  assert.equal(collectSchedules([source, event]).length, 0)
  source.fields.next_task = '核对材料'
  assert.deepEqual(collectSchedules([source, event]).map(item => item.record.id), ['A'])
})
