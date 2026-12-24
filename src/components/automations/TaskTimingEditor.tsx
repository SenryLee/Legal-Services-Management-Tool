import type { Plan } from '../../storage/automations'

const days = ['一', '二', '三', '四', '五', '六', '日']

export function TaskTimingEditor({ plan: p, set }: { plan: Plan; set: (plan: Plan) => void }) {
  function change(patch: Partial<Plan>) {
    set({ ...p, ...patch })
  }
  return (
    <div className="at-line">
      <select
        aria-label="频率"
        value={p.kind}
        onChange={(e) => change({ kind: e.target.value as Plan['kind'] })}
      >
        <option value="once">单次</option>
        <option value="daily">每天</option>
        <option value="weekly">每周</option>
        <option value="monthly">每月</option>
        <option value="interval">每隔 N 天</option>
      </select>
      {p.kind === 'once' && (
        <input
          aria-label="执行日期"
          type="date"
          value={p.start}
          onChange={(e) => change({ start: e.target.value })}
        />
      )}
      {p.kind === 'interval' && (
        <>
          <input
            aria-label="间隔天数"
            type="number"
            min={1}
            max={365}
            value={p.interval}
            onChange={(e) => change({ interval: Math.max(1, Number(e.target.value) || 1) })}
          />
          <input
            aria-label="开始日期"
            type="date"
            value={p.start}
            onChange={(e) => change({ start: e.target.value })}
          />
        </>
      )}
      {p.kind === 'weekly' &&
        days.map((d, i) => (
          <button
            type="button"
            key={d}
            className={p.days.includes(i + 1) ? 'at-on' : ''}
            onClick={() =>
              change({
                days: p.days.includes(i + 1)
                  ? p.days.filter((x) => x !== i + 1)
                  : [...p.days, i + 1].sort(),
              })
            }
          >
            周{d}
          </button>
        ))}
      {p.kind === 'monthly' && (
        <input
          aria-label="每月几号"
          type="number"
          min={1}
          max={31}
          value={p.day}
          onChange={(e) => change({ day: Math.min(31, Math.max(1, Number(e.target.value) || 1)) })}
        />
      )}
      <input
        aria-label="执行时间"
        type="time"
        value={p.time.slice(0, 5)}
        onChange={(e) => change({ time: (e.target.value || '08:30') + ':00' })}
      />
    </div>
  )
}
