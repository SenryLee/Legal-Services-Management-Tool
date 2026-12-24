import { readTemplateMetadata } from './drafting'
import { asMetadata, recommend } from './library'
import { context, type Conditions, type TemplateRef } from '../shared/routing'
import { invoke } from '@tauri-apps/api/core'
import type { RecordSummary } from '../domain'
import { isTauri } from './app-state'
import { loadDemo, saveDemo } from './workspace'
import { localIsoDate } from '../shared/date'
import type { RecordChanges } from './changes'
import { updateRecord } from './records'
import { textValue } from '../shared/utils'

/** 会话式助手：状态放在 Rust，前端只持会话号。 */

export interface PendingChange {
  field: string
  from: string
  to: string
  reason: string
}

export interface Proposal {
  revision?: string
  read?: string
  templateRequest?: Conditions
  recordId: string
  title: string
  changes: PendingChange[]
  bodyAppend: string
}

export interface AgentTurn {
  content: string
  batch: string
  proposals: Proposal[]
}

export interface Outcome {
  templates?: TemplateRef[]
  message: string
  written: boolean
  undo?: string
}

export interface SessionHandle {
  sessionId: string
  skillsLoaded: string[]
  /** 演示模式用：会话绑定的项目，生成提案时优先写这个项目。 */
  projectPath?: string
}

interface ToolCallPayload {
  name: string
  arguments: {
    record_id?: string
    field_changes?: Array<{ field_key?: string; value?: string; reason?: string }>
    body_append?: string
  }
}

/** 待确认的提案工具参数 → 确认卡片用的结构（旧值从当前记录回填）。 */
function proposalFromTool(tool: ToolCallPayload, records: RecordSummary[]): Proposal {
  if (tool.name === 'resolve_templates') {
    return { recordId:'', title:'查找适用模板，发送文种、候选名称、版本与字段名', read: JSON.stringify(tool.arguments),
      templateRequest: tool.arguments as Conditions, changes:[], bodyAppend:'' }
  }
  if (tool.name !== 'propose_record_changes') {
    const reads: Record<string, string> = { search_records: '检索台账', list_dir: '列出目录', stat_file: '查看文件信息', read_document: '读取文件', get_case_context: '读取项目档案' }
    return { recordId: '', title: reads[tool.name] ?? '不支持的操作', read: JSON.stringify(tool.arguments), changes: [], bodyAppend: '' }
  }
  const recordId = String(tool.arguments?.record_id ?? '')
  const matches = records.filter(item => item.id === recordId)
  const record = matches.length === 1 ? matches[0] : undefined
  return {
    recordId, revision: record?.revision,
    title: record?.title ?? '',
    changes: (Array.isArray(tool.arguments?.field_changes) ? tool.arguments.field_changes : [])
      .filter(change => change?.field_key)
      .map(change => ({
        field: String(change.field_key),
        from: record ? textValue(record.fields[String(change.field_key)]) : '',
        to: String(change.value ?? ''),
        reason: String(change.reason ?? ''),
      })),
    bodyAppend: String(tool.arguments?.body_append ?? ''),
  }
}

export async function startSession(options: {
  workspacePath: string
  projectPath?: string
  selectedSkills?: string[]
}): Promise<SessionHandle> {
  if (isTauri()) {
    const started = await invoke<{ sessionId: string; skillsLoaded: string[] }>('agent_session_start', {
      workspaceRoot: options.workspacePath,
      projectPath: options.projectPath ?? null,
      selectedSkills: options.selectedSkills ?? [],
    })
    return { sessionId: started.sessionId, skillsLoaded: started.skillsLoaded, projectPath: options.projectPath }
  }
  return {
    sessionId: 'demo-' + crypto.randomUUID(),
    skillsLoaded: options.selectedSkills ?? [],
    projectPath: options.projectPath,
  }
}

