import { todayIso } from '../../shared/constants'
import type { Run } from '../../storage/automations'
import { describe, template, type Task } from '../../storage/task-draft'
import { stamp } from './task-format'

interface Props {
  search: string
  filter: string
  runs: Run[]
  visibleRuns: Run[]
  matching: Task[]
  projectName: (id: string) => string
  onSearchChange: (val: string) => void
  onFilterChange: (val: string) => void
  onEdit: (task: Task) => void
  onViewRun: (run: Run) => void
  onRunNow: (task: Task) => void
  onAction: (task: Task, op: 'pause' | 'resume' | 'revoke' | 'delete') => void
  onShowHistory: (taskId: string) => void
}

export function TaskListSection({
  search,
  filter,
  runs,
  visibleRuns,
  matching,
  projectName,
  onSearchChange,
  onFilterChange,
  onEdit,
  onViewRun,
  onRunNow,
  onAction,
  onShowHistory,
}: Props) {
  return (
    <>
      <div className="at-line">
        <input placeholder="搜索任务" value={search} onChange={(e) => onSearchChange(e.target.value)} />
        <select aria-label="筛选任务" value={filter} onChange={(e) => onFilterChange(e.target.value)}>
          {['全部', '已启用', '已暂停', '待授权', '已完成', '执行记录'].map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
        <button className="primary" onClick={() => onEdit(template('custom', todayIso()))}>
          新建任务
        </button>
      </div>
      {filter === '执行记录'
        ? visibleRuns.map((r) => (
            <button className="at-item ghost" key={r.task + r.id} onClick={() => onViewRun(r)}>
              {r.unread ? '● ' : ''}
              {r.name} · {stamp(r.started)} · {r.kind} · {r.state}
            </button>
          ))
        : matching.map((x) => (
            <article className="at-item" key={x.id}>
              <strong>
                {x.name} · {x.state}
              </strong>
              <small>
                {describe(x.plan)} · {projectName(x.project)} · 下次 {stamp(x.next)} · 上次{' '}
                {runs.find((r) => r.task === x.id)?.state || '—'} {x.reason}
              </small>
              <div className="at-line">
                <button onClick={() => onEdit(x)}>{x.state === '待授权' ? '核对并授权' : '编辑'}</button>
                <button onClick={() => onRunNow(x)}>立即运行</button>
                {['已启用', '已暂停'].includes(x.state) && (
                  <button onClick={() => onAction(x, x.state === '已启用' ? 'pause' : 'resume')}>
                    {x.state === '已启用' ? '暂停' : '恢复'}
                  </button>
                )}
                <button onClick={() => onEdit({ ...x, id: '', revision: 0, name: x.name + ' 副本' })}>
                  复制
                </button>
                <button onClick={() => onShowHistory(x.id)}>历史</button>
                {x.ai && <button onClick={() => onAction(x, 'revoke')}>撤销授权</button>}
                <button onClick={() => onAction(x, 'delete')}>删除</button>
              </div>
            </article>
          ))}
      {!(filter === '执行记录' ? visibleRuns.length : matching.length) && <p>暂无匹配记录</p>}
    </>
  )
}
