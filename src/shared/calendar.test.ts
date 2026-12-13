import test from 'node:test'
import assert from 'node:assert/strict'
import type { RecordSummary } from '../domain'
import { sourceField } from './calendar.ts'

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
