import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Bot,
  ChevronDown,
  ChevronRight,
  FilePenLine,
  FileText,
  FolderKanban,
  Loader2,
  Paperclip,
  Save,
  Table2,
  Trash2,
  X,
} from 'lucide-react'
import { FIELD_OPTION_PRESETS, type AISettings, type ModuleKey, type RecordSummary, type WorkspaceSnapshot } from '../../domain'
import { deleteRecord, getRecordDetail, updateRecord } from '../../storage/records'
import { openInFinder } from '../../storage/attachments'
import { mergeChanges } from '../../storage/changes'
import { buildRelationIndex, prepareRecord, type RelationTarget } from '../../shared/relations'
import { collectSchedules } from '../../shared/calendar'
import { confirmAction, formatBytes, formatDateLabel, friendlyError, isClosedStatus } from '../../shared/utils'
import { analyzeClientConflicts, isAiReady, openWorkspace } from '../../storage'
import DynamicForm from '../DynamicForm'
import ConflictAnalyzer from '../ConflictAnalyzer'
import AttachmentDrawer from '../AttachmentDrawer'
import LitigationCaseOrganizer from '../LitigationCaseOrganizer'
import AssistantPane from './AssistantPane'
import CaseNotesPane from './CaseNotesPane'
import { listProjectFiles, removeProjectLink, type ProjectFileEntry } from '../../storage/projects'

