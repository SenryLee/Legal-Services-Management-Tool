import type { RefObject } from 'react'
import { X } from 'lucide-react'
import { MODULE_ORDER, type ModuleKey, type WorkspaceSnapshot } from '../domain'
import type { RecordChanges } from '../storage/changes'
import { moduleIcons } from '../shared/constants'
import AddProjectDialog from '../features/projects/AddProjectDialog'

interface Props {
  creatingRef: RefObject<HTMLDialogElement | null>
  addingRef: RefObject<HTMLDialogElement | null>
  workspace: string
  snapshot: WorkspaceSnapshot
  onCreateModule: (key: ModuleKey) => void
  onAppliedProjectChanges: (changes: RecordChanges) => void
}

export function AppDialogs({
  creatingRef,
  addingRef,
  workspace,
  snapshot,
  onCreateModule,
  onAppliedProjectChanges,
}: Props) {
  return (
    <>
      <dialog
        className="app-dialog create-dialog"
        ref={creatingRef}
        aria-label="新建记录"
        onClick={e => {
          if (e.target === e.currentTarget) creatingRef.current?.close()
        }}
      >
        <div className="dialog-head">
          <h2>快速新建记录</h2>
          <button
            type="button"
            aria-label="取消新建"
            className="ghost icon-ctl-sm"
            onClick={() => creatingRef.current?.close()}
          >
            <X size={15} />
          </button>
        </div>
        <div className="create-grid">
          {MODULE_ORDER.map(key => {
            const Icon = moduleIcons[key]
            return (
              <button
                type="button"
                className="ghost create-choice"
                key={key}
                onClick={() => {
                  creatingRef.current?.close()
                  onCreateModule(key)
                }}
              >
                <span className="create-choice-icon" aria-hidden="true">
                  <Icon size={16} />
                </span>
                <span>{snapshot.config.modules[key].label}</span>
              </button>
            )
          })}
        </div>
      </dialog>

      <dialog
        className="app-dialog add-project-dialog"
        ref={addingRef}
        aria-label="添加项目文件夹"
        onClick={e => {
          if (e.target === e.currentTarget) addingRef.current?.close()
        }}
      >
        <button aria-label="取消添加" className="ghost dismiss" onClick={() => addingRef.current?.close()}>
          <X size={16} />
        </button>
        <div className="dialog-head">
          <h2>添加项目文件夹</h2>
        </div>
        <AddProjectDialog key={workspace} snapshot={snapshot} onApplied={onAppliedProjectChanges} />
      </dialog>
    </>
  )
}
