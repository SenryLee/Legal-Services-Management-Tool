import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { blankDecision, decisionPresets, loadDecision, type DecisionSettings, type DecisionProvider } from '../../storage/decision'
import { isTauri } from '../../storage/app-state'
import { confirmAction, friendlyError } from '../../shared/utils'

const models = {
  decision: ['jev-1.16', 'jev-1.14', 'gemini-decision-1', 'gemini-decision-2', 'gpt-6-luna-decision'],
  chat: ['kimi-k3', 'kimi-k3.1-pro', 'glm-5.3-flash', 'deepseek-v4.1-flash', 'qwen3.8-flash', 'minimax-m3'],
}

export function GoModels({ type, select }: { type: keyof typeof models; select: (model: string) => void }) {
  const [list, setList] = useState(models[type])
  const [notice, setNotice] = useState('')
  const refresh = async () => {
    try {
      const all = await invoke<{ id: string; type: string }[]>('go_models')
      const ids = all.filter(item => item.type === type).map(item => item.id)
      if (!ids.length) throw Error('没有可用模型')
      setList(ids)
      setNotice('已更新公开列表，实际权限以账号为准。')
    } catch { setNotice('目录读取失败，可手动填写模型 ID。') }
  }
  return <div>
    <div className="ai-target">
      <select aria-label="Go 模型列表" value="" onChange={e => select(e.target.value)}>
        <option disabled value="">选择 Go {type === 'decision' ? '决策' : '对话'}模型</option>
        {list.map(id => <option key={id}>{id}</option>)}
      </select>
      <button type="button" disabled={!isTauri()} onClick={refresh}>刷新公开列表</button>
    </div>
    <p className="muted">{notice || (type === 'chat' ? decisionPresets['opencode-go'].help : '使用 Go 决策接口，只接收候选选择题。')}</p>
  </div>
}

export default function DecisionSettingsPanel() {
  const [draft, setDraft] = useState(blankDecision('main'))
  const [saved, setSaved] = useState(draft)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let active = true
    loadDecision().then(v => { if (active) { setSaved(v); setDraft(v) } }).catch(e => setMessage(friendlyError(e)))
    return () => { active = false }
  }, [])
  const provider = draft.provider
  const preset = provider === 'main' || provider === 'off' ? null : decisionPresets[provider]
  const save = async (clear = false) => {
    if (clear && !await confirmAction('删除已保存的独立决策密钥并关闭快速决策？')) return
    setBusy(true)
    try {
      const settings = { ...draft, model: draft.model.trim(), baseUrl: draft.baseUrl.trim(), apiKey: draft.apiKey.trim() }
      const result = await invoke<DecisionSettings>('save_decision', { settings, clear })
      const value = { ...result, apiKey: '' }
      setDraft(value)
      setSaved(value)
      setMessage(clear ? '已删除独立密钥。' : preset ? '决策测试通过，已保存。' : '决策设置已保存。')
    } catch (e) { setMessage(draft.apiKey.trim() ? friendlyError(e).replaceAll(draft.apiKey.trim(), '***') : friendlyError(e)) }
    finally { setBusy(false) }
  }
  return <details className="ai-advanced">
    <summary>快速决策 · {saved.provider === 'main' ? '使用主模型' : saved.provider === 'off' ? '仅本地规则' : decisionPresets[saved.provider].label}</summary>
    <fieldset className="ai-fields" disabled={busy} onKeyDown={e => { if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault() }}>
      <p className="muted">用于技能推荐、模板选择、材料分类和草稿复核。每次发送前会说明范围。独立连接使用单独的系统凭据，测试只发送固定选择题。</p>
      <select aria-label="决策服务" value={provider} onChange={e => { setDraft(blankDecision(e.target.value as DecisionProvider)); setMessage('') }}>
        <option value="main">使用主模型</option><option value="off">仅本地规则</option>
        {Object.entries(decisionPresets).map(([id, p]) => <option value={id} key={id}>{p.label}</option>)}
      </select>
      {preset && <>
        {(provider === 'opencode-decision' || provider === 'opencode-go') &&
          <GoModels key={provider} type={provider === 'opencode-go' ? 'chat' : 'decision'} select={model => setDraft({ ...draft, model })}/>}
        <input aria-label="决策模型" placeholder={preset.model} value={draft.model} onChange={e => setDraft({ ...draft, model: e.target.value })}/>
        <input aria-label="决策接口地址" placeholder={preset.baseUrl} value={draft.baseUrl} onChange={e => setDraft({ ...draft, baseUrl: e.target.value })}/>
        <input aria-label="决策密钥" autoComplete="off" type="password" value={draft.apiKey} placeholder={saved.enabled && provider === saved.provider && draft.baseUrl === saved.baseUrl ? '留空沿用独立密钥' : '独立决策 API Key'} onChange={e => setDraft({ ...draft, apiKey: e.target.value })}/>
      </>}
      {message && <div role="status">{message}</div>}
      <div className="button-row end">
        {saved.enabled && <button type="button" onClick={() => save(true)}>删除决策密钥</button>}
        <button type="button" disabled={!isTauri()} onClick={() => save()}>{busy ? '处理中…' : preset ? '测试并保存决策服务' : '保存决策设置'}</button>
      </div>
    </fieldset>
  </details>
}
