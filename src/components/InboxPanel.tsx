import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { FileInput, FileText, X } from 'lucide-react'
import { useSlidingLens } from '../liquid-glass/useSlidingLens'
import { isTauri, isAiReady, pickFilesToAttach } from '../storage'
import {
  importFilesByPath, importFiles, listPending, runPipeline, confirmCreate, confirmAttach,
  skipEntry, restoreSkipped, clearAll, mergeInboxEntries,
} from '../inbox'
import {
  MODULE_ORDER, emptyRecordFor, type AISettings, type InboxEntry, type ModuleKey,
  type RecordSummary, type WorkspaceConfig, type WorkspaceSnapshot,
} from '../domain'
import { buildRelationIndex, prepareRecord } from '../shared/relations'
import { confirmAction, formatBytes, friendlyError } from '../shared/utils'
import DynamicForm from './DynamicForm'
import MarkdownEditor from './MarkdownEditor'
import '../ledger.css'

type Props = {
  workspacePath: string
  records: RecordSummary[]
  config: WorkspaceConfig
  aiSettings: AISettings
  onSnapshot: (snap: WorkspaceSnapshot) => void
  setStatus: (msg: string) => void
  onConfigureAi: () => void
  onDirtyChange: (dirty: boolean) => void
}

export default function InboxPanel(props: Props) {
  const { workspacePath, records, config, aiSettings, onSnapshot, setStatus, onConfigureAi } = props
  const [entries, setEntries] = useState<InboxEntry[]>([])
  const [editing, setEditing] = useState<InboxEntry>()
  const [busy, setBusy] = useState(false)
  const [analyzing, setAnalyzing] = useState('')
  const [error, setError] = useState('')
  const [tab, setTab] = useState('全部')
  const active = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  const inboxTabsRef = useRef<HTMLDivElement>(null)
  const inboxLensRef = useSlidingLens(inboxTabsRef, 'button.active', [tab, entries.length], 'horizontal')
  const pending = entries.filter(e => e.userDecision === 'pending')
  const skipped = entries.filter(e => e.userDecision === 'skipped')
  const queue = pending.filter(e => !e.pipeline)
  const groups = { '全部': entries, '待处理': pending, '已跳过': skipped }
  const visible = tab === '已跳过' ? skipped : tab === '待处理' ? pending : entries

  useEffect(() => {
    active.current = true
    let disposed = false
    listPending(workspacePath).then(items => {
      if (!disposed) setEntries(prev => mergeInboxEntries(items, prev))
    }).catch(err => setError('收件箱读取失败：' + friendlyError(err)))
    return () => { disposed = true; active.current = false }
  }, [workspacePath])

  const perform = useCallback(async (task: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try { await task() }
    catch (e) { setError(friendlyError(e)) }
    finally { setBusy(false) }
  }, [])

  const add = useCallback((files?: File[] | string[]) => perform(async () => {
    const selected = files ?? await pickFilesToAttach()
    if (!selected.length) return
    const added = isTauri() ? await importFilesByPath(workspacePath, selected as string[])
      : await importFiles(workspacePath, selected as File[])
    setEntries(prev => mergeInboxEntries(added, prev))
    setTab('待处理')
    if (added.length !== selected.length) setError('部分文件无法导入，请检查文件是否可读。')
    if (active.current) setStatus('已导入 ' + added.length + ' 份材料。')
  }), [perform, workspacePath, setStatus])

  useEffect(() => {
    if (!isTauri() || busy || editing) return
    let disposed = false
    let unlisten: (() => void) | undefined
    listen<{ paths: string[] }>('tauri://drag-drop', event => {
      if (!disposed && event.payload.paths?.length) void add([...new Set(event.payload.paths)])
    }).then(off => { if (disposed) off(); else unlisten = off }).catch(e => setError(friendlyError(e)))
    return () => { disposed = true; unlisten?.() }
  }, [add, busy, editing])

  const analyze = (list: InboxEntry[]) => {
    if (!isAiReady(aiSettings)) { onConfigureAi(); return }
    void perform(async () => {
      try {
        for (const entry of list) {
          if (!active.current) break
          setAnalyzing(entry.id)
          const next = await runPipeline(workspacePath, entry, records, config, aiSettings)
          setEntries(prev => prev.map(e => e.id === entry.id ? next : e))
        }
      } finally { setAnalyzing('') }
    })
  }
  const toggle = (entry: InboxEntry) => perform(async () => {
    if (entry.userDecision === 'skipped') {
      const next = await restoreSkipped(workspacePath, entry)
      setEntries(prev => mergeInboxEntries([next], prev.filter(e => e.id !== entry.id)))
      setTab('待处理')
    } else {
      await skipEntry(workspacePath, entry.id)
      setEntries(prev => prev.map(e => e.id === entry.id ? { ...entry, userDecision: 'skipped' } : e))
    }
  })
  const clear = () => perform(async () => {
    if (!await confirmAction('确认清空 ' + pending.length + ' 份待处理材料及收件箱内的原件副本吗？此操作不可撤销。已跳过的材料将保留。')) return
    await clearAll(workspacePath)
    setEntries(skipped)
    setTab('全部')
  })
  const done = (id: string, snapshot: WorkspaceSnapshot) => {
    onSnapshot(snapshot)
    setEntries(prev => prev.filter(item => item.id !== id))
    setEditing(undefined)
    if (active.current) setStatus('已归档，可在对应台账查看。')
  }
  const attach = (entry: InboxEntry) => perform(async () => {
    const suggestion = entry.pipeline?.suggest
    if (!suggestion?.existingRecordId || !await confirmAction('确认把材料作为附件关联到 ' + suggestion.existingRecordId + ' 吗？')) return
    done(entry.id, await confirmAttach(workspacePath, entry.id, suggestion.existingRecordId, suggestion.targetModule))
  })

  return <div className="inbox-page">
    <div className="inbox-drop" onDragOver={e => e.preventDefault()} onDrop={e => {
      e.preventDefault()
      if (!isTauri() && !busy) void add(Array.from(e.dataTransfer.files))
    }}>
      <FileInput size={28}/><strong>将材料拖到这里</strong>
      <span>{isTauri() ? '原件副本保存在工作区。可直接建档，也可确认后使用 AI 分析。' : '浏览器演示只记录文件信息。请使用桌面版保存原件或分析材料。'}</span>
      <button className="primary" disabled={busy} onClick={() => isTauri() ? add() : input.current?.click()}>选择文件</button>
      <input type="file" multiple hidden ref={input} onChange={e => { void add(Array.from(e.target.files ?? [])); e.target.value = '' }}/>
    </div>
    {error && <p role="alert">{error}</p>}
    {!!entries.length && <div className="inbox-toolbar">
      <div ref={inboxTabsRef} className="inbox-tabs lg-lens-track">
        <div ref={inboxLensRef} className="lg-sliding-lens" aria-hidden="true" />
        {Object.entries(groups).map(([name, items]) => <button type="button" key={name} aria-pressed={name === tab}
          className={tab === name ? 'active' : ''} onClick={() => setTab(name)}>{name}<em>{items.length}</em></button>)}
      </div>
      <div className="inbox-actions">
        {isTauri() && <button disabled={busy || !queue.length} onClick={() => analyze(queue)}>批量分析</button>}
        <button disabled={busy || !pending.length} onClick={clear}>清空待处理</button>
      </div>
    </div>}
    {!!entries.length && !visible.length && <p className="empty-state">暂无{tab}材料</p>}
    {visible.map(entry => {
      const result = entry.pipeline
      return <article className="panel inbox-entry" key={entry.id}>
        <div className="inbox-actions"><FileText size={17}/><strong>{entry.sourceFile.originalName}</strong>
          <small className="muted">{formatBytes(entry.sourceFile.sizeBytes)} · {new Date(entry.createdAt).toLocaleString('zh-CN')}</small>
        </div>
        {entry.userDecision === 'skipped' ? <div className="inbox-actions"><span className="muted">已跳过</span>
          <button onClick={() => toggle(entry)} disabled={busy}>恢复待处理</button></div> : <>
          {result && <div>
            <p>{result.classify.documentType} · 置信度 {Math.round(result.classify.confidence * 100)}% · {result.suggest.reasoning}</p>
            {result.suggest.conflictWarning && <p role="alert">{result.suggest.conflictWarning}</p>}
            <details><summary>查看提取字段</summary>{Object.entries(result.suggest.suggestedFields).map(([key, value]) =>
              <p key={key}>{config.modules[result.suggest.targetModule]?.fields.find(f => f.key === key)?.label ?? key} {value}</p>)}</details>
          </div>}
          <div className="inbox-actions">
            <button className="primary" disabled={busy} onClick={() => setEditing(entry)}>{result ? '核对并建档' : '手动建档'}</button>
            {result?.suggest.existingRecordId && <button disabled={busy} onClick={() => attach(entry)}>关联到 {result.suggest.existingRecordId}</button>}
            {isTauri() && <button disabled={busy} onClick={() => analyze([entry])}>{analyzing === entry.id ? '正在分析…' : result ? '重新分析' : 'AI 分析'}</button>}
            <button className="ghost" disabled={busy} onClick={() => toggle(entry)}>跳过</button>
          </div>
        </>}
      </article>
    })}
    {editing && <ArchiveEditor {...props} entry={editing} close={() => setEditing(undefined)} done={done}/>}
  </div>
}

