import { localSkills } from '../shared/routing'
import type { SkillInfo } from './skills'
import { invoke } from '@tauri-apps/api/core'
import { PROVIDER_PRESETS, type AISettings } from '../domain'
import { isTauri } from './app-state'
import { loadAiSettings } from './ai'
import { confirmAction } from '../shared/utils'

export type DecisionProvider = AISettings['provider'] | 'main' | 'off' | 'opencode-decision'
export type DecisionSettings = Pick<AISettings, 'apiKey' | 'baseUrl' | 'model' | 'enabled'> & { provider: DecisionProvider }
export const decisionPresets = {
  ...PROVIDER_PRESETS,
  'opencode-decision': { label: 'OpenCode Go · System One', model: 'jev-1.16', baseUrl: 'https://opencode.ai/inference/go/systemone/v1' },
}
export const blankDecision = (provider: DecisionProvider): DecisionSettings =>
  ({ provider, model: '', baseUrl: '', enabled: false, apiKey: '' })

export const loadDecision = async (): Promise<DecisionSettings> =>
  isTauri() ? { ...await invoke<DecisionSettings>('load_decision'), apiKey: '' } : blankDecision('main')

export interface Options {
  instructions: string
  criteria: Record<string, string>
}

/** Only send the stated projection after consent. No silent retry on another provider. */
export async function decide(state: string, questions: Record<string, Options>, description: string) {
  if (!isTauri()) return null
  const config = await loadDecision()
  if (config.provider === 'off') return null
  const settings = config.provider === 'main' ? await loadAiSettings() : config
  const { provider, baseUrl, model } = settings
  if (!settings.enabled || provider === 'main' || provider === 'off') return null
  const preset = decisionPresets[provider]
  if (!await confirmAction(['快速决策将发送' + description, '接收服务 ' + (baseUrl || preset.baseUrl),
    '模型 ' + (model || preset.model), '取消后只保留本地匹配结果。'].join('\n'))) return null
  return invoke<Record<string, string>>('decide', { state, questions, target: [provider, baseUrl, model] })
}

export async function suggestSkills(instruction: string, items: SkillInfo[]) {
  const eligible = items.filter(s => s.enabled)
  const ids = eligible.map(s => s.id)
  const local = localSkills(instruction, ids)
  if (local.length || !ids.length || !instruction.trim()) return local
  const options = eligible.slice(0, 60)
  const criteria = Object.fromEntries([['none','不需要或依据不足'],
    ...options.map((s,i) => ['s' + i, s.name + ' · ' + s.description.slice(0,72)])])
  const answers = await decide(instruction.slice(0,3000), {
    main: { instructions: '用户明确希望完成的主要任务，选择最适用技能。材料不足时选 none。', criteria },
    extra: { instructions: '仅当需要额外专项分析或计算才选择一项辅助技能，否则选 none。', criteria },
    review: { instructions: '只有明确要求复核或校对才选择复核技能，否则选 none。', criteria },
  }, '本次指令、启用技能的名称与用途摘要，不含技能正文或项目档案。')
  return options.filter((_,i) => Object.values(answers ?? {}).includes('s' + i)).map(s => s.id)
}

export async function fetchGoModels(): Promise<{ id: string; type: string }[]> {
  if (!isTauri()) return []
  return invoke<{ id: string; type: string }[]>('go_models')
}

export async function saveDecisionSettings(settings: DecisionSettings, clear: boolean): Promise<DecisionSettings> {
  if (!isTauri()) return settings
  return invoke<DecisionSettings>('save_decision', { settings, clear })
}
