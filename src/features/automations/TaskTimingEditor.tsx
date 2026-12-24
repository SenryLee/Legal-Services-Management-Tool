import { frequencies, type Plan } from '../../storage/task-draft'

const days = ['一', '二', '三', '四', '五', '六', '日']

export function TaskTimingEditor({ plan: p, set }: { plan: Plan; set: (plan: Plan) => void }) {
  function change(patch: Partial<Plan>) {
    set({ ...p, ...patch })
  }
  return (
    <div className="at-line">
      <select
        aria-label="执行周期"
        value={p.kind}
        onChange={(e) => change({ kind: e.target.value as Plan['kind'] })}
      >
        {Object.entries(frequencies).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
      {p.kind === 'weekly' &&
        days.map((s, i) => (
          <button
            type="button"
            key={s}
            aria-pressed={p.days.includes(i + 1)}
            onClick={() =>
              change({
                days: p.days.includes(i + 1) ? p.days.filter((x) => x !== i + 1) : [...p.days, i + 1].sort(),
              })
            }
          >
            {s}
          </button>
        ))}
      {['once', 'hours', 'days'].includes(p.kind) && (
        <input
          type="date"
          aria-label="开始日期"
          value={p.start}
          onChange={(e) => change({ start: e.target.value })}
        />
      )}
      {['hours', 'days'].includes(p.kind) && (
        <label>
          间隔
          <input
            type="number"
            min={1}
            value={p.interval}
            onChange={(e) => change({ interval: +e.target.value })}
          />
        </label>
      )}
      {p.kind === 'monthly' && (
        <label>
          每月
          <input type="number" min={1} max={31} value={p.day} onChange={(e) => change({ day: +e.target.value })} />
          日（无该日跳过）
        </label>
      )}
      <input
        aria-label="执行时间"
        type="time"
        value={p.time.slice(0, 5)}
        onChange={(e) => change({ time: e.target.value + ':00' })}
      />
    </div>
  )
}
