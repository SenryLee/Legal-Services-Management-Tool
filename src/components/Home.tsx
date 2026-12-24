import { logWarn } from '../shared/logger'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AtSign,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  History,
  MessageSquarePlus,
  Paperclip,
  Play,
  Plus,
  Slash,
  Trash2,
  X,
} from 'lucide-react'
import { collectSchedules } from '../shared/calendar'
import { todayIso } from '../shared/constants'
import { formatBytes, friendlyError, isClosedStatus } from '../shared/utils'
import { PROVIDER_PRESETS, type AISettings, type ModuleKey, type RecordSummary } from '../domain'
import type { RecordChanges } from '../storage/changes'
import { isTauri } from '../storage/app-state'
import { listProjectFiles, type ProjectFileEntry } from '../storage/projects'
import { readFileAsText } from '../storage/file-reader'
import Tasks from './automations/Tasks'
import { template, type Task } from '../storage/task-draft'
import AssistantPane from './projects/AssistantPane'
import { localSkills, skillLabel } from '../shared/routing'
import { suggestSkills } from '../storage/decision'
import { listSkills, type SkillInfo } from '../storage/skills'
import {
  greetingForHour,
  loadChatHistory,
  loadQuickTodos,
  recordChatHistory,
  saveQuickTodos,
  type ChatHistoryItem,
  type QuickTodo,
  type ShortcutItem,
  type UiPrefs,
} from '../storage/ui-prefs'

const SCHEDULE_INTENT_RE =
  /(每天|每日|每周[一二三四五六日天]|每月\s*\d+\s*[日号]?|每隔\s*\d+\s*(小时|天)|定时(执行|提醒|巡检|汇总|检查|发送))/

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']

interface ComposerAttachment {
  id: string
  kind: 'file' | 'folder'
  name: string
  path?: string
  excerpt?: string
  size?: number
}

interface ProjectMaterialRef {
  id: string
  projectTitle: string
  name: string
  relativePath: string
  fullPath: string
}

type PopoverKind = null | 'attach' | 'mention' | 'skill' | 'model'

