import { invoke } from '@tauri-apps/api/core'
import type { RecordSummary } from '../domain'
import { isTauri, safeParse } from './app-state'
import { demoId, loadDemo, saveDemo } from './workspace'
import { localIsoDate } from '../shared/date'
import type { RecordChanges } from './changes'

export type ProjectModule = 'litigation' | 'non_litigation'

export interface FolderInfo {
  dir: string
  name: string
  insideWorkspace: boolean
  standardLocation: boolean
  hasIndex: boolean
  indexState: 'none' | 'ready' | 'needs_fields' | 'invalid'
  existingRecord: string | null
  existingLink: string | null
  childFolders: number
  fileCount: number
}

export interface ProjectResult {
  outcome: 'created' | 'adopted' | 'ready' | 'exists'
  path: string
  dir: string
  linked: boolean
  undoToken?: string | null
}

export interface AddProjectResult {
  items: ProjectResult[]
  skipped?: string[]
  changes: RecordChanges
}

export interface ProjectLinkInfo {
  id: string
  dir: string
  module: ProjectModule
  name: string
  addedAt: string
  missing: boolean
}

export interface ProjectFileEntry {
  name: string
  path: string
  isDir: boolean
  size: number
  modified: number
  extension: string
}

// ---------------------------------------------------------------------------
// 浏览器演示模式：登记表放在 localStorage，记录路径同样用 `@id/index.md`
// ---------------------------------------------------------------------------

interface DemoRegistry {
  nextId: number
  links: Array<{ id: string; dir: string; module: ProjectModule; name: string; addedAt: string }>
}

const registryKey = (workspacePath: string) => 'legalbiz-demo-projects:' + workspacePath

const loadRegistry = (workspacePath: string): DemoRegistry =>
  safeParse<DemoRegistry>(localStorage.getItem(registryKey(workspacePath)), { nextId: 0, links: [] })

const saveRegistry = (workspacePath: string, registry: DemoRegistry) => {
  localStorage.setItem(registryKey(workspacePath), JSON.stringify(registry))
}

const recordKey = (linkId: string) => `@${linkId}/index.md`

const demoChanges = (): RecordChanges => ({ upserted: [], removed: [], diagnostics: [] })

function demoRecordFor(workspacePath: string, link: DemoRegistry['links'][number], title: string): RecordSummary {
  const today = localIsoDate(new Date())
  const prefix = link.module === 'litigation' ? 'LIT' : 'NON'
  const snapshot = loadDemo(workspacePath)
  const id = demoId(snapshot, prefix, today.slice(0, 4))
  const fields: Record<string, unknown> = {
    id,
    module: link.module,
    title,
    status: link.module === 'litigation' ? '评估中' : '待处理',
    client_name: '',
  }
  if (link.module === 'litigation') fields.opened_at = today
  else fields.received_at = today
  return {
    id,
    module: link.module,
    title,
    status: String(fields.status),
    date: today,
    path: recordKey(link.id),
    fields,
    body: link.module === 'litigation'
      ? `# ${title}\n\n## 案件摘要\n\n暂无补充说明。\n`
      : '',
  }
}

function demoApply(workspacePath: string, changes: RecordChanges) {
  const snapshot = loadDemo(workspacePath)
  const changed = new Set([...changes.removed, ...changes.upserted.map(record => record.id)])
  snapshot.records = snapshot.records.filter(record => !changed.has(record.id))
  snapshot.records.push(...changes.upserted)
  snapshot.records.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''))
  saveDemo(snapshot)
}

// ---------------------------------------------------------------------------
// 查看与添加
// ---------------------------------------------------------------------------

export async function inspectProjectFolder(workspacePath: string, dir: string): Promise<FolderInfo> {
  if (isTauri()) {
    return invoke<FolderInfo>('inspect_project_folder', { workspacePath, dir })
  }
  const registry = loadRegistry(workspacePath)
  const link = registry.links.find(item => item.dir === dir)
  const key = link ? recordKey(link.id) : null
  const snapshot = loadDemo(workspacePath)
  const record = key ? snapshot.records.find(item => item.path === key) : undefined
  const name = dir.split('/').filter(Boolean).pop() ?? '未命名项目'
  return {
    dir,
    name,
    insideWorkspace: false,
    standardLocation: false,
    hasIndex: Boolean(record),
    indexState: record ? 'ready' : 'none',
    existingRecord: record?.path ?? null,
    existingLink: link?.id ?? null,
    childFolders: 0,
    fileCount: 0,
  }
}

export async function addProjectFolder(
  workspacePath: string,
  dir: string,
  module: ProjectModule,
  scope?: 'children',
): Promise<AddProjectResult> {
  if (isTauri()) {
    return invoke<AddProjectResult>('add_project_folder', {
      workspacePath, dir, module, scope: scope ?? null,
    })
  }
  const registry = loadRegistry(workspacePath)
  const existing = registry.links.find(item => item.dir === dir)
  if (existing) {
    const snapshot = loadDemo(workspacePath)
    const record = snapshot.records.find(item => item.path === recordKey(existing.id))
    return {
      items: [{
        outcome: record ? 'exists' : 'ready',
        path: record?.path ?? recordKey(existing.id),
        dir,
        linked: true,
        undoToken: null,
      }],
      skipped: [],
      changes: demoChanges(),
    }
  }
  registry.nextId += 1
  const link = {
    id: `p${registry.nextId}`,
    dir,
    module,
    name: dir.split('/').filter(Boolean).pop() ?? '未命名项目',
    addedAt: new Date().toISOString().slice(0, 19),
  }
  registry.links.push(link)
  saveRegistry(workspacePath, registry)
  const record = demoRecordFor(workspacePath, link, link.name)
  const changes = { ...demoChanges(), upserted: [record] }
  demoApply(workspacePath, changes)
  return {
    items: [{ outcome: 'created', path: record.path ?? recordKey(link.id), dir, linked: true, undoToken: `demo-${link.id}` }],
    skipped: [],
    changes,
  }
}