export async function sendSessionMessage(
  handle: SessionHandle,
  message: string,
  records: RecordSummary[],
): Promise<AgentTurn> {
  if (isTauri()) {
    const result = await invoke<{ batch: string; content: string | null; pendingActions: ToolCallPayload[] }>(
      'agent_session_send', { sessionId: handle.sessionId, content: message })
    return { batch: result.batch, content: result.content ?? '', proposals: result.pendingActions.map(t => proposalFromTool(t, records)) }
  }
  return demoTurn(handle, message, records)
}

export async function confirmSession(handle: SessionHandle, turn: AgentTurn, indices: number[],
  workspacePath: string, records: RecordSummary[]): Promise<{ outcomes: Outcome[]; changes?: RecordChanges }> {
  if (isTauri()) {
    const approved = []
    const links = new Map<number, TemplateRef[]>()
    for (const index of indices) {
      const { revision, templateRequest } = turn.proposals[index]
      if (!templateRequest) { approved.push({ index, revision }); continue }
      const project = records.find(r => r.path && r.path === handle.projectPath)
      if (handle.projectPath && !project) throw Error('项目已变更，请重新打开。')
      const request = { ...templateRequest }
      const fields = context('', project)
      const conflict = (['cause','stage','role'] as const).some(key => fields[key] && request[key] && request[key] !== fields[key])
      for (const k of ['cause','stage','role'] as const) if (fields[k]) request[k] = fields[k]
      const found = conflict ? { missing:['请求条件与项目不一致，请核对'], groups:[] } : await recommend(workspacePath, request, project, '', true)
      const variables = new Map<string,string>()
      for (const g of found.groups) for (const t of g.items.slice(0,5)) {
        const metadata = t.item ? await readTemplateMetadata(workspacePath,t.item) : asMetadata(t)
        variables.set(t.id, metadata.variables.map(v => v.label).join('、') || '仅模板副本')
      }
      const templates = found.missing.length ? '待确认 ' + found.missing.join('、') : found.groups.map(g =>
        (g.items.length === 1 ? '匹配 ' : '请用户选择 ') + g.items.slice(0,5).map(t =>
          [g.items.length > 1 && g.selected === t ? '建议核对 ' + t.title : t.title, t.purpose, t.id, t.version.slice(0,12), variables.get(t.id)].join(' · ')
        ).join(' / ')).join('；') || '缺适用模板，请用户提供，禁止自行替换。'
      if (new TextEncoder().encode(templates).length <= 32000) {
        links.set(index, found.groups.flatMap(g => g.items.slice(0,5).map(({ id, title, version }) => ({ id, title, version }))))
      }
      approved.push({ index, templates })
    }
    const outcomes = await invoke<Outcome[]>('agent_session_confirm', { sessionId: handle.sessionId, batch: turn.batch, approved })
    return { outcomes: outcomes.map((o, index) => ({ ...o, templates: links.get(index) })) }
  }
  return demoConfirm(handle, indices.includes(0), workspacePath, records)
}

export async function undoAssistant(workspacePath: string, token: string): Promise<RecordChanges> {
  if (isTauri()) return invoke<RecordChanges>('undo_assistant', { workspacePath, token })
  const receipt = demoUndo.get(token)
  if (!receipt || receipt.workspace !== workspacePath) throw new Error('撤销凭证已失效。')
  const snapshot = loadDemo(workspacePath)
  const current = snapshot.records.filter(r => belongsTo(r, receipt.id))
  if (JSON.stringify(current) !== receipt.after) throw new Error('记录已变化，不能覆盖后续编辑。')
  const remaining = snapshot.records.filter(r => !belongsTo(r, receipt.id))
  snapshot.records = [...receipt.before, ...remaining]
  saveDemo(snapshot)
  demoUndo.delete(token)
  return { upserted: receipt.before, removed: current.map(r => r.id), diagnostics: snapshot.diagnostics }
}

