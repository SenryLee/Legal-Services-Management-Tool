import { litigation } from '../shared/routing'
import { invoke } from '@tauri-apps/api/core'
import { isTauri, safeParse } from './app-state'

export interface SkillInfo {
  id: string
  name: string
  description: string
  enabled: boolean
  builtin: boolean
}

const demoKey = (workspacePath: string) => 'legalbiz-demo-skills:' + workspacePath

/** 浏览器演示模式的默认技能（与后端内置一致）。 */
const DEMO_SKILLS: SkillInfo[] = [
  { id: '更新台账', name: '更新台账', description: '把一次沟通或一段材料落成档案字段的更新，先提案再写入。', enabled: true, builtin: true },
  { id: '案情摘要', name: '案情摘要', description: '为案件生成简明摘要与要点。', enabled: true, builtin: true },
  { id: '起草律师函', name: '起草律师函', description: '按委托人立场起草正式函件初稿。', enabled: true, builtin: true },
  { id: '庭前准备清单', name: '庭前准备清单', description: '开庭前列出准备事项与风险点。', enabled: true, builtin: true },
  { id: '微信聊天分析', name: '微信聊天分析', description: '整理微信聊天文字导出：逐字摘录、支持与相反材料分栏、时间轴，先提案再落档。', enabled: true, builtin: true },
]

const loadDemo = (workspacePath: string): SkillInfo[] =>
  safeParse<SkillInfo[]>(localStorage.getItem(demoKey(workspacePath)), DEMO_SKILLS)

const saveDemo = (workspacePath: string, skills: SkillInfo[]) => {
  localStorage.setItem(demoKey(workspacePath), JSON.stringify(skills))
}

export async function listSkills(workspacePath: string): Promise<SkillInfo[]> {
  const skills = isTauri() ? await invoke<SkillInfo[]>('list_skills', { workspacePath }) : loadDemo(workspacePath)
  const key = demoKey(workspacePath) + ':litigation-3.2.1'
  if (!isTauri() && !localStorage.getItem(key)) {
    const next = [...skills, ...litigation.filter(s => !skills.some(i => i.id === s.id)).map(s => ({ ...s, enabled: false, builtin: true }))]
    saveDemo(workspacePath, next)
    localStorage.setItem(key, '1')
    return next
  }
  return skills.map(s => {
    const source = s.builtin && litigation.find(item => item.id === s.id)
    return source ? { ...s, name: source.name } : s
  })
}

export async function readSkill(workspacePath: string, id: string): Promise<string> {
  if (isTauri()) return invoke<string>('read_skill', { workspacePath, id })
  return `# ${id}\n\n（浏览器演示模式不保存技能正文。）\n`
}

export async function saveSkill(workspacePath: string, id: string | null, name: string, body: string): Promise<SkillInfo> {
  if (isTauri()) return invoke<SkillInfo>('save_skill', { workspacePath, id, name, body })
  const skills = loadDemo(workspacePath).filter(item => item.id !== id)
  const skill: SkillInfo = { id: name, name, description: body.split('\n').find(line => line.trim() && !line.startsWith('#'))?.slice(0, 72) ?? '', enabled: true, builtin: false }
  if (skills.some(item => item.id === name)) throw new Error(`已有同名技能「${name}」，请换一个名称。`)
  skills.push(skill)
  saveDemo(workspacePath, skills)
  return skill
}

export async function toggleSkill(workspacePath: string, id: string, enabled: boolean): Promise<void> {
  if (isTauri()) return invoke<void>('toggle_skill', { workspacePath, id, enabled })
  const skills = loadDemo(workspacePath)
  const skill = skills.find(item => item.id === id)
  if (skill) skill.enabled = enabled
  saveDemo(workspacePath, skills)
}

export async function deleteSkill(workspacePath: string, id: string): Promise<void> {
  if (isTauri()) return invoke<void>('delete_skill', { workspacePath, id })
  saveDemo(workspacePath, loadDemo(workspacePath).filter(item => item.id !== id))
}
