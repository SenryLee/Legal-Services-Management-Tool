import { logWarn } from '../shared/logger.ts'
export type ThemeMode = 'light' | 'dark' | 'system'

export type DockNavKey =
  | 'ledger'
  | 'skills'
  | 'notes'
  | 'drafting'
  | 'inbox'
  | 'calendar_event'

export interface ShortcutItem {
  id: string
  label: string
  kind: 'prompt' | 'navigate' | 'add_project'
  value: string
}

export interface UserProfile {
  name: string
  title: string
  firm: string
}

export interface QuickTodo {
  id: string
  text: string
  due?: string
  done: boolean
  caseId?: string
  createdAt: string
}

export interface ChatHistoryItem {
  id: string
  title: string
  message: string
  projectPath?: string
  projectTitle?: string
  skills: string[]
  createdAt: string
}

export interface UiPrefs {
  theme: ThemeMode
  pinnedNav: DockNavKey[]
  shortcuts: ShortcutItem[]
  profile: UserProfile
  autoMatchSkills: boolean
}

export const ALL_DOCK_NAV: Array<{ key: DockNavKey; label: string; hint: string }> = [
  { key: 'ledger', label: '台账', hint: '诉讼、非诉、客户、合同、利冲与开票' },
  { key: 'skills', label: '技能', hint: '法律业务技能包与自动化能力' },
  { key: 'notes', label: '随手记', hint: '全局 Markdown 笔记与案件纪要' },
  { key: 'drafting', label: '文书起草', hint: '模板起草与自由文书生成' },
  { key: 'inbox', label: '收件箱', hint: '拖入材料自动解析与入库建档' },
  { key: 'calendar_event', label: '开庭与日程', hint: '完整月历与定时自动化调度' },
]

export const DEFAULT_SHORTCUTS: ShortcutItem[] = [
  { id: 'sc-draft-complaint', label: '起草起诉状', kind: 'prompt', value: '帮我起草一份民事起诉状，先向我确认案由与关键事实。' },
  { id: 'sc-conflict', label: '利冲检查', kind: 'navigate', value: 'conflict_check' },
  { id: 'sc-evidence', label: '整理证据目录', kind: 'prompt', value: '请帮我整理当前在办案件的证据清单与证明目的。' },
  { id: 'sc-drafting', label: '文书模板库', kind: 'navigate', value: 'drafting' },
  { id: 'sc-deadlines', label: '核查诉讼时效', kind: 'prompt', value: '请核查未来 14 天内的诉讼时效、举证期与开庭日程。' },
  { id: 'sc-inbox', label: '导入材料建档', kind: 'navigate', value: 'inbox' },
  { id: 'sc-new-project', label: '新建项目', kind: 'add_project', value: '' },
  { id: 'sc-weekly', label: '生成案件周报', kind: 'prompt', value: '请汇总本周所有在办诉讼与非诉项目的进展并生成周报。' },
]

export const DEFAULT_UI_PREFS: UiPrefs = {
  theme: 'light',
  pinnedNav: ['ledger', 'skills', 'notes'],
  shortcuts: DEFAULT_SHORTCUTS,
  profile: {
    name: '律师',
    title: '执业律师',
    firm: '',
  },
  autoMatchSkills: true,
}

const PREFS_KEY = 'legalbiz-ui-prefs-v1'
const TODOS_PREFIX = 'legalbiz-quick-todos-v1:'
const CHAT_HISTORY_PREFIX = 'legalbiz-chat-history-v1:'

export function loadUiPrefs(): UiPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    if (!raw) return DEFAULT_UI_PREFS
    const parsed = JSON.parse(raw) as Partial<UiPrefs>
    const validKeys = new Set<DockNavKey>(ALL_DOCK_NAV.map(item => item.key))
    const pinnedNav = Array.isArray(parsed.pinnedNav)
      ? parsed.pinnedNav.filter((k): k is DockNavKey => validKeys.has(k as DockNavKey))
      : DEFAULT_UI_PREFS.pinnedNav
    return {
      theme: parsed.theme === 'dark' || parsed.theme === 'light' || parsed.theme === 'system'
        ? parsed.theme
        : DEFAULT_UI_PREFS.theme,
      pinnedNav: pinnedNav.length ? pinnedNav : DEFAULT_UI_PREFS.pinnedNav,
      shortcuts: Array.isArray(parsed.shortcuts) && parsed.shortcuts.length
        ? parsed.shortcuts
        : DEFAULT_UI_PREFS.shortcuts,
      profile: {
        name: typeof parsed.profile?.name === 'string' && parsed.profile.name.trim()
          ? parsed.profile.name
          : DEFAULT_UI_PREFS.profile.name,
        title: typeof parsed.profile?.title === 'string'
          ? parsed.profile.title
          : DEFAULT_UI_PREFS.profile.title,
        firm: typeof parsed.profile?.firm === 'string'
          ? parsed.profile.firm
          : DEFAULT_UI_PREFS.profile.firm,
      },
      autoMatchSkills: typeof parsed.autoMatchSkills === 'boolean' ? parsed.autoMatchSkills : true,
    }
  } catch {
    // 预期降级：界面偏好缓存缺失或不可用时使用默认值
    return DEFAULT_UI_PREFS
  }
}

export function saveUiPrefs(prefs: UiPrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
  } catch (error) {
    logWarn('storage.uiPrefs', '保存界面偏好到 localStorage 失败（可能超出配额）', error)
  }
}

export function resolveTheme(mode: ThemeMode): 'light' | 'dark' {
  if (mode === 'light' || mode === 'dark') return mode
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark'
  }
  return 'light'
}

export function applyTheme(mode: ThemeMode): 'light' | 'dark' {
  const resolved = resolveTheme(mode)
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = resolved
    document.documentElement.style.colorScheme = resolved
  }
  return resolved
}

export function loadQuickTodos(workspacePath: string): QuickTodo[] {
  if (!workspacePath) return []
  try {
    const raw = localStorage.getItem(TODOS_PREFIX + workspacePath)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    // 预期降级：最近使用缓存不可用时返回空列表
    return []
  }
}

export function saveQuickTodos(workspacePath: string, todos: QuickTodo[]): void {
  if (!workspacePath) return
  try {
    localStorage.setItem(TODOS_PREFIX + workspacePath, JSON.stringify(todos))
  } catch (error) {
    logWarn('storage.uiPrefs', '写入最近使用缓存失败', error)
  }
}

export function loadChatHistory(workspacePath: string): ChatHistoryItem[] {
  if (!workspacePath) return []
  try {
    const raw = localStorage.getItem(CHAT_HISTORY_PREFIX + workspacePath)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    // 预期降级：最近打开项缓存不可用时返回空列表
    return []
  }
}

export function recordChatHistory(workspacePath: string, item: ChatHistoryItem): ChatHistoryItem[] {
  if (!workspacePath) return []
  const current = loadChatHistory(workspacePath).filter(entry => entry.id !== item.id)
  const next = [item, ...current].slice(0, 20)
  try {
    localStorage.setItem(CHAT_HISTORY_PREFIX + workspacePath, JSON.stringify(next))
  } catch (error) {
    logWarn('storage.uiPrefs', '写入最近打开项缓存失败', error)
  }
  return next
}

export function greetingForHour(hour = new Date().getHours()): string {
  if (hour < 6) return '夜深了'
  if (hour < 11) return '早上好'
  if (hour < 14) return '中午好'
  if (hour < 18) return '下午好'
  return '晚上好'
}
