import { invoke } from '@tauri-apps/api/core'
import type { AISettings } from '../domain'
import { confirmAiRequest, loadAiSettings } from './ai'

/** AI chat message (mirrors Rust ChatMessage). */
export interface ChatMessage {
  role: string
  content: string
  toolCalls?: ToolCall[]
  toolCallId?: string
  name?: string
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export interface ToolCall {
  id: string
  name: string
  arguments: Record<string, unknown>
}

export interface AgentChatResult {
  content: string | null
  toolCalls: ToolCall[]
  provider: string
  model: string
  latencyMs: number
  finishReason: string
}

export interface AgentState {
  messages: Array<{ role: string; content: string }>
  workspaceRoot: string
  tools: ToolDefinition[]
  stepCount: number
  maxSteps: number
  requireConfirmation: boolean
  pendingActions: ToolCall[]
}

export interface AgentRunResult {
  content: string | null
  toolCalls: ToolCall[]
  status: 'completed' | 'awaiting_confirmation' | 'error'
  confirmationRequired: boolean
  pendingActions: ToolCall[]
  stepCount: number
  agentState: AgentState
}

export interface ArchiveAction {
  kind: 'move' | 'rename' | 'skip'
  source: string
  targetDir: string
  suggestedName: string
  reasoning: string
}

export interface ArchiveScanResult {
  caseId: string
  plan: ArchiveAction[]
  summary: string
  totalFiles: number
  classifiedCount: number
  unclassifiedCount: number
}

export interface ArchiveExecuteResult {
  executed: number
  skipped: number
  log: string
}

// ---------------------------------------------------------------------------
// Agent Chat (single-turn with tools)
// ---------------------------------------------------------------------------

export async function aiAgentChat(
  settings: AISettings,
  messages: ChatMessage[],
  tools: ToolDefinition[],
  toolChoice?: string,
): Promise<AgentChatResult> {
  await confirmAiRequest(settings, '将发送对话历史、工具定义和本次指令。')
  return invoke<AgentChatResult>('ai_agent_chat', {
    settings: { ...settings, apiKey: '' },
    messages,
    tools,
    toolChoice: toolChoice ?? null,
  })
}

// ---------------------------------------------------------------------------
// Agent Run (full ReAct loop)
// ---------------------------------------------------------------------------

export async function runAgent(
  workspaceRoot: string,
  messages: ChatMessage[],
  tools: ToolDefinition[],
  options?: {
    systemPrompt?: string
    maxSteps?: number
    requireConfirmation?: boolean
  },
): Promise<AgentRunResult> {
  await confirmAiRequest(await loadAiSettings(), '将发送对话、工具定义及本次任务中获准读取的内容。')
  return invoke<AgentRunResult>('ai_agent_run', {
    workspaceRoot,
    messages,
    tools,
    systemPrompt: options?.systemPrompt ?? null,
    maxSteps: options?.maxSteps ?? 20,
    requireConfirmation: options?.requireConfirmation ?? true,
  })
}

export async function confirmAgentActions(
  agentState: AgentState,
  confirmed: boolean,
): Promise<AgentRunResult> {
  return invoke<AgentRunResult>('ai_agent_confirm', {
    agentState,
    confirmed,
  })
}

// ---------------------------------------------------------------------------
// Archive Agent
// ---------------------------------------------------------------------------

export async function scanAndArchive(
  workspaceRoot: string,
  caseRoot: string,
  moduleType: 'litigation' | 'non_litigation',
): Promise<ArchiveScanResult> {
  await confirmAiRequest(await loadAiSettings(), `将读取案件目录「${caseRoot}」并发送案件信息、文件名及文件内容摘要。`)
  return invoke<ArchiveScanResult>('ai_archive_scan', {
    workspaceRoot,
    caseRoot,
    moduleType,
  })
}

export async function executeArchivePlan(
  workspaceRoot: string,
  caseRoot: string,
  actions: ArchiveAction[],
): Promise<ArchiveExecuteResult> {
  return invoke<ArchiveExecuteResult>('ai_archive_execute', {
    workspaceRoot,
    caseRoot,
    actions,
  })
}

// ---------------------------------------------------------------------------
// Tool commands (direct invocation)
// ---------------------------------------------------------------------------

export async function agentListDir(
  workspaceRoot: string,
  relativePath: string,
): Promise<string> {
  return invoke<string>('agent_list_dir', {
    workspaceRoot,
    relativePath,
  })
}

export async function agentReadDocument(
  workspaceRoot: string,
  relativePath: string,
): Promise<string> {
  return invoke<string>('agent_read_document', {
    workspaceRoot,
    relativePath,
  })
}

export async function agentStatFile(
  workspaceRoot: string,
  relativePath: string,
): Promise<string> {
  return invoke<string>('agent_stat_file', {
    workspaceRoot,
    relativePath,
  })
}

export async function agentMoveFile(
  workspaceRoot: string,
  source: string,
  dest: string,
): Promise<string> {
  return invoke<string>('agent_move_file', {
    workspaceRoot,
    source,
    dest,
  })
}

export async function agentGetCaseContext(
  workspaceRoot: string,
  caseId: string,
): Promise<string> {
  return invoke<string>('agent_get_case_context', {
    workspaceRoot,
    caseId,
  })
}

export async function agentSearchRecords(
  workspaceRoot: string,
  query: string,
  moduleFilter?: string,
): Promise<string> {
  return invoke<string>('agent_search_records', {
    workspaceRoot,
    query,
    moduleFilter: moduleFilter ?? null,
  })
}

export async function agentUpdateRecordField(
  workspaceRoot: string,
  recordId: string,
  fieldKey: string,
  fieldValue: string,
): Promise<string> {
  return invoke<string>('agent_update_record_field', {
    workspaceRoot,
    recordId,
    fieldKey,
    fieldValue,
  })
}
