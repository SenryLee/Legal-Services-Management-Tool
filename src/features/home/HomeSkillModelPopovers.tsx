import { Check } from 'lucide-react'
import { PROVIDER_PRESETS, type AISettings } from '../../domain'
import type { SkillInfo } from '../../storage/skills'
import type { UiPrefs } from '../../storage/ui-prefs'

export function HomeSkillPopover({
  uiPrefs,
  skillQuery,
  filteredSkills,
  availableCount,
  selectedSkills,
  onToggleAutoMatch,
  onSkillQueryChange,
  onToggleSkill,
}: {
  uiPrefs: UiPrefs
  skillQuery: string
  filteredSkills: SkillInfo[]
  availableCount: number
  selectedSkills: string[]
  onToggleAutoMatch: () => void
  onSkillQueryChange: (q: string) => void
  onToggleSkill: (id: string) => void
}) {
  return (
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
          onClick={onToggleAutoMatch}
        />
      </div>

      <input
        autoFocus
        className="popover-search"
        placeholder="输入关键词筛选技能…"
        value={skillQuery}
        onChange={e => onSkillQueryChange(e.target.value)}
      />

      <div className="popover-section">
        {filteredSkills.map(s => {
          const activeSkill = selectedSkills.includes(s.id)
          return (
            <button
              key={s.id}
              type="button"
              className={'popover-item' + (activeSkill ? ' chosen' : '')}
              onClick={() => onToggleSkill(s.id)}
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
            {availableCount ? '没有匹配的已启用技能' : '当前未启用任何技能，可在侧栏「技能」开启'}
          </p>
        )}
      </div>
    </div>
  )
}

export function HomeModelPopover({
  aiSettings,
  onSelectProvider,
  onConfigureAi,
}: {
  aiSettings: AISettings
  onSelectProvider: (next: AISettings) => void
  onConfigureAi: () => void
}) {
  return (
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
              onClick={() =>
                onSelectProvider({
                  ...aiSettings,
                  provider: key,
                  baseUrl: key === aiSettings.provider ? aiSettings.baseUrl : preset.baseUrl,
                  model: key === aiSettings.provider ? aiSettings.model : preset.model,
                })
              }
            >
              <span>{preset.label}</span>
              {isCur && <Check size={12} />}
            </button>
          )
        })}
      </div>
      <div className="popover-section popover-section-top">
        <button type="button" className="popover-item" onClick={onConfigureAi}>
          <span>配置 API 密钥与参数…</span>
        </button>
      </div>
    </div>
  )
}
