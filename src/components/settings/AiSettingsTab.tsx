import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, Eye, EyeOff, KeyRound, Loader2, X } from 'lucide-react'
import type { AiProvider, AISettings, ModuleKey, WorkspaceSnapshot } from '../../domain'
import { MODULE_ORDER, PROVIDER_PRESETS } from '../../domain'
import { aiTestConnection, DEFAULT_AI_SYSTEM_PROMPT, isAiReady, isTauri, saveAiSettings } from '../../storage'
import { confirmAction, friendlyError } from '../../shared/utils'
import { hasSavedAiKey } from '../../storage/ai'
import DecisionSettingsPanel, { GoModels } from './DecisionSettings'
import PromptPreview from './PromptPreview'

const endpoint = (settings: AISettings) =>
  (settings.baseUrl.trim() || (settings.provider === 'custom' ? '' : PROVIDER_PRESETS[settings.provider].baseUrl))
    .replace(/\/+$/, '')

export default function AiSettingsTab({
  settings,
  onClose,
  onChange,
  setStatus,
  config,
}: {
  settings: AISettings
  onClose?: () => void
  onChange: (next: AISettings) => void
  setStatus: (status: string) => void
  config: WorkspaceSnapshot['config']
}) {
  const [draft, setDraft] = useState<AISettings>(settings)
  const dialog = useRef<HTMLDialogElement>(null)
  const [busy, setBusy] = useState(false)
  const [visible, setVisible] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null)
  const [previewModule, setPreviewModule] = useState<ModuleKey>('litigation')
  const [previewSampleText, setPreviewSampleText] = useState(
    '示例：2026年4月发上海长宁区法院的起诉状摘录，案号(2026)沪0105民初1234号，原告上海岚山科技有限公司，被告北辰贸易有限公司，案由服务合同纠纷，标的额120000元。',
  )
  const [previewCustomPrompt, setPreviewCustomPrompt] = useState('')
  const [previewOpen, setPreviewOpen] = useState(false)

  useEffect(() => {
    const modal = dialog.current
    modal?.showModal()
    modal?.querySelector<HTMLInputElement>('#ai-secret')?.focus()
    return () => modal?.close()
  }, [])

  const preset = PROVIDER_PRESETS[draft.provider]
  const desktop = isTauri()
  const custom = draft.provider === 'custom'
  const url = endpoint(draft)
  const current = draft.provider === settings.provider && url === endpoint(settings)
  const [stored, setStored] = useState<{ provider: AiProvider; url: string; found: boolean }>()
  const savedKey = current ? settings.enabled :
    stored?.provider === draft.provider && stored.url === url && stored.found
  const ready = desktop && Boolean(draft.apiKey.trim() || savedKey) &&
    Boolean(url && (!custom || draft.model.trim()))
  const oldModel = draft.provider === 'deepseek' && url === preset.baseUrl &&
    ['deepseek-chat', 'deepseek-reasoner'].includes(draft.model.trim())

  useEffect(() => {
    if (!desktop || current || !url) return
    let active = true
    const provider = draft.provider
    const timer = setTimeout(() => {
      hasSavedAiKey(provider, url).then(found => {
        if (active) setStored({ provider, url, found })
      }).catch(error => {
        if (active) setTestResult({ ok: false, message: friendlyError(error) })
      })
    }, 250)
    return () => { active = false; clearTimeout(timer) }
  }, [current, desktop, draft.provider, url])

  const update = (patch: Partial<AISettings>) => {
    setDraft({ ...draft, ...patch })
    setTestResult(null)
  }

  const selectProvider = (provider: AiProvider) => {
    setVisible(false)
    update({
      provider, apiKey: '', enabled: false,
      baseUrl: provider === settings.provider ? settings.baseUrl : '',
      model: provider === settings.provider ? settings.model : '',
    })
  }

  const submit = async (action: 'verify' | 'save' | 'delete') => {
    if (busy || !desktop || (action !== 'delete' && !ready)) return
    if (action === 'delete' && !await confirmAction('确定删除当前服务的 API Key？所有工作区将停用此连接。')) return
    setBusy(true)
    setVisible(false)
    setTestResult(null)
    const value = action === 'delete' ? settings : {
      ...draft, apiKey: draft.apiKey.trim(), model: draft.model.trim(), baseUrl: draft.baseUrl.trim(),
    }
    let stage = action === 'verify' ? '连接测试' : '保存'
    try {
      const result = action === 'verify' ? await aiTestConnection(value) : null
      if (result && !result.content.trim()) throw new Error('模型没有返回文字，请检查模型名称和输出限制。')
      stage = '保存'
      const saved = await saveAiSettings(value, action === 'delete')
      setDraft(saved)
      setStored(undefined)
      onChange(saved)
      const message = action === 'delete' ? '已删除当前服务的密钥。' :
        result ? '连接成功，已保存 ' + result.model + '（' + result.latencyMs + ' ms）。' : '配置已保存，尚未测试连接。'
      setStatus(message)
      setTestResult({ ok: true, message })
      if (action !== 'delete') onClose?.()
    } catch (error) {
      const text = friendlyError(error)
      const detail = value.apiKey ? text.replaceAll(value.apiKey, '***') : text
      setTestResult({ ok: false, message: stage + '失败，' + detail })
    } finally { setBusy(false) }
  }

  const content = (
    <form className="panel ai-setup" onSubmit={event => { event.preventDefault(); void submit('verify') }}>
      <div className="section-title">
        <h2><KeyRound size={18}/> AI 配置</h2>
        {onClose && <button type="button" aria-label="关闭 AI 配置" className="ghost icon-ctl-sm" disabled={busy} onClick={onClose}><X size={17}/></button>}
      </div>
      <p className="ai-scope">
        {desktop ? '工作台、项目助手、台账、收件箱、文书和定时任务共用此连接。' : '浏览器仅供演示，请在桌面应用中配置密钥。'}
      </p>
      <fieldset disabled={busy} className="ai-fields">
        <div className="ai-target">
          <label className="field">
            <span>服务商</span>
            <select value={draft.provider} onChange={event => selectProvider(event.target.value as AiProvider)}>
              {(Object.keys(PROVIDER_PRESETS) as AiProvider[]).map(key =>
                <option key={key} value={key}>{PROVIDER_PRESETS[key].label}</option>)}
            </select>
          </label>
          <label className="field">
            <span>模型名称{draft.provider === 'doubao' ? ' / 接入点 ID' : !custom && !draft.model && '（默认）'}</span>
            <input value={draft.model} placeholder={preset.model} spellCheck={false}
              onChange={event => update({ model: event.target.value })}/>
          </label>
        </div>
        {draft.provider === 'opencode-go' && <GoModels type="chat" select={model => update({ model })}/>}
        {oldModel && <div className="ai-legacy">当前使用旧版模型名称。
          <button type="button" onClick={() => update({ model: preset.model })}>改用 {preset.model}</button>
        </div>}
        <label className="field">
          <span>接口地址{custom ? '（Base URL）' : !draft.baseUrl && '（默认）'}</span>
          <input type="url" value={draft.baseUrl} placeholder={preset.baseUrl} spellCheck={false}
            onChange={event => update({ baseUrl: event.target.value })}/>
        </label>
        <div className="field">
          <label htmlFor="ai-secret">API Key {savedKey && <small className="ready-badge">已保存，留空沿用</small>}</label>
          <div className="ai-secret">
            <input id="ai-secret" type={visible ? 'text' : 'password'} value={draft.apiKey}
              disabled={!desktop} autoComplete="off" spellCheck={false} autoCapitalize="none"
              placeholder={!desktop ? '请使用桌面应用' : savedKey ? '输入新密钥可替换' : '粘贴 ' + preset.label + ' 的密钥'}
              onChange={event => update({ apiKey: event.target.value })}/>
            <button className="ghost" type="button" disabled={!draft.apiKey} aria-label={visible ? '隐藏密钥' : '显示密钥'}
              onClick={() => setVisible(!visible)}>{visible ? <EyeOff size={16}/> : <Eye size={16}/>}</button>
          </div>
          {desktop && <small className="muted">密钥由系统凭据库保管。连接测试只发送固定测试文字，不发送案件资料。</small>}
        </div>
        {testResult && <div className={'test-banner ' + (testResult.ok ? 'ok' : 'fail')} role={testResult.ok ? 'status' : 'alert'}>
          {testResult.ok ? <CheckCircle2 size={16}/> : <AlertTriangle size={16}/>} {testResult.message}
        </div>}
        <div className="button-row end">
          {current && isAiReady(settings) && <button className="ghost" type="button" onClick={() => void submit('delete')}>删除密钥</button>}
          <button type="button" disabled={!ready} onClick={() => void submit('save')}>仅保存</button>
          <button type="submit" className="primary" disabled={!ready}>
            {busy ? <Loader2 className="spinning" size={15}/> : <CheckCircle2 size={15}/>}
            {busy ? '处理中…' : '测试并保存'}
          </button>
        </div>
        <DecisionSettingsPanel/>
        <details className="ai-advanced">
          <summary>高级设置与提示词</summary>
          <p className="muted">{preset.help}</p>
          <div className="field-row">
            <label className="field">
              <span>Temperature</span>
              <input
                type="number"
                min={0}
                max={2}
                step={0.1}
                value={draft.temperature ?? 0.2}
                onChange={(event) => update({ temperature: Number(event.target.value) })}
              />
            </label>
            <label className="field">
              <span>Max tokens</span>
              <input
                type="number"
                min={256}
                max={32000}
                step={128}
                value={draft.maxTokens ?? 2048}
                onChange={(event) => update({ maxTokens: Number(event.target.value) })}
              />
            </label>
            <label className="field">
              <span>超时（秒）</span>
              <input
                type="number"
                min={5}
                max={600}
                step={5}
                value={draft.timeoutSeconds ?? 60}
                onChange={(event) => update({ timeoutSeconds: Number(event.target.value) })}
              />
            </label>
          </div>

          <label className="field full">
            <span>字段提取提示词（留空使用默认值）</span>
            <textarea
              rows={9}
              value={draft.systemPrompt}
              onChange={(event) => update({ systemPrompt: event.target.value })}
              placeholder={DEFAULT_AI_SYSTEM_PROMPT}
            />
            <small className="muted">
              按业务模块自动附上字段定义，可在下方预览发送内容。
            </small>
          </label>

          <details className="prompt-preview" open={previewOpen}>
            <summary onClick={(event) => { event.preventDefault(); setPreviewOpen((v) => !v) }}>
              <Eye size={14} /> 预览实际发送内容（按模块拼接）
            </summary>
            <div className="prompt-preview-body">
              <div className="field-row">
                <label className="field">
                  <span>模块</span>
                  <select
                    value={previewModule}
                    onChange={(event) => setPreviewModule(event.target.value as ModuleKey)}
                  >
                    {MODULE_ORDER.map((key) => (
                      <option key={key} value={key}>
                        {config.modules[key].label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field ai-extra-prompt">
                  <span>补充指引（可选，模拟 AI 助手里的输入）</span>
                  <input
                    value={previewCustomPrompt}
                    onChange={(event) => setPreviewCustomPrompt(event.target.value)}
                    placeholder={'例如：把"乙方"作为客户、"甲方"作为相对方'}
                  />
                </label>
              </div>
              <label className="field full">
                <span>示例文本</span>
                <textarea
                  rows={3}
                  value={previewSampleText}
                  onChange={(event) => setPreviewSampleText(event.target.value)}
                />
              </label>
              <PromptPreview
                text={previewSampleText}
                targetModule={previewModule}
                config={config}
                settings={draft}
                customPrompt={previewCustomPrompt}
              />
            </div>
          </details>
        </details>
      </fieldset>
    </form>
  )
  if (!onClose) return content
  return <dialog ref={dialog} aria-label="AI 配置" className="settings-page ai-setup-dialog"
    onCancel={event => { event.preventDefault(); if (!busy) onClose() }}>
    {content}
  </dialog>
}
