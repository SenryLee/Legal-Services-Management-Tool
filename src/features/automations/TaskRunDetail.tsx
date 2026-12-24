import type { RecordSummary } from '../../domain'
import { confirmAction } from '../../shared/utils'
import type { Run } from '../../storage/automations'
import type { Task } from '../../storage/task-draft'
import { stamp } from './task-format'

interface Props {
  detail: Run
  source: Task | undefined
  records: RecordSummary[]
  onBack: () => void
  onClose: () => void
  onOpen: (record: RecordSummary) => void
  onChat: (prompt: string, project: string) => void
  onError: (message: string) => void
  onRetry: (task: Task, runId: string) => void
  work: (fn: () => Promise<void>) => void
}

export function TaskRunDetail({
  detail,
  source,
  records,
  onBack,
  onClose,
  onOpen,
  onChat,
  onError,
  onRetry,
  work,
}: Props) {
  return (
    <>
      <button onClick={onBack}>返回列表</button>
      <h3>
        {detail.name} · {detail.state}
      </h3>
      <small>
        {detail.kind} · 版本 {detail.revision} · 计划 {stamp(detail.scheduled)} · 开始{' '}
        {stamp(detail.started)} · 结束 {stamp(detail.ended)} · 跳过 {detail.skipped} 期
      </small>
      <div className="at-note">{detail.text}</div>
      <div className="at-line">
        {detail.sources.map((id) => (
          <button
            key={id}
            onClick={() => {
              const list = records.filter((r) => r.id === id)
              if (list.length !== 1) return onError('来源已失效或编号重复')
              onClose()
              onOpen(list[0])
            }}
          >
            {id}
          </button>
        ))}
      </div>
      <div className="at-line">
        {source && ['失败', '中断'].includes(detail.state) && (
          <button onClick={() => onRetry(source, detail.id)}>重试</button>
        )}
        {source && (
          <button
            onClick={() =>
              work(async () => {
                if (await confirmAction('将本次结果带入前台助手？发送前可继续编辑。')) {
                  onClose()
                  onChat(detail.text, source.project)
                }
              })
            }
          >
            继续对话
          </button>
        )}
      </div>
    </>
  )
}
