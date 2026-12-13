import { useMemo, useRef, useState } from 'react'
import { ArrowRight, CalendarDays, ChevronLeft, ChevronRight, FilePenLine, Inbox, Plus, ShieldCheck } from 'lucide-react'
import { useSlidingLens } from '../liquid-glass/useSlidingLens'
import type { ModuleKey, RecordSummary } from '../domain'
import { closedInvoiceStatuses, moduleIcons, todayIso } from '../shared/constants'
import { sourceField } from '../shared/calendar'
import { localIsoDate } from '../shared/date'
import { formatDateLabel, isClosedStatus, moneyValue, textValue } from '../shared/utils'

const moduleLabels: Record<ModuleKey, string> = {
  client: '客户', conflict_check: '利冲', service_contract: '合同', litigation: '诉讼', non_litigation: '非诉', invoice: '开票', calendar_event: '日程',
}
const schedules = (records: RecordSummary[]) => {
  const items: {key: string; title: string; date: string; time: string; type: string; record: RecordSummary}[] = []
  const linked = new Set<string>()
  const byId = new Map(records.map(r => [r.id, r]))
  for (const r of records) {
    if (r.module !== 'calendar_event') continue
    const source = byId.get(textValue(r.fields.source_record_id))
    const field = source ? sourceField(r, source.module) : ''
    if (source && field) linked.add(source.id + field)
    if (field === 'received_at') continue // 接收日留在日历里，不把历史接收日期列为逾期任务。
    const date = textValue(r.fields.date ?? r.date)
    if (!date || isClosedStatus(r.status) || isClosedStatus(source?.status)) continue
    items.push({ key: r.path ?? r.id, date, title: r.title, time: textValue(r.fields.time), type: textValue(r.fields.event_type) || '日程', record: r })
  }
  for (const r of records) {
    if (isClosedStatus(r.status)) continue
    const add = (key: string, type: string, title = r.title) => {
      const date = textValue(r.fields[key])
      if (linked.has(r.id + key) || (!date && key !== 'next_task_due')) return
      items.push({ key: (r.path ?? r.id) + key, date, type, title, time: '', record: r })
    }
    if (r.module === 'litigation') {
      add('hearing_date', '开庭')
      add('limitation_deadline', '期限')
      if (r.fields.next_task || r.fields.next_task_due) add('next_task_due', '任务', textValue(r.fields.next_task) || r.title)
    }
    if (r.module === 'non_litigation') add('delivery_deadline', '交付')
  }
  return items.sort((a,b) => (a.date || '9999').localeCompare(b.date || '9999') || a.time.localeCompare(b.time))
}

