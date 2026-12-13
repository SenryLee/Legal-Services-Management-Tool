import { useState } from 'react'
import { CheckCircle2, FilePlus2, FolderOpen, Loader2, Undo2 } from 'lucide-react'
import type { WorkspaceSnapshot } from '../../domain'
import { pickWorkspaceDirectory } from '../../storage/app-state'
import {
  addProjectFolder,
  createProjectFolder,
  inspectProjectFolder,
  moduleLabel,
  undoProjectAction,
  type AddProjectResult,
  type FolderInfo,
  type ProjectModule,
} from '../../storage/projects'
import { friendlyError } from '../../shared/utils'
import type { RecordChanges } from '../../storage/changes'

const defaultParent = (workspacePath: string, module: ProjectModule) =>
  `${workspacePath.replace(/\/+$/, '')}/matters/${module === 'litigation' ? '诉讼' : '非诉'}`

type Phase =
  | { step: 'form' }
  | { step: 'done'; result: AddProjectResult }

export default function AddProjectDialog({ snapshot, onApplied }: {
  snapshot: WorkspaceSnapshot
  onApplied: (changes: RecordChanges) => void
}) {
  const [mode, setMode] = useState<'pick' | 'create'>('pick')
  const [module, setModule] = useState<ProjectModule>('litigation')
  const [picked, setPicked] = useState<FolderInfo | null>(null)
  const [scope, setScope] = useState<'one' | 'children'>('one')
  const [name, setName] = useState('')
  const [parentDir, setParentDir] = useState(() => defaultParent(snapshot.workspacePath, 'litigation'))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [phase, setPhase] = useState<Phase>({ step: 'form' })
  const [undone, setUndone] = useState(false)
  const workspacePath = snapshot.workspacePath

  const reset = () => {
    setPicked(null)
    setScope('one')
    setName('')
    setParentDir(defaultParent(workspacePath, module))
    setError('')
    setPhase({ step: 'form' })
    setUndone(false)
  }

  const chooseFolder = async () => {
    setError('')
    const dir = await pickWorkspaceDirectory(picked?.dir || snapshot.workspacePath)
    if (!dir) return
    setBusy(true)
    try {
      setPicked(await inspectProjectFolder(workspacePath, dir))
      setScope('one')
    } catch (e) {
      setError(friendlyError(e))
    } finally {
      setBusy(false)
    }
  }

  const chooseParent = async () => {
    setError('')
    const dir = await pickWorkspaceDirectory(parentDir)
    if (!dir) return
    setParentDir(dir)
  }

  const submit = async () => {
    setError('')
    if (mode === 'create' && !name.trim()) {
      setError('请填写文件夹名称。')
      return
    }
    if (mode === 'pick' && !picked) {
      setError('请先选择文件夹。')
      return
    }
    setBusy(true)
    try {
      const result = mode === 'pick'
        ? await addProjectFolder(workspacePath, picked!.dir, module, scope === 'children' ? 'children' : undefined)
        : await createProjectFolder(workspacePath, parentDir, name.trim(), module)
      onApplied(result.changes)
      setPhase({ step: 'done', result })
    } catch (e) {
      setError(friendlyError(e))
    } finally {
      setBusy(false)
    }
  }

  const undo = async () => {
    const token = phase.step === 'done' ? phase.result.items.find(item => item.undoToken)?.undoToken : null
    if (!token) return
    setBusy(true)
    try {
      onApplied(await undoProjectAction(workspacePath, token))
      setUndone(true)
    } catch (e) {
      setError(friendlyError(e))
    } finally {
      setBusy(false)
    }
  }

  const outcomeText: Record<string, string> = {
    created: '已建立基础档案 index.md',
    adopted: '已补全已有 index.md 的档案字段',
    ready: '文件夹里已有完整档案，已登记',
    exists: '这个文件夹已经是台账里的项目',
  }

  if (phase.step === 'done') {
    const item = phase.result.items[0]
    return <div className="add-project">
      <div className="np-done">
        <CheckCircle2 size={26} className="np-done-icon" />
        <h2>已添加 {phase.result.items.length} 个项目</h2>
        {item && <p className="np-path" title={item.dir}>{item.dir}</p>}
        {item && <p className="np-note">{outcomeText[item.outcome] ?? item.outcome}</p>}
        {phase.result.skipped?.length ? (
          <p className="np-skipped">{phase.result.skipped.join('；')}</p>
        ) : null}
        {undone && <p className="np-note">已撤销，文件恢复原样。</p>}
        <div className="dlg-foot">
          {!undone && item?.undoToken && (
            <button type="button" className="ghost" disabled={busy} onClick={undo}>
              <Undo2 size={15} />撤销
            </button>
          )}
          <button type="button" className="primary" autoFocus onClick={reset}>继续添加</button>
        </div>
      </div>
    </div>
  }

  return <div className="add-project">
    <div className="np-modes">
      {(['pick', 'create'] as const).map(value => (
        <button
          key={value}
          type="button"
          className={'np-mode' + (mode === value ? ' chosen' : '')}
          onClick={() => { setMode(value); setError('') }}
        >
          {value === 'pick' ? <FolderOpen size={16} /> : <FilePlus2 size={16} />}
          <span>
            <strong>{value === 'pick' ? '选择已有的文件夹' : '新建文件夹'}</strong>
            <small>{value === 'pick' ? '把本地现有项目文件夹挂进台账' : '在指定位置新建项目文件夹'}</small>
          </span>
        </button>
      ))}
    </div>

    <div className="np-field">
      <label>项目类型</label>
      <div className="np-type lg-group">
        {(['litigation', 'non_litigation'] as const).map(value => (
          <button
            key={value}
            type="button"
            className={module === value ? 'chosen' : ''}
            onClick={() => {
              setModule(value)
              if (mode === 'create') setParentDir(defaultParent(workspacePath, value))
            }}
          >
            {moduleLabel(value)}
          </button>
        ))}
      </div>
    </div>

    {mode === 'pick' ? (
      <div className="np-field">
        <label>文件夹</label>
        {picked ? (
          <div className="np-picked">
            <div className="np-path" title={picked.dir}>{picked.dir}</div>
            <div className="np-status">
              {picked.existingRecord ? <span className="tag">已在台账</span> : null}
              {picked.indexState === 'ready' && !picked.existingRecord ? <span className="tag">档案完整</span> : null}
              {picked.indexState === 'needs_fields' ? <span className="tag">将补全档案</span> : null}
              {picked.indexState === 'none' ? <span className="tag">将新建档案</span> : null}
              {picked.dir.startsWith(workspacePath) ? null : <span className="tag tag-ext">工作区之外</span>}
            </div>
            {picked.childFolders > 0 && !picked.existingRecord ? (
              <div className="np-scope">
                <label><input type="radio" checked={scope === 'one'} onChange={() => setScope('one')} />只添加这个文件夹</label>
                <label><input type="radio" checked={scope === 'children'} onChange={() => setScope('children')} />把里面 {picked.childFolders} 个子文件夹分别添加</label>
              </div>
            ) : null}
            <button type="button" className="ghost np-rechoose" disabled={busy} onClick={chooseFolder}>更换文件夹…</button>
          </div>
        ) : (
          <button type="button" className="np-choose" disabled={busy} onClick={chooseFolder}>
            {busy ? <Loader2 className="spinning" size={16} /> : <FolderOpen size={16} />}
            选择文件夹…
          </button>
        )}
      </div>
    ) : (
      <>
        <div className="np-field">
          <label>文件夹名称</label>
          <input value={name} onChange={event => setName(event.target.value)} placeholder="例如：蓝澜花园施工合同纠纷" autoFocus />
        </div>
        <div className="np-field">
          <label>保存位置</label>
          <div className="np-locrow">
            <span className="np-path" title={parentDir}>{parentDir}</span>
            <button type="button" className="ghost" disabled={busy} onClick={chooseParent}>更改位置…</button>
          </div>
        </div>
      </>
    )}

    {error && <p className="np-error" role="alert">{error}</p>}

    <div className="dlg-foot">
      <button type="button" className="primary" disabled={busy || (mode === 'pick' ? !picked : !name.trim())} onClick={submit}>
        {busy && <Loader2 className="spinning" size={15} />}
        {mode === 'pick' ? '添加项目' : '新建项目'}
      </button>
    </div>
  </div>
}
