import type { WorkspaceSnapshot, RecordSummary, WorkspaceDiagnostic } from '../domain'

export interface RecordChanges {
  upserted: RecordSummary[]
  removed: string[]
  diagnostics: WorkspaceDiagnostic[]
  trashId?: string
}

export function mergeChanges(snapshot: WorkspaceSnapshot, change: RecordChanges): WorkspaceSnapshot & { changes: RecordChanges } {
  const changed = new Set([...change.removed, ...change.upserted.map(record => record.id)])
  const records = snapshot.records.filter(record => !changed.has(record.id))
  records.push(...change.upserted)
  records.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0))
  return { ...snapshot, records, changes: change, diagnostics: change.diagnostics, trashId: change.trashId }
}
