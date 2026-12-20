import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSlidingLens } from '../liquid-glass/useSlidingLens'
import {
  Check,
  Copy,
  Download,
  FileText,
  FolderOpen,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
  Upload,
  WandSparkles,
  X,
} from 'lucide-react'
import type { AISettings, WorkspaceConfig, WorkspaceSnapshot } from '../domain'
import { isTauri, openInFinder, saveConfig } from '../storage'
import { aiChat, isAiReady } from '../storage/ai'
import {
  type TemplateListItem,
  type TemplateMetadata,
  type TemplateVariable,
  detectVariables,
  extractTextFromDocx,
  generateTemplateDocx,
  createBuiltinFreeDraftDocx,
  deleteTemplate,
  draftDocument,
  getTemplateDir,
  importTemplateFile,
  listTemplates,
  readDocxBase64,
  readTemplateMetadata,
  saveDocx,
  saveDraft,
  saveTemplate,
  syncTemplates,
  templateSupportsPlaceholder,
  updateTemplateMetadata,
} from '../storage/drafting'
import {
  buildFreeDraftMessages,
  buildTemplateDraftMessages,
  normalizeFreeDraftResult,
  parseStructuredAiJson,
  resolveFreeDraftTemplate,
  type NormalizedFreeDraftResult,
} from '../storage/drafting-logic'
import { confirmAction, friendlyError } from '../shared/utils'
import { todayIso } from '../shared/constants'
import '../drafter.css'

type DraftMode = 'template' | 'free'
type TemplateSubView = 'list' | 'review'
type DraftTurn = { role: 'user' | 'assistant'; content: string }

interface Props {
  initialRecordId?: string
  snapshot: WorkspaceSnapshot
  aiSettings: AISettings
  onConfigSaved: (config: WorkspaceConfig) => void
  setStatus: (status: string) => void
  onDirtyChange?: (dirty: boolean) => void
  onConfigureAi?: () => void
}

const templateStatusLabel = (template: TemplateListItem): string => {
  if (template.supportsFreeDraft) return '自由起草可用'
  if (template.status === 'new') return '新发现'
  if (template.status === 'needs_conversion') return '需转换'
  return '可用'
}

const syncNotice = (added: number, updated: number, incompatible: number): string => {
  if (added === 0 && updated === 0) return '模板扫描完成，没有新增模板。'
  const parts = [`新增 ${added} 个`, `更新 ${updated} 个`]
  if (incompatible > 0) parts.push(`${incompatible} 个需转换`)
  return `模板扫描完成：${parts.join('，')}。`
}

const stringifyCollected = (value: unknown): Record<string, string> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(
    Object.entries(value)
      .map(([key, raw]) => [key, String(raw ?? '').trim()])
      .filter(([, raw]) => raw),
  )
}

