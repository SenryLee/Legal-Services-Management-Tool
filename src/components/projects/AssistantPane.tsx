import { useEffect, useRef, useState } from 'react'
import { Bot, Check, Loader2, Send, Settings2, X } from 'lucide-react'
import type { RecordSummary } from '../../domain'
import { isTauri } from '../../storage/app-state'
import {
  confirmSession, endSession, sendSessionMessage, startSession,
  type Proposal, type SessionHandle,
} from '../../storage/ai-agent'
import type { RecordChanges } from '../../storage/changes'
import { friendlyError } from '../../shared/utils'

interface ChatEntry {
  role: 'user' | 'assistant'
  content: string
}

export default function AssistantPane({
  workspacePath, records, projectPath, selectedSkills, seedMessage,
  aiReady, onConfigureAi, onChanges, onRefresh, setStatus, className,
}: {
  workspacePath: string
  records: RecordSummary[]
  projectPath?: string
  selectedSkills?: string[]
  seedMessage?: string
  aiReady: boolean
  onConfigureAi: () => void
  onChanges?: (changes: RecordChanges) => void
  onRefresh: () => void | Promise<void>
  setStatus: (status: string) => void
  className?: string
}) {
  const [handle, setHandle] = useState<SessionHandle | null>(null)
  const [entries, setEntries] = useState<ChatEntry[]>([])
  const [proposal, setProposal] = useState<Proposal | null>(null)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const logRef = useRef<HTMLDivElement>(null)
  const handleRef = useRef<SessionHandle | null>(null)
  const seededRef = useRef<string | null>(null)
  const chatReady = !isTauri() || aiReady

  useEffect(() => {
    handleRef.current = handle
  }, [handle])

  // 卸载时结束会话。
  useEffect(() => () => {
    const current = handleRef.current
    if (current) void endSession(current)
  }, [])

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight
  }, [entries, proposal, busy])

  const ensureSession = async (): Promise<SessionHandle | null> => {
    if (handleRef.current) return handleRef.current
    const started = await startSession({ workspacePath, projectPath, selectedSkills })
    handleRef.current = started
    setHandle(started)
    return started
  }

  const send = async (message: string) => {
    const text = message.trim()
    if (!text || busy) return
    setEntries(current => [...current, { role: 'user', content: text }])
    setDraft('')
    setBusy(true)
    setError('')
    try {
      const session = await ensureSession()
      if (!session) return
      const turn = await sendSessionMessage(session, text, records)
      setEntries(current => [...current, { role: 'assistant', content: turn.content || '（无回复）' }])
      setProposal(turn.proposal)
    } catch (e) {
      const message2 = friendlyError(e)
      setError(message2)
      setEntries(current => [...current, { role: 'assistant', content: '出错了：' + message2 }])
    } finally {
      setBusy(false)
    }
  }

  // 首条消息由 seedMessage 带入（首页指令框）。防重：开发模式 StrictMode 会跑两遍。
  useEffect(() => {
    if (!seedMessage || !chatReady) return
    if (seededRef.current === seedMessage) return
    seededRef.current = seedMessage
    void send(seedMessage)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seedMessage])

  const confirm = async (accepted: boolean) => {
    const session = handleRef.current
    if (!session || busy || !proposal) return
    setBusy(true)
    try {
      const turn = await confirmSession(session, accepted, workspacePath, records)
      setProposal(null)
      setEntries(current => [...current, { role: 'assistant', content: turn.content || (accepted ? '已写入。' : '已取消。') }])
      if (turn.changes && onChanges) onChanges(turn.changes)
      else await onRefresh()
      setStatus(accepted ? '助手已写入台账。' : '已取消本次修改。')
    } catch (e) {
      setError(friendlyError(e))
    } finally {
      setBusy(false)
    }
  }

  if (!chatReady) {
    return <div className={'assistant-pane' + (className ? ' ' + className : '')}>
      <div className="empty-state">
        <Bot size={24} />
        助手需要先配置 AI 模型
        <button className="ghost" onClick={onConfigureAi}><Settings2 size={15} />去配置</button>
      </div>
    </div>
  }

  return <div className={'assistant-pane' + (className ? ' ' + className : '')}>
    {!entries.length && !busy && (
      <div className="assistant-hello">
        <Bot size={20} />
        <p>{projectPath ? '对这个项目说点什么：更新台账、总结案情、准备清单。' : '说一句要办的事，我会先给方案，你确认后才动文件。'}</p>
      </div>
    )}
    <div className="chat-log" ref={logRef}>
      {entries.map((entry, index) => (
        <div key={index} className={'chat-bubble ' + entry.role}>{entry.content}</div>
      ))}
      {busy && <div className="chat-bubble assistant busy"><Loader2 className="spinning" size={14} />思考中…</div>}
      {proposal && (
        <div className="proposal-card" role="dialog" aria-label="修改提案">
          <h4><Check size={14} /> 修改提案{proposal.title ? ` · ${proposal.title}` : ''}</h4>
          <ul>
            {proposal.changes.map((change, index) => (
              <li key={index}>
                <b>{change.field}</b>
                <span className="proposal-diff">{change.from || '（空）'} → {change.to || '（空）'}</span>
                {change.reason && <small>{change.reason}</small>}
              </li>
            ))}
          </ul>
          {proposal.bodyAppend && (
            <p className="proposal-append">追加办案记录：{proposal.bodyAppend}</p>
          )}
          <div className="proposal-actions">
            <button type="button" className="ghost" disabled={busy} onClick={() => void confirm(false)}><X size={14} />不写入</button>
            <button type="button" className="primary" disabled={busy} onClick={() => void confirm(true)}>确认写入</button>
          </div>
        </div>
      )}
      {error && <p className="np-error">{error}</p>}
    </div>
    <form className="chat-input" onSubmit={event => { event.preventDefault(); void send(draft) }}>
      <textarea rows={2} value={draft} onChange={event => setDraft(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(draft) }
        }}
        placeholder={projectPath ? '在这个项目里：…' : '例如：把今天的沟通记进岚山案的台账'} />
      <button type="submit" className="primary" disabled={busy || !draft.trim()}><Send size={15} /></button>
    </form>
  </div>
}
