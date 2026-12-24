import { Check, ChevronLeft, ChevronRight, Plus, Trash2 } from 'lucide-react'
import type { ModuleKey, RecordSummary } from '../../domain'
import type { ScheduleItem } from '../../shared/calendar'
import type { Task } from '../../storage/task-draft'
import type { QuickTodo } from '../../storage/ui-prefs'
import Tasks from '../automations/Tasks'
import { WEEKDAYS, type CalendarCell } from './home-calendar'

interface Props {
  workspacePath: string
  records: RecordSummary[]
  today: string
  calMonth: number
  monthCells: Array<CalendarCell | null>
  selectedDay: string
  scheduleDates: Map<string, ScheduleItem[]>
  selectedSchedules: ScheduleItem[]
  upcomingSchedules: ScheduleItem[]
  lateSchedules: ScheduleItem[]
  todos: QuickTodo[]
  addingTodo: boolean
  todoDraft: string
  request: Task | null
  aiReady: boolean
  onNavigate: (page: ModuleKey | 'inbox' | 'notes' | 'drafting' | 'skills' | 'settings') => void
  onOpen: (record: RecordSummary) => void
  onConfigureAi: () => void
  onShiftMonth: (delta: number) => void
  onSelectDay: (iso: string) => void
  onStartAddTodo: () => void
  onTodoDraftChange: (value: string) => void
  onCommitTodo: () => void
  onCancelTodo: () => void
  onToggleTodo: (id: string) => void
  onRemoveTodo: (id: string) => void
  onTaskChat: (value: string, projectId: string) => void
}

export function HomeRightRail({
  workspacePath,
  records,
  today,
  calMonth,
  monthCells,
  selectedDay,
  scheduleDates,
  selectedSchedules,
  upcomingSchedules,
  lateSchedules,
  todos,
  addingTodo,
  todoDraft,
  request,
  aiReady,
  onNavigate,
  onOpen,
  onConfigureAi,
  onShiftMonth,
  onSelectDay,
  onStartAddTodo,
  onTodoDraftChange,
  onCommitTodo,
  onCancelTodo,
  onToggleTodo,
  onRemoveTodo,
  onTaskChat,
}: Props) {
  return (
    <aside className="home-right-rail" aria-label="开庭日历与定时任务">
      <div className="rail-upper">
        <section className="mini-calendar-block">
          <div className="rail-section-head">
            <button
              type="button"
              className="rail-title-btn"
              title="展开完整日程月历"
              onClick={() => onNavigate('calendar_event')}
            >
              开庭日历 · {calMonth + 1}月
            </button>
            <div className="mini-cal-nav">
              <button type="button" className="icon-ctl-sm" aria-label="上个月" onClick={() => onShiftMonth(-1)}>
                <ChevronLeft size={13} />
              </button>
              <button type="button" className="icon-ctl-sm" aria-label="下个月" onClick={() => onShiftMonth(1)}>
                <ChevronRight size={13} />
              </button>
            </div>
          </div>

          <div className="mini-cal-grid">
            {WEEKDAYS.map(w => (
              <span key={w} className="mini-cal-dow">
                {w}
              </span>
            ))}
            {monthCells.map((cell, idx) =>
              cell ? (
                <button
                  key={cell.iso}
                  type="button"
                  className={
                    'mini-cal-day' +
                    (cell.iso === selectedDay ? ' selected' : '') +
                    (cell.iso === today && cell.iso !== selectedDay ? ' is-today' : '')
                  }
                  onClick={() => onSelectDay(cell.iso)}
                >
                  <span>{cell.day}</span>
                  {scheduleDates.has(cell.iso) && <span className="mini-cal-dot" aria-hidden="true" />}
                </button>
              ) : (
                <span key={`empty-${idx}`} className="mini-cal-empty" />
              ),
            )}
          </div>

          <div className="mini-cal-agenda">
            {selectedSchedules.length > 0 ? (
              selectedSchedules.slice(0, 3).map(item => (
                <button
                  key={item.key}
                  type="button"
                  className="mini-agenda-item"
                  onClick={() => onOpen(item.record)}
                >
                  <span className="mini-agenda-time">{item.time || item.type}</span>
                  <span className="mini-agenda-title">{item.title}</span>
                </button>
              ))
            ) : upcomingSchedules.length > 0 ? (
              upcomingSchedules.slice(0, 2).map(item => (
                <button
                  key={item.key}
                  type="button"
                  className="mini-agenda-item"
                  onClick={() => onOpen(item.record)}
                >
                  <span className="mini-agenda-time">
                    {item.date ? item.date.slice(5).replace('-', '/') : '待定'}
                  </span>
                  <span className="mini-agenda-title">{item.title}</span>
                </button>
              ))
            ) : (
              <p className="rail-empty-hint">{selectedDay.slice(5).replace('-', '/')} 暂无开庭或日程</p>
            )}
          </div>
        </section>

        <section className="rail-todos-block">
          <div className="rail-section-head">
            <span className="rail-kicker">待办</span>
            <button
              type="button"
              className="icon-ctl-sm"
              title="新增一条待办"
              aria-label="新增待办"
              onClick={onStartAddTodo}
            >
              <Plus size={13} />
            </button>
          </div>

          {addingTodo && (
            <form
              className="todo-inline-form"
              onSubmit={e => {
                e.preventDefault()
                onCommitTodo()
              }}
            >
              <input
                autoFocus
                value={todoDraft}
                onChange={e => onTodoDraftChange(e.target.value)}
                onBlur={onCommitTodo}
                onKeyDown={e => {
                  if (e.key === 'Escape') onCancelTodo()
                }}
                placeholder="输入待办事项，回车确认…"
              />
            </form>
          )}

          <div className="todo-list">
            {todos.map(item => (
              <div key={item.id} className={'todo-item' + (item.done ? ' done' : '')}>
                <button
                  type="button"
                  className="todo-check-btn"
                  aria-pressed={item.done}
                  onClick={() => onToggleTodo(item.id)}
                >
                  <span className="todo-box">{item.done && <Check size={10} strokeWidth={2.5} />}</span>
                  <span className="todo-text">{item.text}</span>
                </button>
                <button
                  type="button"
                  className="icon-ctl-sm todo-del"
                  aria-label="删除待办"
                  onClick={() => onRemoveTodo(item.id)}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}

            {!todos.length &&
              !addingTodo &&
              (lateSchedules.length > 0 || upcomingSchedules.length > 0 ? (
                [...lateSchedules.slice(0, 2), ...upcomingSchedules.slice(0, 2)].slice(0, 3).map(item => (
                  <button
                    key={item.key}
                    type="button"
                    className="todo-record-hint"
                    onClick={() => onOpen(item.record)}
                  >
                    <span className="todo-box" />
                    <span className="todo-text">{item.title}</span>
                    <span className={item.date && item.date < today ? 'todo-due late' : 'todo-due'}>
                      {item.date ? item.date.slice(5).replace('-', '/') : ''}
                    </span>
                  </button>
                ))
              ) : (
                <button type="button" className="rail-empty-btn" onClick={onStartAddTodo}>
                  暂无待办，点 + 快速记录
                </button>
              ))}
          </div>
        </section>
      </div>

      <div className="rail-lower">
        <Tasks
          root={workspacePath}
          request={request}
          ready={aiReady}
          configure={onConfigureAi}
          records={records}
          onOpen={onOpen}
          onChat={onTaskChat}
        />
      </div>
    </aside>
  )
}
