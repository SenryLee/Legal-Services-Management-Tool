export const SCHEDULE_INTENT_RE =
  /定时任务|定时|每周|每天|每月|每隔\s*\d+\s*天|周报|提醒我|定期|按期/

export const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']

export interface ComposerAttachment {
  id: string
  kind: 'file' | 'folder'
  name: string
  path?: string
  size?: number
  excerpt?: string
}

export interface ProjectMaterialRef {
  projectId: string
  projectTitle: string
  projectPath: string
  filePath: string
  fileName: string
}

export type PopoverKind = null | 'attach' | 'mention' | 'skill' | 'model'

export interface CalendarCell {
  day: number
  iso: string
}

export function buildMonthGrid(year: number, monthIndex: number): Array<CalendarCell | null> {
  const firstDay = new Date(year, monthIndex, 1)
  const startOffset = (firstDay.getDay() + 6) % 7
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate()
  const cells: Array<CalendarCell | null> = []
  for (let i = 0; i < startOffset; i += 1) cells.push(null)
  for (let d = 1; d <= daysInMonth; d += 1) {
    const m = String(monthIndex + 1).padStart(2, '0')
    const day = String(d).padStart(2, '0')
    cells.push({ day: d, iso: `${year}-${m}-${day}` })
  }
  return cells
}
