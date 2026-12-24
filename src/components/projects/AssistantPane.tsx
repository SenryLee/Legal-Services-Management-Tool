import { useEffect, useRef, useState } from 'react'
import { Bot, Check, Loader2, Send, Settings2, X } from 'lucide-react'
import type { RecordSummary } from '../../domain'
import { skillLabel } from '../../shared/routing'
import { suggestSkills } from '../../storage/decision'
import { listSkills } from '../../storage/skills'
import { isTauri } from '../../storage/app-state'
import {
  confirmSession, endSession, sendSessionMessage, startSession,
  undoAssistant, type AgentTurn, type SessionHandle,
} from '../../storage/ai-agent'
import type { RecordChanges } from '../../storage/changes'
import { confirmAiRequest, loadAiSettings } from '../../storage/ai'
import { confirmAction, friendlyError } from '../../shared/utils'

interface ChatEntry {
  templates?: import('../../shared/routing').TemplateRef[]
  role: 'user' | 'assistant'
  content: string
  undo?: string
}

export default function AssistantPane({
  workspacePath, records, projectPath, selectedSkills, seedMessage, onDraft, onMatch,
  aiReady, onConfigureAi, onChanges, onRefresh, setStatus, className,
}: {
  workspacePath: string
  records: RecordSummary[]
  projectPath?: string
  onMatch?: (task: import('../../shared/routing').TemplateTask) => void
  onDraft: (ref: import('../../shared/routing').TemplateRef) => void
  selectedSkills?: string[]
  seedMessage?: string
  aiReady: boolean
  onConfigureAi: () => void
  onChanges?: (changes: RecordChanges) => void
  onRefresh: () => Promise<RecordSummary[] | undefined>
  setStatus: (status: string) => void
  className?: string
}) {
  const mounted = useRef(false)
  const [suggested, setSuggested] = useState<string[]>([])
  const [entries, setEntries] = useState<ChatEntry[]>([])
  const [pending, setPending] = useState<AgentTurn | null>(null)
  const [selected, setSelected] = useState<number[]>([])
  const [retry, setRetry] = useState(false)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const logRef = useRef<HTMLDivElement>(null)
  const handleRef = useRef<SessionHandle | null>(null)
  const seededRef = useRef<string | null>(null)
  const chatReady = !isTauri() || aiReady

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (handleRef.current) void endSession(handleRef.current)
    }
  }, [])

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight
  }, [entries, pending, busy])

  const ensureSession = async (): Promise<SessionHandle | null> => {
    if (handleRef.current) return handleRef.current
    const started = await startSession({ workspacePath, projectPath, selectedSkills: selectedSkills ?? suggested })
    if (!mounted.current) {
      void endSession(started)
      return null
    }
    handleRef.current = started
    return started
  }

  const respond = async (session: SessionHandle, text: string, latest = records) => {
    const turn = await sendSessionMessage(session, text, latest)
    if (!mounted.current) return
    if (turn.content || !turn.proposals.length) {
      setEntries(current => [...current, { role: 'assistant', content: turn.content || '未返回内容。' }])
    }
    setRetry(false)
    setPending(turn.proposals.length ? turn : null)
    setSelected(turn.proposals.length === 1 ? [0] : [])
  }

  const send = async (message: string, resume = false) => {
    const text = message.trim()
    if ((!text && !resume) || busy || pending) return
    setBusy(true)
    setError('')
    let approved = false
    try {
      const session = await ensureSession()
      if (!session) return
      if (isTauri()) {
        const project = projectPath && records.find(r => r.path === projectPath)
        await confirmAiRequest(await loadAiSettings(), [
          project ? `项目「${project.title}」（${project.id}）的字段及办案记录前 1500 字` : '工作区指令',
          '技能：' + (session.skillsLoaded.map(skillLabel).join('、') || '无'),
          '将发送本次指令、会话历史、所列技能内容和获准读取的材料。'
        ].join('\n'))
      }
      if (!mounted.current) return
      approved = true
      if (!resume) {
        setEntries(current => [...current, { role: 'user', content: text }])
        setDraft('')
      }
      await respond(session, text)
    } catch (e) {
      setError(friendlyError(e))
      if (!approved && !entries.length && handleRef.current) {
        void endSession(handleRef.current)
        handleRef.current = null
      }
      if (!resume) setDraft(text)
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

  const confirm = async (indices: number[]) => {
    const session = handleRef.current
    if (!session || busy || !pending) return
    setBusy(true)
    setError('')
    try {
      const { outcomes, changes } = await confirmSession(session, pending, indices, workspacePath, records)
      if (!mounted.current) return
      setPending(null)
      setEntries(current => [...current, ...outcomes.map(o => ({ role: 'assistant' as const, content: o.message, undo: o.undo, templates: o.templates }))])
      setStatus(outcomes.map(o => o.message).join('；'))
      let latest = records
      if (changes && onChanges) onChanges(changes)
      else if (outcomes.some(o => o.written)) latest = await onRefresh() ?? records
      if (isTauri() && indices.length && mounted.current) {
        setRetry(true)
        await respond(session, '', latest)
      }
    } catch (e) {
      setError(friendlyError(e))
    } finally {
      setBusy(false)
    }
  }

  const undo = async (token: string) => {
    if (busy || !await confirmAction('撤销这次助手修改并还原关联日程？')) return
    setBusy(true)
    try {
      const changes = await undoAssistant(workspacePath, token)
      if (!mounted.current) return
      onChanges?.(changes)
      setEntries(items => items.map(e => e.undo === token ? { ...e, undo: undefined, content: e.content + '（已撤销）' } : e))
      setStatus('已撤销该条修改。')
    } catch (e) { setError(friendlyError(e)) }
    finally { setBusy(false) }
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
        <div key={index} className={'chat-bubble ' + entry.role}>{entry.content}
          {entry.templates?.map(t => <button key={t.id} disabled={busy} onClick={() => onDraft(t)}>
            进入起草 · {t.title} · {t.version.slice(0,8)}</button>)}
          {entry.undo && <button disabled={busy} onClick={() => void undo(entry.undo!)}>撤销本次写入</button>}
        </div>
      ))}
      {busy && <div className="chat-bubble assistant busy"><Loader2 className="spinning" size={14} />思考中…</div>}
      {pending?.proposals.map((proposal, i) => (
        <div className="proposal-card" key={i} role="group" aria-label={proposal.read ? '读取请求' : '修改提案'}>
          <label><input type="checkbox" disabled={busy} checked={selected.includes(i)}
            onChange={e => setSelected(e.target.checked ? [...selected, i] : selected.filter(j => j !== i))}/>
            {proposal.read ? '读取并发送' : '修改提案'} · {proposal.title} {proposal.recordId}
          </label>
          {proposal.read && <p>{proposal.read}</p>}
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
        </div>
      ))}
      {pending && <div className="proposal-actions">
        <button type="button" className="ghost" disabled={busy} onClick={() => void confirm([])}><X size={14} />全部拒绝</button>
        <button type="button" className="primary" disabled={busy || !selected.length} onClick={() => void confirm(selected)}>
          <Check size={14}/>{selected.some(i => pending.proposals[i].read) ? '确认所选并发送' : '确认写入'}（{selected.length}）</button>
      </div>}
      {retry && !busy && <button onClick={() => void send('', true)}>仅重试模型回复</button>}
      {error && <p className="np-error">{error}</p>}
    </div>
    {!selectedSkills && !entries.length && !busy && <div className="composer-skills">
      <button type="button" disabled={busy || !draft.trim()} className="skill-chip" onClick={async () => {
        setBusy(true)
        try {
          const next = await suggestSkills(draft, await listSkills(workspacePath))
          setSuggested(next)
          setError(next.length ? '' : '未匹配到已启用的技能，可直接发送。')
        } catch (e) { setError(friendlyError(e)) }
        finally { setBusy(false) }
      }}>智能选择技能</button>
      {onMatch && <button className="skill-chip" disabled={!draft.trim()} onClick={() => onMatch({instruction:draft, skills:suggested})}>匹配模板</button>}
      {suggested.map(id => <button className="skill-chip chosen" key={id} onClick={() => setSuggested(suggested.filter(s => s !== id))}>{skillLabel(id)} ×</button>)}
    </div>}
    <form className="chat-input" onSubmit={event => { event.preventDefault(); void send(draft) }}>
      <div className="chat-input-box">
        <textarea rows={2} value={draft} onChange={event => setDraft(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(draft) }
          }}
          placeholder={projectPath ? '针对本案提问或下达指令…' : '例如：把今天的沟通记进岚山案的台账'} />
        <div className="chat-input-foot">
          <span className="muted" style={{ fontSize: 11 }}>Enter 发送 · 写入前先提案</span>
          <button type="submit" className="primary" disabled={busy || !!pending || !draft.trim()} aria-label="发送"><Send size={13} /></button>
        </div>
      </div>
    </form>
  </div>
}