export async function createProjectFolder(
  workspacePath: string,
  parentDir: string,
  name: string,
  module: ProjectModule,
): Promise<AddProjectResult> {
  if (isTauri()) {
    return invoke<AddProjectResult>('create_project_folder', {
      workspacePath, parentDir, name, module,
    })
  }
  const dir = `${parentDir.replace(/\/+$/, '')}/${name}`
  const result = await addProjectFolder(workspacePath, dir, module)
  return { ...result, items: result.items.map(item => ({ ...item, path: item.path || dir })) }
}

// ---------------------------------------------------------------------------
// 链接管理
// ---------------------------------------------------------------------------

export async function listProjectLinks(workspacePath: string): Promise<ProjectLinkInfo[]> {
  if (isTauri()) {
    return invoke<ProjectLinkInfo[]>('list_project_links', { workspacePath })
  }
  return loadRegistry(workspacePath).links.map(link => ({
    id: link.id,
    dir: link.dir,
    module: link.module,
    name: link.name,
    addedAt: link.addedAt,
    missing: false,
  }))
}

export async function removeProjectLink(workspacePath: string, linkId: string): Promise<RecordChanges> {
  if (isTauri()) {
    return invoke<RecordChanges>('remove_project_link', { workspacePath, linkId })
  }
  const registry = loadRegistry(workspacePath)
  registry.links = registry.links.filter(link => link.id !== linkId)
  saveRegistry(workspacePath, registry)
  const snapshot = loadDemo(workspacePath)
  const target = snapshot.records.find(record => record.path === recordKey(linkId))
  const removed = target
    ? [target.id, ...snapshot.records.filter(r => r.fields.source_record_id === target.id).map(r => r.id)]
    : []
  saveDemo(snapshot)
  return { upserted: [], removed, diagnostics: [] }
}

export async function relocateProjectLink(workspacePath: string, linkId: string, newDir: string): Promise<void> {
  if (isTauri()) {
    return invoke<void>('relocate_project_link', { workspacePath, linkId, newDir })
  }
  const registry = loadRegistry(workspacePath)
  const link = registry.links.find(item => item.id === linkId)
  if (!link) throw new Error(`项目链接 ${linkId} 不存在。`)
  link.dir = newDir
  link.name = newDir.split('/').filter(Boolean).pop() ?? link.name
  saveRegistry(workspacePath, registry)
}

export async function undoProjectAction(workspacePath: string, token: string): Promise<RecordChanges> {
  if (isTauri()) {
    return invoke<RecordChanges>('undo_project_action', { workspacePath, token })
  }
  // 演示模式按 token 里记录的链接号回滚。
  const registry = loadRegistry(workspacePath)
  const match = /^demo-(p\d+)$/.exec(token)
  if (!match) throw new Error('撤销凭证不存在或已使用。')
  const linkId = match[1]
  registry.links = registry.links.filter(link => link.id !== linkId)
  saveRegistry(workspacePath, registry)
  const snapshot = loadDemo(workspacePath)
  const target = snapshot.records.find(record => record.path === recordKey(linkId))
  const removed = target
    ? [target.id, ...snapshot.records.filter(r => r.fields.source_record_id === target.id).map(r => r.id)]
    : []
  snapshot.records = snapshot.records.filter(record => !target || (record !== target && record.fields.source_record_id !== target.id))
  saveDemo(snapshot)
  return { upserted: [], removed, diagnostics: [] }
}

export interface ProjectFiles {
  caseRoot: string
  entries: ProjectFileEntry[]
}

export async function listProjectFiles(workspacePath: string, recordPath: string): Promise<ProjectFiles> {
  if (isTauri()) {
    return invoke<ProjectFiles>('list_project_files', { workspacePath, recordPath })
  }
  return { caseRoot: '', entries: [] }
}

export const moduleLabel = (module: ProjectModule) => (module === 'litigation' ? '诉讼' : '非诉')

// ---------------------------------------------------------------------------
// 自动建档与档案模板
// ---------------------------------------------------------------------------

export interface AutoEnsureResult {
  ensured: string[]
  undoToken: string | null
  changes: RecordChanges
}

export const DEFAULT_INDEX_TEMPLATE = '（办案记录：按时间倒序追加，最新的写在最上面。）\n'

export async function autoEnsureProjectIndexes(workspacePath: string): Promise<AutoEnsureResult> {
  if (isTauri()) {
    return invoke<AutoEnsureResult>('auto_ensure_project_indexes', { workspacePath })
  }
  // 浏览器演示模式没有真实文件夹可扫。
  return { ensured: [], undoToken: null, changes: demoChanges() }
}

const templateKey = (workspacePath: string) => 'legalbiz-demo-template:' + workspacePath

export async function readIndexTemplate(workspacePath: string): Promise<string> {
  if (isTauri()) {
    return invoke<string>('read_index_template', { workspacePath })
  }
  return localStorage.getItem(templateKey(workspacePath)) ?? DEFAULT_INDEX_TEMPLATE
}

export async function saveIndexTemplate(workspacePath: string, content: string): Promise<void> {
  if (isTauri()) {
    return invoke<void>('save_index_template', { workspacePath, content })
  }
  localStorage.setItem(templateKey(workspacePath), content)
}

export async function resetIndexTemplate(workspacePath: string): Promise<void> {
  if (isTauri()) {
    return invoke<void>('reset_index_template', { workspacePath })
  }
  localStorage.removeItem(templateKey(workspacePath))
}