interface Props {
  snapshot: WorkspaceSnapshot
  recordPath: string
  aiSettings: AISettings
  onSnapshot: (snapshot: WorkspaceSnapshot) => void
  setStatus: (status: string) => void
  onConfigureAi: () => void
  onOpenReference: (target: RelationTarget) => void
  onNavigate: (
    page: ModuleKey | 'home' | 'drafting',
    request?: {
      action: 'edit'
      id: string
      task?: import('../../shared/routing').TemplateTask
      template?: import('../../shared/routing').TemplateRef
    },
  ) => void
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

const CONFLICT_OPTIONS = FIELD_OPTION_PRESETS.conflict_check?.conclusion ?? [
  '未检查',
  '无冲突',
  '需进一步核查',
  '存在冲突',
  '已拒绝接案',
  '已取得豁免/同意',
]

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
        <button
          type="button"
          className="file-row folder"
          style={{ paddingLeft: 6 + depth * 14 }}
          onClick={() => setOpen(!open)}
        >
          <ChevronRight size={13} className={open ? 'rotated' : ''} />
          <span className="file-name">{node.name}</span>
          <span className="file-meta">{node.children.length}</span>
        </button>
        {open && node.children.map(child => <FileTreeItem key={child.path} node={child} depth={depth + 1} base={base} />)}
      </div>
    )
  }
  return (
    <button
      type="button"
      className="file-row"
      style={{ paddingLeft: 6 + depth * 14 }}
      title={`${node.path} · ${formatBytes(node.size)}`}
      onClick={() => void openInFinder(`${base}/${node.path}`)}
    >
      <FileText size={13} />
      <span className="file-name">{node.name}</span>
      <span className="file-meta">{formatBytes(node.size)}</span>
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
  const [activeTab, setActiveTab] = useState<'notes' | 'overview' | 'files' | 'schedules'>('notes')
  const [conflictOpen, setConflictOpen] = useState(false)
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
    getRecordDetail(workspacePath, summary)
      .then(next => {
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
      })
      .catch(error => {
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

  // Pass ALL client/our/opposing/third parties into real-time conflict check (fixing missing our_parties & third_parties)
  const allClientParties = useMemo(
    () => [String(form.client_name ?? ''), String(form.our_parties ?? '')].filter(Boolean).join('、'),
    [form.client_name, form.our_parties],
  )
  const allOpposingParties = String(form.opposing_parties ?? '')
  const allRelatedParties = useMemo(
    () => [String(form.third_parties ?? ''), String(form.related_parties ?? '')].filter(Boolean).join('、'),
    [form.third_parties, form.related_parties],
  )
  const conflictHits = useMemo(
    () =>
      analyzeClientConflicts(
        snapshot.records.filter(r => r.path !== recordPath),
        {
          proposedClient: allClientParties,
          opposingParties: [allOpposingParties],
          relatedParties: [allRelatedParties],
        },
      ),
    [snapshot.records, recordPath, allClientParties, allOpposingParties, allRelatedParties],
  )
  const projectSchedules = useMemo(
    () =>
      detail
        ? collectSchedules(snapshot.records).filter(
            ({ record }) => record.path === recordPath || record.fields.source_record_id === detail.id,
          )
        : [],
    [snapshot.records, recordPath, detail],
  )

  const save = async () => {
    if (saving || !detail || !definition || !module) return
    const { fields, issues } = prepareRecord(module, definition.fields, form, relationIndex)
    if (Object.keys(issues).length) {
      setErrors(issues)
      setMessage('请检查标注的字段。')
      return
    }
    // Persist manual conflict_status cleanly into frontmatter without breaking workspace config schema
    const nextFields = { ...fields }
    if (form.conflict_status) nextFields.conflict_status = form.conflict_status
    setSaving(true)
    try {
      onSnapshot(await updateRecord(snapshot, recordPath, module, nextFields, body, detail.revision))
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
    const confirmed = await confirmAction(
      external
        ? '解除这个项目的链接？文件夹和文件都会保留在原地。'
        : '删除这个项目？整个项目文件夹会移入回收站，可从设置里恢复。',
    )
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
    return (
      <div className="project-page">
        <div className="empty-state">
          <Loader2 className="spinning" size={20} />
          正在打开项目…
          <button className="ghost" onClick={onClose}>
            返回
          </button>
        </div>
      </div>
    )
  }

  const conflictStatus = String(form.conflict_status ?? '')
  const hasBlockConflict = conflictHits.some(h => h.severity === 'block')
  const conflictDotClass =
    conflictStatus === '存在冲突' || (!conflictStatus && hasBlockConflict)
      ? 'red'
      : conflictStatus === '需进一步核查' || (!conflictStatus && conflictHits.length > 0)
        ? 'amber'
        : 'green'

  return (
    <div className={'project-page' + (assistOpen ? ' with-assist' : '')}>
      {/* Center Case Stage */}
      <section className="pp-main" aria-label="项目档案">
        <header className="pp-header">
          <div className="pp-heading">
            <div className="pp-breadcrumb">
              <span>{definition.label.replace('管理', '')}</span>
              <span>/</span>
              <span>{String(form.case_number || detail.id)}</span>
              {external && <span>· 外部文件夹</span>}
              {isClosedStatus(detail.status) && <span>· 已结案</span>}
            </div>
            <h1>{detail.title}</h1>
          </div>

          <div className="pp-actions">
            <button type="button" className="ghost" onClick={() => onNavigate('drafting')}>
              <FilePenLine size={14} />
              起草文书
            </button>
            {isLitigation && (
              <button
                type="button"
                className="ghost"
                disabled={dirty || saving}
                title={dirty ? '请先保存修改' : 'AI 智能整理诉讼卷宗'}
                onClick={() => setOrganizer(true)}
              >
                <FolderKanban size={14} />
                整理卷宗
              </button>
            )}
            <button type="button" className="ghost" onClick={() => setAttachments(true)}>
              <Paperclip size={14} />
              附件
            </button>
            <button type="button" className="ghost" onClick={() => onNavigate(module)}>
              <Table2 size={14} />
              台账
            </button>
            <button
              type="button"
              className={'ghost' + (assistOpen ? ' active' : '')}
              onClick={() => setAssistOpen(!assistOpen)}
            >
              <Bot size={14} />
              协办
            </button>
            <button
              type="button"
              className="icon-ctl-sm"
              disabled={saving || dirty}
              title={external ? '解除链接' : '删除项目'}
              onClick={remove}
            >
              <Trash2 size={14} />
            </button>
            {dirty && (
              <button type="button" className="primary" disabled={saving || stale} onClick={save}>
                {saving ? <Loader2 className="spinning" size={14} /> : <Save size={14} />}
                保存
              </button>
            )}
          </div>
        </header>

        {/* Hairline Underline Sub-Navigation */}
        <nav className="pp-tabs" aria-label="项目视图">
          <button
            type="button"
            className={activeTab === 'notes' ? 'active' : ''}
            onClick={() => setActiveTab('notes')}
          >
            办案笔记
          </button>
          <button
            type="button"
            className={activeTab === 'overview' ? 'active' : ''}
            onClick={() => setActiveTab('overview')}
          >
            概览与字段
            {hasBlockConflict && <span className="sem-dot red" style={{ marginLeft: 6 }} />}
          </button>
          <button
            type="button"
            className={activeTab === 'files' ? 'active' : ''}
            onClick={() => setActiveTab('files')}
          >
            卷宗文件{files ? ` (${files.entries.length})` : ''}
          </button>
          <button
            type="button"
            className={activeTab === 'schedules' ? 'active' : ''}
            onClick={() => setActiveTab('schedules')}
          >
            关联日程{projectSchedules.length ? ` (${projectSchedules.length})` : ''}
          </button>
        </nav>

        {stale && (
          <div className="pp-message" role="alert">
            磁盘档案已更新或移走，草稿已保留。
            {summary && (
              <button
                type="button"
                onClick={async () => {
                  if (await confirmAction('放弃当前草稿并载入磁盘版本？')) setDirty(false)
                }}
              >
                放弃草稿并重读
              </button>
            )}
          </div>
        )}
        {message && (
          <p className="pp-message" role="status">
            {message}
          </p>
        )}

        {/* Tab 1: Item-by-Item Case Notes + Natural-Language AI Structuring */}
        {activeTab === 'notes' && (
          <CaseNotesPane
            workspacePath={workspacePath}
            record={detail}
            moduleKey={module}
            aiSettings={props.aiSettings}
            legacyBody={body}
            onLegacyBodyChange={value => {
              setBody(value)
              setDirty(true)
            }}
            setStatus={setStatus}
          />
        )}

        {/* Tab 2: Overview & Fields + Top Conflict Status Bar */}
        {activeTab === 'overview' && (
          <div className="pp-tab-scroll" inert={saving}>
            {/* Top-Level Hairline Conflict Status Strip */}
            <section className="pp-conflict-strip" aria-label="利益冲突状态">
              <div className="pp-conflict-row">
                <div className="pp-conflict-summary">
                  <span className="pp-conflict-label">是否存在利冲</span>
                  <span className={`sem-dot ${conflictDotClass}`} />
                  <strong>
                    {conflictStatus ||
                      (conflictHits.length === 0 ? '未发现冲突' : hasBlockConflict ? '疑似存在冲突' : '有候选待核查')}
                  </strong>
                  <span className="muted">
                    · 自动比对命中 {conflictHits.length} 条
                  </span>
                </div>
                <div className="pp-conflict-controls">
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => setConflictOpen(v => !v)}
                  >
                    {conflictOpen ? '收起比对' : '查看比对'}
                    {conflictOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  </button>
                  <select
                    aria-label="人工利冲结论"
                    value={conflictStatus}
                    onChange={e => {
                      setForm(prev => ({ ...prev, conflict_status: e.target.value }))
                      setDirty(true)
                    }}
                  >
                    <option value="">人工结论：未核查</option>
                    {CONFLICT_OPTIONS.map(opt => (
                      <option key={opt} value={opt}>
                        结论：{opt}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {conflictOpen && (
                <div className="pp-conflict-detail">
                  <ConflictAnalyzer
                    records={snapshot.records.filter(r => r.path !== recordPath)}
                    proposedClient={allClientParties}
                    opposingParties={allOpposingParties}
                    relatedParties={allRelatedParties}
                  />
                </div>
              )}
            </section>

            <DynamicForm
              fields={definition.fields}
              value={form}
              onChange={next => {
                setForm(next)
                setDirty(true)
                setErrors({})
                setMessage('')
              }}
              moduleKey={module}
              relationIndex={relationIndex}
              onOpenReference={props.onOpenReference}
              fieldErrors={errors}
            />
          </div>
        )}

        {/* Tab 3: Dossier Files */}
        {activeTab === 'files' && (
          <div className="pp-tab-scroll">
            <div className="pp-files-head">
              <span className="muted">
                {files?.caseRoot ? files.caseRoot : '正在读取项目目录…'}
              </span>
              {files?.caseRoot && (
                <button type="button" className="ghost" onClick={() => void openInFinder(files.caseRoot)}>
                  在访达中打开
                </button>
              )}
            </div>
            {files === null && <p className="muted">读取文件列表中…</p>}
            {files !== null && !files.entries.length && (
              <div className="empty-state">文件夹下暂无文件{external ? '（工作区之外的文件夹）' : ''}。</div>
            )}
            <div className="pp-file-list">
              {fileTree.map(node => (
                <FileTreeItem key={node.path} node={node} depth={0} base={files?.caseRoot ?? ''} />
              ))}
            </div>
          </div>
        )}

        {/* Tab 4: Related Schedules */}
        {activeTab === 'schedules' && (
          <div className="pp-tab-scroll">
            {!projectSchedules.length && <div className="empty-state">本案暂无排期或期限日程</div>}
            {projectSchedules.map(item => (
              <button
                key={item.key}
                type="button"
                className="agenda-row"
                onClick={() => onNavigate('calendar_event')}
              >
                <time>
                  {item.date ? item.date.slice(5).replace('-', '/') : '待定'}
                  <small>{item.time || '全天'}</small>
                </time>
                <span className="activity-type">{item.type}</span>
                <span className="agenda-name">{item.title}</span>
                <span className="muted">{formatDateLabel(item.date)}</span>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Right Rail: Case AI Copilot */}
      {assistOpen && (
        <aside className="pp-assist" aria-label="案件协办">
          <div className="pp-assist-head">
            <div className="pp-assist-tabs">
              <button
                type="button"
                className={assistTab === 'chat' ? 'active' : ''}
                onClick={() => setAssistTab('chat')}
              >
                案件协办
              </button>
              <button
                type="button"
                className={assistTab === 'draft' ? 'active' : ''}
                onClick={() => setAssistTab('draft')}
              >
                文书入口
              </button>
            </div>
            <button
              type="button"
              className="icon-ctl-sm"
              aria-label="收起协办栏"
              onClick={() => setAssistOpen(false)}
            >
              <X size={14} />
            </button>
          </div>

          <div className="pp-assist-body">
            {assistTab === 'chat' ? (
              <AssistantPane
                workspacePath={workspacePath}
                onMatch={task => onNavigate('drafting', { action: 'edit', id: detail.id, task })}
                onDraft={template => onNavigate('drafting', { action: 'edit', id: detail.id, template })}
                records={snapshot.records}
                projectPath={recordPath}
                aiReady={isAiReady(props.aiSettings)}
                onConfigureAi={props.onConfigureAi}
                onChanges={changes => onSnapshot(mergeChanges(snapshot, changes))}
                onRefresh={async () => {
                  const next = await openWorkspace(workspacePath)
                  onSnapshot(next)
                  return next.records
                }}
                setStatus={setStatus}
                className="pp-assistant"
              />
            ) : (
              <div className="empty-state">
                <FilePenLine size={20} />
                <span>起草本案文书</span>
                <small className="muted">会自动带入本案当事人、案号与案由</small>
                <button type="button" className="primary" onClick={() => onNavigate('drafting')}>
                  打开文书起草
                </button>
              </div>
            )}
          </div>
        </aside>
      )}

      {attachments && (
        <AttachmentDrawer
          workspacePath={workspacePath}
          record={detail}
          onClose={() => setAttachments(false)}
          setStatus={setStatus}
        />
      )}
      {organizer && (
        <LitigationCaseOrganizer
          workspacePath={workspacePath}
          record={detail}
          onClose={() => setOrganizer(false)}
          setStatus={setStatus}
          onAfterExecute={async () => {
            onSnapshot(await openWorkspace(workspacePath))
            setFiles(await listProjectFiles(workspacePath, recordPath))
          }}
        />
      )}
    </div>
  )
}
