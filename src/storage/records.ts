import { invoke } from '@tauri-apps/api/core'
import {
  dateFromFields,
  type ConflictHit,
  type ModuleKey,
  type RecordSummary,
  type WorkspaceSnapshot,
} from '../domain'
import { isTauri } from './app-state'
import { appendLinkedCalendarEvents, demoId, loadDemo, saveDemo } from './workspace'
import { mergeChanges, type RecordChanges } from './changes'

export const getRecordDetail = async (workspacePath: string, record: RecordSummary) =>
  isTauri() ? invoke<RecordSummary>('get_record_detail', { workspacePath, recordPath: record.path }) : record

export async function refreshChanges(workspacePath: string) {
  return invoke<WorkspaceSnapshot | RecordChanges | null>('refresh_workspace', { workspacePath })
}

export async function searchBodies(workspacePath: string, query: string) {
  return invoke<string[]>('search_record_bodies', { workspacePath, query })
}

export const createRecord = async (
  base: WorkspaceSnapshot,
  moduleKey: ModuleKey,
  fields: Record<string, unknown>,
  body: string,
): Promise<WorkspaceSnapshot> => {
  const workspacePath = base.workspacePath
  if (isTauri()) {
    return mergeChanges(base, await invoke<RecordChanges>('create_record', {
      workspacePath,
      moduleKey,
      fields,
      body,
    }))
  }

  const snapshot = loadDemo(workspacePath)
  const prefix: Record<ModuleKey, string> = {
    client: 'CLI',
    service_contract: 'CON',
    litigation: 'LIT',
    non_litigation: 'NON',
    invoice: 'INV',
    conflict_check: 'CHK',
    calendar_event: 'CAL',
  }
  const date = dateFromFields(fields)
  const id = demoId(snapshot, prefix[moduleKey], date.slice(0, 4))
  const title = String(fields.title ?? fields.name ?? fields.client_name ?? id)

  snapshot.records.unshift({
    id,
    module: moduleKey,
    title,
    date,
    status: String(fields.status ?? fields.invoice_status ?? fields.conclusion ?? ''),
    fields: { ...fields, id, title, module: moduleKey },
    body,
    path: `demo://${moduleKey}/${id}.md`,
  })
  appendLinkedCalendarEvents(snapshot, moduleKey, id, title, fields)
  saveDemo(snapshot)
  return snapshot
}

export const updateRecord = async (
  base: WorkspaceSnapshot,
  recordPath: string,
  moduleKey: ModuleKey,
  fields: Record<string, unknown>,
  body: string,
  expectedRevision?: string,
): Promise<WorkspaceSnapshot> => {
  const workspacePath = base.workspacePath
  if (isTauri()) {
    return mergeChanges(base, await invoke<RecordChanges>('update_record', {
      workspacePath,
      recordPath,
      moduleKey,
      fields,
      body,
      expectedRevision,
    }))
  }

  const snapshot = loadDemo(workspacePath)
  const index = snapshot.records.findIndex((item) =>
    item.path === recordPath || (item.module === moduleKey && item.id === fields.id),
  )
  if (index < 0) throw new Error('未找到要修改的记录。')

  const current = snapshot.records[index]
  if (current.module !== moduleKey || (expectedRevision && current.revision !== expectedRevision)) {
    throw new Error('记录已变化，请重新读取后再修改。')
  }
  const id = current.id
  const nextFields: Record<string, unknown> = {
    ...fields,
    id,
    module: current.module,
  }
  const title = String(nextFields.title ?? nextFields.name ?? nextFields.client_name ?? id)
  nextFields.title = title

  snapshot.records[index] = {
    ...current,
    revision: crypto.randomUUID(),
    title,
    date: dateFromFields(nextFields),
    status: String(nextFields.status ?? nextFields.invoice_status ?? nextFields.conclusion ?? ''),
    fields: nextFields,
    body,
  }
  appendLinkedCalendarEvents(snapshot, moduleKey, id, title, nextFields)
  saveDemo(snapshot)
  return snapshot
}

// DEPRECATED: not currently used; superseded by analyzeClientConflicts.
export const runConflictCheck = async (
  snapshot: WorkspaceSnapshot,
  terms: string[],
): Promise<ConflictHit[]> => {
  if (isTauri()) {
    return invoke<ConflictHit[]>('run_conflict_check', {
      records: snapshot.records,
      terms,
    })
  }
  return localConflictCheck(snapshot.records, terms)
}

