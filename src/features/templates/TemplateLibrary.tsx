import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { FolderPlus, Loader2, RefreshCw, Search, Sparkles, Trash2 } from 'lucide-react'
import type { RecordSummary } from '../../domain'
import { asItem, bindings, candidates, libraries, recommend, type Binding, type Library } from '../../storage/library'
import type { TemplateListItem } from '../../storage/drafting'
import {
  context,
  infer,
  kinds,
  matchTemplates,
  projectConflict,
  scopes,
  skillKinds,
  taskKinds,
  type Candidate,
  type Conditions,
  type TemplateTask,
} from '../../shared/routing'
import { confirmAction, friendlyError } from '../../shared/utils'
import { decide } from '../../storage/decision'
import { isTauri } from '../../storage/app-state'

interface Props {
  task?: TemplateTask
  root: string
  records: RecordSummary[]
  local: TemplateListItem[]
  active?: string
  locked: boolean
  recordId: string
  setRecord: (id: string) => void
  select: (template: Candidate) => void
  remove: (id: string) => void
  scan: boolean
}

function ConditionsForm({ value, change }: { value: Conditions; change: (value: Conditions) => void }) {
  const labels = { kind: '文种', stage: '程序', role: '我方地位', cause: '案由', party: '主体类型', aid: '法援', subject: '调查事项' }
  const options = { party: ['自然人', '法人'], aid: ['普通', '法援'], subject: ['土地', '股权', '银行存款'] }
  return (
    <div className="match-fields">
      {(Object.keys(labels) as (keyof Conditions)[]).map(k => {
        if (k === 'party' && !value.party && !/委托|财产保全/.test(value.kind)) return null
        if (k === 'aid' && !value.aid && !/法援|证据|笔录/.test(value.kind)) return null
        if (k === 'subject' && !value.subject && !value.kind.includes('调查令')) return null
        const update = (v: string) => change({ ...value, [k]: v.trimStart() })
        return (
          <label className="field" key={k}>
            {labels[k]}
            {k === 'party' || k === 'aid' || k === 'subject' ? (
              <select value={value[k] || ''} onChange={e => update(e.target.value)}>
                <option value="">未指定</option>
                {options[k].map(v => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            ) : (
              <input list={k === 'kind' ? 'legal-kinds' : undefined} value={value[k] || ''} onChange={e => update(e.target.value)} />
            )}
          </label>
        )
      })}
    </div>
  )
}

export default function TemplateLibrary({
  task,
  root,
  local,
  records,
  active,
  locked,
  select,
  remove,
  recordId,
  setRecord,
  scan,
}: Props) {
  const [index, setIndex] = useState<Awaited<ReturnType<typeof libraries>>>()
  const folders = index?.folders ?? []
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [matchingAi, setMatchingAi] = useState(false)
  const [aiMatches, setAiMatches] = useState<Candidate[]>([])
  const [matchHint, setMatchHint] = useState('')

  // Rule editor dialog (only opened when editing an existing template's binding rules)
  const [edit, setEdit] = useState<Candidate>()
  const [request, setRequest] = useState<Conditions>({ kind: '' })
  const [notice, setNotice] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const generation = useRef(0)

  const record = records.find(r => r.id === recordId)
  const projects = records.filter(r => r.module === 'litigation' || r.module === 'non_litigation')
  const clientIds = new Set(records.filter(r => r.module === 'client').map(c => c.id))
  const available = useMemo(() => (index ? candidates(index, local, record) : []), [index, local, record])

  const refresh = useCallback(
    async (change?: object) => {
      const current = ++generation.current
      if (change) setBusy(true)
      try {
        const next = await libraries(root, change)
        if (current === generation.current) {
          setIndex(next)
          setError('')
        }
      } catch (e) {
        setError(friendlyError(e))
      } finally {
        if (change) setBusy(false)
      }
    },
    [root],
  )

  useEffect(() => {
    void refresh()
    if (!scan || !isTauri()) return
    const reload = () => {
      if (!document.hidden) void refresh()
    }
    window.addEventListener('focus', reload)
    const timer = setInterval(reload, 30000)
    return () => {
      window.removeEventListener('focus', reload)
      clearInterval(timer)
    }
  }, [refresh, scan])

  // Inline instant matching — NO popup modal!
  const instantMatch = useMemo(() => {
    const q = query.trim()
    if (!q || !available.length) return { matches: [] as Candidate[], missing: [] as string[], conflict: false }
    const req = context(q, record)
    const conflict = projectConflict(infer(q), record)
    if (!req.kind) return { matches: [] as Candidate[], missing: [] as string[], conflict }
    const res = matchTemplates(available, req, scopes(record))
    return { matches: res.groups.flat(), missing: res.missing, conflict }
  }, [query, available, record])

  const runSmartMatch = async (seedText?: string) => {
    const text = (seedText ?? query).trim()
    if (!text) return
    const req = context(text, record)
    if (projectConflict(req, record) || projectConflict(infer(text), record)) {
      setAiMatches([])
      setMatchHint('输入条件与当前项目的案由、程序或立场冲突，请核对。')
      return
    }
    setMatchingAi(true)
    setMatchHint('')
    try {
      const found = await recommend(root, req, record, text, true)
      const flat = found.groups.flatMap(g => g.items)
      setAiMatches(flat)
      if (!flat.length) {
        setMatchHint(
          found.warning ||
            (found.missing.length ? '可补充：' + found.missing.join('、') : '未匹配到专用模板，可在右侧直接对话起草。'),
        )
      } else if (found.warning) {
        setMatchHint(found.warning)
      }
    } catch (e) {
      setMatchHint(friendlyError(e))
    } finally {
      setMatchingAi(false)
    }
  }

  // If navigated with a task intent, populate inline search bar & match immediately (no modal!)
  const suggested = taskKinds(task)
  const applyTask = useEffectEvent((value: TemplateTask) => {
    const seed = value.instruction || (suggested.length === 1 ? suggested[0] : '')
    setQuery(seed)
    if (seed) void runSmartMatch(seed)
  })
  useEffect(() => {
    if (task) applyTask(task)
  }, [task])

  const chooseFolder = async (id?: string) => {
    try {
      const { open } = await import('@tauri-apps/plugin-dialog')
      const path = await open({ directory: true, multiple: false, title: '选择模板文件夹' })
      if (path) await refresh({ action: id ? 'relocate' : 'add', id, path })
    } catch (e) {
      setError(friendlyError(e))
    }
  }

  const updateLib = (l: Library, patch: Partial<Library>) =>
    refresh({ action: 'update', id: l.id, preferred: l.preferred, enabled: l.enabled, scope: l.scope, ...patch })

  const openRuleEditor = (candidate: Candidate) => {
    setEdit(candidate)
    setRequest({
      kind: candidate.kind,
      role: candidate.role,
      stage: candidate.stage,
      cause: candidate.cause,
      aid: candidate.aid,
      party: candidate.party,
      subject: candidate.subject,
    })
    setNotice('')
    dialog.current?.showModal()
  }

  const classify = async () => {
    if (!edit) return
    setBusy(true)
    const choices = [...new Set([...Object.values(skillKinds).flat(), ...kinds])].slice(0, 60)
    try {
      const res = await decide(
        JSON.stringify({ title: edit.title, fields: edit.metadata?.variables.map(v => v.label).slice(0, 30) }),
        {
          kind: {
            instructions: '按标题和字段推断文种。没有适用项或不明确选 none。',
            criteria: Object.fromEntries([['none', '无法识别'], ...choices.map((kind, i) => ['k' + i, kind])]),
          },
        },
        '模板名称和最多 30 个变量名，不含目录或文档正文。',
      )
      const kind = choices.find((_, i) => res?.kind === 'k' + i)
      if (kind) setRequest({ ...request, kind })
      setNotice(kind ? '模型建议文种为「' + kind + '」，请核对后保存。' : '未取得明确建议，请手动选择文种。')
    } catch (e) {
      setNotice(friendlyError(e))
    } finally {
      setBusy(false)
    }
  }

  const saveRule = async (reset = false) => {
    if (!edit) return
    const rule: Binding = {
      ...request,
      purpose: edit.purpose,
      preferred: edit.preferred,
      version: edit.version,
      disabled: edit.disabled,
    }
    setBusy(true)
    try {
      ++generation.current
      const rules = await bindings(root, edit.id, reset ? undefined : rule)
      setIndex(current => current && { ...current, rules })
    } catch (e) {
      setNotice(friendlyError(e))
      return
    } finally {
      setBusy(false)
    }
    dialog.current?.close()
    setEdit(undefined)
  }

  const row = (t: Candidate, badge?: string) => {
    const item = asItem(t)
    return (
      <article key={(badge ? 'rec-' : '') + t.id} className={active === item.id ? 'selected' : ''}>
        <button className="draft-select" type="button" disabled={locked || t.disabled} onClick={() => select(t)}>
          <strong>{t.title}</strong>
          <small>
            {badge ? `${badge} · ` : ''}
            {t.builtin ? t.id : t.relative || t.library} ·{' '}
            {t.disabled
              ? '已停用'
              : t.readonly
                ? '只读'
                : item.variableCount
                  ? t.purpose === '法院表单'
                    ? '概述预填'
                    : item.variableCount + ' 个变量'
                  : '原件'}
          </small>
        </button>
        <button className="ghost rule-btn" title={'适用规则 · ' + t.title} onClick={() => openRuleEditor(t)}>
          规则
        </button>
        {t.item && (
          <button className="ghost" disabled={locked} title="删除模板" onClick={() => remove(t.item!.id)}>
            <Trash2 size={13} />
          </button>
        )}
      </article>
    )
  }

  const qLower = query.trim().toLowerCase()
  const filtered = available.filter(t => {
    if (!qLower) return true
    const hay = [t.title, t.kind, t.relative, t.id, t.library, t.cause, t.stage, t.role].join(' ').toLowerCase()
    return qLower.split(/\s+/).every(tok => hay.includes(tok))
  })
  const recommendedList = aiMatches.length ? aiMatches : instantMatch.matches

  return (
    <>
      {/* Direct Inline Template Match & Search Input — Zero Popup Modal! */}
      <div className="inline-match-bar">
        <Search size={13} />
        <input
          type="search"
          aria-label="输入需求即时匹配或搜索模板"
          placeholder="输入需求匹配模板，如「一审原告借贷起诉状」…"
          value={query}
          onChange={e => {
            setQuery(e.target.value)
            setAiMatches([])
            setMatchHint('')
          }}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && query.trim()) {
              e.preventDefault()
              void runSmartMatch()
            }
          }}
        />
        {query.trim() && (
          <button
            type="button"
            className="inline-match-btn"
            disabled={matchingAi || locked}
            title="智能匹配最适用模板"
            onClick={() => void runSmartMatch()}
          >
            {matchingAi ? <Loader2 size={12} className="spinning" /> : <Sparkles size={12} />}
            <span>匹配</span>
          </button>
        )}
      </div>

      {/* Inline Instant Match Results */}
      {query.trim() && (recommendedList.length > 0 || matchHint || instantMatch.missing.length > 0 || instantMatch.conflict) && (
        <div className="inline-match-results">
          {recommendedList.length > 0 && (
            <>
              <div className="inline-match-label">即时匹配推荐 · {recommendedList.length}</div>
              {recommendedList.slice(0, 6).map(t => row(t, '推荐'))}
            </>
          )}
          {instantMatch.conflict && <p className="inline-match-hint">与所选项目的案由/立场冲突，请核对下方项目。</p>}
          {!recommendedList.length && !instantMatch.conflict && (matchHint || instantMatch.missing.length > 0) && (
            <p className="inline-match-hint">
              {matchHint || `可补充条件：${instantMatch.missing.join('、')}（回车智能匹配）`}
            </p>
          )}
        </div>
      )}

      <div className="library-controls-row">
        <select aria-label="模板适用项目" disabled={locked} value={recordId} onChange={e => setRecord(e.target.value)}>
          <option value="">不限项目（通用模板）</option>
          {projects.map(r => (
            <option key={r.id} value={r.id}>
              {r.title}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="icon-ctl-sm"
          onClick={() => void chooseFolder()}
          disabled={!isTauri() || busy}
          title="添加本地模板文件夹（原件留在原处）"
        >
          <FolderPlus size={14} />
        </button>
      </div>

      {error && <p role="alert">{error}</p>}

      {folders.length > 0 && (
        <details className="lib-folders">
          <summary>管理模板文件夹 · {folders.length}</summary>
          <p>原件留在原处。移除仅解除关联。</p>
          <button disabled={busy} onClick={() => void refresh({ action: 'refresh' })}>
            <RefreshCw size={13} />
            重新扫描
          </button>
          {folders.map(l => (
            <fieldset key={l.id} disabled={busy}>
              <strong>
                {l.name} · {l.offline ? '离线' : l.files.filter(f => !f.missing).length + ' 份'}
              </strong>
              <small>{l.path}</small>
              <label>
                <input type="checkbox" checked={l.enabled} onChange={e => void updateLib(l, { enabled: e.target.checked })} />
                启用
              </label>
              <label>
                <input type="checkbox" checked={l.preferred} onChange={e => void updateLib(l, { preferred: e.target.checked })} />
                优先
              </label>
              <select aria-label="文件夹适用范围" value={l.scope} onChange={e => void updateLib(l, { scope: e.target.value })}>
                <option value="">当前工作区</option>
                {projects.map(r => (
                  <option key={r.id} value={'project:' + r.id}>
                    项目 · {r.title}
                  </option>
                ))}
                {[...clientIds].map(id => (
                  <option key={id} value={'client:' + id}>
                    客户 · {records.find(r => r.id === id)?.title}
                  </option>
                ))}
              </select>
              {!!l.errors.length && <small>无法读取 {l.errors.join('、')}</small>}
              <div>
                <button className="ghost" onClick={() => void chooseFolder(l.id)}>
                  重定位
                </button>
                <button
                  className="ghost"
                  onClick={async () => {
                    if (await confirmAction('解除「' + l.name + '」关联？不会删除原文件。')) {
                      await refresh({ action: 'remove', id: l.id })
                    }
                  }}
                >
                  移除
                </button>
              </div>
            </fieldset>
          ))}
        </details>
      )}

      {[{ id: 'local', name: '我的模板' }, ...folders, { id: 'builtin', name: '民商事诉讼' }].map(({ id, name }) => {
        const entries = filtered.filter(t => (t.libraryId || (t.builtin ? 'builtin' : 'local')) === id)
        if (!entries.length) return null
        return (
          <details
            className="lib-group"
            key={id + query}
            open={!!query || id !== 'builtin' || (!folders.length && !local.length)}
          >
            <summary>
              {entries[0].library || name} · {entries.length}
            </summary>
            {id === 'builtin'
              ? ['律所文书', '法院表单', '通用母版'].map(group => {
                  const groupItems = entries.filter(t => (t.id.startsWith('L') ? '律所文书' : t.purpose) === group)
                  return (
                    !!groupItems.length && (
                      <details key={group} open={!!query}>
                        <summary>
                          {group} · {groupItems.length}
                        </summary>
                        {groupItems.map(t => row(t))}
                      </details>
                    )
                  )
                })
              : entries.map(t => row(t))}
          </details>
        )
      })}

      {!filtered.length && !error && <p>{index ? '没有匹配的模板，可在右侧直接对话起草' : '正在读取模板…'}</p>}

      {/* Only for editing a single template's binding rule */}
      <dialog
        className="app-dialog library-match"
        ref={dialog}
        onCancel={event => {
          if (busy) event.preventDefault()
        }}
      >
        {edit && (
          <>
            <h2>适用规则 · {edit.title}</h2>
            <p>
              {edit.library} · {edit.relative || edit.id} · {edit.purpose}
            </p>
            <datalist id="legal-kinds">
              {kinds.map(k => (
                <option key={k} value={k} />
              ))}
            </datalist>
            <ConditionsForm value={request} change={setRequest} />
            {notice && <p role="status">{notice}</p>}
            <div className="button-row end" style={{ marginTop: 14 }}>
              <button type="button" disabled={busy} onClick={() => void classify()}>
                AI 识别文种
              </button>
              <button type="button" disabled={busy} onClick={() => void saveRule(true)}>
                恢复默认
              </button>
              <button type="button" className="ghost" disabled={busy} onClick={() => dialog.current?.close()}>
                取消
              </button>
              <button type="button" className="primary" disabled={busy} onClick={() => void saveRule(false)}>
                保存规则
              </button>
            </div>
          </>
        )}
      </dialog>
    </>
  )
}
