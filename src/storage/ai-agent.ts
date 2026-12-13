import { invoke } from '@tauri-apps/api/core'
import type { RecordSummary, WorkspaceSnapshot } from '../domain'
import { isTauri } from './app-state'
import { saveDemo } from './workspace'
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
  recordId: string
  title: string
  changes: PendingChange[]
  bodyAppend: string
}

export interface AgentTurn {
  status: 'completed' | 'awaiting_confirmation'
  content: string
  proposal: Proposal | null
  changes: RecordChanges | null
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
function proposalFromTool(tool: ToolCallPayload, records: RecordSummary[]): Proposal | null {
  const recordId = String(tool.arguments?.record_id ?? '')
  if (!recordId) return null
  const record = records.find(item => item.id === recordId)
  return {
    recordId,
    title: record?.title ?? '',
    changes: (tool.arguments?.field_changes ?? [])
      .filter(change => change.field_key)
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
    return { sessionId: started.sessionId, skillsLoaded: started.skillsLoaded }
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
    const result = await invoke<{
      status: string
      content: string | null
      pendingActions?: ToolCallPayload[]
    }>('agent_session_send', { sessionId: handle.sessionId, content: message })
    const proposalTool = (result.pendingActions ?? []).find(action => action.name === 'propose_record_changes')
    return {
      status: result.status === 'awaiting_confirmation' ? 'awaiting_confirmation' : 'completed',
      content: result.content ?? '',
      proposal: proposalTool ? proposalFromTool(proposalTool, records) : null,
      changes: null,
    }
  }
  return demoTurn(handle, message, records)
}

export async function confirmSession(
  handle: SessionHandle,
  confirmed: boolean,
  workspacePath: string,
  records: RecordSummary[],
): Promise<AgentTurn> {
  if (isTauri()) {
    const result = await invoke<{ status: string; content: string | null }>('agent_session_confirm', {
      sessionId: handle.sessionId,
      confirmed,
    })
    return {
      status: result.status === 'awaiting_confirmation' ? 'awaiting_confirmation' : 'completed',
      content: result.content ?? '',
      proposal: null,
      changes: null,
    }
  }
  return demoConfirm(handle, confirmed, workspacePath, records)
}

export async function endSession(handle: SessionHandle): Promise<void> {
  if (isTauri()) {
    try { await invoke('agent_session_end', { sessionId: handle.sessionId }) } catch { /* 会话可能已结束 */ }
    return
  }
  demoState.delete(handle.sessionId)
}

// ---------------------------------------------------------------------------
// 演示模式：不接模型，模拟「提案 → 确认写入」的完整回路
// ---------------------------------------------------------------------------

const demoState = new Map<string, Proposal>()

const isCase = (record: RecordSummary) => record.module === 'litigation' || record.module === 'non_litigation'

function demoTurn(handle: SessionHandle, message: string, records: RecordSummary[]): AgentTurn {
  const target = records.find(record => record.path === handle.projectPath && isCase(record))
    ?? records.find(isCase)
  const looksLikeUpdate = /更新|记一下|改成|改到|开庭|沟通|任务|状态/.test(message)
  if (!target || !looksLikeUpdate) {
    return {
      status: 'completed',
      content: '这是浏览器演示模式，没有连接模型。在桌面应用里配置 AI 后，这里可以更新台账、总结案情、起草文书。打开「技能」页可以看到预置的能力。',
      proposal: null,
      changes: null,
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
    title: target.title,
    changes,
    bodyAppend: `助手（演示）记录：${message}`,
  }
  demoState.set(handle.sessionId, proposal)
  return {
    status: 'awaiting_confirmation',
    content: `好的，我按你的意思拟了一版台账改动（写入「${target.title}」），确认后生效。`,
    proposal,
    changes: null,
  }
}

async function demoConfirm(
  handle: SessionHandle,
  confirmed: boolean,
  workspacePath: string,
  records: RecordSummary[],
): Promise<AgentTurn> {
  const proposal = demoState.get(handle.sessionId) ?? null
  demoState.delete(handle.sessionId)
  if (!confirmed || !proposal) {
    return { status: 'completed', content: '好的，这次不写入。需要调整请直接告诉我。', proposal: null, changes: null }
  }
  const target = records.find(record => record.id === proposal.recordId && isCase(record))
  if (!target) throw new Error('演示工作区里没有可写入的项目。')
  const fields = { ...target.fields }
  for (const change of proposal.changes) fields[change.field] = change.to
  const base = { workspacePath } as WorkspaceSnapshot
  const snapshot = await updateRecord(
    base,
    target.path ?? '', target.module, fields,
    (target.body ?? '') + `\n\n## 助手记录 ${localIsoDate(new Date())}\n\n${proposal.bodyAppend}\n`,
    target.revision,
  )
  saveDemo(snapshot)
  return {
    status: 'completed',
    content: `已写入 ${target.id}（演示模式）。`,
    proposal: null,
    changes: { upserted: snapshot.records, removed: [], diagnostics: [] },
  }
}