export async function endSession(handle: SessionHandle): Promise<void> {
  if (isTauri()) {
    try { await invoke('agent_session_end', { sessionId: handle.sessionId }) } catch { /* 会话可能已结束 */ }
    return
  }
  demoState.delete(handle.sessionId)
  for (const token of demoUndo.keys()) if (token.startsWith(handle.sessionId + ':')) demoUndo.delete(token)
}

// ---------------------------------------------------------------------------
// 演示模式：不接模型，模拟「提案 → 确认写入」的完整回路
// ---------------------------------------------------------------------------

const demoState = new Map<string, Proposal>()
const demoUndo = new Map<string, { workspace: string; id: string; before: RecordSummary[]; after: string }>()
const belongsTo = (record: RecordSummary, id: string) => record.id === id || record.fields.source_record_id === id

const isCase = (record: RecordSummary) => record.module === 'litigation' || record.module === 'non_litigation'

function demoTurn(handle: SessionHandle, message: string, records: RecordSummary[]): AgentTurn {
  const target = records.find(record => record.path === handle.projectPath && isCase(record))
    ?? (handle.projectPath ? undefined : records.find(isCase))
  const looksLikeUpdate = /更新|记一下|改成|改到|开庭|沟通|任务|状态/.test(message)
  if (!target || !looksLikeUpdate) {
    return {
      batch: '',
      content: '这是浏览器演示模式，没有连接模型。在桌面应用里配置 AI 后，这里可以更新台账、总结案情、起草文书。打开「技能」页可以看到预置的能力。',
      proposals: [],
    }
  }
  const changes = [
    { field: 'next_task', from: textValue(target.fields.next_task), to: message.slice(0, 24), reason: '来自指令的转述' },
  ]
  if (textValue(target.fields.status) !== '办理中') {
    changes.push({ field: 'status', from: textValue(target.fields.status), to: '办理中', reason: '有新的任务安排' })
  }
  const proposal: Proposal = {
    recordId: target.id,
    revision: target.revision,
    title: target.title,
    changes,
    bodyAppend: `助手（演示）记录：${message}`,
  }
  demoState.set(handle.sessionId, proposal)
  return {
    batch: handle.sessionId,
    content: `好的，我按你的意思拟了一版台账改动（写入「${target.title}」），确认后生效。`,
    proposals: [proposal],
  }
}

async function demoConfirm(
  handle: SessionHandle,
  confirmed: boolean,
  workspacePath: string,
  records: RecordSummary[],
) {
  const proposal = demoState.get(handle.sessionId) ?? null
  demoState.delete(handle.sessionId)
  if (!confirmed || !proposal) {
    return { outcomes: [{ message: '已取消。', written: false }] }
  }
  const matches = records.filter(record => record.id === proposal.recordId && isCase(record))
  const target = matches.length === 1 ? matches[0] : undefined
  if (!target || target.revision !== proposal.revision) {
    return { outcomes: [{ message: '档案已变化或编号不唯一，请重新提案。', written: false }] }
  }
  const fields = { ...target.fields }
  for (const change of proposal.changes) fields[change.field] = change.to
  const base = loadDemo(workspacePath)
  const before = base.records.filter(r => belongsTo(r, target.id))
  const snapshot = await updateRecord(
    base,
    target.path ?? '', target.module, fields,
    (target.body ?? '') + `\n\n## 助手记录 ${localIsoDate(new Date())}\n\n${proposal.bodyAppend}\n`,
    target.revision,
  )
  const undo = handle.sessionId + ':' + crypto.randomUUID()
  const after = JSON.stringify(snapshot.records.filter(r => belongsTo(r, target.id)))
  demoUndo.set(undo, { workspace: workspacePath, id: target.id, before, after })
  return {
    outcomes: [{ message: `已写入 ${target.id}（演示模式）。`, written: true, undo }],
    changes: { upserted: snapshot.records, removed: [], diagnostics: [] },
  }
}
