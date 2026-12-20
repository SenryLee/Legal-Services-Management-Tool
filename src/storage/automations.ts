import { invoke } from '@tauri-apps/api/core'
import { isTauri } from './app-state'
import type { Task, Plan } from './task-draft'
export type Run = {
  task: string
  id: string
  name: string
  kind: string
  scheduled: number
  started: number
  ended: number | null
  state: string
  text: string
  sources: string[]
  unread: boolean
  skipped: number
  revision: number
}
export type Library = { tasks: Task[]; runs: Run[]; warnings: string[] }
export const emptyLibrary: Library = { tasks: [], runs: [], warnings: [] }
function demoNext(p: Plan) {
  const d = new Date(p.start + 'T' + p.time)
  const now = new Date()
  if (p.kind === 'once') return d > now ? +d / 1000 : null
  if (p.kind === 'hours')
    return (+d + Math.max(0, Math.floor((+now - +d) / (3600000 * p.interval)) + 1) * 3600000 * p.interval) / 1000
  if (p.kind === 'hourly') {
    d.setHours(now.getHours())
    if (d <= now) d.setHours(d.getHours() + 1)
    return +d / 1000
  }
  for (let n = 0; n < 40000; n++) {
    if (
      d > now &&
      (p.kind !== 'weekly' || p.days.includes(d.getDay() || 7)) &&
      (p.kind !== 'monthly' || p.day === d.getDate())
    )
      return +d / 1000
    d.setDate(d.getDate() + (p.kind === 'days' ? p.interval : 1))
  }
  return null
}
export async function automation<T = void>(
  workspacePath: string,
  action: string,
  args: { task?: Task; plan?: Plan; id?: string; revision?: number; [key: string]: unknown } = {},
): Promise<T> {
  if (isTauri()) return invoke<T>('automation', { workspacePath, action, args })
  const key = 'task-demo:' + workspacePath
  const lib: Library = JSON.parse(localStorage.getItem(key) || JSON.stringify(emptyLibrary))
  if (action === 'preview' && args.plan) return demoNext(args.plan) as T
  if (action === 'list') return lib as T
  const t = lib.tasks.find((x) => x.id === args.id)
  if (action === 'save' && args.task) {
    const a = args.task
    lib.tasks = lib.tasks.filter((x) => x.id !== a.id)
    lib.tasks.push({
      ...a,
      id: a.id || crypto.randomUUID(),
      revision: a.revision + 1,
      state: a.ai && !args.consent ? '待授权' : args.enable ? '已启用' : '已暂停',
      next: args.enable && (!a.ai || args.consent) ? demoNext(a.plan) : null,
    })
  } else if (action === 'delete') lib.tasks = lib.tasks.filter((x) => x !== t)
  else if (action === 'read') {
    const r = lib.runs.find((x) => x.id === args.id)
    if (r) r.unread = false
  } else if (t && ['resume', 'pause', 'revoke'].includes(action)) {
    t.state = action === 'resume' ? '已启用' : action === 'revoke' ? '待授权' : '已暂停'
    t.next = action === 'resume' ? demoNext(t.plan) : null
  } else if (action === 'trial' || action === 'manual') {
    const a = args.task || t!
    const ts = Date.now() / 1000
    const r = {
      task: a.id,
      id: crypto.randomUUID(),
      name: a.name,
      state: '成功',
      kind: '模拟',
      text: '浏览器演示 · 未读取真实档案或调用模型。\n' + a.instruction,
      started: ts,
      scheduled: ts,
      ended: ts,
      sources: [],
      revision: a.revision,
      unread: true,
      skipped: 0,
    }
    if (action === 'trial') return r as T
    lib.runs.unshift(r)
    localStorage.setItem(key, JSON.stringify(lib))
    return r as T
  }
  localStorage.setItem(key, JSON.stringify(lib))
  return undefined as T
}
