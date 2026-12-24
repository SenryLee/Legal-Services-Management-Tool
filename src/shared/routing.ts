import catalog from '../storage/litigation-templates.json' with { type: 'json' }
import suite from '../storage/litigation.json' with { type: 'json' }
import type { RecordSummary } from '../domain'
import type { TemplateListItem, TemplateMetadata } from '../storage/drafting'

export const litigation = suite
export const skillLabel = (id: string) => suite.find(s => s.id === id)?.name ?? id
export const skillKinds: Record<string, string[]> = {
  'lit-intake': ['民事委托代理合同', '授权委托书', '法定代表人身份证明书', '介绍信', '民事所函', '材料提示清单', '收案审批表'],
  'lit-sue-plaintiff': ['民事起诉状', '证据清单', '财产保全申请书', '保全材料清单'],
  'lit-defend-defendant': ['民事答辩状', '证据清单', '质证意见'],
  'lit-evidence': ['证据清单', '补充证据清单', '民事证据目录', '质证意见'],
  'lit-hearing': ['民事代理词', '质证意见', '证据清单'],
  'lit-client-comms': ['谈话笔录', '律师函'],
  'lit-arb-claimant': ['商事仲裁申请书', '劳动仲裁申请书', '证据清单'],
  'lit-arb-respondent': ['仲裁答辩书', '证据清单', '质证意见'],
  'lit-appeal': ['民事上诉状', '补充证据清单'],
  'lit-appeal-response': ['民事答辩状'],
  'lit-retrial': ['再审申请书', '民事抗诉申请书'],
  'lit-enforce-creditor': ['强制执行申请书', '恢复强制执行申请书', '执行和解协议'],
  'lit-enforce-debtor': ['中止执行申请书', '执行和解协议'],
  'lit-motions': catalog.filter(t => t.track === 'D').map(t => t.kind),
  'lit-archive': ['归档封面', '归档需要注意的事项'],
  'dp-lending': ['民事起诉状', '民事答辩状', '证据清单'],
  'dp-labor': ['劳动仲裁申请书', '仲裁答辩书', '民事起诉状', '民事答辩状'],
  'dp-marriage': ['民事起诉状', '民事答辩状', '财产保全申请书'],
  '起草律师函': ['律师函'],
}
export const kinds = [...new Set([...catalog.map(t => t.kind), '劳动仲裁申请书', '法律意见书', '合同审查意见书', '商事仲裁申请书', '仲裁答辩书'])]
  .sort((a, b) => b.length - a.length)
const aliases: [string, string][] = [
  ['代理词','民事代理词'], ['检察监督申请书','民事抗诉申请书'], ['调查取证申请书','调查取证申请书（申请法院去调）'],
  ['执行异议申请书','当事人、利害关系人、案外人提出异议用执行异议申请书'],
  ['执行复议申请书','当事人、利害关系人申请复议用执行复议申请书'],
  ['执行监督申请书','当事人、利害关系人申请监督用执行监督申请书'],
  ['恢复执行申请书', '恢复强制执行申请书'], ['执行申请书','强制执行申请书'], ['申请强制执行','强制执行申请书'],
  ['起诉状','民事起诉状'], ['答辩状','民事答辩状'], ['上诉状','民事上诉状'], ['委托代理合同','民事委托代理合同'],
  ['证据目录','证据清单'], ['保全申请书','财产保全申请书'], ['调查令申请书','律师调查令申请书'],
]
const causes = [...new Set(catalog.map(t => t.cause).filter((c): c is string => !!c))].sort((a,b) => b.length - a.length)
export const normalizeCause = (text: string) =>
  (/商品房买卖合同纠纷/.test(text) ? '房屋买卖合同纠纷' : causes.find(c => text.includes(c))) ?? (/民间借贷/.test(text) ? '民间借贷纠纷' : /金融借款/.test(text) ? '金融借款合同纠纷' :
    /劳动争议|劳动合同纠纷/.test(text) ? '劳动争议纠纷' : /房屋租赁/.test(text) ? '房屋租赁合同纠纷' : /商品房买卖/.test(text) ? '房屋买卖合同纠纷' : '')
