import { useCallback, useEffect, useRef, useState } from 'react'
import { Clock3, Plus, Sparkles, X, ChevronRight } from 'lucide-react'
import type { RecordSummary } from '../../domain'
import { todayIso } from '../../shared/constants'
import { confirmAction, friendlyError } from '../../shared/utils'
import { isTauri } from '../../storage/app-state'
import { skillLabel } from '../../shared/routing'
import { listSkills, type SkillInfo } from '../../storage/skills'
import { automation, emptyLibrary, type Run, type Library } from '../../storage/automations'
import {
  candidate,
  describe,
  frequencies,
  polishGuide,
  template,
  templates,
  validPlan,
  type Plan,
  type Rule,
  type Task,
} from '../../storage/task-draft'
import './tasks.css'

const stamp = (ts: number | null) =>
  ts
    ? new Date(ts * 1000).toLocaleString('zh-CN', {
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—'
type Props = {
  root: string
  records: RecordSummary[]
  request: Task | null
  onOpen: (record: RecordSummary) => void
  onChat: (text: string, project: string) => void
  ready: boolean
  configure: () => void
}
const days = ['一', '二', '三', '四', '五', '六', '日']
function Timing({ plan: p, set }: { plan: Plan; set: (plan: Plan) => void }) {
  function change(patch: Partial<Plan>) {
    set({ ...p, ...patch })
  }
  return (
    <div className="at-line">
      <select
        aria-label="执行周期"
        value={p.kind}
        onChange={(e) => change({ kind: e.target.value as Plan['kind'] })}
      >
        {Object.entries(frequencies).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
      {p.kind === 'weekly' &&
        days.map((s, i) => (
          <button
            key={s}
            aria-pressed={p.days.includes(i + 1)}
            onClick={() =>
              change({
                days: p.days.includes(i + 1) ? p.days.filter((x) => x !== i + 1) : [...p.days, i + 1].sort(),
              })
            }
          >
            {s}
          </button>
        ))}
      {['once', 'hours', 'days'].includes(p.kind) && (
        <input
          type="date"
          aria-label="开始日期"
          value={p.start}
          onChange={(e) => change({ start: e.target.value })}
        />
      )}
      {['hours', 'days'].includes(p.kind) && (
        <label>
          间隔
          <input
            type="number"
            min={1}
            value={p.interval}
            onChange={(e) => change({ interval: +e.target.value })}
          />
        </label>
      )}
      {p.kind === 'monthly' && (
        <label>
          每月
          <input type="number" min={1} max={31} value={p.day} onChange={(e) => change({ day: +e.target.value })} />
          日（无该日跳过）
        </label>
      )}
      <input
        aria-label="执行时间"
        type="time"
        value={p.time.slice(0, 5)}
        onChange={(e) => change({ time: e.target.value + ':00' })}
      />
    </div>
  )
}
export default function Tasks({ root, records, request, onOpen, onChat, ready, configure }: Props) {
  const [lib, setLib] = useState(emptyLibrary)
  const [skills, setSkills] = useState<SkillInfo[]>([])
  const [draft, setDraft] = useState<Task | null>(null)
  const [detail, showRun] = useState<Run | null>(null)
  const [preview, setPreview] = useState<Run | null>(null)
  type Proposal = ReturnType<typeof candidate> & { answers?: { question: string; answer: string }[]; base?: Task }
  const [suggest, setSuggest] = useState<Proposal | null>(null)
  const [extra, setExtra] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [next, setNext] = useState<number | null>(null)
  const [filter, setFilter] = useState('全部')
  const [historyId, setHistoryId] = useState('')
  const [search, setSearch] = useState('')
  const review = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (suggest || preview) review.current?.scrollIntoView({ block: 'center' })
  }, [suggest, preview])
  const modal = useRef<HTMLDialogElement>(null)
  const version = useRef(0)
  const refresh = useCallback(async () => {
    setLib(await automation<Library>(root, 'list'))
  }, [root])
  useEffect(() => {
    let alive = true
    const load = () =>
      refresh().catch((e) => {
        if (alive) setError(friendlyError(e))
      })
    const first = setTimeout(load, 100)
    const timer = setInterval(load, 10000)
    return () => {
      alive = false
      clearTimeout(first)
      clearInterval(timer)
    }
  }, [refresh])
  const edit = useCallback(
    (task: Task | null) => {
      version.current++
      setDraft(task)
      setSuggest(null)
      setPreview(null)
      setExtra('')
      setError('')
      showRun(null)
      if (task)
        void listSkills(root)
          .then((v) => setSkills(v.filter((x) => x.enabled)))
          .catch((e) => setError(friendlyError(e)))
      modal.current?.showModal()
      modal.current?.scrollTo(0, 0)
    },
    [root],
  )
  useEffect(() => {
    if (request) edit(request)
  }, [request, edit])
  const plan = draft?.plan
  useEffect(() => {
    let active = true
    setNext(null)
    if (plan && validPlan(plan))
      void automation<number | null>(root, 'preview', { plan })
        .then((value) => {
          if (active) setNext(value)
        })
        .catch((e) => setError(friendlyError(e)))
    return () => {
      active = false
    }
  }, [root, plan])
  const t = draft ?? template('custom', todayIso())
  const projectName = (id: string) =>
    id ? (records.find((x) => x.id === id)?.title ?? '项目已失联') : '整个工作区'
  const patch = (data: Partial<Task>) => {
    version.current++
    setDraft({ ...t, ...data })
    setPreview(null)
    setSuggest(null)
    setError('')
  }
  const open = () => {
    setHistoryId('')
    setFilter('全部')
    setSearch('')
    edit(null)
  }
  const close = () => {
    version.current++
    modal.current?.close()
    setError('')
  }
  async function work(fn: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      setError(friendlyError(e))
    } finally {
      setBusy(false)
    }
  }
  async function confirmModel(message: string) {
    if (!isTauri()) return []
    if (!ready) throw Error('请先配置 AI 服务')
    const target = await automation<string[]>(root, 'target')
    if (
      !(await confirmAction(
        message + '\n接收地址：' + target[1] + '\n模型：' + target[2] + '\n可能产生调用费用。是否同意？',
      ))
    )
      return null
    return target
  }
  async function polish() {
    setPreview(null)
    const ticket = ++version.current
    const base = suggest?.draft ?? suggest?.base ?? t
    const answers = suggest?.answers ?? []
    const { name, original, instruction, plan, skills: selected, ai, rule, window, quiet } = base
    if (!original.trim() && !instruction.trim()) throw Error('请先描述需要完成的工作')
    const input = {
      original,
      instruction,
      name,
      plan,
      skills: selected,
      ai,
      rule,
      window,
      quiet,
      scope: t.project ? '指定项目' : '工作区',
      answers,
      change: extra,
      previousQuestion: suggest?.notes,
      previousProposal: suggest?.draft?.instruction,
      enabled: skills.map((s) => s.id),
      today: todayIso(),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      templates,
    }
    const prompt = polishGuide + JSON.stringify(input)
    const target = await confirmModel(
      '仅润色本次需求，发送原话、草稿、调整要求、时间配置与可选技能名称，不读取档案。\n' +
        [original, instruction, ...answers.map((x) => x.answer), extra, '可选技能：' + input.enabled.join('、')]
          .filter(Boolean)
          .join('\n'),
    )
    if (!target || ticket !== version.current) return
    if (!isTauri()) {
      const example = template(original.includes('周') ? 'weekly' : 'daily', todayIso())
      setSuggest({
        notes: '模拟建议：使用示例模板，桌面版可根据原话润色。',
        draft: { ...example, original, id: t.id, revision: t.revision, project: t.project, skills: t.skills },
      })
      return
    }
    const raw = await automation<string>(root, 'polish', { target, prompt })
    if (ticket === version.current) {
      const proposed = candidate(raw, base, input.enabled)
      setSuggest({
        ...proposed,
        base,
        answers: proposed.draft ? [] : extra.trim() ? [...answers, { question: suggest?.notes ?? '', answer: extra }] : answers,
      })
      setExtra('')
    }
  }
  function summary(x: Task) {
    return (
      x.name +
      ' · ' +
      describe(x.plan) +
      '\n' +
      projectName(x.project) +
      '（' +
      (x.project || '全库') +
      '） · ' +
      templates[x.rule][0] +
      '\n' +
      (x.rule === 'balance'
        ? '合同、开票状态及金额'
        : x.rule === 'daily' || x.rule === 'deadline'
          ? '日程、任务、项目标题与日期'
          : '项目档案字段、正文及关联日程') +
      '\n技能：' +
      (x.skills.map(skillLabel).join('、') || '无') +
      '\n' +
      x.instruction
    )
  }
  function check() {
    if (
      !t.name.trim() ||
      !t.instruction.trim() ||
      !next ||
      !validPlan(t.plan) ||
      !Number.isInteger(t.window) ||
      t.window < 1 ||
      t.window > 365
    )
      throw Error('请填写名称、指令、有效执行时间和检查天数（1–365）。')
    if (t.rule === 'balance' && t.project) throw Error('请先确认使用整个工作区进行合同检查')
    if (t.project && !records.some((x) => x.id === t.project)) throw Error('请重新选择项目')
    if (t.ai && t.skills.some((id) => !skills.some((s) => s.id === id)))
      throw Error('技能已停用，请移除或重新启用')
    if (suggest) throw Error('请先处理润色建议或返回手动编辑')
  }
  async function save(enable: boolean) {
    check()
    const target =
      enable && t.ai ? await confirmModel('授权此任务按计划反复读取并发送下列资料，直至撤销。\n' + summary(t)) : []
    if (!target) return
    await automation(root, 'save', { task: t, enable: enable || t.ai, consent: enable, target })
    await refresh()
    open()
  }
  async function run(task: Task, action: string, runId?: string) {
    if (action === 'trial') check()
    const target = task.ai ? await confirmModel('仅本次执行，发送以下资料。\n' + summary(task)) : []
    if (!target) return
    const r = await automation<Run>(root, action, { task, id: task.id, revision: task.revision, target, runId })
    if (action === 'trial') {
      setPreview(r)
      return
    }
    await refresh()
    await view(r)
  }
  async function view(r: Run) {
    if (r.unread) {
      await automation(root, 'read', { id: r.id, taskId: r.task })
      await refresh()
    }
    setDraft(null)
    showRun(r)
    modal.current?.scrollTo(0, 0)
  }
  async function action(x: Task, op: string) {
    if (op === 'delete' && !(await confirmAction('删除「' + x.name + '」并停止执行？已生成的历史记录会保留。')))
      return
    await automation(root, op, { id: x.id, revision: x.revision })
    await refresh()
  }
  const unread = lib.runs.filter((r) => r.unread).length
  const priority = (x: Task) =>
    x.state === '待授权' || x.reason || lib.runs.some((r) => r.task === x.id && r.unread && r.state !== '成功')
      ? 0
      : 1
  const sorted = [...lib.tasks].sort(
    (a, b) => priority(a) - priority(b) || (a.next ?? Infinity) - (b.next ?? Infinity),
  )
  const visibleRuns = lib.runs.filter((r) => (!historyId || r.task === historyId) && r.name.includes(search))
  const matching = sorted.filter((x) => (filter === '全部' || filter === x.state) && x.name.includes(search))
  const source = lib.tasks.find((x) => x.id === detail?.task)
  const enabled = [...new Set([...skills.map((s) => s.id), ...t.skills])]
  const format = (x: Task) =>
    [
      x.name,
      describe(x.plan),
      projectName(x.project),
      templates[x.rule][0],
      x.ai ? 'AI' : '本地',
      x.window + ' 天',
      x.quiet ? '仅命中提醒' : '每次提醒',
      ...x.skills,
    ].join(' · ')
  return (
    <section className="overview-card at-rail">
      <div className="home-heading">
        <h2>定时任务</h2>
        <button className="ghost" aria-label="新建定时任务" onClick={() => edit(template('custom', todayIso()))}>
          <Plus size={16} />
        </button>
      </div>
      {sorted.slice(0, 3).map((x) => (
        <button className="ghost at-brief" key={x.id} onClick={() => edit(x)}>
          <Clock3 size={16} />
          <span>
            {x.name}
            <small>
              {x.reason ||
                (priority(x) === 0 && x.state !== '待授权' ? '有异常待查看' : x.next ? stamp(x.next) : x.state)}
            </small>
          </span>
          <ChevronRight size={14} />
        </button>
      ))}
      {!sorted.length && (
        <button className="ghost at-brief" onClick={() => edit(template('daily', todayIso()))}>
          <Clock3 size={16} />
          设置每日工作简报
        </button>
      )}
      <div className="home-heading">
        <button
          className="ghost more-link"
          onClick={() => {
            open()
            setFilter('执行记录')
          }}
        >
          {unread} 条未读
        </button>
        <button className="ghost more-link" onClick={open}>
          查看全部
        </button>
      </div>
      {lib.warnings.map((w) => (
        <p key={w}>{w}</p>
      ))}
      {error && !busy && <small>{error}</small>}
      <dialog
        ref={modal}
        className="app-dialog at-dialog"
        aria-label="定时任务"
        onCancel={(e) => {
          if (busy) e.preventDefault()
          else close()
        }}
      >
        <header className="home-heading">
          <h2>{draft ? (t.id ? '编辑' : '新建') + '定时任务' : detail ? '执行详情' : '定时任务'}</h2>
          <button className="ghost" aria-label="关闭" disabled={busy} onClick={close}>
            <X size={18} />
          </button>
        </header>
        {!isTauri() && <p className="at-note">浏览器演示 · 仅模拟配置和结果，不会定时运行或调用模型。</p>}
        <fieldset disabled={busy}>
          {draft ? (
            <>
              <div className="at-line">
                {(Object.keys(templates) as Rule[]).map((k) => (
                  <button
                    key={k}
                    aria-pressed={k === t.rule}
                    onClick={() => {
                      const seed = template(k, todayIso())
                      patch({
                        ...seed,
                        id: t.id,
                        revision: t.revision,
                        original: t.original,
                        project: t.project,
                        skills: t.skills,
                        instruction: seed.instruction || t.original,
                      })
                    }}
                  >
                    {templates[k][0]}
                  </button>
                ))}
              </div>
              <label>
                原始需求
                <textarea
                  rows={2}
                  placeholder="例如，每周五帮我总结一下这周的工作"
                  value={t.original}
                  readOnly={!!t.id && !!t.original}
                  onChange={(e) =>
                    patch({
                      original: e.target.value,
                      ...(t.rule === 'custom' && t.instruction === t.original
                        ? { instruction: e.target.value }
                        : {}),
                    })
                  }
                />
              </label>
              <div className="at-line">
                <button className="at-ai" onClick={() => work(polish)}>
                  <Sparkles size={15} />
                  AI 智能润色
                </button>
                <button onClick={() => patch({ instruction: t.original })}>恢复原文</button>
                {isTauri() && !ready && (
                  <button onClick={configure}>配置 AI</button>
                )}
              </div>
              <label>
                任务名称
                <input value={t.name} onChange={(e) => patch({ name: e.target.value })} />
              </label>
              <label>
                执行指令
                <textarea
                  rows={4}
                  value={t.instruction}
                  readOnly={!t.ai}
                  onChange={(e) => patch({ instruction: e.target.value })}
                  placeholder="填写指令，或先用 AI 将原始需求整理成可执行的步骤"
                />
              </label>
              {suggest && (
                <div ref={review} className="at-note">
                  <strong>{suggest.draft ? '候选配置 · 尚未采用' : '请补充或调整需求'}</strong>
                  <p>{suggest.notes}</p>
                  {suggest.draft && (
                    <>
                      <p>当前设置：{format(t)}</p>
                      <p>建议设置：{format(suggest.draft)}</p>
                      <p>{suggest.draft.instruction}</p>
                      <button
                        className="primary"
                        onClick={() => {
                          patch(suggest.draft!)
                          setExtra('')
                        }}
                      >
                        采用此稿
                      </button>
                    </>
                  )}
                  {suggest.draft && (
                    <button
                      onClick={() => {
                        patch({ instruction: suggest.draft!.instruction, ai: true })
                        setExtra('')
                      }}
                    >
                      仅采用指令，保留设置
                    </button>
                  )}
                  <button onClick={() => setSuggest(null)}>返回手动编辑</button>
                </div>
              )}
              <div className="at-line">
                <input
                  aria-label="继续调整"
                  placeholder="补充说明，例如只保留三条，给负责人看"
                  value={extra}
                  onChange={(e) => setExtra(e.target.value)}
                />
                <button onClick={() => work(polish)}>继续润色</button>
              </div>
              <div className="at-line">
                <label>
                  范围
                  <select value={t.project} onChange={(e) => patch({ project: e.target.value })}>
                    <option value="">整个工作区</option>
                    {records
                      .filter((r) => ['litigation', 'non_litigation'].includes(r.module))
                      .map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.title} · {r.id}
                        </option>
                      ))}
                  </select>
                </label>
                <label>
                  执行方式
                  <select
                    value={t.ai ? 'ai' : 'local'}
                    onChange={(e) =>
                      patch({
                        ai: e.target.value === 'ai',
                        instruction: e.target.value === 'local' ? templates[t.rule][2] : t.instruction,
                      })
                    }
                  >
                    <option value="local" disabled={['weekly', 'custom'].includes(t.rule)}>
                      本地规则
                    </option>
                    <option value="ai">AI 助手</option>
                  </select>
                </label>
                {!['weekly', 'balance'].includes(t.rule) && (
                  <label>
                    未来
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={t.window}
                      onChange={(e) => patch({ window: +e.target.value })}
                    />
                    天
                  </label>
                )}
              </div>
              {!t.ai && <small>本地规则只按模板和参数检查，不执行自由指令。可切换至 AI 助手。</small>}
              {t.ai && (
                <div className="at-line">
                  技能
                  {enabled.map((s) => (
                    <button
                      key={s}
                      aria-pressed={t.skills.includes(s)}
                      onClick={() =>
                        patch({
                          skills: t.skills.includes(s) ? t.skills.filter((i) => i !== s) : [...t.skills, s],
                        })
                      }
                    >
                      {skillLabel(s)}
                      {skills.some((a) => a.id === s) ? '' : '（不可用）'}
                    </button>
                  ))}
                </div>
              )}
              <Timing plan={t.plan} set={(plan) => patch({ plan })} />
              <label>
                <input type="checkbox" checked={t.quiet} onChange={(e) => patch({ quiet: e.target.checked })} />
                仅有发现时提醒（异常始终显示）
              </label>
              <div className="at-note">
                下次执行 · {stamp(next)} · {Intl.DateTimeFormat().resolvedOptions().timeZone}
                <br />
                请保持电脑唤醒、应用运行并打开本工作区。错过多期只补最近一期。
              </div>
              {preview && (
                <div ref={review} className="at-note">
                  试运行 · {preview.state}
                  <p>{preview.text}</p>
                </div>
              )}
              <footer className="at-line">
                <button onClick={() => edit(null)}>返回列表</button>
                <button onClick={() => work(() => run(t, 'trial'))}>试运行</button>
                <button onClick={() => work(() => save(false))}>{t.ai ? '保存待授权' : '保存并暂停'}</button>
                <button className="primary" onClick={() => work(() => save(true))}>
                  {t.id ? '保存并启用' : '创建并启用'}
                </button>
              </footer>
            </>
          ) : detail ? (
            <>
              <button onClick={() => showRun(null)}>返回列表</button>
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
                      if (list.length !== 1) return setError('来源已失效或编号重复')
                      close()
                      onOpen(list[0])
                    }}
                  >
                    {id}
                  </button>
                ))}
              </div>
              <div className="at-line">
                {source && ['失败', '中断'].includes(detail.state) && (
                  <button onClick={() => work(() => run(source, 'retry', detail.id))}>重试</button>
                )}
                {source && (
                  <button
                    onClick={() =>
                      work(async () => {
                        if (await confirmAction('将本次结果带入前台助手？发送前可继续编辑。')) {
                          close()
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
          ) : (
            <>
              <div className="at-line">
                <input placeholder="搜索任务" value={search} onChange={(e) => setSearch(e.target.value)} />
                <select
                  aria-label="筛选任务"
                  value={filter}
                  onChange={(e) => {
                    setHistoryId('')
                    setFilter(e.target.value)
                  }}
                >
                  {['全部', '已启用', '已暂停', '待授权', '已完成', '执行记录'].map((k) => (
                    <option key={k}>{k}</option>
                  ))}
                </select>
                <button className="primary" onClick={() => edit(template('custom', todayIso()))}>
                  新建任务
                </button>
              </div>
              {filter === '执行记录'
                ? visibleRuns.map((r) => (
                    <button className="at-item ghost" key={r.task + r.id} onClick={() => work(() => view(r))}>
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
                        {lib.runs.find((r) => r.task === x.id)?.state || '—'} {x.reason}
                      </small>
                      <div className="at-line">
                        <button onClick={() => edit(x)}>{x.state === '待授权' ? '核对并授权' : '编辑'}</button>
                        <button onClick={() => work(() => run(x, 'manual'))}>立即运行</button>
                        {['已启用', '已暂停'].includes(x.state) && (
                          <button onClick={() => work(() => action(x, x.state === '已启用' ? 'pause' : 'resume'))}>
                            {x.state === '已启用' ? '暂停' : '恢复'}
                          </button>
                        )}
                        <button onClick={() => edit({ ...x, id: '', revision: 0, name: x.name + ' 副本' })}>
                          复制
                        </button>
                        <button
                          onClick={() => {
                            setFilter('执行记录')
                            setHistoryId(x.id)
                            setSearch('')
                          }}
                        >
                          历史
                        </button>
                        {x.ai && <button onClick={() => work(() => action(x, 'revoke'))}>撤销授权</button>}
                        <button onClick={() => work(() => action(x, 'delete'))}>删除</button>
                      </div>
                    </article>
                  ))}
              {!(filter === '执行记录' ? visibleRuns.length : matching.length) && <p>暂无匹配记录</p>}
            </>
          )}
        </fieldset>
        {busy && <p role="status">正在处理…</p>}
        {error && <p role="alert">{error}</p>}
      </dialog>
    </section>
  )
}
