import { useEffect, useMemo, useState } from 'react'
import { ArrowRight, CalendarDays, FilePenLine, Inbox, MessageSquarePlus, Plus, Send, ShieldCheck } from 'lucide-react'
import { collectSchedules } from '../shared/calendar'
import { moduleIcons, todayIso } from '../shared/constants'
import { formatDateLabel, isClosedStatus } from '../shared/utils'
import type { ModuleKey, RecordSummary } from '../domain'
import type { RecordChanges } from '../storage/changes'
import { isTauri } from '../storage/app-state'
import Tasks from './automations/Tasks'
import { template, type Task } from '../storage/task-draft'
import AssistantPane from './projects/AssistantPane'
import { listSkills, type SkillInfo } from '../storage/skills'

export default function Home({ records, workspacePath, onOpen, onNavigate, onAddProject, onSeedDemo, onChanges, onRefresh, setStatus, aiReady, onConfigureAi }: {
  records: RecordSummary[]
  workspacePath: string
  onOpen: (record: RecordSummary) => void
  onNavigate: (page: ModuleKey | 'drafting' | 'inbox' | 'settings', request?: { action: 'create' }) => void
  onAddProject: () => void
  onSeedDemo: () => void
  onChanges: (changes: RecordChanges) => void
  onRefresh: () => Promise<RecordSummary[] | undefined>
  setStatus: (status: string) => void
  aiReady: boolean
  onConfigureAi: () => void
}) {
  const [available, setAvailable] = useState<SkillInfo[]>([])
  useEffect(() => {
    let active = true
    listSkills(workspacePath).then(items => {
      if (active) setAvailable(items.filter(item => item.enabled))
    }).catch(() => { if (active) setStatus('技能列表读取失败。') })
    return () => { active = false }
  }, [workspacePath, setStatus])
  const [scope, setScope] = useState('')
  const [text, setText] = useState('')
  const [skills, setSkills] = useState<string[]>([])
  const [chat, setChat] = useState<{ message: string; key: number } | null>(null)
  const [request, setRequest] = useState<Task | null>(null)
  const today = todayIso()
  const scopeRecord = scope ? records.find(record => record.path === scope) : undefined
  const items = useMemo(() => collectSchedules(records).filter(({ record }) =>
    !scope || record.path === scope || (scopeRecord && record.fields.source_record_id === scopeRecord.id)
  ), [records, scope, scopeRecord])
  const late = items.filter(item => item.date && item.date < today)
  const upcoming = items.filter(item => !item.date || item.date >= today).slice(0, 6)
  const projects = records.filter(
    record => (record.module === 'litigation' || record.module === 'non_litigation') && !isClosedStatus(record.status),
  )
  const recent = records
    .filter(record => record.module !== 'calendar_event')
    .slice(0, 6)

  const toggleSkill = (id: string) =>
    setSkills(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id])

  const send = () => {
    const value = text.trim()
    if (!value) return
    if (isTauri() && !aiReady) {
      onConfigureAi()
      return
    }
    setText('')
    setChat({ message: value, key: Date.now() })
  }

  const actions = [
    { label: '新建项目', icon: Plus, run: onAddProject },
    { label: '利冲检查', icon: ShieldCheck, run: () => onNavigate('conflict_check', { action: 'create' }) },
    { label: '文书起草', icon: FilePenLine, run: () => onNavigate('drafting') },
    { label: '导入材料', icon: Inbox, run: () => onNavigate('inbox') },
  ]

  return <div className="overview">
    <div className="overview-main">
      {chat ? (
        <section className="overview-card home-chat" aria-label="指令会话">
          <div className="home-heading">
            <h2>指令会话{scopeRecord ? ` · ${scopeRecord.title}` : ''}</h2>
            <div className="home-heading-actions">
              {skills.length > 0 && <span className="muted">技能：{skills.join('、')}</span>}
              <button type="button" className="ghost more-link" onClick={() => setChat(null)}>
                <MessageSquarePlus size={14} />新指令
              </button>
            </div>
          </div>
          <AssistantPane key={chat.key} workspacePath={workspacePath} records={records}
            projectPath={scope || undefined} selectedSkills={skills} seedMessage={chat.message}
            aiReady={aiReady} onConfigureAi={onConfigureAi} onChanges={onChanges} onRefresh={onRefresh}
            setStatus={setStatus} />
        </section>
      ) : (
      <section className="overview-card home-composer" aria-label="指令框">
        <div className="composer-top">
          <select value={scope} onChange={event => setScope(event.target.value)} aria-label="工作范围">
            <option value="">整个工作区</option>
            {projects.map(project => (
              <option key={project.path ?? project.id} value={project.path ?? ''}>{project.title}</option>
            ))}
          </select>
          <div className="composer-skills">
            {available.map(({ id, name }) => (
              <button key={id} type="button" className={'skill-chip' + (skills.includes(id) ? ' chosen' : '')}
                aria-pressed={skills.includes(id)} onClick={() => toggleSkill(id)}>{name}</button>
            ))}
          </div>
        </div>
        <div className="composer-input">
          <textarea rows={2} value={text} onChange={event => setText(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send() }
            }}
            placeholder={scopeRecord
              ? `在「${scopeRecord.title}」里：说一句今天要办的事…`
              : '说一句今天要办的事，或让它更新台账、起草文书…'} />
          <button type="button" onClick={() => setRequest({
            ...template('custom', today), original: text, instruction: text, project: scopeRecord?.id ?? '', skills,
          })}>定时执行</button>
          <button type="button" className="primary" onClick={send}><Send size={15} />发送</button>
        </div>
      </section>
      )}

      <section className="agenda overview-card">
        <div className="home-heading">
          <h2>近期日程{scopeRecord ? ` · ${scopeRecord.title}` : ''}</h2>
          <button type="button" className="ghost more-link" onClick={() => onNavigate('calendar_event')}>全部日程<ArrowRight size={14} /></button>
        </div>
        {!upcoming.length && !late.length && <div className="empty-state"><CalendarDays size={26} />
          暂时没有近期日程
          <button className="ghost" onClick={() => onNavigate('calendar_event')}>去日程页新建<Plus size={14} /></button>
        </div>}
        {upcoming.map(item =>
          <button key={item.key} className="agenda-row" onClick={() => onOpen(item.record)}>
            <time>{item.date ? item.date.slice(5).replace('-', '/') : '待定'}<small>{item.time || '全天'}</small></time>
            <span className="activity-type" data-type={item.type}>{item.type}</span>
            <span className="agenda-name">{item.title}</span>
            <span className="muted">{formatDateLabel(item.date)}</span>
          </button>)}
        {!!late.length && (
          <button type="button" className="ghost expand-list" onClick={() => onNavigate('calendar_event')}>
            另有 {late.length} 项已逾期<ArrowRight size={14} />
          </button>
        )}
      </section>

      <section className="overview-card">
        <div className="home-heading"><h2>最近打开</h2><span className="muted">按业务日期</span></div>
        {recent.map(record => {
          const Icon = moduleIcons[record.module] ?? moduleIcons.client
          return (
            <button key={record.path ?? record.id} className="record-line" onClick={() => onOpen(record)}>
              <Icon size={16} />
              <span className="muted">{record.module === 'litigation' ? '诉讼' : record.module === 'non_litigation' ? '非诉' : '记录'}</span>
              <strong>{record.title}</strong>
              <span className="muted">{record.status}</span>
              <time className="muted">{record.date}</time>
            </button>
          )
        })}
        {!recent.length && <div className="empty-state">暂无业务记录
          <button onClick={onSeedDemo}>载入示例数据</button>
          <button className="ghost" onClick={onAddProject}><Plus size={14} />添加项目文件夹</button>
        </div>}
      </section>
    </div>
    <aside className="home-rail">
      <section className="overview-card">
        <h2>常用操作</h2>
        <div className="home-shortcuts">{actions.map(({ label, icon: Icon, run }) =>
          <button type="button" key={label} onClick={run}><span className="shortcut-icon" aria-hidden="true"><Icon size={16} /></span><span>{label}</span></button>)}
        </div>
      </section>
      <Tasks root={workspacePath} request={request} ready={aiReady} configure={onConfigureAi} records={records} onOpen={onOpen}
        onChat={(value, id) => {
          setChat(null)
          setSkills([])
          setScope(records.find(r => r.id === id)?.path ?? '')
          setText('请根据以下定时任务结果继续办理，修改前先提案。\n' + value)
        }}/>
    </aside>
  </div>
}
