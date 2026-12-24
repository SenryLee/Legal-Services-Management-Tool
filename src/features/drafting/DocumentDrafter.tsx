import { logWarn } from '../../shared/logger'
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { decide } from '../../storage/decision'
import TemplateLibrary from '../templates/TemplateLibrary'
import { asItem, asMetadata, bindings, candidates, libraries, readCandidate, recommend } from '../../storage/library'
import { context, infer, projectConflict, scopes, type Candidate, type TemplateRef } from '../../shared/routing'
import {
  Check,
  Copy,
  Download,
  FileText,
  FolderOpen,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  WandSparkles,
  X,
} from 'lucide-react'
import type { AISettings, WorkspaceConfig, WorkspaceSnapshot } from '../../domain'
import { isTauri, openInFinder, saveConfig } from '../../storage'
import { aiChat, isAiReady } from '../../storage/ai'
import {
  type TemplateListItem,
  type TemplateMetadata,
  type TemplateVariable,
  detectVariables,
  extractTextFromDocx,
  generateTemplateDocx,
  createBuiltinFreeDraftDocx,
  deleteTemplate,
  generateDocument,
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
} from '../../storage/drafting'
import {
  buildFreeDraftMessages,
  buildTemplateDraftMessages,
  normalizeFreeDraftResult,
  parseStructuredAiJson,
  resolveFreeDraftTemplate,
  type NormalizedFreeDraftResult,
} from '../../storage/drafting-logic'
import { confirmAction, friendlyError } from '../../shared/utils'
import { todayIso } from '../../shared/constants'
import '../../styles/drafter.css'

type TemplateSubView = 'list' | 'review'
type DraftTurn = { role: 'user' | 'assistant'; content: string }
interface ChatBubble {
  id: string
  role: 'user' | 'assistant'
  text: string
  candidates?: Candidate[]
  draft?: NormalizedFreeDraftResult
}

interface Props {
  task?: import('../../shared/routing').TemplateTask
  initialTemplate?: TemplateRef
  initialRecordId?: string
  snapshot: WorkspaceSnapshot
  aiSettings: AISettings
  onConfigSaved: (config: WorkspaceConfig) => void
  setStatus: (status: string) => void
  onDirtyChange?: (dirty: boolean) => void
  onConfigureAi?: () => void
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

const TEMPLATE_SEEK_RE = /(找|选|匹配|有没有|推荐|使用|打开|换).*模板|模板.*(找|选|匹配)/

export default function DocumentDrafter({
  task,
  initialTemplate,
  initialRecordId = '',
  snapshot,
  aiSettings,
  onConfigSaved,
  setStatus,
  onDirtyChange,
  onConfigureAi,
}: Props) {
  const [templates, setTemplates] = useState<TemplateListItem[]>([])
  const [templateDir, setTemplateDir] = useState('')
  const [loading, setLoading] = useState(false)
  const [notice, setNotice] = useState('')

  const [source, setSource] = useState<Candidate>()
  const [activeTemplate, setActiveTemplate] = useState<TemplateListItem | null>(null)
  const [activeTemplateMeta, setActiveTemplateMeta] = useState<TemplateMetadata | null>(null)
  const [activeTemplateBase64, setActiveTemplateBase64] = useState('')
  const [templateValues, setTemplateValues] = useState<Record<string, string>>({})
  const [templateDocBase64, setTemplateDocBase64] = useState('')
  const [preview, setPreview] = useState('')
  const [templateSaved, setTemplateSaved] = useState(false)
  const [showFieldsPanel, setShowFieldsPanel] = useState(false)

  // Unified conversational drafting state (replaces separate Free Drafting tab)
  const [chatInput, setChatInput] = useState('')
  const [bubbles, setBubbles] = useState<ChatBubble[]>([])
  const [freeDraft, setFreeDraft] = useState<NormalizedFreeDraftResult | null>(null)
  const [freeHistory, setFreeHistory] = useState<DraftTurn[]>([])
  const [freeSaved, setFreeSaved] = useState(false)

  const [tplSubView, setTplSubView] = useState<TemplateSubView>('list')
  const [sourceFileName, setSourceFileName] = useState('')
  const [editVariables, setEditVariables] = useState<TemplateVariable[]>([])
  const [editTitle, setEditTitle] = useState('')
  const [editDescription, setEditDescription] = useState('')
  const [editCategory, setEditCategory] = useState('')
  const [templateBase64, setTemplateBase64] = useState('')
  const [editingTemplateId, setEditingTemplateId] = useState('')
  const [selectedRecordId, setSelectedRecordId] = useState(initialRecordId)
  const chatScrollRef = useRef<HTMLDivElement>(null)

  const templateDirty = !templateSaved && Boolean(Object.keys(templateValues).length)
  const freeDirty = Boolean(freeDraft && !freeSaved)
  const dirty = freeDirty || templateDirty || tplSubView === 'review'

  useEffect(() => {
    onDirtyChange?.(dirty)
    return () => onDirtyChange?.(false)
  }, [dirty, onDirtyChange])

  useEffect(() => {
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight
    }
  }, [bubbles, loading])