export interface Conditions {
  kind: string
  cause?: string
  party?: string
  stage?: string
  role?: string
  subject?: string
  aid?: string
}
export interface TemplateTask { instruction: string; skills: string[] }
export interface TemplateRef { id: string; version: string; title: string }
export interface Candidate extends Conditions, TemplateRef {
  libraryId?: string
  library: string
  scope?: string
  revision?: number
  purpose: string
  preferred?: boolean
  readonly?: boolean
  disabled?: boolean
  metadata?: TemplateMetadata
  item?: TemplateListItem
  variables?: string[]
  form?: string
  relative?: string
  builtin?: boolean
}

export function infer(text: string): Conditions {
  const kind = kinds.find(k => text.includes(k)) ?? aliases.find(([a]) => text.includes(a))?.[1] ?? ''
  return {
    kind, cause: normalizeCause(text) || text.match(/继承权?纠纷/)?.[0] || '',
    stage: text.match(/劳动仲裁|商事仲裁|一审|二审|再审/)?.[0] || '',
    role: text.match(/被上诉人|上诉人|原告|被告/)?.[0] || '',
    party: /自然人|个人版/.test(text) ? '自然人' : /法人版|公司版/.test(text) ? '法人' : '',
    aid: /非法援|普通案件/.test(text) ? '普通' : /法援|法律援助/.test(text) ? '法援' : '',
    subject: text.includes('调查令') ? text.match(/股权|银行存款|土地/)?.[0] ?? '' : '',
  }
}

export const builtins: Candidate[] = catalog.map(t => {
  const court = t.id.startsWith('C')
  const purpose = court ? '法院表单' : ['L076','L077','L078'].includes(t.id) ? '内部稿' :
    ['L014','L021','L049'].includes(t.id) ? '提交稿' : t.id === 'F001' ? '通用母版' : '律所文书'
  const subject = t.id === 'L069' ? '银行存款' : t.subject
  const label = [t.party, t.subject, t.legal_aid ? '法援' : '', ['内部稿','提交稿'].includes(purpose) ? purpose : ''].filter(Boolean).join(' · ')
  return {
    ...t, builtin: true, subject, purpose, library: '民商事诉讼', aid: t.legal_aid ? '法援' : '',
    title: (t.cause || '') + t.kind + (label ? '（' + label + '）' : ''),
    stage: court && ['民事起诉状','民事答辩状'].includes(t.kind) ? '一审' : '',
    role: t.kind === '民事起诉状' ? '原告' : '',
  }
})

export function scopes(record?: RecordSummary) {
  if (!record) return []
  const client = record.module === 'client' ? record.id : record.fields.client_id
  return ['project:' + record.id, ...(client ? ['client:' + client] : [])]
}

export function context(text: string, record?: RecordSummary): Conditions {
  const request = infer(text)
  const f = record?.fields
  const rawCause = String(f?.cause_of_action || '')
  return { ...request, cause: normalizeCause(rawCause) || rawCause || request.cause,
    stage: String(f?.procedure || request.stage || ''), role: String(f?.party_position || request.role || '') }
}

export function taskKinds(task?: TemplateTask) {
  return [...new Set(task?.skills.flatMap(id => Array.isArray(skillKinds[id]) ? skillKinds[id] : []) ?? [])]
}

export function projectConflict(t: Conditions, record?: RecordSummary) {
  const fields = context('', record)
  if ((['cause','role','stage'] as const).some(k => fields[k] && t[k] && fields[k] !== t[k])) return true
  return wrongProcedure(t.kind, fields)
}

function wrongProcedure(kind: string, { stage,role }: Conditions) {
  if (kind === '民事起诉状') return Boolean((stage && !['一审','诉前评估','诉前调解'].includes(stage)) || (role && role !== '原告'))
  if (kind === '民事答辩状') return Boolean((stage && !['一审','二审','再审','再审审查'].includes(stage)) ||
    (stage === '一审' && role && !['被告','第三人'].includes(role)) || (stage === '二审' && role && role !== '被上诉人'))
  if (kind === '民事上诉状') return Boolean((role && role !== '上诉人') || (stage && stage !== '二审'))
  return false
}

