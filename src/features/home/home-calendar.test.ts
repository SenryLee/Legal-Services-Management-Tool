import assert from 'node:assert/strict'
import test from 'node:test'
import { buildMonthGrid, SCHEDULE_INTENT_RE } from './home-calendar.ts'

test('buildMonthGrid builds Monday-first calendar grid including leap-year Feb 29', () => {
  // 2024-02-01 was Thursday (offset = 3: Mon/Tue/Wed are null)
  const cells = buildMonthGrid(2024, 1)
  assert.equal(cells[0], null)
  assert.equal(cells[1], null)
  assert.equal(cells[2], null)
  assert.deepEqual(cells[3], { day: 1, iso: '2024-02-01' })
  assert.deepEqual(cells[cells.length - 1], { day: 29, iso: '2024-02-29' })
})

test('SCHEDULE_INTENT_RE detects recurring task prompts and ignores regular prompts', () => {
  assert.equal(SCHEDULE_INTENT_RE.test('每周五生成项目进展周报'), true)
  assert.equal(SCHEDULE_INTENT_RE.test('每隔 3 天提醒我核对开票'), true)
  assert.equal(SCHEDULE_INTENT_RE.test('起草一份民事起诉状'), false)
})