  const aiReady = isAiReady(aiSettings)
  const defaultTemplateId = snapshot.config.drafting?.defaultFreeTemplateId ?? ''
  const autoScanTemplates = snapshot.config.drafting?.autoScanTemplates ?? true
  const defaultTemplate = templates.find(item => item.id === defaultTemplateId) ?? null
  const selectedRecord = snapshot.records.find(r => r.id === selectedRecordId)

  const refreshTemplates = useCallback(
    async (scan = autoScanTemplates, announce = false) => {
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
    },
    [autoScanTemplates, snapshot.workspacePath],
  )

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
    const record = snapshot.records.find(r => r.id === id)
    if (!switching && source && projectConflict(source, record)) {
      setNotice('项目的案由、程序或立场与模板冲突，请重新匹配。')
      return
    }
    const values: Record<string, string> = {}
    if (record) {
      const fields = snapshot.config.modules[record.module].fields
      const src: Record<string, unknown> = { title: record.title, date: record.date, ...record.fields }
      for (const variable of meta.variables) {
        const matches = fields.filter(field => field.label === variable.label)
        const key = variable.placeholder in src ? variable.placeholder : matches.length === 1 ? matches[0].key : ''
        if (key && src[key] != null) values[variable.placeholder] = String(src[key])
      }
    }
    setSelectedRecordId(id)
    setTemplateValues(values)
    clearOutput()
  }

  const missingTemplateVariables = useMemo(() => {
    if (!activeTemplateMeta) return []
    return activeTemplateMeta.variables.filter(variable => !templateValues[variable.placeholder]?.trim())
  }, [activeTemplateMeta, templateValues])

  const resetSelection = () => {
    setSource(undefined)
    setActiveTemplate(null)
    setActiveTemplateMeta(null)
    setActiveTemplateBase64('')
    setTemplateValues({})
    setShowFieldsPanel(false)
    clearOutput()
  }

  const selectTemplate = async (template: TemplateListItem, reload = false, candidate?: Candidate) => {
    if (candidate && projectConflict(candidate, selectedRecord)) {
      setNotice('项目的案由、程序或立场与模板冲突，请重新匹配。')
      return
    }
    if (!reload && templateDirty && !(await confirmAction('切换模板将清除尚未保存的内容，确认继续？'))) return
    setLoading(true)
    setNotice('')
    try {
      const [base64, metadata] = await Promise.all([
        candidate ? readCandidate(snapshot.workspacePath, candidate, selectedRecord) : readDocxBase64(template.docxPath),
        candidate && !candidate.item ? asMetadata(candidate) : readTemplateMetadata(snapshot.workspacePath, template),
      ])
      setSource(candidate)
      setActiveTemplate(template)
      setActiveTemplateBase64(base64)
      setActiveTemplateMeta(metadata)
      setTemplateValues({})
      if (selectedRecordId) await autofillFromRecord(selectedRecordId, metadata, true)
      clearOutput()
      if (template.status === 'needs_conversion') setPreview(await extractTextFromDocx(base64))
      setBubbles(prev => [
        ...prev,
        {
          id: 'sys-' + Date.now(),
          role: 'assistant',
          text:
            template.status === 'needs_conversion'
              ? `已载入模板「${template.title}」（该文档不含变量占位符，可直接导出副本或在顶部点击「AI 转模板」）。`
              : `已载入模板「${template.title}」（共 ${metadata.variables.length} 个变量）。直接在下方用自然语言告诉我当事人、案情或诉求，我会自动为你填好并生成文书；也可以点右上角「字段」逐项微调。`,
        },
      ])
    } catch (error) {
      setNotice(`模板打开失败：${friendlyError(error)}`)
    } finally {
      setLoading(false)
    }
  }

  const openReference = useEffectEvent(
    (folders: Awaited<ReturnType<typeof libraries>>, local: TemplateListItem[], ref: TemplateRef) => {
      const items = candidates(folders, local, selectedRecord)
      const item = items.find(t => t.id === ref.id && t.version === ref.version && !t.disabled)
      if (item) void selectTemplate(asItem(item), false, item)
      else setNotice('助手引用的模板已变更或不可用，请重新匹配。')
    },
  )
  useEffect(() => {
    if (!initialTemplate) return
    let cancelled = false
    const root = snapshot.workspacePath
    Promise.all([libraries(root), listTemplates(root)])
      .then(([folders, local]) => {
        if (!cancelled) openReference(folders, local, initialTemplate)
      })
      .catch(e => {
        if (!cancelled) setNotice(friendlyError(e))
      })
    return () => {
      cancelled = true
    }
  }, [initialTemplate, snapshot.workspacePath])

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

  const generateTemplateDoc = async (values: Record<string, string>) => {
    if (!activeTemplateMeta || !activeTemplateBase64) return
    const missing = activeTemplateMeta.variables.filter(variable => !values[variable.placeholder]?.trim())
    if (missing.length > 0) {
      setNotice(`还缺少 ${missing.slice(0, 3).map(item => item.label).join('、')}。`)
      return
    }
    setLoading(true)
    try {
      if (source) {
        const rule = (await bindings(snapshot.workspacePath))[source.id]
        if (rule?.disabled || (rule && rule.version !== source.version)) throw Error('模板规则已变化，请重新选择。')
        if (projectConflict(rule ?? source, selectedRecord)) throw Error('项目与模板的适用条件冲突，请重新匹配。')
        if (source.scope && !scopes(selectedRecord).includes(source.scope)) throw Error('请重新匹配项目适用模板。')
        const current = await readCandidate(snapshot.workspacePath, source, selectedRecord)
        if (current !== activeTemplateBase64) throw Error('模板已发生变化，请重新选择并核对。')
        if (
          values['授权选项'] &&
          !(await confirmAction('请核对委托人的明确授权，已选第 ' + values['授权选项'] + ' 项。继续生成审阅稿？'))
        )
          return
      }
      const output = await generateDocument(activeTemplateBase64, values, source?.builtin)
      const text = await extractTextFromDocx(output)
      setTemplateDocBase64(output)
      setPreview(text)
      try {
        const path = await saveDraft(
          snapshot.workspacePath,
          output,
          activeTemplate?.title || '模板文书',
          selectedRecordId || undefined,
          source && { id: source.id, version: source.version, library: source.library, form: source.form, title: source.title },
        )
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

  const exportFreeDraft = async (targetDraft = freeDraft) => {
    if (!targetDraft || !targetDraft.draftBody.trim()) return
    setLoading(true)
    setNotice('')
    try {
      const resolution = resolveFreeDraftTemplate(
        templates.map(item => ({ id: item.id, title: item.title, docxPath: item.docxPath })),
        defaultTemplateId,
      )
      const title = targetDraft.draftTitle || targetDraft.documentType || '法律文书'
      let base64 = ''
      if (resolution.kind === 'template') {
        const templateFile = await readDocxBase64(resolution.template.docxPath)
        const supported = await templateSupportsPlaceholder(templateFile, 'draft_body')
        base64 = supported
          ? await generateDocument(templateFile, {
              draft_title: title,
              document_type: targetDraft.documentType,
              draft_body: targetDraft.draftBody,
              generated_date: todayIso(),
              risk_notes: targetDraft.riskNotes.join('\n'),
            })
          : await createBuiltinFreeDraftDocx(targetDraft)
      } else {
        base64 = await createBuiltinFreeDraftDocx(targetDraft)
        if (resolution.notice) setNotice(resolution.notice)
      }
      if (await saveGeneratedDocx(base64, title)) {
        try {
          await saveDraft(snapshot.workspacePath, base64, title, selectedRecordId || undefined)
          setFreeSaved(true)
        } catch (error) {
          logWarn('DocumentDrafter.saveDraft', '文书已导出，但同步保存工作区草稿副本失败', error)
        }
      }
    } catch (error) {
      setNotice(`导出 Word 失败：${friendlyError(error)}`)
    } finally {
      setLoading(false)
    }
  }

  const reviewDraft = async (body: string) => {
    setLoading(true)
    const alerts: string[] = []
    if (/未提供|待补充|待填写|【[^】]*】|\{\{[^}]+\}\}/.test(body)) alerts.push('核对正文中的占位标记')
    if (activeTemplate && source?.purpose === '法院表单') alerts.push('逐项核对法院表单及勾选框')
    const criteria = { flag: '有明确线索需复核', none: '没有线索或无法判断' }
    try {
      const result = await decide(
        body.slice(0, 4500),
        {
          party: { instructions: '是否存在当事人姓名、诉讼身份前后不一致？', criteria },
          facts: { instructions: '是否存在金额、日期或案号的明显矛盾？', criteria },
          gaps: { instructions: '是否包含待补充信息、留空或提示语？', criteria },
        },
        '草稿正文前 4500 个字符，用于筛查疑点。',
      )
      if (result?.party === 'flag') alerts.push('核对当事人及诉讼身份')
      if (result?.facts === 'flag') alerts.push('核对金额、日期和案号')
      if (result?.gaps === 'flag') alerts.push('核对留空及提示语')
      setNotice(
        (result ? '快速复核（正文前 4500 字符）' : '仅本地检查') +
          ' · ' +
          (alerts.join('、') || '未定位明显疑点，仍需人工审核。'),
      )
    } catch (e) {
      setNotice([friendlyError(e), ...alerts].join(' · '))
    } finally {
      setLoading(false)
    }
  }

  // Unified Conversational Handler: supports template selection, template fill, AND free drafting in one chat!
  const sendDraftChat = async () => {
    const msg = chatInput.trim()
    if (!msg || loading) return
    setChatInput('')
    setNotice('')
    setBubbles(prev => [...prev, { id: 'u-' + Date.now(), role: 'user', text: msg }])
    setLoading(true)

    try {
      // Case A: User is explicitly seeking/switching a template via natural language
      const inferred = context(msg, selectedRecord)
      const seekingTemplate = TEMPLATE_SEEK_RE.test(msg) || (!activeTemplate && Boolean(inferred.kind) && msg.length < 38)
      if (seekingTemplate) {
        const found = await recommend(snapshot.workspacePath, inferred, selectedRecord, msg, true)
        const matched = found.groups.flatMap(g => g.items)
        if (matched.length > 0) {
          setBubbles(prev => [
            ...prev,
            {
              id: 'a-' + Date.now(),
              role: 'assistant',
              text: `为你找到 ${matched.length} 份适用模板，点击即可载入并继续对话填表；如果想跳过模板直接生成全文，请直接告诉我案情与诉求：`,
              candidates: matched.slice(0, 6),
            },
          ])
          return
        }
        if (TEMPLATE_SEEK_RE.test(msg)) {
          setBubbles(prev => [
            ...prev,
            {
              id: 'a-' + Date.now(),
              role: 'assistant',
              text:
                found.missing.length > 0
                  ? `还需补充 ${found.missing.join('、')} 才能精准锁定模板，你可以直接回复，或直接告诉我案情让我为你自由起草。`
                  : '模板库里暂未找到完全匹配的专用模板，你可以直接发案情与诉求，我来为你起草初稿。',
            },
          ])
          return
        }
      }

      // Case B: An editable template is active -> extract & fill variables via natural conversation
      if (activeTemplate && activeTemplateMeta && activeTemplate.status !== 'needs_conversion') {
        if (!aiReady) {
          setBubbles(prev => [
            ...prev,
            { id: 'a-' + Date.now(), role: 'assistant', text: '尚未配置 AI 模型，请先配置 API 密钥，或点右上角「字段」手动填写变量。' },
          ])
          return
        }
        const result = await aiChat(
          aiSettings,
          buildTemplateDraftMessages(msg, activeTemplateMeta.variables, templateValues),
        )
        const parsed = parseStructuredAiJson(result.content)
        const collected = stringifyCollected(parsed?.collected)
        const nextValues = { ...templateValues }
        let filledCount = 0
        for (const { placeholder } of activeTemplateMeta.variables) {
          if (collected[placeholder] && !/授权选项|律师事务所名称|执业证号/.test(placeholder)) {
            if (nextValues[placeholder] !== collected[placeholder]) filledCount++
            nextValues[placeholder] = collected[placeholder]
          }
        }
        clearOutput()
        setTemplateValues(nextValues)
        const missing = activeTemplateMeta.variables.filter(v => !nextValues[v.placeholder]?.trim())
        const question = typeof parsed?.question === 'string' ? parsed.question.trim() : ''

        if (missing.length === 0) {
          setBubbles(prev => [
            ...prev,
            {
              id: 'a-' + Date.now(),
              role: 'assistant',
              text: `已根据你的描述填充 ${filledCount} 项变量，全部字段已齐备，正在为你生成文书预览…`,
            },
          ])
          setLoading(false)
          await generateTemplateDoc(nextValues)
          return
        } else {
          setBubbles(prev => [
            ...prev,
            {
              id: 'a-' + Date.now(),
              role: 'assistant',
              text:
                (filledCount ? `已填入 ${filledCount} 项变量。` : '') +
                (question || `还需补充：${missing.slice(0, 4).map(m => m.label).join('、')}。直接回复即可，或点「字段」微调。`),
            },
          ])
          return
        }
      }

      // Case C: Conversational free drafting (plus optional inline template recommendations!)
      let optionalMatches: Candidate[] = []
      if (!activeTemplate && inferred.kind && !projectConflict(infer(msg), selectedRecord)) {
        try {
          const found = await recommend(snapshot.workspacePath, inferred, selectedRecord, msg, false)
          optionalMatches = found.groups.flatMap(g => g.items).slice(0, 3)
        } catch (error) {
          logWarn('DocumentDrafter.recommend', '可选模板推荐失败，继续自由起草', error)
        }
      }

      if (!aiReady) {
        setBubbles(prev => [
          ...prev,
          {
            id: 'a-' + Date.now(),
            role: 'assistant',
            text: optionalMatches.length
              ? '当前未配置 AI 模型，但已为你匹配到以下可用模板，点击即可打开：'
              : '请先在设置中配置 AI 模型，再使用自然语言对话起草文书。',
            candidates: optionalMatches.length ? optionalMatches : undefined,
          },
        ])
        return
      }

      const projectContextPrefix = selectedRecord
        ? `【当前关联项目：${selectedRecord.title}（${selectedRecord.id}）】\n字段摘要：${JSON.stringify(selectedRecord.fields)}\n\n`
        : ''
      const result = await aiChat(aiSettings, buildFreeDraftMessages(projectContextPrefix + msg, freeHistory))
      const parsed = parseStructuredAiJson(result.content)
      const normalized = normalizeFreeDraftResult(parsed)
      if (normalized.status === 'drafted' && !normalized.draftBody) {
        normalized.draftBody = result.content
      }
      if (!normalized.draftBody && !normalized.questions.length) {
        setBubbles(prev => [...prev, { id: 'a-' + Date.now(), role: 'assistant', text: '未收到有效草稿，请补充描述后重试。' }])
        return
      }
      setFreeSaved(false)
      if (normalized.status === 'drafted') setFreeDraft(normalized)
      const nextHistory: DraftTurn[] = [
        ...freeHistory,
        { role: 'user', content: msg },
        { role: 'assistant', content: normalized.draftBody || normalized.questions.join('\n') },
      ]
      setFreeHistory(nextHistory.slice(-10))
      setBubbles(prev => [
        ...prev,
        {
          id: 'a-' + Date.now(),
          role: 'assistant',
          text:
            normalized.status === 'need_more_info'
              ? '起草前需要补充以下信息：\n' + normalized.questions.map((q, i) => `${i + 1}. ${q}`).join('\n')
              : `已生成「${normalized.draftTitle || normalized.documentType || '法律文书草稿'}」，可直接导出 Word 或继续发修改意见。`,
          draft: normalized.status === 'drafted' ? normalized : undefined,
          candidates: optionalMatches.length ? optionalMatches : undefined,
        },
      ])
    } catch (error) {
      setBubbles(prev => [
        ...prev,
        { id: 'err-' + Date.now(), role: 'assistant', text: `起草处理失败：${friendlyError(error)}` },
      ])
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
        resetSelection()
        if (updated) await selectTemplate(updated, true)
      }
    } catch (error) {
      setNotice(`导入失败：${friendlyError(error)}`)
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
      setNotice(`AI 转模板失败：${friendlyError(error)}`)
    } finally {
      setLoading(false)
    }
  }

  const handleSaveTemplate = async () => {
    if (!templateBase64) return
    setLoading(true)
    setNotice('')
    try {
      const metadata: TemplateMetadata = {
        id: editingTemplateId || '',
        title: editTitle || sourceFileName || '未命名模板',
        description: editDescription,
        variables: editVariables.map(v => ({ ...v, placeholder: v.placeholder.trim() })),
        originalFilename: sourceFileName,
        createdAt: new Date().toISOString(),
        category: editCategory || undefined,
        status: 'ready',
        supportsFreeDraft: editVariables.some(item => item.placeholder === 'draft_body'),
      }
      if (editingTemplateId) {
        await updateTemplateMetadata(snapshot.workspacePath, metadata)
      } else {
        const replacements = editVariables.map(v => ({ originalText: v.example || '', placeholder: v.placeholder.trim() }))
        if (!replacements.length || replacements.some(r => !r.originalText.trim() || !/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(r.placeholder))) {
          throw new Error('请填写原文和变量名。变量名仅可使用英文字母、数字和下划线，不能以数字开头。')
        }
        if (new Set(replacements.map(r => r.placeholder)).size !== replacements.length) {
          throw new Error('变量名称不能重复。')
        }
        const converted = await generateTemplateDocx(templateBase64, replacements)
        const text = await extractTextFromDocx(converted)
        const unmatched = replacements.find(r => !text.includes(`{${r.placeholder}}`))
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
    if (!(await confirmAction('删除所选模板及其文件？此操作不可撤销。'))) return
    try {
      await deleteTemplate(snapshot.workspacePath, id)
      if (defaultTemplateId === id) {
        const nextConfig = {
          ...snapshot.config,
          drafting: { ...snapshot.config.drafting, defaultFreeTemplateId: '' },
        }
        onConfigSaved(await saveConfig(snapshot.workspacePath, nextConfig))
      }
      if (activeTemplate?.id === id) resetSelection()
      await refreshTemplates()
    } catch (error) {
      setNotice(`模板删除失败：${friendlyError(error)}`)
    }
  }

  const review = tplSubView === 'review'
  const ready = activeTemplate?.status !== 'needs_conversion'
  const updateVariable = (index: number, patch: Partial<TemplateVariable>) =>
    setEditVariables(items => items.map((item, i) => (i === index ? { ...item, ...patch } : item)))

  return (
    <div className="drafter">
      {/* Unified Minimal Top Bar (No separate 自由起草 tab!) */}
      <header className="drafter-bar">
        <div className="drafter-title-group">
          <h1>文书起草</h1>
          {activeTemplate && (
            <span className="active-tpl-chip">
              <FileText size={12} />
              <span>{activeTemplate.title}</span>
              <button type="button" aria-label="取消所选模板" onClick={resetSelection}>
                <X size={11} />
              </button>
            </span>
          )}
        </div>
        {loading && <Loader2 className="spinning" size={15} />}
        {!review && (
          <div className="drafter-actions">
            {activeTemplate && ready && (
              <button
                type="button"
                className={showFieldsPanel ? 'active' : 'ghost'}
                onClick={() => setShowFieldsPanel(v => !v)}
              >
                <SlidersHorizontal size={13} />
                变量字段{missingTemplateVariables.length ? ` (${missingTemplateVariables.length})` : ''}
              </button>
            )}
            <button
              type="button"
              className="ghost"
              disabled={loading}
              onClick={() => {
                setBubbles([])
                setFreeDraft(null)
                setFreeHistory([])
                setFreeSaved(false)
                resetSelection()
                setNotice('')
              }}
            >
              <Plus size={14} />
              新文书
            </button>
            <button type="button" className="ghost" disabled={loading} onClick={() => void handleUpload()}>
              <WandSparkles size={14} />
              AI 转模板
            </button>
            <button type="button" className="primary" disabled={loading} onClick={() => void handleImportTemplate()}>
              <Upload size={14} />
              导入模板
            </button>
          </div>
        )}
      </header>

      {notice && (
        <div role="status" className="draft-notice">
          <span>{notice}</span>
          <button className="ghost" onClick={() => setNotice('')} aria-label="关闭提示">
            <X size={14} />
          </button>
        </div>
      )}

      {review ? (
        <section className="draft-review">
          <header>
            <h2>确认模板变量</h2>
            <small>{sourceFileName}</small>
            <button
              className="ghost"
              disabled={loading}
              onClick={async () => {
                if (await confirmAction('放弃本次模板转换？')) setTplSubView('list')
              }}
            >
              取消
            </button>
            <button className="primary" disabled={loading} onClick={() => void handleSaveTemplate()}>
              <Save size={14} />
              保存模板
            </button>
          </header>
          <div className="review-fields">
            <label className="field">
              模板名称
              <input value={editTitle} onChange={e => setEditTitle(e.target.value)} />
            </label>
            <label className="field">
              描述
              <input value={editDescription} onChange={e => setEditDescription(e.target.value)} />
            </label>
            <label className="field">
              分类
              <select value={editCategory} onChange={e => setEditCategory(e.target.value)}>
                <option value="">未分类</option>
                {['诉讼', '非诉', '合同', '其他'].map(o => (
                  <option key={o}>{o}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="variable-row">
            <span>文书原文</span>
            <span>变量名称</span>
            <span>显示标签</span>
            <span>类型</span>
          </div>
          {editVariables.map((v, i) => (
            <div key={i} className="variable-row">
              <input aria-label="文书原文" value={v.example || ''} onChange={e => updateVariable(i, { example: e.target.value })} />
              <input aria-label="变量名称" value={v.placeholder} onChange={e => updateVariable(i, { placeholder: e.target.value })} />
              <input aria-label="显示标签" value={v.label} onChange={e => updateVariable(i, { label: e.target.value })} />
              <select aria-label="类型" value={v.type} onChange={e => updateVariable(i, { type: e.target.value as TemplateVariable['type'] })}>
                <option value="text">文本</option>
                <option value="date">日期</option>
                <option value="money">金额</option>
                <option value="number">数字</option>
                <option value="long_text">长文本</option>
              </select>
              <button className="ghost" title="删除变量" onClick={() => setEditVariables(items => items.filter((_, idx) => idx !== i))}>
                <Trash2 size={14} />
              </button>
            </div>
          ))}
          <button
            onClick={() =>
              setEditVariables(items => [...items, { placeholder: `var_${items.length + 1}`, label: '新变量', type: 'text' }])
            }
          >
            <Plus size={14} />
            添加变量
          </button>
        </section>
      ) : (
        <div className="drafter-grid">
          {/* Left Pane: Template Library + Direct Inline Matching (Zero Popup) */}
          <aside className="draft-library">
            <header>
              <h2>模板库</h2>
              <button
                className="ghost"
                title={`打开模板文件夹 ${templateDir}`}
                onClick={() => {
                  if (templateDir && isTauri()) void openInFinder(templateDir)
                }}
              >
                <FolderOpen size={14} />
              </button>
              <button
                className="ghost"
                title="扫描模板"
                disabled={loading}
                onClick={() => void refreshTemplates(true, true)}
              >
                <RefreshCw size={14} />
              </button>
            </header>
            <TemplateLibrary
              task={task}
              root={snapshot.workspacePath}
              local={templates}
              records={snapshot.records}
              locked={loading}
              active={activeTemplate?.id}
              recordId={selectedRecordId}
              scan={autoScanTemplates}
              remove={handleDeleteTemplate}
              setRecord={async id => {
                setSelectedRecordId(id)
                if (activeTemplateMeta) await autofillFromRecord(id, activeTemplateMeta, true)
              }}
              select={t => void selectTemplate(asItem(t), false, t)}
            />
          </aside>

          {/* Right Unified Conversational Drafting Studio */}
          <section className="draft-studio">
            {/* Active Template Action Strip (when a template is loaded) */}
            {activeTemplate && activeTemplateMeta && (
              <div className="draft-active-strip">
                <div className="draft-active-info">
                  <strong>{activeTemplate.title}</strong>
                  <small>
                    {!ready
                      ? '原件（未含变量占位符）'
                      : missingTemplateVariables.length
                        ? `待填 ${missingTemplateVariables.length} / ${activeTemplateMeta.variables.length} 项`
                        : '变量已齐备'}
                  </small>
                </div>
                <div className="draft-active-ops">
                  {source && !source.item && (
                    <button
                      type="button"
                      className="ghost"
                      disabled={loading}
                      onClick={async () => {
                        try {
                          const file = await readCandidate(snapshot.workspacePath, source, selectedRecord, true)
                          await saveGeneratedDocx(file, source.title + '-模板')
                        } catch (e) {
                          setNotice(friendlyError(e))
                        }
                      }}
                    >
                      导出模板副本
                    </button>
                  )}
                  {templateDocBase64 ? (
                    <>
                      <button type="button" className="ghost" disabled={loading} onClick={() => void reviewDraft(preview)}>
                        快速复核
                      </button>
                      <button
                        type="button"
                        className="primary"
                        onClick={async () => {
                          if (await saveGeneratedDocx(templateDocBase64, activeTemplate.title)) setTemplateSaved(true)
                        }}
                      >
                        <Download size={14} />
                        导出 Word
                      </button>
                    </>
                  ) : (
                    ready && (
                      <button
                        type="button"
                        className="primary"
                        disabled={loading}
                        onClick={() => void generateTemplateDoc(templateValues)}
                      >
                        <Check size={14} />
                        生成文书
                      </button>
                    )
                  )}
                </div>
              </div>
            )}

            {/* Collapsible Variable Form Panel (optional fine-tuning alongside conversation) */}
            {activeTemplate && activeTemplateMeta && ready && showFieldsPanel && (
              <div className="draft-fields-drawer">
                <div className="draft-variables">
                  {activeTemplateMeta.variables.map(v => {
                    const Input = v.type === 'long_text' ? 'textarea' : 'input'
                    return (
                      <label key={v.placeholder} className={v.type === 'long_text' ? 'field full' : 'field'}>
                        <span>{v.label}</span>
                        <Input
                          value={templateValues[v.placeholder] || ''}
                          disabled={loading}
                          placeholder={v.description || v.placeholder}
                          onChange={e => {
                            const value = e.target.value
                            setTemplateValues(current => ({ ...current, [v.placeholder]: value }))
                            clearOutput()
                          }}
                        />
                      </label>
                    )
                  })}
                </div>
              </div>
            )}

            {/* Main Scrollable Conversational Stream + Editorial Preview */}
            <div ref={chatScrollRef} className="draft-stream">
              {!bubbles.length && !preview && (
                <div className="draft-welcome">
                  <Sparkles size={22} strokeWidth={1.5} />
                  <h2>对话式文书起草</h2>
                  <p>
                    无需区分模板还是自由起草——直接在下方告诉我案情、诉求或想找的模板，我会自动匹配模板、填充变量或直接为你撰写完整文书。
                  </p>
                  <div className="draft-welcome-chips">
                    {[
                      '帮我找一份一审原告民间借贷起诉状模板',
                      '起草一份催款律师函，限对方十日内付清余款',
                      '根据当前关联案件起草一审代理词',
                    ].map(sample => (
                      <button key={sample} type="button" className="shortcut-pill" onClick={() => setChatInput(sample)}>
                        {sample}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {bubbles.map(b => (
                <div key={b.id} className={'draft-bubble ' + b.role}>
                  <div className="draft-bubble-text">{b.text}</div>

                  {b.candidates && b.candidates.length > 0 && (
                    <div className="draft-inline-candidates">
                      {b.candidates.map(cand => (
                        <button
                          key={cand.id}
                          type="button"
                          className="draft-candidate-btn"
                          onClick={() => void selectTemplate(asItem(cand), false, cand)}
                        >
                          <FileText size={13} />
                          <span>{cand.title}</span>
                          <small>{cand.purpose}</small>
                        </button>
                      ))}
                    </div>
                  )}

                  {b.draft && b.draft.draftBody && (
                    <div className="draft-paper-block">
                      <div className="draft-paper-head">
                        <div>
                          <strong>{b.draft.draftTitle || b.draft.documentType || '法律文书草稿'}</strong>
                          <small>
                            {b.draft.draftBody.replace(/\s/g, '').length} 字 · 默认版式：{defaultTemplate?.title || '内置基础版式'}
                          </small>
                        </div>
                        <div className="draft-paper-ops">
                          <button
                            type="button"
                            className="ghost"
                            onClick={async () => {
                              try {
                                await navigator.clipboard.writeText(b.draft!.draftBody)
                                setStatus('已复制正文。')
                              } catch {
                                setNotice('无法访问剪贴板，请手动复制。')
                              }
                            }}
                          >
                            <Copy size={13} />
                            复制
                          </button>
                          <button type="button" className="ghost" disabled={loading} onClick={() => void reviewDraft(b.draft!.draftBody)}>
                            复核
                          </button>
                          <button type="button" className="primary" disabled={loading} onClick={() => void exportFreeDraft(b.draft)}>
                            <Download size={13} />
                            导出 Word
                          </button>
                        </div>
                      </div>
                      <div className="draft-preview">
                        <p>{b.draft.draftBody}</p>
                      </div>
                      {b.draft.riskNotes.length > 0 && (
                        <aside className="draft-risks">
                          <h3>复核提示</h3>
                          {b.draft.riskNotes.map(n => (
                            <p key={n}>{n}</p>
                          ))}
                        </aside>
                      )}
                    </div>
                  )}
                </div>
              ))}

              {/* Live Template Document Preview */}
              {preview && (
                <div className="draft-paper-block">
                  <div className="draft-paper-head">
                    <strong>{activeTemplate?.title || '文书正文预览'}</strong>
                  </div>
                  <div className="draft-preview">
                    <p>{preview}</p>
                  </div>
                </div>
              )}

              {loading && (
                <div className="draft-bubble assistant muted" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Loader2 size={14} className="spinning" />
                  正在起草与整理…
                </div>
              )}
            </div>

            {/* Bottom Hairline Natural-Language Drafting Dialogue Box */}
            <div className="draft-chat-footer">
              <div className="draft-chat-box">
                <textarea
                  rows={2}
                  disabled={loading}
                  value={chatInput}
                  onChange={e => setChatInput(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      void sendDraftChat()
                    }
                  }}
                  placeholder={
                    activeTemplate
                      ? `向「${activeTemplate.title}」口述案情或粘贴材料，AI 自动填变量并生成文书…`
                      : '自然语言描述你想起草的文书、选用的模板或修改意见（Enter 发送）…'
                  }
                />
                <div className="draft-chat-bar">
                  <span className="muted" style={{ fontSize: 11.5 }}>
                    {selectedRecord ? `已关联项目：${selectedRecord.title}` : '支持对话选模、自动填变量与多轮改稿'}
                  </span>
                  <button
                    type="button"
                    className="composer-send-btn"
                    disabled={loading || !chatInput.trim()}
                    title="发送 (Enter)"
                    onClick={() => void sendDraftChat()}
                  >
                    <Play size={12} fill="currentColor" />
                  </button>
                </div>
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
