import { useMemo } from 'react'
import {
  CalendarDays,
  CheckCircle2,
  FileInput,
  FileText,
  FolderOpen,
  Inbox,
  Landmark,
  ListTodo,
  Plus,
  ReceiptText,
  Search,
  ShieldCheck,
  Sparkles,
  Users,
} from 'lucide-react'
import type { ModuleKey, RecordSummary } from '../domain'
import { closedInvoiceStatuses, today } from '../shared/constants'
import { formatDateLabel, isClosedStatus, moneyValue, textValue } from '../shared/utils'
import Metric from './Metric'
import CalendarMonthView from './CalendarMonthView'

const MODULE_LABELS: Record<ModuleKey, string> = {
  client: '客户',
  conflict_check: '利冲',
  service_contract: '合同',
  litigation: '诉讼',
  non_litigation: '非诉',
  invoice: '开票',
  calendar_event: '日历',
}

const moneyLabel = (value: number): string => {
  if (value >= 10000) return `¥${(value / 10000).toFixed(1)}万`
  return `¥${value.toLocaleString()}`
}

export default function Dashboard({
  records,
  setActive,
  onSeedDemo,
  month,
  setMonth,
  workspacePath,
  syncLabel,
}: {
  records: RecordSummary[]
  setActive: (key: ModuleKey) => void
  onSeedDemo: () => void
  month: string
  setMonth: (month: string) => void
  workspacePath: string
  syncLabel: string
}) {
  const metrics = useMemo(() => {
    const clients = records.filter((item) => item.module === 'client')
    const newClientsThisMonth = clients.filter((item) => {
      const created = textValue(item.fields.created_at ?? item.date)
      return created && created.startsWith(month)
    }).length

    const litigationCases = records.filter(
      (item) => item.module === 'litigation' && !isClosedStatus(item.fields.status ?? item.status),
    )
    const urgentDeadlines = litigationCases.filter((item) => {
      const deadline = textValue(item.fields.limitation_deadline)
      if (!deadline) return false
      const diff = Math.round(
        (new Date(`${deadline}T00:00:00`).getTime() - new Date(`${today}T00:00:00`).getTime()) / 86_400_000,
      )
      return diff <= 7
    }).length

    const nonLitigationCases = records.filter(
      (item) => item.module === 'non_litigation' && !isClosedStatus(item.fields.status ?? item.status),
    )
    const pendingDelivery = nonLitigationCases.filter((item) => {
      const deadline = textValue(item.fields.delivery_deadline)
      return deadline && deadline >= today
    }).length

    const openInvoices = records.filter(
      (item) =>
        item.module === 'invoice' &&
        !closedInvoiceStatuses.has(textValue(item.fields.invoice_status)),
    )
    const receivableTotal = openInvoices.reduce(
      (sum, item) => sum + moneyValue(item.fields.receivable_amount),
      0,
    )

    return {
      client: clients.length,
      newClientsThisMonth,
      litigation: litigationCases.length,
      urgentDeadlines,
      nonLitigation: nonLitigationCases.length,
      pendingDelivery,
      invoiceOpen: openInvoices.length,
      receivableTotal,
    }
  }, [records, month])

  const recentRecords = useMemo(
    () =>
      [...records]
        .sort((left, right) =>
          (right.date ?? '').localeCompare(left.date ?? ''),
        )
        .slice(0, 6),
    [records],
  )

  const calendarItems = useMemo(
    () =>
      records
        .filter((item) => item.module === 'calendar_event')
        .map((item) => ({
          id: item.id,
          title: item.title,
          date: textValue(item.fields.date ?? item.date),
          time: textValue(item.fields.time),
          type: textValue(item.fields.event_type || '日程'),
          status: textValue(item.fields.status ?? item.status),
          relatedMatter: textValue(item.fields.related_matter),
        }))
        .filter((item) => item.date && (item.date >= today || !isClosedStatus(item.status)))
        .sort((left, right) => {
          const leftIsUpcoming = left.date >= today
          const rightIsUpcoming = right.date >= today
          if (leftIsUpcoming !== rightIsUpcoming) return leftIsUpcoming ? -1 : 1

          const leftValue = `${left.date} ${left.time}`
          const rightValue = `${right.date} ${right.time}`
          return leftIsUpcoming
            ? leftValue.localeCompare(rightValue)
            : rightValue.localeCompare(leftValue)
        })
        .slice(0, 8),
    [records],
  )

  const taskItems = useMemo(() => {
    const items: Array<{
      id: string
      title: string
      date: string
      source: string
      detail: string
      status: string
    }> = []

    records.forEach((record) => {
      const status = textValue(record.fields.status ?? record.status)
      if (isClosedStatus(status)) return

      if (record.module === 'calendar_event') {
        const eventType = textValue(record.fields.event_type)
        if (eventType === '任务' || eventType === '跟进') {
          items.push({
            id: `${record.id}-calendar-task`,
            title: record.title,
            date: textValue(record.fields.date ?? record.date),
            source: eventType,
            detail: textValue(record.fields.related_matter),
            status,
          })
        }
        return
      }

      if (record.module === 'litigation') {
        const nextTask = textValue(record.fields.next_task)
        const nextTaskDue = textValue(record.fields.next_task_due)
        const keyDeadline = textValue(record.fields.limitation_deadline)
        if (nextTask || nextTaskDue) {
          items.push({
            id: `${record.id}-next-task`,
            title: nextTask || `${record.title} · 下一步`,
            date: nextTaskDue,
            source: '诉讼',
            detail: record.title,
            status,
          })
        }
        if (keyDeadline) {
          items.push({
            id: `${record.id}-deadline`,
            title: `${record.title} · 关键期限`,
            date: keyDeadline,
            source: '期限',
            detail: textValue(record.fields.court || record.fields.case_number),
            status,
          })
        }
        return
      }

      if (record.module === 'non_litigation') {
        const deadline = textValue(record.fields.delivery_deadline)
        if (deadline) {
          items.push({
            id: `${record.id}-delivery`,
            title: `${record.title} · 交付`,
            date: deadline,
            source: '非诉',
            detail: textValue(record.fields.client_name),
            status,
          })
        }
        return
      }

      if (record.module === 'invoice') {
        const invoiceStatus = textValue(record.fields.invoice_status)
        if (invoiceStatus && !closedInvoiceStatuses.has(invoiceStatus)) {
          const receivable = moneyValue(record.fields.receivable_amount)
          const paid = moneyValue(record.fields.paid_amount)
          items.push({
            id: `${record.id}-invoice`,
            title: record.title,
            date: textValue(record.fields.invoice_date),
            source: '开票',
            detail: receivable > 0 ? `应收 ${receivable}，已收 ${paid}` : textValue(record.fields.client_name),
            status: invoiceStatus,
          })
        }
      }
    })

    return items
      .sort((left, right) => (left.date || '9999-12-31').localeCompare(right.date || '9999-12-31'))
      .slice(0, 8)
  }, [records])

  const quickActions: Array<{ key: ModuleKey | 'drafting' | 'inbox'; label: string; icon: typeof Users }> = [
    { key: 'client', label: '新建客户', icon: Users },
    { key: 'litigation', label: '新建案件', icon: Landmark },
    { key: 'conflict_check', label: '利冲检查', icon: ShieldCheck },
    { key: 'drafting', label: '文书起草', icon: FileText },
    { key: 'inbox', label: '收件箱', icon: Inbox },
    { key: 'invoice', label: '新开发票', icon: ReceiptText },
  ]

  return (
    <div className="dashboard-grid">
      <Metric
        title="客户档案"
        value={metrics.client}
        icon={Users}
        onClick={() => setActive('client')}
        subtitle={metrics.newClientsThisMonth > 0 ? `本月新增 ${metrics.newClientsThisMonth}` : undefined}
      />
      <Metric
        title="诉讼案件"
        value={metrics.litigation}
        icon={Landmark}
        onClick={() => setActive('litigation')}
        badge={metrics.urgentDeadlines > 0 ? `${metrics.urgentDeadlines} 紧急` : undefined}
        badgeTone={metrics.urgentDeadlines > 0 ? 'red' : 'blue'}
      />
      <Metric
        title="非诉业务"
        value={metrics.nonLitigation}
        icon={FileInput}
        onClick={() => setActive('non_litigation')}
        subtitle={metrics.pendingDelivery > 0 ? `${metrics.pendingDelivery} 待交付` : undefined}
      />
      <Metric
        title="待核开票"
        value={metrics.invoiceOpen}
        icon={ReceiptText}
        onClick={() => setActive('invoice')}
        subtitle={metrics.receivableTotal > 0 ? `应收 ${moneyLabel(metrics.receivableTotal)}` : undefined}
      />

      <section className="wide-panel quick-actions-panel">
        <div className="section-title">
          <div>
            <h2>快捷操作</h2>
            <span>常用功能一键直达</span>
          </div>
        </div>
        <div className="quick-actions">
          {quickActions.map((action) => (
            <button
              key={action.label}
              type="button"
              className="quick-action-btn"
              onClick={() => setActive(action.key as ModuleKey)}
            >
              <action.icon size={18} />
              <span>{action.label}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="wide-panel recent-records-panel">
        <div className="section-title">
          <div>
            <h2>最近记录</h2>
            <span>跨模块最新动态</span>
          </div>
          <button type="button" onClick={() => setActive('calendar_event')}>
            查看全部
          </button>
        </div>
        <div className="recent-records">
          {recentRecords.length === 0 ? (
            <div className="empty-block">
              <p>暂无记录。</p>
              <button type="button" onClick={onSeedDemo}>
                <Sparkles size={14} /> 一键载入示例数据
              </button>
            </div>
          ) : (
            recentRecords.map((record) => (
              <article
                key={record.id}
                className="recent-record-row"
                onClick={() => setActive(record.module)}
              >
                <em className="recent-tag">{MODULE_LABELS[record.module] ?? record.module}</em>
                <div>
                  <strong>{record.title}</strong>
                  <span>{record.date ? formatDateLabel(record.date) : '—'}</span>
                </div>
              </article>
            ))
          )}
        </div>
      </section>

      <CalendarMonthView
        records={records}
        month={month}
        setMonth={setMonth}
        className="dashboard-calendar"
      />

      <section className="wide-panel">
        <div className="section-title">
          <div>
            <h2>近期日程</h2>
            <span>开庭、会议、交付、期限和跟进安排</span>
          </div>
          <button type="button" onClick={() => setActive('calendar_event')}>
            <CalendarDays size={14} /> 进入日历
          </button>
        </div>
        <div className="schedule-list">
          {calendarItems.length === 0 ? (
            <div className="empty-block">
              <p>暂无近期日程。</p>
              <button type="button" onClick={onSeedDemo}>
                <Sparkles size={14} /> 一键载入示例数据
              </button>
            </div>
          ) : (
            calendarItems.map((item) => (
              <article key={item.id} className={item.date < today ? 'overdue' : ''}>
                <time>
                  <strong>{formatDateLabel(item.date)}</strong>
                  <span>{item.date}{item.time ? ` ${item.time}` : ''}</span>
                </time>
                <div>
                  <strong>{item.title}</strong>
                  <span>{item.relatedMatter || item.status || '未关联事项'}</span>
                </div>
                <em>{item.type}</em>
              </article>
            ))
          )}
        </div>
      </section>

      <section className="wide-panel">
        <div className="section-title">
          <div>
            <h2>待办任务</h2>
            <span>从日历任务、诉讼进度、非诉交付和开票状态汇总</span>
          </div>
          <button type="button" onClick={() => setActive('litigation')}>
            <ListTodo size={14} /> 查看来源
          </button>
        </div>
        <div className="task-list">
          {taskItems.length === 0 ? (
            <div className="empty-block">
              <p>暂无待办任务。</p>
              <button type="button" onClick={() => setActive('calendar_event')}>
                <Plus size={14} /> 新增日程任务
              </button>
            </div>
          ) : (
            taskItems.map((item) => (
              <article key={item.id} className={item.date && item.date < today ? 'overdue' : ''}>
                <CheckCircle2 size={16} />
                <div>
                  <strong>{item.title}</strong>
                  <span>{item.detail || item.status || '待处理'}</span>
                </div>
                <time>{item.date ? formatDateLabel(item.date) : '未设期限'}</time>
                <em>{item.source}</em>
              </article>
            ))
          )}
        </div>
      </section>

      <footer className="dashboard-status-bar">
        <span className="status-path" title={workspacePath}>
          <FolderOpen size={13} /> {workspacePath || '未选择工作区'}
        </span>
        <span className="status-sync">
          <Search size={13} /> {syncLabel}
        </span>
        <span className="status-ok">系统运行正常</span>
      </footer>
    </div>
  )
}
