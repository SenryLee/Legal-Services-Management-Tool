import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Bot, ChevronRight, FilePenLine, FileText, FolderKanban, Loader2, Paperclip, Save,
  ShieldCheck, Table2, Trash2, X,
} from 'lucide-react'
import type { AISettings, ModuleKey, RecordSummary, WorkspaceSnapshot } from '../../domain'
import { deleteRecord, getRecordDetail, updateRecord } from '../../storage/records'
import { openInFinder } from '../../storage/attachments'
import { mergeChanges } from '../../storage/changes'
import { buildRelationIndex, prepareRecord, type RelationTarget } from '../../shared/relations'
import { confirmAction, formatBytes, friendlyError, isClosedStatus } from '../../shared/utils'
import { isAiReady, openWorkspace } from '../../storage'
import DynamicForm from '../DynamicForm'
import MarkdownEditor from '../MarkdownEditor'
import ConflictAnalyzer from '../ConflictAnalyzer'
import AttachmentDrawer from '../AttachmentDrawer'
import LitigationCaseOrganizer from '../LitigationCaseOrganizer'
import AssistantPane from './AssistantPane'
import { listProjectFiles, removeProjectLink, type ProjectFileEntry } from '../../storage/projects'

interface Props {
  snapshot: WorkspaceSnapshot
  recordPath: string
  aiSettings: AISettings
  onSnapshot: (snapshot: WorkspaceSnapshot) => void
  setStatus: (status: string) => void
  onConfigureAi: () => void
  onOpenReference: (target: RelationTarget) => void
  onNavigate: (page: ModuleKey | 'home' | 'drafting', request?: { action: 'edit'; id: string }) => void
  onClose: () => void
  onDirtyChange?: (dirty: boolean) => void
}

interface FileNode {
  name: string
  path: string
  isDir: boolean
  size: number
  extension: string
  children: FileNode[]
}

const buildFileTree = (entries: ProjectFileEntry[]): FileNode[] => {
  const root: FileNode = { name: '', path: '', isDir: true, size: 0, extension: '', children: [] }
  for (const entry of entries) {
    const segments = entry.path.split('/').filter(Boolean)
    let node = root
    for (let index = 0; index < segments.length; index++) {
      const segment = segments[index]
      const isDir = index < segments.length - 1
      let child = node.children.find(item => item.name === segment && item.isDir === isDir)
      if (!child) {
        child = {
          name: segment,
          path: segments.slice(0, index + 1).join('/'),
          isDir,
          size: isDir ? 0 : entry.size,
          extension: isDir ? '' : entry.extension,
          children: [],
        }
        node.children.push(child)
      }
      node = child
    }
  }
  const sort = (node: FileNode) => {
    node.children.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name, 'zh'))
    node.children.forEach(sort)
  }
  sort(root)
  return root.children
}

function FileTreeItem({ node, depth, base }: { node: FileNode; depth: number; base: string }) {
  const [open, setOpen] = useState(depth < 1)
  if (node.isDir) {
    return (
      <div className="file-node">
        <button type="button" className="file-row folder" style={{ paddingLeft: 6 + depth * 12 }} onClick={() => setOpen(!open)}>
          <ChevronRight size={13} className={open ? 'rotated' : ''} />
          <span className="file-name">{node.name}</span>
        </button>
        {open && node.children.map(child => (
          <FileTreeItem key={child.path} node={child} depth={depth + 1} base={base} />
        ))}
      </div>
    )
  }
  return (
    <button
      type="button"
      className="file-row"
      style={{ paddingLeft: 6 + depth * 12 }}
      title={`${node.path} · ${formatBytes(node.size)}`}
      onClick={() => void openInFinder(`${base}/${node.path}`)}
    >
      <FileText size={13} />
      <span className="file-name">{node.name}</span>
    </button>
  )
}