export default function Dashboard({ records, onNavigate, onSeedDemo, onOpen }: {
  records: RecordSummary[]
  onNavigate: (page: ModuleKey | 'drafting' | 'inbox', request?: { action: 'create' }) => void
  onSeedDemo: () => void
  onOpen: (record: RecordSummary) => void
}) {
  const today = todayIso()
  const [day, setDay] = useState('')
  const [offset, setOffset] = useState(0)
  const [overdue, setOverdue] = useState(false)
  const [more, setMore] = useState(false)
  const tabsRef = useRef<HTMLDivElement>(null)
  const tabsLensRef = useSlidingLens(tabsRef, 'button.chosen', [day, overdue], 'horizontal')
  const items = useMemo(() => schedules(records), [records])
  const late = items.filter(item => item.date && item.date < today)
  const list = day ? items.filter(item => item.date === day) : overdue ? late : items.filter(item => !item.date || item.date >= today)
  const recent = records.filter(r => r.module !== 'calendar_event' && moduleLabels[r.module]).slice(0, 6)
  const invoices = records.filter(r => r.module === 'invoice' && !closedInvoiceStatuses.has(textValue(r.fields.invoice_status)))
  const money = invoices.reduce((total, r) => total + moneyValue(r.fields.receivable_amount), 0)
  const matters = records.filter(r => !isClosedStatus(r.status))
  const stats: [ModuleKey, string, number, string][] = [
    ['client','客户档案',records.filter(r => r.module === 'client').length, ''],
    ['litigation','在办诉讼',matters.filter(r => r.module === 'litigation').length, ''],
    ['non_litigation','在办非诉',matters.filter(r => r.module === 'non_litigation').length, ''],
    ['invoice','待核开票',invoices.length, money > 0 ? '应收 ¥' + money.toLocaleString('zh-CN') : ''],
  ]
  const now = new Date(today + 'T12:00:00')
  const first = new Date(now.getFullYear(), now.getMonth() + offset, 1)
  const month = first.getMonth()
  const marked = new Set(items.map(item => item.date))
  const start = (first.getDay() + 6) % 7
  const days = new Date(first.getFullYear(), month + 1, 0).getDate()
  const actions = [
    { label:'新建案件', icon:Plus, run:() => onNavigate('litigation',{action:'create'}) },
    { label:'利冲检查', icon:ShieldCheck, run:() => onNavigate('conflict_check',{action:'create'}) },
    { label:'文书起草', icon:FilePenLine, run:() => onNavigate('drafting') },
    { label:'导入材料', icon:Inbox, run:() => onNavigate('inbox') },
  ]

  return <div className="overview">
    <div className="overview-main">
      <div className="stat-strip">
        {stats.map(([key,label,count,hint]) => {
          const Icon = moduleIcons[key]
          return <button type="button" key={key} onClick={() => onNavigate(key)} title={hint || label}>
            <span className="stat-label"><span className="stat-icon" aria-hidden="true"><Icon size={15}/></span>{label}</span>
            <div className="stat-foot">
              <strong>{count}</strong>
              {hint && <small className="stat-hint">{hint}</small>}
            </div>
          </button>
        })}
      </div>
      <section className="agenda overview-card">
        <div className="home-heading">
          <h2>{day ? day.slice(5).replace('-', ' 月 ') + ' 日' : '待办日程'}</h2>
          <div ref={tabsRef} className="home-tabs lg-lens-track">
            <div ref={tabsLensRef} className="lg-sliding-lens" aria-hidden="true" />
            <button type="button" className={!day && !overdue ? 'chosen' : ''} onClick={() => { setDay(''); setOverdue(false); setMore(false) }}>近期</button>
            <button type="button" className={!day && overdue ? 'chosen' : ''} onClick={() => { setDay(''); setOverdue(true); setMore(false) }}>逾期 <span>{late.length}</span></button>
          </div>
          <button type="button" className="ghost more-link" onClick={() => onNavigate('calendar_event')}>全部日程<ArrowRight size={14}/></button>
        </div>
        {!list.length && <div className="empty-state"><CalendarDays size={26}/>
          {day ? '当天没有待办日程' : overdue ? '没有逾期日程' : '暂时没有近期日程'}
          <button className="ghost" onClick={() => onNavigate('calendar_event', { action:'create' })}><Plus size={14}/>新建日程</button>
        </div>}
        {list.slice(0, more ? undefined : 5).map(item =>
          <button key={item.key} className="agenda-row" onClick={() => onOpen(item.record)}>
            <time>{item.date ? item.date.slice(5).replace('-', '/') : '待定'}<small>{item.time || '全天'}</small></time>
            <span className="activity-type" data-type={item.type}>{item.type}</span>
            <span className="agenda-name">{item.title}</span>
            <span className={item.date && item.date < today ? 'late' : 'muted'}>{formatDateLabel(item.date)}</span>
          </button>)}
        {list.length > 5 && <button className="ghost expand-list" onClick={() => setMore(!more)}>{more ? '收起' : '展开其余 ' + (list.length - 5) + ' 项'}</button>}
      </section>
      <section className="overview-card">
        <div className="home-heading"><h2>最近业务</h2><span className="muted">按业务日期</span></div>
        {recent.map(r => {
          const Icon = moduleIcons[r.module]
          return <button key={r.path ?? r.id} className="record-line" onClick={() => onOpen(r)}>
            <Icon size={16}/><span>{moduleLabels[r.module]}</span><strong>{r.title}</strong><span>{r.status}</span><time>{r.date}</time>
          </button>
        })}
        {!recent.length && <div className="empty-state">暂无业务记录<button onClick={onSeedDemo}>载入示例数据</button></div>}
      </section>
    </div>
    <aside className="home-rail">
      <div className="home-calendar overview-card">
        <div className="home-heading">
          <h2>{first.getFullYear()} 年 {month + 1} 月</h2>
          <div className="month-nav lg-group">
            <button type="button" className="ghost" aria-label="上个月" onClick={() => setOffset(offset - 1)}><ChevronLeft size={15}/></button>
            <button type="button" className="ghost" onClick={() => { setOffset(0); setDay(today) }}>今天</button>
            <button type="button" className="ghost" aria-label="下个月" onClick={() => setOffset(offset + 1)}><ChevronRight size={15}/></button>
          </div>
        </div>
        <div className="day-grid">
          {Array.from('一二三四五六日').map(d => <span key={d}>{d}</span>)}
          {Array.from({ length: Math.ceil((start + days) / 7) * 7 }, (_, i) => {
            const d = new Date(first.getFullYear(), month, i - start + 1)
            const iso = localIsoDate(d)
            return <button key={iso} aria-label={iso} aria-pressed={day === iso} data-today={iso === today}
              data-mark={marked.has(iso)} disabled={month !== d.getMonth()}
              onClick={() => { setDay(iso === day ? '' : iso); setMore(false) }}>{d.getDate()}</button>
          })}
        </div>
      </div>
      <section className="overview-card">
        <h2>常用操作</h2>
        <div className="home-shortcuts">{actions.map(({ label, icon:Icon, run }) =>
          <button type="button" key={label} onClick={run}><span className="shortcut-icon" aria-hidden="true"><Icon size={16}/></span><span>{label}</span></button>)}</div>
      </section>
      <section className="overview-card">
        <div className="home-heading"><h2>待核开票</h2><button type="button" className="ghost more-link" onClick={() => onNavigate('invoice')}>查看<ArrowRight size={14}/></button></div>
        {invoices.slice(0,3).map(r => <button className="invoice-link" key={r.path ?? r.id} onClick={() => onOpen(r)}>
          <span>{r.title}</span><strong>¥{moneyValue(r.fields.receivable_amount).toLocaleString('zh-CN')}</strong></button>)}
        <p className="muted">合计应收 ¥{money.toLocaleString('zh-CN')}</p>
      </section>
    </aside>
  </div>
}