function ArchiveEditor({ entry, config, workspacePath, records, close, done, onDirtyChange }: Props & {
  entry: InboxEntry
  close: () => void
  done: (id: string, next: WorkspaceSnapshot) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const suggestion = entry.pipeline?.suggest
  const [target, setTarget] = useState<ModuleKey>(suggestion?.targetModule ?? 'non_litigation')
  const [busy, setBusy] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [body, setBody] = useState(suggestion?.suggestedBody ?? '')
  const [message, setMessage] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [drafts, setDrafts] = useState<Partial<Record<ModuleKey, Record<string, unknown>>>>({})
  const index = useMemo(() => buildRelationIndex(records), [records])
  const definition = config.modules[target]
  const defaults = emptyRecordFor(definition)
  const title = definition.fields.find(f => ['name','title'].includes(f.key))
  if (title) defaults[title.key] = entry.sourceFile.originalName.replace(/\.[^.]+$/, '')
  if (target === suggestion?.targetModule) {
    for (const field of definition.fields) {
      const value = suggestion.suggestedFields[field.key]
      if (!value) continue
      defaults[field.key] = field.type === 'boolean' ? ['true','是'].includes(value) :
        field.type === 'multi_select' ? value.split(/[,，、]/) : value
    }
  }
  const form = drafts[target] ?? defaults
  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])
  useEffect(() => {
    onDirtyChange(dirty)
    return () => onDirtyChange(false)
  }, [dirty, onDirtyChange])

  const cancel = async () => {
    if (!busy && (!dirty || await confirmAction('确认放弃未保存的建档信息吗？'))) close()
  }
  const save = async () => {
    if (busy) return
    const { fields, issues } = prepareRecord(target, definition.fields, form, index)
    setErrors(issues)
    if (Object.keys(issues).length) { setMessage('请核对标注的字段。'); return }
    setBusy(true)
    try { done(entry.id, await confirmCreate(workspacePath, entry.id, target, fields, body)) }
    catch (e) { setMessage(friendlyError(e)) }
    finally { setBusy(false) }
  }
  return <dialog ref={dialog} className="ledger-editor" aria-label="材料建档" onCancel={e => { e.preventDefault(); void cancel() }}>
    <header><h2>材料建档</h2><button className="ghost" disabled={busy} onClick={cancel} aria-label="取消建档"><X size={18}/></button></header>
    <div className="ledger-editor-body" inert={busy}>
      <p className="linked-event-note">{entry.sourceFile.originalName}</p>
      <label className="field">保存到<select value={target} onChange={e => {
        setTarget(e.target.value as ModuleKey); setErrors({}); setMessage('')
      }}>{MODULE_ORDER.map(key => <option value={key} key={key}>{config.modules[key].label}</option>)}</select></label>
      <DynamicForm key={target} moduleKey={target} fields={definition.fields} value={form} relationIndex={index} fieldErrors={errors}
        onChange={fields => { setDrafts({ ...drafts, [target]: fields }); setDirty(true); setErrors({}); setMessage('') }}/>
      <h3>正文备注</h3><MarkdownEditor value={body} onChange={text => { setBody(text); setDirty(true) }}/>
    </div>
    <footer><span className="error" role="alert">{message}</span><button disabled={busy} onClick={cancel}>取消</button>
      <button className="primary" disabled={busy} onClick={save}>{busy ? '正在归档…' : '确认建档'}</button></footer>
  </dialog>
}