export default function ProjectPage(props: Props) {
  const { snapshot, recordPath, onSnapshot, setStatus, onNavigate, onClose, onDirtyChange } = props
  const workspacePath = snapshot.workspacePath
  const summary = snapshot.records.find(record => record.path === recordPath)
  const [detail, setDetail] = useState<RecordSummary | null>(null)
  const [form, setForm] = useState<Record<string, unknown>>({})
  const [body, setBody] = useState('')
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [message, setMessage] = useState('')
  const [files, setFiles] = useState<{ caseRoot: string; entries: ProjectFileEntry[] } | null>(null)
  const [attachments, setAttachments] = useState(false)
  const [organizer, setOrganizer] = useState(false)
  const [assistOpen, setAssistOpen] = useState(true)
  const [assistTab, setAssistTab] = useState<'chat' | 'draft'>('chat')
  const detailRequest = useRef(0)

  const stale = dirty && (!summary || detail?.revision !== summary.revision || detail?.id !== summary.id)
  const module = (dirty ? detail : summary)?.module as ModuleKey | undefined
  const definition = module ? snapshot.config.modules[module] : undefined
  const relationIndex = useMemo(() => buildRelationIndex(snapshot.records), [snapshot.records])
  const isLitigation = module === 'litigation'
  const external = recordPath.startsWith('@')

  useEffect(() => {
    onDirtyChange?.(dirty)
    return () => onDirtyChange?.(false)
  }, [dirty, onDirtyChange])

  useEffect(() => {
    const request = ++detailRequest.current
    if (dirty) return
    if (!summary) {
      setDetail(null)
      return
    }
    getRecordDetail(workspacePath, summary).then(next => {
      if (request !== detailRequest.current) return
      if (next.id !== summary.id || next.module !== summary.module) {
        setStatus('项目档案已变化，请重读工作区。')
        return
      }
      setDetail(next)
      setForm(next.fields)
      setBody(next.body ?? '')
      setDirty(false)
      setErrors({})
      setMessage('')
    }).catch(error => {
      if (request === detailRequest.current) setStatus(`读取项目档案失败：${friendlyError(error)}`)
    })
  }, [summary, workspacePath, setStatus, dirty])

  useEffect(() => {
    setFiles(null)
    listProjectFiles(workspacePath, recordPath)
      .then(setFiles)
      .catch(error => setStatus(`读取项目文件失败：${friendlyError(error)}`))
  }, [workspacePath, recordPath, summary?.revision, setStatus])

  const fileTree = useMemo(() => buildFileTree(files?.entries ?? []), [files])

  const save = async () => {
    if (saving || !detail || !definition || !module) return
    const { fields, issues } = prepareRecord(module, definition.fields, form, relationIndex)
    if (Object.keys(issues).length) {
      setErrors(issues)
      setMessage('请检查标注的字段。')
      return
    }
    setSaving(true)
    try {
      onSnapshot(await updateRecord(snapshot, recordPath, module, fields, body, detail.revision))
      setDirty(false)
      setStatus(`已更新 ${detail.id}。`)
    } catch (error) {
      setMessage(`保存失败：${friendlyError(error)}`)
    } finally {
      setSaving(false)
    }
  }

  const remove = async () => {
    if (!summary || saving) return
    const confirmed = await confirmAction(external
      ? '解除这个项目的链接？文件夹和文件都会保留在原地。'
      : '删除这个项目？整个项目文件夹会移入回收站，可从设置里恢复。')
    if (!confirmed) return
    setSaving(true)
    try {
      if (external) {
        const linkId = recordPath.slice(1).split('/')[0]
        onSnapshot(mergeChanges(snapshot, await removeProjectLink(workspacePath, linkId)))
        setStatus('已解除项目链接，文件保留在原地。')
      } else {
        onSnapshot(await deleteRecord(snapshot, recordPath, summary.revision))
        setStatus('项目已移入回收站。')
      }
      onClose()
    } catch (error) {
      setStatus(`操作失败：${friendlyError(error)}`)
    } finally {
      setSaving(false)
    }
  }

  if ((!summary && !dirty) || !definition || !module || !detail) {
    return <div className="project-page">
      <div className="empty-state">
        <Loader2 className="spinning" size={22} />
        正在打开项目…
        <button className="ghost" onClick={onClose}>返回</button>
      </div>
    </div>
  }

  return <div className={'project-page' + (assistOpen ? ' with-assist' : '')}>
    <header className="pp-header">
      <div className="pp-heading">
        <h2>{detail.title}</h2>
        <span className="pp-meta">
          {detail.id}
          {external && <span className="tag tag-ext">工作区之外</span>}
          {!external && <span className="tag">工作区内</span>}
          {isClosedStatus(detail.status) && <span className="tag">已结案</span>}
        </span>
      </div>
      <div className="pp-actions">
        <button type="button" className="ghost" onClick={() => onNavigate(module)}><Table2 size={15} />台账</button>
        <button type="button" className="ghost" onClick={() => setAttachments(true)}><Paperclip size={15} />附件</button>
        {isLitigation && (
          <button type="button" className="ghost" disabled={dirty || saving} title={dirty ? "请先保存草稿" : undefined} onClick={() => setOrganizer(true)}><FolderKanban size={15} />整理卷宗</button>
        )}
        <button type="button" className="ghost" onClick={() => setAssistOpen(!assistOpen)}><Bot size={15} />助手</button>
        <button type="button" className="ghost danger-hover" disabled={saving || dirty} onClick={remove}>
          <Trash2 size={15} />{external ? '解除链接' : '删除'}
        </button>
        <button type="button" className="primary" disabled={saving || !dirty || stale} onClick={save}>
          {saving ? <Loader2 className="spinning" size={15} /> : <Save size={15} />}
          保存修改
        </button>
      </div>
    </header>

    <div className="pp-body">
      <aside className="pp-files" aria-label="卷宗文件">
        <div className="pp-pane-head">
          <h3>卷宗</h3>
          {files?.caseRoot && <span className="pp-dir" title={files.caseRoot}>{files.caseRoot.split('/').filter(Boolean).pop()}</span>}
        </div>
        <div className="pp-files-scroll">
          {files === null && <p className="pp-hint"><Loader2 className="spinning" size={14} /> 读取中…</p>}
          {files !== null && !files.entries.length && (
            <p className="pp-hint">还没有读到文件{external ? '（工作区之外的文件夹）' : ''}。</p>
          )}
          {fileTree.map(node => <FileTreeItem key={node.path} node={node} depth={0} base={files?.caseRoot ?? ''} />)}
        </div>
      </aside>

      <section className="pp-record" aria-label="项目档案">
        <div className="pp-record-scroll" inert={saving}>
          {stale && <div className="pp-message" role="alert">
            磁盘档案已更新或移走，草稿已保留。请先复制需要保留的修改。
            {summary && <button type="button" onClick={async () => {
              if (await confirmAction('放弃当前草稿并载入磁盘版本？')) setDirty(false)
            }}>放弃草稿并重读</button>}
          </div>}
          {message && <p className="pp-message" role="status">{message}</p>}
          <DynamicForm fields={definition.fields} value={form}
            onChange={(next) => { setForm(next); setDirty(true); setErrors({}); setMessage('') }}
            moduleKey={module} relationIndex={relationIndex} onOpenReference={props.onOpenReference} fieldErrors={errors} />
          <section className="ledger-body-field">
            <h3>办案记录</h3>
            <MarkdownEditor value={body} onChange={(value) => { setBody(value); setDirty(true) }}
              placeholder="沟通纪要、案件进展、策略笔记……都归到这份 index.md。" />
          </section>
          <section className="conflict-box">
            <h3><ShieldCheck size={16} />利益冲突分析</h3>
            <ConflictAnalyzer records={snapshot.records} proposedClient={String(form.client_name ?? '')}
              opposingParties={String(form.opposing_parties ?? '')} relatedParties={String(form.related_parties ?? '')} />
          </section>
        </div>
      </section>

      <aside className="pp-assist" aria-label="项目助手">
        <div className="pp-pane-head">
          <div className="pp-assist-tabs lg-group">
            <button type="button" className={assistTab === 'chat' ? 'chosen' : ''} onClick={() => setAssistTab('chat')}>对话</button>
            <button type="button" className={assistTab === 'draft' ? 'chosen' : ''} onClick={() => setAssistTab('draft')}>文稿</button>
          </div>
          <button type="button" className="ghost icon-ctl-sm" aria-label="收起助手" onClick={() => setAssistOpen(false)}><X size={14} /></button>
        </div>
        <div className="pp-assist-body">
          {assistTab === 'chat' ? (
            <AssistantPane workspacePath={workspacePath} records={snapshot.records} projectPath={recordPath}
              aiReady={isAiReady(props.aiSettings)} onConfigureAi={props.onConfigureAi}
              onChanges={changes => onSnapshot(mergeChanges(snapshot, changes))}
              onRefresh={async () => {
                const next = await openWorkspace(workspacePath)
                onSnapshot(next)
                return next.records
              }}
              setStatus={setStatus} className="pp-assistant" />
          ) : (
            <div className="empty-state">
              <FilePenLine size={22} />
              起草本案的文书
              <button type="button" className="primary" onClick={() => onNavigate('drafting')}>打开文书起草</button>
              <small>起草时会自动带上本项目信息。</small>
            </div>
          )}
        </div>
      </aside>
    </div>

    {attachments && (
      <AttachmentDrawer workspacePath={workspacePath} record={detail}
        onClose={() => setAttachments(false)} setStatus={setStatus} />
    )}
    {organizer && (
      <LitigationCaseOrganizer workspacePath={workspacePath} record={detail}
        onClose={() => setOrganizer(false)} setStatus={setStatus}
        onAfterExecute={async () => {
          onSnapshot(await openWorkspace(workspacePath))
          setFiles(await listProjectFiles(workspacePath, recordPath))
        }} />
    )}
  </div>
}
