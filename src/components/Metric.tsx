import type { ModuleIcon } from '../shared/constants'

export default function Metric({
  title,
  value,
  icon: Icon,
  onClick,
  badge,
  badgeTone = 'blue',
  subtitle,
}: {
  title: string
  value: number | string
  icon: ModuleIcon
  onClick: () => void
  badge?: string
  badgeTone?: 'blue' | 'amber' | 'red' | 'green'
  subtitle?: string
}) {
  return (
    <button type="button" className="metric" onClick={onClick}>
      <div className="metric-head">
        <Icon size={20} />
        {badge ? <em className={`metric-badge tone-${badgeTone}`}>{badge}</em> : null}
      </div>
      <span>{title}</span>
      <strong>{value}</strong>
      {subtitle ? <small className="metric-sub">{subtitle}</small> : null}
    </button>
  )
}