// DEPRECATED: not currently used; superseded by analyzeClientConflicts.
export const localConflictCheck = (records: RecordSummary[], terms: string[]): ConflictHit[] => {
  const normalized = terms
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => item.toLowerCase())

  const hits: ConflictHit[] = []

  for (const record of records) {
    for (const [key, value] of Object.entries(record.fields)) {
      const text = String(value ?? '').toLowerCase()
      const matched = normalized.find((term) => term.length >= 2 && text.includes(term))
      if (matched) {
        hits.push({
          id: record.id,
          module: record.module,
          title: record.title,
          matchedField: key,
          matchedValue: String(value),
          reason: `字段"${key}"包含"${matched}"`,
        })
        break
      }
    }
  }

  return hits
}

export async function deleteRecord(base: WorkspaceSnapshot, recordPath: string, expectedRevision?: string) {
  const { workspacePath } = base
  if (isTauri()) {
    return mergeChanges(base, await invoke<RecordChanges>('delete_record', { workspacePath, recordPath, expectedRevision }))
  }
  const snapshot = loadDemo(workspacePath)
  const selected = snapshot.records.find(item => item.path === recordPath)
  if (!selected) throw new Error('记录已不存在')
  if (expectedRevision && selected.revision !== expectedRevision) throw new Error('记录已变化，请重读后再删除。')
  if (selected.module === 'service_contract') {
    const linked = snapshot.records.filter(r => r.module === 'invoice' && (r.fields.contract_id
      ? r.fields.contract_id === selected.id : r.fields.contract_title === selected.title))
    if (linked.length) throw new Error('请先解除或更换下列开票记录的合同关联：' +
      linked.map(r => r.id + ' ' + r.title).join('、'))
  }
  const removed = snapshot.records.filter(r => r === selected || r.fields.source_record_id === selected.id)
  const trashId = crypto.randomUUID()
  localStorage.setItem('legalbiz-trash:' + workspacePath + ':' + trashId, JSON.stringify(removed))
  snapshot.records = snapshot.records.filter(r => !removed.includes(r))
  saveDemo(snapshot)
  return { ...snapshot, trashId }
}

export async function restoreRecord(base: WorkspaceSnapshot, trashId: string) {
  const { workspacePath } = base
  if (isTauri()) {
    return mergeChanges(base, await invoke<RecordChanges>('restore_record', { workspacePath, trashId }))
  }
  const key = 'legalbiz-trash:' + workspacePath + ':' + trashId
  const content = localStorage.getItem(key)
  if (!content) throw new Error('记录已恢复或不存在')
  const restored: RecordSummary[] = JSON.parse(content)
  const snapshot = loadDemo(workspacePath)
  if (restored.some(r => snapshot.records.some(item => item.id === r.id))) throw new Error('编号已存在，无法恢复')
  snapshot.records.unshift(...restored)
  saveDemo(snapshot)
  localStorage.removeItem(key)
  return snapshot
}

export const generateLedgerSnapshot = async (
  workspacePath: string,
  month: string,
  ledgerType: ModuleKey,
  records: RecordSummary[],
): Promise<string> => {
  if (isTauri()) {
    return invoke<string>('generate_ledger_snapshot', {
      workspacePath,
      month,
      ledgerType,
    })
  }

  const rows = records.filter((item) => item.module === ledgerType && item.date?.startsWith(month))
  return `demo://ledgers/${month}-${ledgerType}.md (${rows.length} 条)`
}

export interface TrashEntry {
  trashId: string
  title: string
  id: string
}

export async function listTrash(workspacePath: string): Promise<TrashEntry[]> {
  if (isTauri()) return invoke('list_trash', { workspacePath })
  const prefix = 'legalbiz-trash:' + workspacePath + ':'
  return Object.keys(localStorage).filter(key => key.startsWith(prefix)).map(key => {
    const records = JSON.parse(localStorage.getItem(key)!) as RecordSummary[]
    const main = records.find(item => !item.fields.source_record_id) ?? records[0]
    return { id: main.id, title: main.title, trashId: key.slice(prefix.length) }
  })
}
