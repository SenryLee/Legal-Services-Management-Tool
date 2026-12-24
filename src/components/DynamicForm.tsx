import { useId, useRef, useState } from 'react'
import { ArrowUpRight, Plus, X } from 'lucide-react'
import type { FieldDefinition, ModuleKey } from '../domain'

const MULTI_PARTY_KEYS = new Set(['our_parties', 'opposing_parties', 'third_parties', 'related_parties', 'opponents'])
import {
  relationOptionsForField,
  relationIdKey,
  relationPatchForField,
  type RelationOption,
  relationTargetForField,
  type RelationIndex,
  type RelationTarget,
} from '../shared/relations'

const arrayValue = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.map(String)
  if (typeof value === 'string' && value) return [value]
  return []
}

const textPlaceholderFor = (field: FieldDefinition) => {
  if (field.type === 'single_select') return '未配置选项，暂按文本记录'
  if (field.type === 'party_ref') return '输入客户、当事人或相对方名称'
  if (field.type === 'matter_ref') return '输入关联事项名称或编号'
  if (field.type === 'file_ref') return '输入本地文件名或路径'
  return undefined
}

export default function DynamicForm({
  fields,
  value,
  onChange,
  moduleKey,
  relationIndex,
  onOpenReference,
  fieldErrors,
}: {
  fields: FieldDefinition[]
  value: Record<string, unknown>
  onChange: (next: Record<string, unknown>) => void
  moduleKey?: ModuleKey
  relationIndex?: RelationIndex
  onOpenReference?: (target: RelationTarget) => void
  fieldErrors?: Record<string, string>
}) {
  const lastAutofill = useRef<Record<string, unknown>>({})
  const setValue = (key: string, next: unknown) => {
    onChange({ ...value, [key]: next })
  }

  return (
    <div className="dynamic-form">
      {fields.map((field) => {
        const isLinked = moduleKey === 'calendar_event' && Boolean(value.source_record_id)
        const idKey = relationIdKey(field)
        const isRelation = idKey && moduleKey && relationIndex
        const relationTarget = isRelation
          ? relationTargetForField(moduleKey, field, value[field.key], relationIndex, value)
          : null
        const selectReference = (text: string, option?: RelationOption) => {
          if (!moduleKey || !relationIndex) return
          const next = { ...value, [field.key]: text }
          delete next[idKey]
          if (moduleKey === 'invoice' && field.key === 'contract_title') {
            for (const [key, filled] of Object.entries(lastAutofill.current)) {
              if (next[key] === filled) delete next[key]
            }
            lastAutofill.current = {}
            if (option) {
              next[idKey] = option.id
              lastAutofill.current = relationPatchForField(moduleKey, field.key, text, next, relationIndex)
              Object.assign(next, lastAutofill.current)
            }
          } else if (option) next[idKey] = option.id
          onChange(next)
        }

        return (
          <label
            key={field.key}
            className={(field.type === 'long_text' && !['our_parties', 'opposing_parties', 'third_parties', 'related_parties', 'opponents'].includes(field.key)) || field.type === 'multi_select' || ['name', 'title'].includes(field.key) ? 'field full' : 'field'}
          >
            <span>
              {field.label}
              {field.required ? <b>*</b> : null}
            </span>
            {isLinked && field.key === 'related_matter' ? (
              relationTarget && onOpenReference
                ? <button type="button" onClick={() => onOpenReference(relationTarget)}>{relationTarget.label} <ArrowUpRight size={13} /></button>
                : <input readOnly value={String(value[field.key] ?? '')} />
            ) : isRelation ? (
              <ReferenceInput
                text={String(value[field.key] ?? '')}
                label={field.label}
                hasId={Boolean(value[idKey])}
                options={relationOptionsForField(moduleKey, field, relationIndex)}
                target={relationTarget}
                placeholder={textPlaceholderFor(field)}
                onSelect={selectReference}
                onOpen={onOpenReference}
              />
            ) : MULTI_PARTY_KEYS.has(field.key) ? (
              <MultiPartyInput
                label={field.label}
                value={String(value[field.key] ?? '')}
                onChange={(next) => setValue(field.key, next)}
              />
            ) : field.type === 'long_text' ? (
              <textarea
                value={String(value[field.key] ?? '')}
                onChange={(event) => setValue(field.key, event.target.value)}
              />
            ) : field.type === 'single_select' && field.options?.length ? (
              (() => {
                const current = String(value[field.key] ?? '')
                // 历史数据的值可能不在当前选项列表中（例如旧版本或手工编辑的
                // Markdown）。若直接渲染，下拉框会显示为空，用户一保存就会
                // 静默丢失原值——因此把当前值补充为一个可见选项。
                const legacyValue = current && !field.options!.includes(current) ? current : null
                return (
                  <select
                    value={current}
                    onChange={(event) => setValue(field.key, event.target.value)}
                  >
                    <option value="">（未选择）</option>
                    {legacyValue ? (
                      <option value={legacyValue}>{legacyValue}（历史值）</option>
                    ) : null}
                    {field.options!.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                )
              })()
            ) : field.type === 'multi_select' && field.options?.length ? (
              <select
                multiple
                size={Math.min(Math.max(field.options.length, 2), 6)}
                value={arrayValue(value[field.key])}
                onChange={(event) =>
                  setValue(
                    field.key,
                    Array.from(event.target.selectedOptions, (option) => option.value),
                  )
                }
              >
                {field.options.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            ) : field.type === 'multi_select' ? (
              <textarea
                value={arrayValue(value[field.key]).join('\n')}
                onChange={(event) =>
                  setValue(
                    field.key,
                    event.target.value
                      .split('\n')
                      .map((item) => item.trim())
                      .filter(Boolean),
                  )
                }
                placeholder="未配置选项，每行记录一个值"
              />
            ) : field.type === 'boolean' ? (
              <input
                type="checkbox"
                checked={Boolean(value[field.key])}
                onChange={(event) => setValue(field.key, event.target.checked)}
              />
            ) : (
              <input
                type={field.type === 'date' ? 'date' : ['money', 'number'].includes(field.type) ? 'number' : 'text'}
                value={String(value[field.key] ?? '')}
                onChange={(event) => setValue(field.key, event.target.value)}
                readOnly={isLinked && field.key === 'date'}
                placeholder={textPlaceholderFor(field)}
              />
            )}
            {fieldErrors?.[field.key] ? (
              <span className="field-error" role="alert">
                {fieldErrors[field.key]}
              </span>
            ) : null}
          </label>
        )
      })}
    </div>
  )
}

function MultiPartyInput({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (next: string) => void
}) {
  const [draft, setDraft] = useState('')
  const items = value
    .split(/[,\n，、；;]/)
    .map((item) => item.trim())
    .filter(Boolean)

  const commit = (raw: string) => {
    const added = raw
      .split(/[,\n，、；;]/)
      .map((item) => item.trim())
      .filter(Boolean)
    if (!added.length) return
    const next = Array.from(new Set([...items, ...added]))
    onChange(next.join('、'))
    setDraft('')
  }

  const remove = (target: string) => {
    onChange(items.filter((item) => item !== target).join('、'))
  }

  return (
    <div className="multi-party-field">
      {items.length > 0 && (
        <div className="multi-party-chips">
          {items.map((item) => (
            <span key={item} className="party-chip">
              <span>{item}</span>
              <button
                type="button"
                aria-label={`移除 ${item}`}
                onClick={() => remove(item)}
              >
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="multi-party-input-row">
        <input
          type="text"
          aria-label={label}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => commit(draft)}
          onKeyDown={(e) => {
            if ((e.key === 'Enter' || e.key === '、' || e.key === ',') && !e.nativeEvent.isComposing) {
              e.preventDefault()
              commit(draft)
            }
          }}
          placeholder={items.length ? '继续输入主体名称，回车添加…' : '输入主体名称，支持多个（顿号或回车分隔）…'}
        />
        {draft.trim() && (
          <button type="button" className="icon-ctl-sm" aria-label="添加主体" onClick={() => commit(draft)}>
            <Plus size={12} />
          </button>
        )}
      </div>
    </div>
  )
}

function ReferenceInput({
  text, label, hasId, options, target, placeholder, onSelect, onOpen,
}: {
  text: string
  label: string
  hasId: boolean
  options: RelationOption[]
  target: RelationTarget | null
  placeholder?: string
  onSelect: (text: string, option?: RelationOption) => void
  onOpen?: (target: RelationTarget) => void
}) {
  const listId = useId()
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const query = text.trim().toLowerCase()
  const matches: RelationOption[] = []
  if (open) {
    for (const item of options) {
      if (!query || `${item.title} ${item.id} ${item.subtitle}`.toLowerCase().includes(query)) matches.push(item)
      if (matches.length === 20) break
    }
  }
  const visible = open && matches.length > 0
  const choose = (item: RelationOption) => {
    onSelect(item.title, item)
    setOpen(false)
    setActive(-1)
  }
  const ambiguous = !hasId && !target && query && options.some((o) => o.title.toLowerCase() === query)

  return (
    <div className="reference-input">
      <input
        role="combobox"
        aria-label={label}
        aria-expanded={visible}
        aria-controls={visible ? listId : undefined}
        aria-activedescendant={visible && active >= 0 ? `${listId}-${active}` : undefined}
        value={text}
        autoComplete="off"
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onChange={(event) => {
          onSelect(event.target.value)
          setActive(-1)
          setOpen(true)
        }}
        onBlur={() => {
          if (open && !hasId && target) {
            const item = options.find((o) => o.id === target.id)
            if (item) choose(item)
          }
          setOpen(false)
          setActive(-1)
        }}
        onKeyDown={(event) => {
          if (!visible || event.nativeEvent.isComposing) return
          if (event.key === 'Escape') {
            event.preventDefault()
            setOpen(false)
          }
          if (event.key === 'Enter' && matches[active]) {
            event.preventDefault()
            choose(matches[active])
          }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            const next = Math.max(0, Math.min(matches.length - 1, active + (event.key === 'ArrowDown' ? 1 : -1)))
            setActive(next)
            document.getElementById(`${listId}-${next}`)?.scrollIntoView({ block: 'nearest' })
          }
        }}
        placeholder={placeholder}
      />
      {visible && (
        <div className="reference-choices" role="listbox" id={listId} aria-label={label}>
          {matches.map((item, i) => (
            <button
              type="button"
              key={item.id}
              id={`${listId}-${i}`}
              tabIndex={-1}
              role="option"
              aria-selected={active === i}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(item)}
            >
              <strong>{item.title}</strong>
              <small>{item.id}{item.subtitle && ` · ${item.subtitle}`}</small>
            </button>
          ))}
        </div>
      )}
      {target && onOpen && (
        <button type="button" className="reference-chip" onClick={() => onOpen(target)}>
          {target.id}{target.label !== text && ` · ${target.label}`} <ArrowUpRight size={13} />
        </button>
      )}
      {ambiguous && <small className="field-error">有同名记录，请按编号选择。</small>}
      {hasId && !target && <small className="field-error">原关联已失效，请重新选择。</small>}
    </div>
  )
}