export default function DocumentDrafter({ initialRecordId = '', snapshot, aiSettings, onConfigSaved, setStatus, onDirtyChange, onConfigureAi }: Props) {
  const [mode, setMode] = useState<DraftMode>('template')
  const [templates, setTemplates] = useState<TemplateListItem[]>([])
  const [templateDir, setTemplateDir] = useState('')
  const [loading, setLoading] = useState(false)
  const [notice, setNotice] = useState('')

  const [templateInput, setTemplateInput] = useState('')
  const [activeTemplate, setActiveTemplate] = useState<TemplateListItem | null>(null)
  const [activeTemplateMeta, setActiveTemplateMeta] = useState<TemplateMetadata | null>(null)
  const [activeTemplateBase64, setActiveTemplateBase64] = useState('')
  const [templateValues, setTemplateValues] = useState<Record<string, string>>({})
  const [templateDocBase64, setTemplateDocBase64] = useState('')
  const [preview, setPreview] = useState('')
  const [templateSaved, setTemplateSaved] = useState(false)
  const [freeSaved, setFreeSaved] = useState(false)

  const [freeInput, setFreeInput] = useState('')
  const [freeDraft, setFreeDraft] = useState<NormalizedFreeDraftResult | null>(null)
  const [freeHistory, setFreeHistory] = useState<DraftTurn[]>([])

  const [tplSubView, setTplSubView] = useState<TemplateSubView>('list')
  const [sourceFileName, setSourceFileName] = useState('')
  const [editVariables, setEditVariables] = useState<TemplateVariable[]>([])
  const [editTitle, setEditTitle] = useState('')
  const [editDescription, setEditDescription] = useState('')
  const [editCategory, setEditCategory] = useState('')
  const [templateBase64, setTemplateBase64] = useState('')
  const [editingTemplateId, setEditingTemplateId] = useState('')
  const [selectedRecordId, setSelectedRecordId] = useState(initialRecordId)
  const modeTabsRef = useRef<HTMLDivElement>(null)
  const modeLensRef = useSlidingLens(modeTabsRef, 'button[aria-pressed="true"]', [mode], 'horizontal')

  const templateDirty = !templateSaved && Boolean(templateInput || Object.keys(templateValues).length)
  const freeDirty = Boolean(freeInput || (freeDraft && !freeSaved))
  const dirty = freeDirty || templateDirty || tplSubView === 'review'
  useEffect(() => {
    onDirtyChange?.(dirty)
    return () => onDirtyChange?.(false)
  }, [dirty, onDirtyChange])

  const aiReady = isAiReady(aiSettings)
  const defaultTemplateId = snapshot.config.drafting?.defaultFreeTemplateId ?? ''
  const autoScanTemplates = snapshot.config.drafting?.autoScanTemplates ?? true
  const defaultTemplate = templates.find((item) => item.id === defaultTemplateId) ?? null

  const refreshTemplates = useCallback(async (scan = autoScanTemplates, announce = false) => {
    try {
      if (scan) {
        const result = await syncTemplates(snapshot.workspacePath)
        setTemplates(result.templates)
        setTemplateDir(result.templateDir)
        if (announce) setNotice(syncNotice(result.added, result.updated, result.incompatible))
        return
      }
      setTemplates(await listTemplates(snapshot.workspacePath))
    } catch (error) {
      setNotice(`模板读取失败：${friendlyError(error)}`)
    }
  }, [autoScanTemplates, snapshot.workspacePath])

  useEffect(() => {
    void refreshTemplates()
  }, [refreshTemplates])

  useEffect(() => {
    getTemplateDir(snapshot.workspacePath)
      .then(setTemplateDir)
      .catch(() => setTemplateDir(''))
  }, [snapshot.workspacePath])

  const clearOutput = () => {
    setTemplateDocBase64('')
    setPreview('')
    setTemplateSaved(false)
  }

  const autofillFromRecord = async (id: string, meta = activeTemplateMeta, switching = false) => {
    if (!meta) return
    const record = snapshot.records.find((r) => r.id === id)
    if (!switching && Object.keys(templateValues).length && !await confirmAction('更换关联记录会清除已填的变量，确认继续？')) return
    const values: Record<string, string> = {}
    if (record) {
      const fields = snapshot.config.modules[record.module].fields
      const source: Record<string, unknown> = { title: record.title, date: record.date, ...record.fields }
      for (const variable of meta.variables) {
        const matches = fields.filter((field) => field.label === variable.label)
        const key = variable.placeholder in source
          ? variable.placeholder : matches.length === 1 ? matches[0].key : ''
        if (key && source[key] != null) values[variable.placeholder] = String(source[key])
      }
      setNotice(`已按字段名和标签匹配 ${Object.keys(values).length} 项，请核对后生成。`)
    }
    setSelectedRecordId(id)
    setTemplateValues(values)
    clearOutput()
  }

  const missingTemplateVariables = useMemo(() => {
    if (!activeTemplateMeta) return []
    return activeTemplateMeta.variables.filter((variable) => !templateValues[variable.placeholder]?.trim())
  }, [activeTemplateMeta, templateValues])

  const selectTemplate = async (template: TemplateListItem, reload = false) => {
    if (!reload && template.id === activeTemplate?.id) return
    if (!reload && templateDirty && !await confirmAction('切换模板将清除尚未保存的内容，确认继续？')) return
    setLoading(true)
    setNotice('')
    try {
      const [base64, metadata] = await Promise.all([
        readDocxBase64(template.docxPath),
        readTemplateMetadata(snapshot.workspacePath, template),
      ])
      setActiveTemplate(template)
      setActiveTemplateBase64(base64)
      setActiveTemplateMeta(metadata)
      setTemplateValues({})
      if (selectedRecordId) await autofillFromRecord(selectedRecordId, metadata, true)
      setTemplateInput('')
      clearOutput()
      setMode('template')
      setNotice(
        template.status === 'needs_conversion'
          ? '该文件尚未包含模板占位符，请用 AI 转模板或手动加入 {变量} 后重新扫描。'
          : '',
      )
    } catch (error) {
      setNotice(`模板打开失败：${friendlyError(error)}`)
    } finally {
      setLoading(false)
    }
  }

  const generateTemplateDoc = async (values: Record<string, string>) => {
    if (!activeTemplateMeta || !activeTemplateBase64) return
    const missing = activeTemplateMeta.variables.filter((variable) => !values[variable.placeholder]?.trim())
    if (missing.length > 0) {
      setNotice(`还缺少 ${missing.slice(0, 3).map((item) => item.label).join('、')}。`)
      return
    }
    setLoading(true)
    try {
      const output = await draftDocument(activeTemplateBase64, values)
      setTemplateDocBase64(output)
      setPreview(await extractTextFromDocx(output))
      try {
        const path = await saveDraft(snapshot.workspacePath, output, activeTemplate?.title || '模板文书', selectedRecordId || undefined)
        setTemplateSaved(true)
        setNotice(`已保存草稿：${path}`)
      } catch (error) {
        setNotice(`文书已生成，草稿保存失败：${friendlyError(error)}。请导出 Word 文档。`)
      }
    } catch (error) {
      setNotice(`生成文书失败：${friendlyError(error)}`)
    } finally {
      setLoading(false)
    }
  }

  const askAiForTemplateValues = async () => {
    if (!activeTemplateMeta) {
      setNotice('请先选择一个模板。')
      return
    }
    if (!templateInput.trim()) {
      setNotice('请先输入当事人、事实或需要填入模板的信息。')
      return
    }
    if (!aiReady) {
      setNotice('请先在设置中配置 AI 服务。')
      return
    }

    setLoading(true)
    setNotice('')
    try {
      const result = await aiChat(
        aiSettings,
        buildTemplateDraftMessages(templateInput, activeTemplateMeta.variables, templateValues),
      )
      const parsed = parseStructuredAiJson(result.content)
      const collected = stringifyCollected(parsed?.collected)
      const nextValues = { ...templateValues, ...collected }
      clearOutput()
      setTemplateValues(nextValues)

      const missing = activeTemplateMeta.variables.filter((variable) => !nextValues[variable.placeholder]?.trim())
      const question = typeof parsed?.question === 'string' ? parsed.question.trim() : ''
      if (missing.length > 0) {
        setNotice(question || `还需要补充：${missing.slice(0, 3).map((item) => item.label).join('、')}。`)
      } else {
        setNotice('已填入变量，请核对后生成文书。')
      }
    } catch (error) {
      setNotice(`模板变量抽取失败：${friendlyError(error)}`)
    } finally {
      setLoading(false)
    }
  }

  const generateFreeDraft = async () => {
    if (!freeInput.trim()) {
      setNotice('请先描述你要起草的文书。')
      return
    }
    if (!aiReady) {
      setNotice('请先在设置中配置 AI 服务。')
      return
    }

    setLoading(true)
    setNotice('')
    try {
      const history = freeHistory
      const result = await aiChat(aiSettings, buildFreeDraftMessages(freeInput, history))
      const parsed = parseStructuredAiJson(result.content)
      const normalized = normalizeFreeDraftResult(parsed)
      if (normalized.status === 'drafted' && !normalized.draftBody) {
        normalized.draftBody = result.content
      }
      if (!normalized.draftBody && !normalized.questions.length) {
        setNotice('未收到有效的草稿或追问，请重新生成。')
        return
      }
      setFreeSaved(false)
      setFreeDraft(normalized)
      const nextHistory: DraftTurn[] = [
        ...history,
        { role: 'user', content: freeInput },
        { role: 'assistant', content: normalized.draftBody || normalized.questions.join('\n') },
      ]
      setFreeHistory(nextHistory.slice(-8))
      setNotice(normalized.status === 'drafted' ? '自由起草初稿已生成。' : '信息不足，请按追问补充。')
      setFreeInput('')
    } catch (error) {
      setNotice(`自由起草失败：${friendlyError(error)}`)
    } finally {
      setLoading(false)
    }
  }

  const saveGeneratedDocx = async (base64: string, defaultName: string) => {
    try {
      const name = `${defaultName || '法律文书'}_${todayIso()}.docx`
      if (!isTauri()) {
        const link = document.createElement('a')
        link.href = 'data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,' + base64
        link.download = name
        link.click()
        setStatus('已请求下载 Word 文档。')
        return true
      }
      const { save } = await import('@tauri-apps/plugin-dialog')
      const filePath = await save({
        defaultPath: name,
        filters: [{ name: 'Word 文档', extensions: ['docx'] }],
      })
      if (!filePath) return false
      await saveDocx(filePath, base64)
      setStatus(`文书已保存：${filePath}`)
      return true
    } catch (error) {
      setNotice(`保存失败：${friendlyError(error)}`)
      return false
    }
  }

  const exportFreeDraft = async () => {
    if (!freeDraft || freeDraft.status !== 'drafted' || !freeDraft.draftBody.trim()) {
      setNotice('请先生成自由起草初稿。')
      return
    }

    setLoading(true)
    setNotice('')
    try {
      const resolution = resolveFreeDraftTemplate(
        templates.map((item) => ({ id: item.id, title: item.title, docxPath: item.docxPath })),
        defaultTemplateId,
      )
      let outputBase64 = ''
      if (resolution.kind === 'template') {
        const base64 = await readDocxBase64(resolution.template.docxPath)
        if (await templateSupportsPlaceholder(base64, 'draft_body')) {
          outputBase64 = await draftDocument(base64, {
            draft_title: freeDraft.draftTitle || freeDraft.documentType || '法律文书草稿',
            document_type: freeDraft.documentType,
            draft_body: freeDraft.draftBody,
            generated_date: todayIso(),
            risk_notes: freeDraft.riskNotes.join('\n'),
          })
        } else {
          outputBase64 = await createBuiltinFreeDraftDocx(freeDraft)
          setNotice('默认模板缺少 {draft_body}，已使用内置基础版式导出。')
        }
      } else {
        outputBase64 = await createBuiltinFreeDraftDocx(freeDraft)
        if (resolution.notice) setNotice(resolution.notice)
      }
      if (await saveGeneratedDocx(outputBase64, freeDraft.draftTitle || freeDraft.documentType || '自由起草')) setFreeSaved(true)
    } catch (error) {
      setNotice(`自由起草导出失败：${friendlyError(error)}`)
    } finally {
      setLoading(false)
    }
  }

  const handleUpload = async () => {
    if (!aiReady) {
      onConfigureAi?.()
      return
    }
    try {
      const { open } = await import('@tauri-apps/plugin-dialog')
      const selected = await open({ multiple: false, filters: [{ name: 'Word 文档', extensions: ['docx'] }] })
      if (!selected) return
      const filePath = Array.isArray(selected) ? selected[0] : selected
      setSourceFileName(filePath.split(/[\\/]/).pop() || 'document.docx')
      setLoading(true)
      const base64 = await readDocxBase64(filePath)
      const metadata = await detectVariables(await extractTextFromDocx(base64), aiSettings)
      setTemplateBase64(base64)
      setEditTitle(metadata.title)
      setEditDescription(metadata.description)
      setEditCategory(metadata.category)
      setEditVariables(metadata.variables)
      setTplSubView('review')
      setNotice(metadata.error ?? '')
    } catch (error) {
      setNotice(`模板转换失败：${friendlyError(error)}`)
    } finally {
      setLoading(false)
    }
  }

  const handleImportTemplate = async () => {
    if (!isTauri()) {
      setNotice('导入本地模板文件仅在桌面 App 中可用；浏览器演示可查看模板库结构。')
      return
    }
    try {
      const { open } = await import('@tauri-apps/plugin-dialog')
      const selected = await open({ multiple: false, filters: [{ name: 'Word 模板', extensions: ['docx'] }] })
      if (!selected) return
      const filePath = Array.isArray(selected) ? selected[0] : selected
      setLoading(true)
      await importTemplateFile(snapshot.workspacePath, filePath)
      const result = await syncTemplates(snapshot.workspacePath)
      setTemplates(result.templates)
      setTemplateDir(result.templateDir)
      setNotice(syncNotice(result.added, result.updated, result.incompatible))
      if (activeTemplate) {
        const updated = result.templates.find(item => item.id === activeTemplate.id)
        setActiveTemplate(null)
        setActiveTemplateMeta(null)
        setActiveTemplateBase64('')
        setTemplateValues({})
        setTemplateInput('')
        clearOutput()
        if (updated) await selectTemplate(updated, true)
      }
    } catch (error) {
      setNotice(`模板导入失败：${friendlyError(error)}`)
    } finally {
      setLoading(false)
    }
  }

  const handleOpenTemplateDir = async () => {
    if (!isTauri()) {
      setNotice('打开本地模板文件夹仅在桌面 App 中可用。')
      return
    }
    try {
      const dir = templateDir || await getTemplateDir(snapshot.workspacePath)
      setTemplateDir(dir)
      await openInFinder(dir)
      setStatus(`已打开模板文件夹：${dir}`)
    } catch (error) {
      setNotice(`打开模板文件夹失败：${friendlyError(error)}`)
    }
  }

  const handleScanTemplates = async () => {
    if (activeTemplate && templateDirty && !await confirmAction('重新扫描将重新加载当前模板并清空未保存内容，确认继续？')) return
    setLoading(true)
    try {
      const result = await syncTemplates(snapshot.workspacePath)
      setTemplates(result.templates)
      setTemplateDir(result.templateDir)
      setNotice(syncNotice(result.added, result.updated, result.incompatible))
      if (activeTemplate) {
        const updated = result.templates.find(item => item.id === activeTemplate.id)
        setActiveTemplate(null)
        setActiveTemplateMeta(null)
        setActiveTemplateBase64('')
        setTemplateValues({})
        setTemplateInput('')
        clearOutput()
        if (updated) await selectTemplate(updated, true)
      }
    } catch (error) {
      setNotice(`模板扫描失败：${friendlyError(error)}`)
    } finally {
      setLoading(false)
    }
  }

  const handleSaveTemplate = async () => {
    if (!templateBase64) return
    setLoading(true)
    try {
      const metadata: TemplateMetadata = {
        id: editingTemplateId || '',
        title: editTitle || sourceFileName || '未命名模板',
        description: editDescription,
        variables: editVariables.map((v) => ({ ...v, placeholder: v.placeholder.trim() })),
        originalFilename: sourceFileName,
        createdAt: new Date().toISOString(),
        category: editCategory || undefined,
        status: 'ready',
        supportsFreeDraft: editVariables.some((item) => item.placeholder === 'draft_body'),
      }

      if (editingTemplateId) {
        // Update existing template metadata
        await updateTemplateMetadata(snapshot.workspacePath, metadata)
      } else {
        const replacements = editVariables.map((v) => ({ originalText: v.example || '', placeholder: v.placeholder.trim() }))
        if (!replacements.length || replacements.some((r) => !r.originalText.trim() || !/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(r.placeholder))) {
          throw new Error('请填写原文和变量名。变量名仅可使用英文字母、数字和下划线，不能以数字开头。')
        }
        if (new Set(replacements.map((r) => r.placeholder)).size !== replacements.length) {
          throw new Error('变量名称不能重复。')
        }
        const converted = await generateTemplateDocx(templateBase64, replacements)
        const text = await extractTextFromDocx(converted)
        const unmatched = replacements.find((r) => !text.includes(`{${r.placeholder}}`))
        if (unmatched) throw new Error(`未匹配到「${unmatched.originalText}」，请检查原文。`)
        await saveTemplate(snapshot.workspacePath, converted, metadata)
      }

      await refreshTemplates()
      setTplSubView('list')
      setEditVariables([])
      setEditTitle('')
      setEditDescription('')
      setEditCategory('')
      setTemplateBase64('')
      setEditingTemplateId('')
      setNotice('模板已保存。')
    } catch (error) {
      setNotice(`模板保存失败：${friendlyError(error)}`)
    } finally {
      setLoading(false)
    }
  }

  const handleDeleteTemplate = async (id: string) => {
    if (!await confirmAction('删除所选模板及其文件？此操作不可撤销。')) return
    try {
      await deleteTemplate(snapshot.workspacePath, id)
      if (defaultTemplateId === id) {
        const nextConfig = {
          ...snapshot.config,
          drafting: { ...snapshot.config.drafting, defaultFreeTemplateId: '' },
        }
        const saved = await saveConfig(snapshot.workspacePath, nextConfig)
        onConfigSaved(saved)
        setNotice('已删除默认模板，自由起草将回退到内置基础版式。')
      }
      if (activeTemplate?.id === id) {
        setActiveTemplate(null)
        setActiveTemplateMeta(null)
        setActiveTemplateBase64('')
        setTemplateValues({})
        setTemplateInput('')
        setSelectedRecordId(initialRecordId)
        clearOutput()
      }
      await refreshTemplates()
    } catch (error) {
      setNotice(`模板删除失败：${friendlyError(error)}`)
    }
  }

  const review = tplSubView === 'review'
  const templateMode = mode === 'template'
  const ready = activeTemplate?.status !== 'needs_conversion'
  const changeMode = (next: DraftMode) => {
    setMode(next)
    setNotice('')
  }
  const updateVariable = (index: number, patch: Partial<TemplateVariable>) =>
    setEditVariables((items) => items.map((item, i) => i === index ? { ...item, ...patch } : item))

  return (
    <div className="drafter">
      <header className="drafter-bar">
        <div ref={modeTabsRef} role="group" aria-label="起草模式" className="draft-tabs lg-lens-track">
          <div ref={modeLensRef} className="lg-sliding-lens" aria-hidden="true" />
          <button type="button" aria-pressed={templateMode} onClick={() => changeMode('template')} disabled={loading || review}>
            <FileText size={15} />模板起草
          </button>
          <button type="button" aria-pressed={!templateMode} onClick={() => changeMode('free')} disabled={loading || review}>
            <Sparkles size={15} />自由起草
          </button>
        </div>
        {loading && <Loader2 className="spinning" size={16} />}
        {templateMode && !review && (
          <div className="drafter-actions">
            <button disabled={loading} title={!aiReady ? '配置 AI 服务' : '从文书识别变量'} onClick={handleUpload}>
              <WandSparkles size={15} />AI 转模板
            </button>
            <button className="primary" disabled={loading} onClick={handleImportTemplate}><Upload size={15} />导入模板</button>
          </div>
        )}
        {!templateMode && (
          <button disabled={loading} onClick={async () => {
            if (freeDirty && !await confirmAction('开始新文书将清除当前内容，确认继续？')) return
            setFreeDraft(null)
            setFreeHistory([])
            setFreeInput('')
            setFreeSaved(false)
            setNotice('')
          }}><Plus size={15} />新文书</button>
        )}
      </header>
      {notice && <div role="status" className="draft-notice">
        <span>{notice}</span>
        <button className="ghost" onClick={() => setNotice('')} aria-label="关闭提示"><X size={14} /></button>
      </div>}
      {review ? (
        <section className="draft-review">
          <header>
            <h2>确认模板变量</h2><small>{sourceFileName}</small>
            <button className="ghost" disabled={loading} onClick={async () => {
              if (await confirmAction('放弃本次模板转换？')) setTplSubView('list')
            }}>取消</button>
            <button className="primary" disabled={loading} onClick={handleSaveTemplate}><Save size={15} />保存模板</button>
          </header>
          <div className="review-fields">
            <label className="field">模板名称<input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} /></label>
            <label className="field">描述<input value={editDescription} onChange={(e) => setEditDescription(e.target.value)} /></label>
            <label className="field">分类
              <select value={editCategory} onChange={(e) => setEditCategory(e.target.value)}>
                <option value="">未分类</option>
                {['诉讼', '非诉', '合同', '其他'].map((o) => <option key={o}>{o}</option>)}
              </select>
            </label>
          </div>
          <div className="variable-row"><span>文书原文</span><span>变量名称</span><span>显示标签</span><span>类型</span></div>
          {editVariables.map((v, i) => (
            <div key={i} className="variable-row">
              <input aria-label="文书原文" value={v.example || ''} onChange={(e) => updateVariable(i, { example: e.target.value })} />
              <input aria-label="变量名称" value={v.placeholder} onChange={(e) => updateVariable(i, { placeholder: e.target.value })} />
              <input aria-label="显示标签" value={v.label} onChange={(e) => updateVariable(i, { label: e.target.value })} />
              <select aria-label="类型" value={v.type} onChange={(e) => updateVariable(i, { type: e.target.value as TemplateVariable['type'] })}>
                <option value="text">文本</option><option value="date">日期</option>
                <option value="money">金额</option><option value="number">数字</option><option value="long_text">长文本</option>
              </select>
              <button className="ghost" title="删除变量" onClick={() => setEditVariables((items) => items.filter((_, idx) => idx !== i))}>
                <Trash2 size={15} />
              </button>
            </div>
          ))}
          <button onClick={() => setEditVariables((items) => [...items, {
            placeholder: `var_${items.length + 1}`, label: '新变量', type: 'text',
          }])}><Plus size={15} />添加变量</button>
        </section>
      ) : templateMode ? (
        <div className="drafter-grid">
          <aside className="draft-library">
            <header>
              <h2>模板库</h2><small>{templates.length}</small>
              <button className="ghost" title={`打开模板文件夹 ${templateDir}`} onClick={handleOpenTemplateDir}><FolderOpen size={16} /></button>
              <button className="ghost" title="扫描模板" disabled={loading} onClick={handleScanTemplates}><RefreshCw size={15} /></button>
            </header>
            {templates.length === 0 && <p>暂无本地模板</p>}
            {templates.map((item) => (
              <article key={item.id} className={activeTemplate?.id === item.id ? 'selected' : ''}>
                <button className="draft-select" onClick={() => selectTemplate(item)} disabled={loading}>
                  <strong>{item.title}</strong>
                  <small>{item.category || '未分类'} · {item.variableCount} 个变量 · {templateStatusLabel(item)}</small>
                  {defaultTemplateId === item.id && <small>自由起草默认模板</small>}
                </button>
                <button className="ghost" title="删除模板" disabled={loading} onClick={() => handleDeleteTemplate(item.id)}>
                  <Trash2 size={14} />
                </button>
              </article>
            ))}
          </aside>

          {activeTemplate && activeTemplateMeta ? (
            <section className="draft-composer">
              <header>
                <h2>{activeTemplate.title}</h2>
                {templateDocBase64 ? (
                  <button className="primary" onClick={async () => {
                    if (await saveGeneratedDocx(templateDocBase64, activeTemplate.title)) setTemplateSaved(true)
                  }}><Download size={15} />导出 Word</button>
                ) : (
                  <button className="primary" onClick={() => generateTemplateDoc(templateValues)} disabled={loading || !ready}>
                    <Check size={15} />生成文书
                  </button>
                )}
              </header>
              {activeTemplateMeta.description && <p>{activeTemplateMeta.description}</p>}
              {ready && (
                <>
                  {snapshot.records.length > 0 && (
                    <label className="field">
                      从业务记录填充
                      <select value={selectedRecordId} disabled={loading} onChange={(e) => autofillFromRecord(e.target.value)}>
                        <option value="">不关联记录</option>
                        {snapshot.records.map((r) => <option key={r.id} value={r.id}>{r.title} · {r.id}</option>)}
                      </select>
                    </label>
                  )}
                  <details className="draft-ai">
                    <summary><WandSparkles size={15} />从材料提取变量</summary>
                    <textarea value={templateInput} onChange={(e) => { setTemplateInput(e.target.value); setTemplateSaved(false) }}
                      placeholder="粘贴当事人、事实、日期、金额等材料…" disabled={loading} rows={5} />
                    {aiReady
                      ? <button disabled={loading || !templateInput.trim()} onClick={askAiForTemplateValues}>AI 填变量</button>
                      : <button onClick={onConfigureAi} disabled={!onConfigureAi}>配置 AI 服务</button>}
                  </details>
                  <div className="variable-heading">
                    <h3>模板变量</h3><small>{missingTemplateVariables.length ? `待填写 ${missingTemplateVariables.length} 项` : '已填写完毕'}</small>
                  </div>
                  <div className="draft-variables">
                    {activeTemplateMeta.variables.map((v) => {
                      const Input = v.type === 'long_text' ? 'textarea' : 'input'
                      return <label key={v.placeholder} className={v.type === 'long_text' ? 'field full' : 'field'}>
                        {v.label}
                        <Input value={templateValues[v.placeholder] || ''} disabled={loading}
                          placeholder={v.description || v.placeholder} onChange={(e) => {
                            const value = e.target.value
                            setTemplateValues((current) => ({ ...current, [v.placeholder]: value }))
                            clearOutput()
                          }} />
                      </label>
                    })}
                  </div>
                  {preview && <section className="draft-preview"><h3>正文预览</h3><p>{preview}</p></section>}
                </>
              )}
            </section>
          ) : (
            <div className="draft-blank">
              <FileText size={40} strokeWidth={1.3} />
              <h2>{templates.length ? '选择模板开始起草' : '使用现有 Word 模板'}</h2>
              <p>{templates.length ? '从左侧选择模板，按业务记录或手动填入变量。'
                : '导入含有 {变量} 的 .docx 文件，或将一篇已有文书转成模板。'}</p>
              <button onClick={() => changeMode('free')}>直接自由起草</button>
            </div>
          )}
        </div>
      ) : (
        <div className="drafter-grid free">
          <section className="draft-instructions">
            <h2>{freeDraft?.status === 'drafted' ? '修改意见' : '起草要求'}</h2>
            <textarea aria-label="起草要求" value={freeInput} rows={12} disabled={loading} onChange={(e) => setFreeInput(e.target.value)}
              placeholder={freeDraft ? '补充事实或说明需要修改的地方…' : '描述文书类型、当事人、事实及诉求…'} />
            <p>导出版式 · {defaultTemplate?.title || '内置基础版式'}</p>
            {aiReady
              ? <button className="primary" onClick={generateFreeDraft} disabled={!freeInput.trim() || loading}>
                  <Sparkles size={15} />{freeDraft?.status === 'drafted' ? '生成修改版' : '生成初稿'}</button>
              : <button onClick={onConfigureAi} disabled={!onConfigureAi}>配置 AI 服务</button>}
          </section>
          {freeDraft ? (
            <section className="draft-composer">
              {freeDraft.status === 'need_more_info' ? (
                <>
                  <h2>请补充以下信息</h2>
                  {freeDraft.questions.map((q) => <p key={q}>{q}</p>)}
                </>
              ) : (
                <>
                  <header>
                    <h2>{freeDraft.draftTitle || freeDraft.documentType || '法律文书草稿'}</h2>
                    <button onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(freeDraft.draftBody)
                        setStatus('已复制正文。')
                      } catch {
                        setNotice('无法访问剪贴板，请选中正文复制。')
                      }
                    }}><Copy size={15} />复制</button>
                    <button className="primary" disabled={loading} onClick={exportFreeDraft}><Download size={15} />导出 Word</button>
                  </header>
                  <small>{freeDraft.draftBody.replace(/\s/g, '').length} 字 · {freeDraft.draftBody.split(/\r?\n/).filter(Boolean).length} 段</small>
                  <div className="draft-preview"><p>{freeDraft.draftBody}</p></div>
                  {freeDraft.riskNotes.length > 0 && (
                    <aside className="draft-risks">
                      <h3>复核提示</h3>
                      {freeDraft.riskNotes.map((n) => <p key={n}>{n}</p>)}
                    </aside>
                  )}
                </>
              )}
            </section>
          ) : (
            <div className="draft-blank">
              <FileText size={40} strokeWidth={1.3} />
              <h2>文书预览</h2>
              <p>生成后可继续补充事实、修改内容，或导出 Word。</p>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
