import type { FieldDefinition, ModuleKey, RecordSummary } from '../domain'

type Fields = Record<string, unknown>

export interface RelationOption {
  module: ModuleKey
  id: string
  title: string
  subtitle: string
  record: RecordSummary
}

export interface RelationTarget {
  module: ModuleKey
  id: string
  query: string
  label: string
  subtitle: string
}

const clean = (value: unknown): string => String(value ?? '').trim()
const keyOf = (value: unknown): string => clean(value).toLowerCase()

// 旧记录只有名称。每个名称保留全部候选，避免同名时按文件顺序关联。
const groupOptions = (options: RelationOption[]) => {
  const byId = new Map<string, RelationOption | null>()
  const byName = new Map<string, RelationOption[]>()
  for (const option of options) {
    byId.set(option.id, byId.has(option.id) ? null : option)
    const name = keyOf(option.title)
    if (!byName.has(name)) byName.set(name, [])
    byName.get(name)!.push(option)
  }
  return { options, byName, byId }
}

export const buildRelationIndex = (records: RecordSummary[]) => {
  const clients: RelationOption[] = []
  const contracts: RelationOption[] = []
  const matters: RelationOption[] = []
  for (const record of records) {
    const { module, id, fields } = record
    const options = module === 'client' ? clients : module === 'service_contract' ? contracts :
      module === 'litigation' || module === 'non_litigation' ? matters : null
    if (!options) continue
    const title = clean(module === 'client' ? fields.name : fields.title) || record.title
    const details = module === 'client'
      ? [fields.client_type, fields.owner, fields.status]
      : [fields.client_name, fields.contract_no || fields.case_number, record.date]
    const subtitle = details.map(clean).filter(Boolean).join(' · ')
    options.push({ id, module, title, subtitle, record })
  }
  return {
    clients: groupOptions(clients),
    contracts: groupOptions(contracts),
    matters: groupOptions([...matters, ...contracts]),
  }
}

export type RelationIndex = ReturnType<typeof buildRelationIndex>

export const relationIdKey = (field: FieldDefinition) => {
  if (field.key === 'client_name') return 'client_id'
  if (field.key === 'contract_title') return 'contract_id'
  if (field.key === 'related_matter') return 'matter_id'
  if (field.type === 'party_ref' || field.type === 'matter_ref') return `${field.key}_id`
  return ''
}

const groupFor = (module: ModuleKey, field: FieldDefinition, index: RelationIndex) => {
  if (field.type === 'party_ref' || field.key === 'client_name') return index.clients
  if (field.key === 'contract_title' || (module === 'invoice' && field.type === 'matter_ref')) return index.contracts
  if (field.type === 'matter_ref' || field.key === 'related_matter') return index.matters
  return null
}

export const relationOptionsForField = (module: ModuleKey, field: FieldDefinition, index: RelationIndex) =>
  groupFor(module, field, index)?.options ?? []

const resolve = (group: ReturnType<typeof groupOptions>, id: unknown, text: unknown) => {
  if (clean(id)) return group.byId.get(clean(id)) ?? null
  const choices = group.byName.get(keyOf(text))
  if (choices?.length !== 1) return null
  return group.byId.get(choices[0].id) ?? null
}

export const relationTargetForField = (
  moduleKey: ModuleKey,
  field: FieldDefinition,
  value: unknown,
  index: RelationIndex,
  fields: Fields = {},
): RelationTarget | null => {
  const group = groupFor(moduleKey, field, index)
  if (!group) return null
  const id = fields[relationIdKey(field)] ?? (field.key === 'related_matter' ? fields.source_record_id : '')
  const option = resolve(group, id, value)
  if (!option) return null
  return { id: option.id, module: option.module, query: option.id, label: option.title, subtitle: option.subtitle }
}

export const invoiceClientMismatch = (invoice: Fields, contract: Fields) => {
  if (invoice.client_id && contract.client_id) return invoice.client_id !== contract.client_id
  return Boolean(clean(invoice.client_name) && clean(contract.client_name) &&
    keyOf(invoice.client_name) !== keyOf(contract.client_name))
}

export const relationPatchForField = (
  moduleKey: ModuleKey,
  fieldKey: string,
  value: unknown,
  current: Fields,
  index: RelationIndex,
): Fields => {
  if (fieldKey !== 'contract_title' || moduleKey !== 'invoice') return {}
  const contract = resolve(index.contracts, current.contract_id, value)
  if (!contract || invoiceClientMismatch(current, contract.record.fields)) return {}
  const { client_name, client_id, amount, paid_amount } = contract.record.fields
  const candidates = {
    contract_id: contract.id,
    client_name,
    client_id,
    receivable_amount: amount,
    paid_amount,
    title: contract.title,
  }
  return Object.fromEntries(Object.entries(candidates).filter(([key, val]) => clean(val) && !clean(current[key])))
}

export function prepareRecord(
  moduleKey: ModuleKey, definitions: FieldDefinition[], form: Fields, relationIndex: RelationIndex,
) {
  const fields = { ...form }
  if (!definitions.some((field) => field.key === 'title')) delete fields.title
  const issues: Record<string, string> = {}
  for (const field of definitions) {
    const val = fields[field.key]
    if ((field.required || field.key === 'title') && !clean(val)) issues[field.key] = '此字段为必填'
    const idKey = relationIdKey(field)
    if (!idKey || fields[idKey] || !val) continue
    const target = relationTargetForField(moduleKey, field, val, relationIndex, fields)
    if (target) fields[idKey] = target.id
  }
  if (moduleKey === 'invoice' && fields.contract_id) {
    const contract = relationIndex.contracts.byId.get(String(fields.contract_id))
    if (contract && invoiceClientMismatch(fields, contract.record.fields)) {
      issues.contract_title = '合同与客户不匹配，请重新选择。'
    }
  }
  return { fields, issues }
}