function buildMonthGrid(year: number, monthIndex: number) {
  const firstDay = new Date(year, monthIndex, 1)
  const startOffset = (firstDay.getDay() + 6) % 7
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate()
  const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7
  return Array.from({ length: totalCells }, (_, idx) => {
    const day = idx - startOffset + 1
    if (day < 1 || day > daysInMonth) return null
    const iso = `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    return { day, iso }
  })
}

export default function Home({
  records,
  workspacePath,
  aiSettings,
  onAiSettings,
  uiPrefs,
  onUpdateUiPrefs,
  onOpen,
  onNavigate,
  onAddProject,
  onSeedDemo,
  onChanges,
  onRefresh,
  setStatus,
  aiReady,
  onConfigureAi,
}: {
  records: RecordSummary[]
  workspacePath: string
  aiSettings: AISettings
  onAiSettings: (next: AISettings) => void
  uiPrefs: UiPrefs
  onUpdateUiPrefs: (patch: Partial<UiPrefs> | ((prev: UiPrefs) => UiPrefs)) => void
  onOpen: (record: RecordSummary) => void
  onNavigate: (
    page: ModuleKey | 'drafting' | 'inbox' | 'settings' | 'notes' | 'skills',
    request?: {
      action: 'create'
      id?: string
      task?: import('../shared/routing').TemplateTask
      template?: import('../shared/routing').TemplateRef
    },
  ) => void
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
    listSkills(workspacePath)
      .then(items => {
        if (active) setAvailable(items.filter(item => item.enabled))
      })
      .catch(() => {
        if (active) setStatus('技能列表读取失败。')
      })
    return () => {
      active = false
    }
  }, [workspacePath, setStatus])

  const [scope, setScope] = useState('')
  const [text, setText] = useState('')
  const [choosing, setChoosing] = useState(false)
  const [skills, setSkills] = useState<string[]>([])
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([])
  const [materialRefs, setMaterialRefs] = useState<ProjectMaterialRef[]>([])
  const [historyRef, setHistoryRef] = useState<ChatHistoryItem | null>(null)
  const [chatHistory, setChatHistory] = useState<ChatHistoryItem[]>(() => loadChatHistory(workspacePath))
  const [chat, setChat] = useState<{ message: string; skills: string[]; key: number } | null>(null)
  const [request, setRequest] = useState<Task | null>(null)

  const [popover, setPopover] = useState<PopoverKind>(null)
  const [mentionTab, setMentionTab] = useState<'projects' | 'history'>('projects')
  const [mentionQuery, setMentionQuery] = useState('')
  const [skillQuery, setSkillQuery] = useState('')
  const [drillProject, setDrillProject] = useState<RecordSummary | null>(null)
  const [drillFiles, setDrillFiles] = useState<{ caseRoot: string; entries: ProjectFileEntry[] } | null>(null)
  const [drillLoading, setDrillLoading] = useState(false)

  const [addingTodo, setAddingTodo] = useState(false)
  const [todoDraft, setTodoDraft] = useState('')
  const [todos, setTodos] = useState<QuickTodo[]>(() => loadQuickTodos(workspacePath))

  const today = todayIso()
  const [calYear, setCalYear] = useState(() => Number(today.slice(0, 4)))
  const [calMonth, setCalMonth] = useState(() => Number(today.slice(5, 7)) - 1)
  const [selectedDay, setSelectedDay] = useState(today)

  const promptRef = useRef<HTMLTextAreaElement>(null)
  const toolsRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const folderInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setTodos(loadQuickTodos(workspacePath))
    setChatHistory(loadChatHistory(workspacePath))
  }, [workspacePath])

  useEffect(() => {
    if (!popover) return
    const onDown = (e: MouseEvent) => {
      if (toolsRef.current && !toolsRef.current.contains(e.target as Node)) {
        setPopover(null)
      }
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [popover])

  const openDrillProject = async (proj: RecordSummary) => {
    if (!proj.path) return
    setDrillProject(proj)
    setDrillFiles(null)
    setDrillLoading(true)
    try {
      const res = await listProjectFiles(workspacePath, proj.path)
      setDrillFiles(res)
    } catch (e) {
      setStatus('读取项目资料失败：' + friendlyError(e))
    } finally {
      setDrillLoading(false)
    }
  }

  const scopeRecord = scope ? records.find(record => record.path === scope) : undefined
  const schedules = useMemo(() => collectSchedules(records), [records])
  const scheduleDates = useMemo(() => {
    const map = new Map<string, typeof schedules>()
    for (const item of schedules) {
      if (!item.date) continue
      const list = map.get(item.date) ?? []
      list.push(item)
      map.set(item.date, list)
    }
    return map
  }, [schedules])

  const selectedSchedules = scheduleDates.get(selectedDay) ?? []
  const upcomingSchedules = useMemo(
    () => schedules.filter(item => !item.date || item.date >= today).slice(0, 4),
    [schedules, today],
  )
  const lateSchedules = useMemo(() => schedules.filter(item => item.date && item.date < today), [schedules, today])
  const todaySchedules = scheduleDates.get(today) ?? []
  const projects = useMemo(
    () =>
      records.filter(
        record => (record.module === 'litigation' || record.module === 'non_litigation') && !isClosedStatus(record.status),
      ),
    [records],
  )
  const monthCells = useMemo(() => buildMonthGrid(calYear, calMonth), [calYear, calMonth])

  const shiftMonth = (delta: number) => {
    const next = new Date(calYear, calMonth + delta, 1)
    setCalYear(next.getFullYear())
    setCalMonth(next.getMonth())
  }

  const toggleSkill = (id: string) =>
    setSkills(current => (current.includes(id) ? current.filter(item => item !== id) : [...current, id]))

  // + Pick local files or folder directly without leaving Home
  const pickLocalMaterial = async (mode: 'file' | 'folder') => {
    setPopover(null)
    if (isTauri()) {
      try {
        const { open } = await import('@tauri-apps/plugin-dialog')
        const selected = await open({
          directory: mode === 'folder',
          multiple: mode === 'file',
          title: mode === 'folder' ? '选择作为参考资料的文件夹' : '选择作为附件资料的文件',
        })
        if (!selected) return
        const list = Array.isArray(selected) ? selected : [selected]
        const added: ComposerAttachment[] = list.map(p => ({
          id: `${mode}:${p}`,
          kind: mode,
          name: p.split(/[\\/]/).filter(Boolean).pop() || p,
          path: p,
        }))
        setAttachments(prev => {
          const existingIds = new Set(prev.map(i => i.id))
          return [...prev, ...added.filter(i => !existingIds.has(i.id))]
        })
      } catch (e) {
        setStatus('选择资料失败：' + friendlyError(e))
      }
      return
    }
    if (mode === 'folder') folderInputRef.current?.click()
    else fileInputRef.current?.click()
  }

  const handleBrowserFiles = async (fileList: FileList | null, kind: 'file' | 'folder') => {
    if (!fileList || !fileList.length) return
    const files = Array.from(fileList)
    if (kind === 'folder') {
      const rootName = files[0].webkitRelativePath?.split('/')[0] || '本地文件夹'
      const fileNames = files.slice(0, 30).map(f => f.webkitRelativePath || f.name)
      setAttachments(prev => [
        ...prev,
        {
          id: 'folder:' + rootName + ':' + Date.now(),
          kind: 'folder',
          name: `${rootName} (${files.length} 份文件)`,
          excerpt: `文件夹「${rootName}」包含文件：${fileNames.join('、')}`,
        },
      ])
      return
    }
    const added: ComposerAttachment[] = []
    for (const f of files.slice(0, 8)) {
      let excerpt = ''
      try {
        const txt = await readFileAsText(f)
        excerpt = txt.trim().slice(0, 3500)
      } catch (error) {
        logWarn('Home.readAttachment', '读取附件文本摘录失败，已保留为空摘录', error)
      }
      added.push({
        id: 'file:' + f.name + ':' + f.size,
        kind: 'file',
        name: f.name,
        size: f.size,
        excerpt,
      })
    }
    setAttachments(prev => [...prev, ...added])
  }

  const send = async () => {
    const value = text.trim()
    if (!value || choosing) return

    // Auto-match enabled skills when autoMatchSkills is ON
    let finalSkills = [...skills]
    if (uiPrefs.autoMatchSkills && available.length > 0) {
      const enabledIds = available.map(s => s.id)
      const instant = localSkills(value, enabledIds)
      if (instant.length) {
        finalSkills = [...new Set([...finalSkills, ...instant])]
      } else if (aiReady && !SCHEDULE_INTENT_RE.test(value)) {
        setChoosing(true)
        try {
          const suggested = await suggestSkills(value, available)
          if (suggested.length) finalSkills = [...new Set([...finalSkills, ...suggested])]
        } catch (error) {
          logWarn('Home.suggestSkills', '智能推荐技能失败，已回退为默认发送', error)
        } finally {
          setChoosing(false)
        }
      }
    }

    // Natural-language schedule detection
    if (SCHEDULE_INTENT_RE.test(value)) {
      setRequest({
        ...template('custom', today),
        original: value,
        instruction: value,
        project: scopeRecord?.id ?? '',
        skills: finalSkills,
      })
      setText('')
      return
    }

    if (isTauri() && !aiReady) {
      onConfigureAi()
      return
    }

    // Assemble contextual prompt with +, @ project files, and @ history references
    const contextBlocks: string[] = []
    if (attachments.length) {
      const lines = attachments.map(a =>
        a.excerpt
          ? `【附件资料：${a.name}】\n${a.excerpt}`
          : `【附件${a.kind === 'folder' ? '文件夹' : '文件'}】${a.name}${a.path ? ` (${a.path})` : ''}`,
      )
      contextBlocks.push(lines.join('\n\n'))
    }
    if (materialRefs.length) {
      contextBlocks.push(
        '【引用项目资料】\n' +
          materialRefs.map(m => `- ${m.projectTitle} / ${m.relativePath} (${m.fullPath})`).join('\n'),
      )
    }
    if (historyRef) {
      contextBlocks.push(`【引用历史对话：${historyRef.title}】\n${historyRef.message}`)
    }
    const composedMessage = contextBlocks.length ? `${contextBlocks.join('\n\n')}\n\n【本次指令】\n${value}` : value

    // Record into history for future @ selection
    const nextHistory = recordChatHistory(workspacePath, {
      id: 'chat-' + Date.now(),
      title: value.length > 24 ? value.slice(0, 24) + '…' : value,
      message: value,
      projectPath: scope || undefined,
      projectTitle: scopeRecord?.title,
      skills: finalSkills,
      createdAt: new Date().toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
    })
    setChatHistory(nextHistory)

    setText('')
    setPopover(null)
    setAttachments([])
    setMaterialRefs([])
    setHistoryRef(null)
    setSkills(finalSkills)
    setChat({ message: composedMessage, skills: finalSkills, key: Date.now() })
  }

  const runShortcut = (item: ShortcutItem) => {
    if (item.kind === 'add_project') {
      onAddProject()
      return
    }
    if (item.kind === 'navigate') {
      if (item.value === 'conflict_check') onNavigate('conflict_check', { action: 'create' })
      else onNavigate(item.value as ModuleKey | 'drafting' | 'inbox')
      return
    }
    setText(item.value)
    promptRef.current?.focus()
  }

  const commitTodo = () => {
    const clean = todoDraft.trim()
    if (!clean) {
      setAddingTodo(false)
      return
    }
    const next: QuickTodo[] = [{ id: crypto.randomUUID(), text: clean, done: false, createdAt: today }, ...todos]
    setTodos(next)
    saveQuickTodos(workspacePath, next)
    setTodoDraft('')
    setAddingTodo(false)
  }

  const toggleTodo = (id: string) => {
    const next = todos.map(t => (t.id === id ? { ...t, done: !t.done } : t))
    setTodos(next)
    saveQuickTodos(workspacePath, next)
  }

  const removeTodo = (id: string) => {
    const next = todos.filter(t => t.id !== id)
    setTodos(next)
    saveQuickTodos(workspacePath, next)
  }

  const pendingTodoCount = todos.filter(t => !t.done).length
  const activeModelLabel =
    aiSettings.model.trim() ||
    PROVIDER_PRESETS[aiSettings.provider]?.model ||
    PROVIDER_PRESETS[aiSettings.provider]?.label ||
    '选择模型'

  const filteredProjects = projects.filter(
    p => !mentionQuery.trim() || p.title.toLowerCase().includes(mentionQuery.trim().toLowerCase()),
  )
  const filteredHistory = chatHistory.filter(
    h => !mentionQuery.trim() || (h.title + ' ' + h.message).toLowerCase().includes(mentionQuery.trim().toLowerCase()),
  )
  const filteredSkills = available.filter(
    s => !skillQuery.trim() || (s.name + ' ' + s.description).toLowerCase().includes(skillQuery.trim().toLowerCase()),
  )

  const hasContextChips = Boolean(
    scopeRecord || skills.length || attachments.length || materialRefs.length || historyRef,
  )

  return (
    <div className="home-grid">
      {/* Hidden browser file/folder pickers for + button */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        style={{ display: 'none' }}
        onChange={e => {
          void handleBrowserFiles(e.target.files, 'file')
          e.target.value = ''
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        // @ts-expect-error webkitdirectory is supported in Chromium/WebKit
        webkitdirectory=""
        style={{ display: 'none' }}
        onChange={e => {
          void handleBrowserFiles(e.target.files, 'folder')
          e.target.value = ''
        }}
      />

      {/* Center Column: Airy Apple Command Canvas */}
      <section className="home-center" aria-label="指令工作台">
        {chat ? (
          <div className="home-chat-wrap">
            <div className="home-chat-head">
              <div className="home-chat-title">
                <strong>指令会话{scopeRecord ? ` · ${scopeRecord.title}` : ''}</strong>
                {chat.skills.length > 0 && <span className="muted">技能：{chat.skills.map(skillLabel).join('、')}</span>}
              </div>
              <button type="button" className="ghost" onClick={() => setChat(null)}>
                <MessageSquarePlus size={14} />
                新指令
              </button>
            </div>
            <AssistantPane
              key={chat.key}
              onDraft={tpl => onNavigate('drafting', { action: 'create', id: scopeRecord?.id, template: tpl })}
              workspacePath={workspacePath}
              records={records}
              projectPath={scope || undefined}
              selectedSkills={chat.skills}
              seedMessage={chat.message}
              aiReady={aiReady}
              onConfigureAi={onConfigureAi}
              onChanges={onChanges}
              onRefresh={onRefresh}
              setStatus={setStatus}
            />
          </div>
        ) : (
          <div className="home-hero-stack">
            <header className="home-greeting">
              <h1>
                {greetingForHour()}，{uiPrefs.profile.name}
              </h1>
              <p>
                {todaySchedules.length > 0
                  ? `今日有 ${todaySchedules.length} 项开庭/日程`
                  : upcomingSchedules.length > 0
                    ? `近期有 ${upcomingSchedules.length} 项日程安排`
                    : '今日暂无排期'}
                {lateSchedules.length > 0 ? ` · ${lateSchedules.length} 项已逾期` : ''}
                {pendingTodoCount > 0 ? ` · ${pendingTodoCount} 项待办` : ''}
                {!records.length && (
                  <>
                    {' · '}
                    <button type="button" className="inline-link-btn" onClick={onSeedDemo}>
                      载入示例卷宗
                    </button>
                  </>
                )}
              </p>
            </header>

            <div className="home-command-unit">
              <div className="shortcut-strip" role="list" aria-label="快捷方式">
                {uiPrefs.shortcuts.map(item => (
                  <button
                    key={item.id}
                    type="button"
                    role="listitem"
                    className="shortcut-pill"
                    onClick={() => runShortcut(item)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              {/* Single Anchor Hairline Composer Box (+ / @ / / all inline!) */}
              <div ref={toolsRef} className="home-composer-box">
                {hasContextChips && (
                  <div className="composer-context-row">
                    {attachments.map(att => (
                      <button
                        key={att.id}
                        type="button"
                        className="context-chip"
                        title="点击移除附件资料"
                        onClick={() => setAttachments(prev => prev.filter(i => i.id !== att.id))}
                      >
                        {att.kind === 'folder' ? <Folder size={11} /> : <Paperclip size={11} />}
                        <span>{att.name}</span>
                        <X size={11} />
                      </button>
                    ))}
                    {scopeRecord && (
                      <button
                        type="button"
                        className="context-chip"
                        title="点击移除项目范围"
                        onClick={() => setScope('')}
                      >
                        @{scopeRecord.title}
                        <X size={11} />
                      </button>
                    )}
                    {materialRefs.map(mat => (
                      <button
                        key={mat.id}
                        type="button"
                        className="context-chip"
                        title={`${mat.projectTitle} / ${mat.relativePath}`}
                        onClick={() => setMaterialRefs(prev => prev.filter(i => i.id !== mat.id))}
                      >
                        <FileText size={11} />
                        <span>@{mat.name}</span>
                        <X size={11} />
                      </button>
                    ))}
                    {historyRef && (
                      <button
                        type="button"
                        className="context-chip"
                        title="点击移除引用历史对话"
                        onClick={() => setHistoryRef(null)}
                      >
                        <History size={11} />
                        <span>@{historyRef.title}</span>
                        <X size={11} />
                      </button>
                    )}
                    {skills.map(id => (
                      <button
                        key={id}
                        type="button"
                        className="context-chip"
                        title="点击移除技能"
                        onClick={() => toggleSkill(id)}
                      >
                        /{skillLabel(id)}
                        <X size={11} />
                      </button>
                    ))}
                  </div>
                )}

                <textarea
                  ref={promptRef}
                  disabled={choosing}
                  rows={2}
                  value={text}
                  onChange={e => {
                    const nextVal = e.target.value
                    setText(nextVal)
                    // Typing @ or / at start or after space opens inline picker automatically
                    if (/(^|\s)@$/.test(nextVal)) {
                      setDrillProject(null)
                      setMentionQuery('')
                      setPopover('mention')
                    } else if (/(^|\s)\/$/.test(nextVal)) {
                      setSkillQuery('')
                      setPopover('skill')
                    }
                  }}
                  onKeyDown={e => {
                    if (e.key === 'Escape' && popover) {
                      setPopover(null)
                      return
                    }
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      void send()
                    }
                  }}
                  placeholder={
                    scopeRecord
                      ? `在「${scopeRecord.title}」中下达指令 · + 附资料 · @ 选资料/历史 · / 选技能`
                      : '说一句今天要办的事，或直接描述定时提醒 · + 附资料 · @ 选资料/历史 · / 选技能'
                  }
                />

                <div className="composer-bar">
                  <div className="composer-tools">
                    <button
                      type="button"
                      className={'micro-tool-btn' + (popover === 'attach' ? ' active' : '')}
                      title="添加本地文件或文件夹作为附件资料"
                      aria-label="添加附件资料"
                      onClick={() => setPopover(p => (p === 'attach' ? null : 'attach'))}
                    >
                      <Plus size={15} />
                    </button>
                    <button
                      type="button"
                      className={'micro-tool-btn' + (popover === 'mention' ? ' active' : '')}
                      title="引用历史对话、项目文件夹或项目内资料 (@)"
                      aria-label="引用历史对话或项目资料"
                      onClick={() => {
                        setDrillProject(null)
                        setMentionQuery('')
                        setPopover(p => (p === 'mention' ? null : 'mention'))
                      }}
                    >
                      <AtSign size={14} />
                    </button>
                    <button
                      type="button"
                      className={'micro-tool-btn' + (popover === 'skill' ? ' active' : '')}
                      title="加载法律技能或开启自动匹配 (/)"
                      aria-label="加载技能"
                      onClick={() => {
                        setSkillQuery('')
                        setPopover(p => (p === 'skill' ? null : 'skill'))
                      }}
                    >
                      <Slash size={13} />
                    </button>
                    {uiPrefs.autoMatchSkills && (
                      <span className="auto-skill-hint" title="发送指令时自动匹配最合适的已启用技能">
                        自动匹配技能
                      </span>
                    )}
                  </div>

                  <div className="composer-right">
                    <button
                      type="button"
                      className="micro-tool-btn micro-tool-text"
                      title="切换模型或配置 AI 密钥"
                      onClick={() => setPopover(p => (p === 'model' ? null : 'model'))}
                    >
                      <span className="model-label">{activeModelLabel}</span>
                      <ChevronDown size={12} />
                    </button>
                    <button
                      type="button"
                      className="composer-send-btn"
                      disabled={!text.trim() || choosing}
                      title="发送 (Enter)"
                      aria-label="发送指令"
                      onClick={() => void send()}
                    >
                      <Play size={12} fill="currentColor" />
                    </button>
                  </div>
                </div>

                {/* + Inline Attach Popover (File / Folder) */}
                {popover === 'attach' && (
                  <div className="composer-popover composer-popover-sm" role="menu" aria-label="添加附件资料">
                    <div className="popover-label">添加参考资料（不离开当前页）</div>
                    <button type="button" className="popover-item" onClick={() => void pickLocalMaterial('file')}>
                      <span className="popover-item-icon">
                        <FileText size={13} />
                        选择本地文件（PDF / DOCX / TXT / MD）
                      </span>
                    </button>
                    <button type="button" className="popover-item" onClick={() => void pickLocalMaterial('folder')}>
                      <span className="popover-item-icon">
                        <FolderOpen size={13} />
                        选择本地文件夹
                      </span>
                    </button>
                  </div>
                )}

                {/* @ Inline Mention Popover (Projects + Project Files + Chat History) */}
                {popover === 'mention' && (
                  <div className="composer-popover composer-popover-lg" role="dialog" aria-label="引用历史对话或项目资料">
                    <div className="popover-tabs">
                      <button
                        type="button"
                        className={mentionTab === 'projects' ? 'active' : ''}
                        onClick={() => {
                          setMentionTab('projects')
                          setDrillProject(null)
                        }}
                      >
                        项目与卷宗资料
                      </button>
                      <button
                        type="button"
                        className={mentionTab === 'history' ? 'active' : ''}
                        onClick={() => {
                          setMentionTab('history')
                          setDrillProject(null)
                        }}
                      >
                        历史对话 ({chatHistory.length})
                      </button>
                    </div>

                    {!drillProject && (
                      <input
                        autoFocus
                        className="popover-search"
                        placeholder={mentionTab === 'projects' ? '筛选项目文件夹…' : '筛选历史对话…'}
                        value={mentionQuery}
                        onChange={e => setMentionQuery(e.target.value)}
                      />
                    )}

                    {mentionTab === 'projects' ? (
                      drillProject ? (
                        <div className="popover-section">
                          <div className="popover-drill-head">
                            <button
                              type="button"
                              className="ghost"
                              style={{ padding: '2px 6px', fontSize: 12 }}
                              onClick={() => setDrillProject(null)}
                            >
                              <ChevronLeft size={13} />
                              {drillProject.title}
                            </button>
                            <button
                              type="button"
                              className="ghost"
                              style={{ padding: '2px 6px', fontSize: 11.5 }}
                              onClick={() => {
                                setScope(drillProject.path ?? '')
                                setPopover(null)
                              }}
                            >
                              引用整个项目
                            </button>
                          </div>
                          {drillLoading && <p className="popover-empty">读取项目资料中…</p>}
                          {!drillLoading && drillFiles && !drillFiles.entries.length && (
                            <p className="popover-empty">该项目文件夹下暂无资料文件</p>
                          )}
                          {!drillLoading &&
                            drillFiles?.entries.slice(0, 30).map(entry => {
                              const fullPath = `${drillFiles.caseRoot}/${entry.path}`
                              const id = `${drillProject.id}:${entry.path}`
                              const picked = materialRefs.some(m => m.id === id)
                              return (
                                <button
                                  key={entry.path}
                                  type="button"
                                  className={'popover-item' + (picked ? ' chosen' : '')}
                                  onClick={() => {
                                    setScope(drillProject.path ?? '')
                                    setMaterialRefs(prev =>
                                      picked
                                        ? prev.filter(m => m.id !== id)
                                        : [
                                            ...prev,
                                            {
                                              id,
                                              projectTitle: drillProject.title,
                                              name: entry.path.split('/').pop() || entry.path,
                                              relativePath: entry.path,
                                              fullPath,
                                            },
                                          ],
                                    )
                                  }}
                                >
                                  <span className="popover-item-title">{entry.path}</span>
                                  <span className="popover-meta">
                                    {picked ? <Check size={12} /> : formatBytes(entry.size)}
                                  </span>
                                </button>
                              )
                            })}
                        </div>
                      ) : (
                        <div className="popover-section">
                          <button
                            type="button"
                            className={'popover-item' + (!scope ? ' chosen' : '')}
                            onClick={() => {
                              setScope('')
                              setPopover(null)
                            }}
                          >
                            <span>整个工作区</span>
                            {!scope && <Check size={12} />}
                          </button>
                          {filteredProjects.map(proj => (
                            <div key={proj.path ?? proj.id} className="popover-project-row">
                              <button
                                type="button"
                                className={'popover-item' + (scope === proj.path ? ' chosen' : '')}
                                onClick={() => {
                                  setScope(proj.path ?? '')
                                  setPopover(null)
                                }}
                              >
                                <span className="popover-item-title">{proj.title}</span>
                                {scope === proj.path && <Check size={12} />}
                              </button>
                              <button
                                type="button"
                                className="popover-drill-btn"
                                title="浏览并选择该项目下的具体文件"
                                onClick={() => void openDrillProject(proj)}
                              >
                                资料 <ChevronRight size={12} />
                              </button>
                            </div>
                          ))}
                          {!filteredProjects.length && <p className="popover-empty">未找到匹配的项目文件夹</p>}
                        </div>
                      )
                    ) : (
                      <div className="popover-section">
                        {!filteredHistory.length && <p className="popover-empty">暂无历史对话，发送首条指令后自动记录</p>}
                        {filteredHistory.map(item => (
                          <button
                            key={item.id}
                            type="button"
                            className={'popover-item' + (historyRef?.id === item.id ? ' chosen' : '')}
                            onClick={() => {
                              setHistoryRef(item)
                              if (item.projectPath) setScope(item.projectPath)
                              setPopover(null)
                            }}
                          >
                            <span className="popover-item-title">{item.title}</span>
                            <span className="popover-meta">{item.createdAt}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* / Inline Skill Loader Popover + Auto-Match Toggle */}
                {popover === 'skill' && (
                  <div className="composer-popover composer-popover-lg" role="dialog" aria-label="加载法律技能">
                    <div className="popover-auto-row">
                      <div>
                        <strong>自动匹配技能</strong>
                        <small>发送时根据问题自动加载最合适的已启用技能</small>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={uiPrefs.autoMatchSkills}
                        className={'mono-switch' + (uiPrefs.autoMatchSkills ? ' on' : '')}
                        onClick={() => onUpdateUiPrefs({ autoMatchSkills: !uiPrefs.autoMatchSkills })}
                      />
                    </div>

                    <input
                      autoFocus
                      className="popover-search"
                      placeholder="输入关键词筛选技能…"
                      value={skillQuery}
                      onChange={e => setSkillQuery(e.target.value)}
                    />

                    <div className="popover-section">
                      {filteredSkills.map(s => {
                        const activeSkill = skills.includes(s.id)
                        return (
                          <button
                            key={s.id}
                            type="button"
                            className={'popover-item' + (activeSkill ? ' chosen' : '')}
                            onClick={() => toggleSkill(s.id)}
                          >
                            <span className="popover-skill-copy">
                              <strong>/{s.name}</strong>
                              <small>{s.description}</small>
                            </span>
                            {activeSkill && <Check size={12} />}
                          </button>
                        )
                      })}
                      {!filteredSkills.length && (
                        <p className="popover-empty">
                          {available.length ? '没有匹配的已启用技能' : '当前未启用任何技能，可在侧栏「技能」开启'}
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {/* Model Selector Popover */}
                {popover === 'model' && (
                  <div className="composer-popover composer-popover-right" role="dialog" aria-label="选择模型">
                    <div className="popover-section">
                      <div className="popover-label">当前模型服务</div>
                      {(Object.keys(PROVIDER_PRESETS) as Array<keyof typeof PROVIDER_PRESETS>).map(key => {
                        const preset = PROVIDER_PRESETS[key]
                        const isCur = aiSettings.provider === key
                        return (
                          <button
                            key={key}
                            type="button"
                            className={'popover-item' + (isCur ? ' chosen' : '')}
                            onClick={() => {
                              onAiSettings({
                                ...aiSettings,
                                provider: key,
                                baseUrl: key === aiSettings.provider ? aiSettings.baseUrl : preset.baseUrl,
                                model: key === aiSettings.provider ? aiSettings.model : preset.model,
                              })
                              setPopover(null)
                            }}
                          >
                            <span>{preset.label}</span>
                            {isCur && <Check size={12} />}
                          </button>
                        )
                      })}
                    </div>
                    <div className="popover-section popover-section-top">
                      <button
                        type="button"
                        className="popover-item"
                        onClick={() => {
                          setPopover(null)
                          onConfigureAi()
                        }}
                      >
                        <span>配置 API 密钥与参数…</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Right Column: Court Calendar + Todos / Scheduled Tasks Overview */}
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
                <button type="button" className="icon-ctl-sm" aria-label="上个月" onClick={() => shiftMonth(-1)}>
                  <ChevronLeft size={13} />
                </button>
                <button type="button" className="icon-ctl-sm" aria-label="下个月" onClick={() => shiftMonth(1)}>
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
                    onClick={() => setSelectedDay(cell.iso)}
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
                onClick={() => setAddingTodo(true)}
              >
                <Plus size={13} />
              </button>
            </div>

            {addingTodo && (
              <form
                className="todo-inline-form"
                onSubmit={e => {
                  e.preventDefault()
                  commitTodo()
                }}
              >
                <input
                  autoFocus
                  value={todoDraft}
                  onChange={e => setTodoDraft(e.target.value)}
                  onBlur={commitTodo}
                  onKeyDown={e => {
                    if (e.key === 'Escape') {
                      setTodoDraft('')
                      setAddingTodo(false)
                    }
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
                    onClick={() => toggleTodo(item.id)}
                  >
                    <span className="todo-box">{item.done && <Check size={10} strokeWidth={2.5} />}</span>
                    <span className="todo-text">{item.text}</span>
                  </button>
                  <button
                    type="button"
                    className="icon-ctl-sm todo-del"
                    aria-label="删除待办"
                    onClick={() => removeTodo(item.id)}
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
                  <button type="button" className="rail-empty-btn" onClick={() => setAddingTodo(true)}>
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
            onChat={(value, id) => {
              setChat(null)
              setSkills([])
              setScope(records.find(r => r.id === id)?.path ?? '')
              setText('请根据以下定时任务结果继续办理，修改前先提案。\n' + value)
            }}
          />
        </div>
      </aside>
    </div>
  )
}