export function matchTemplates(all: Candidate[], request: Conditions, allowed: string[] = []) {
  const { stage, role, party, cause, subject, aid } = request
  let kind = request.kind
  const missing: string[] = []
  if (!kind) missing.push('文种')
  if (['授权委托书','民事委托代理合同','财产保全申请书'].includes(kind) && !party) missing.push('申请人或委托人是自然人还是法人')
  if (kind === '律师调查令申请书' && !subject) missing.push('调查事项')
  if (['证据清单','谈话笔录'].includes(kind) && !aid) missing.push('是否法援')
  if (aid === '法援') {
    if (kind === '证据清单') kind = '民事证据目录'
    if (kind === '谈话笔录') kind = '民事法援律师谈话笔录'
  }
  if (['民事起诉状','民事答辩状'].includes(kind)) {
    if (!stage) missing.push('程序阶段')
    if (!role) missing.push('代理立场')
    if (stage === '一审' && (!cause || ['借款合同纠纷','租赁合同纠纷','建设工程合同纠纷'].includes(cause))) missing.push('具体案由')
  }
  if (wrongProcedure(kind, request)) missing.push('核对文种、程序及立场')
  if (kind === '民事上诉状' && (!role || !stage)) missing.push('核对上诉人及二审程序')
  if ((kind === '律师调查令申请书' && subject === '银行存款' || kind === '调查令申请书银行存款（继承权纠纷）') && !cause?.includes('继承')) missing.push('核实继承纠纷专用调查令的适用范围')
  const eligible = all.filter(t => !t.disabled && !t.readonly && t.id !== 'F001' && (!t.scope || allowed.includes(t.scope)) &&
    (t.kind === kind || (kind === '律师调查令申请书' && t.id === 'L069')) &&
    (['party','role','stage','cause','subject','aid'] as const).every(key => !t[key] || t[key] === request[key]))
  const rank = (t: Candidate) => (t.scope?.startsWith('project:') ? 100 : t.scope ? 80 : 0) +
    (t.builtin ? 0 : 10) + (t.cause ? 5 : 0) + (t.preferred ? 1 : 0)
  const groups = new Map<string, Candidate[]>()
  for (const t of eligible) {
    const key = t.purpose === '律所文书' && ['民事起诉状','民事上诉状','律师函'].includes(kind) ? '提交稿' : t.purpose
    const current = groups.get(key) || []
    if (!current.length || rank(t) > rank(current[0])) groups.set(key,[t])
    else if (rank(t) === rank(current[0])) current.push(t)
  }
  return { missing, groups: missing.length ? [] : [...groups.values()] }
}

const triggers: Record<string,RegExp> = {
  '更新台账': /更新台账|更新档案/, '案情摘要': /案情摘要|总结案情/, '起草律师函': /律师函/,
  '庭前准备清单': /庭前准备/, '微信聊天分析': /微信聊天/,
  'lit-master': /案件全流程|诉讼进度/, 'lit-case-analysis': /案情分析|诉讼策略|请求权基础/,
  'lit-research': /类案检索|法律检索/, 'lit-deadlines': /时效|期限计算/,
  'lit-client-comms': /客户沟通|谈话笔录/, 'lit-intake': /接案|委托手续|授权委托书/,
  'lit-arb-claimant': /仲裁申请/, 'lit-arb-respondent': /仲裁答辩/,
  'lit-hearing': /庭审|代理词/, 'lit-judgment-review': /判决分析|判后评估/,
  'lit-enforce-debtor': /被执行人|执行抗辩/, 'lit-template-manager': /模板管理|查找模板/,
  'dp-calc': /利息计算|损失计算/, 'dp-media': /录音|视频证据/, 'lit-sue-plaintiff': /原告起诉|立案材料|起诉状/,
  'lit-defend-defendant': /被告应诉|一审答辩|一审.*答辩状/, 'lit-appeal-response': /二审答辩|上诉答辩/,
  'lit-appeal': /上诉状/, 'lit-evidence': /证据链|质证|证据清单/, 'lit-motions': /财产保全|调查令/,
  'lit-enforce-creditor': /申请执行|强制执行/, 'lit-retrial': /再审/, 'lit-archive': /归档/,
  'dp-lending': /民间借贷/, 'dp-labor': /劳动争议|劳动仲裁/, 'dp-marriage': /离婚|抚养权/,
  'lit-drafting': /起草|出稿|生成文书/, 'lit-quality-review': /复核|校对/,
}
export function localSkills(text: string, available: string[]) {
  return available.filter(id => (triggers[id] instanceof RegExp && triggers[id].test(text)) || text.includes(skillLabel(id)))
}

