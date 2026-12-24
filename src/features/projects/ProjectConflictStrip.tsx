import { ChevronDown, ChevronRight } from 'lucide-react'
import { FIELD_OPTION_PRESETS, type RecordSummary } from '../../domain'
import ConflictAnalyzer from '../../components/ConflictAnalyzer'

const CONFLICT_OPTIONS = FIELD_OPTION_PRESETS.conflict_check?.conclusion ?? [
  '无冲突，可承接',
  '存在潜在冲突，需审批或豁免',
  '存在明确利益冲突，不予承接',
]

interface Props {
  conflictStatus: string
  conflictDotClass: string
  conflictHitsCount: number
  hasBlockConflict: boolean
  conflictOpen: boolean
  onToggleOpen: () => void
  onChangeStatus: (status: string) => void
  otherRecords: RecordSummary[]
  allClientParties: string
  allOpposingParties: string
  allRelatedParties: string
}

export function ProjectConflictStrip({
  conflictStatus,
  conflictDotClass,
  conflictHitsCount,
  hasBlockConflict,
  conflictOpen,
  onToggleOpen,
  onChangeStatus,
  otherRecords,
  allClientParties,
  allOpposingParties,
  allRelatedParties,
}: Props) {
  return (
    <section className="pp-conflict-strip" aria-label="利益冲突状态">
      <div className="pp-conflict-row">
        <div className="pp-conflict-summary">
          <span className="pp-conflict-label">是否存在利冲</span>
          <span className={`sem-dot ${conflictDotClass}`} />
          <strong>
            {conflictStatus ||
              (conflictHitsCount === 0 ? '未发现冲突' : hasBlockConflict ? '疑似存在冲突' : '有候选待核查')}
          </strong>
          <span className="muted">· 自动比对命中 {conflictHitsCount} 条</span>
        </div>
        <div className="pp-conflict-controls">
          <button type="button" className="ghost" onClick={onToggleOpen}>
            {conflictOpen ? '收起比对' : '查看比对'}
            {conflictOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </button>
          <select
            aria-label="人工利冲结论"
            value={conflictStatus}
            onChange={e => onChangeStatus(e.target.value)}
          >
            <option value="">人工结论：未核查</option>
            {CONFLICT_OPTIONS.map(opt => (
              <option key={opt} value={opt}>
                结论：{opt}
              </option>
            ))}
          </select>
        </div>
      </div>
      {conflictOpen && (
        <div className="pp-conflict-detail">
          <ConflictAnalyzer
            records={otherRecords}
            proposedClient={allClientParties}
            opposingParties={allOpposingParties}
            relatedParties={allRelatedParties}
          />
        </div>
      )}
    </section>
  )
}
