import test from 'node:test'
import assert from 'node:assert/strict'
import { mergeChanges } from './changes.ts'
import type { RecordSummary, WorkspaceSnapshot } from '../domain'

const record = (id: string, date: string): RecordSummary => ({ id, title: id, module: 'client', date, fields: {}, path: id + '.md' })
test('增量保存同时刷新事项与日程，保留未变化记录，移除旧日程', () => {
  const kept = record('K', '2026-01-02')
  const old = { records: [kept, record('A', '2026-01-01'), record('OLD', '2025-01-01')] } as WorkspaceSnapshot
  const next = mergeChanges(old, {upserted: [record('A','2026-02-01'), record('C','2026-01-03')], removed:['OLD'], diagnostics:[]})
  assert.deepEqual(next.records.map(x => x.id), ['A','C','K'])
  assert.equal(next.records[2], kept)
  assert.equal(old.records[1].date, '2026-01-01')
})
