import test from 'node:test'
import assert from 'node:assert/strict'
import { candidate, template, validPlan, describe } from './task-draft.ts'
const t = { ...template('weekly', '2026-12-21'), project: '甲', original: '周报', skills: ['案情摘要'] }
const propose = (patch: unknown) => candidate(JSON.stringify({ status: 'draft', patch }), t, t.skills)
test('只改输出要求时保留项目、原话、技能和周五时间', () => {
  const result = propose({ instruction: '至多三条' })
  assert.deepEqual(result.draft, { ...t, instruction: '至多三条' })
  assert.equal(describe(t.plan), '每周五 17:00')
})
test('分离执行间隔、检查区间及提醒条件', () => {
  const result = propose({ plan: { kind: 'days', interval: 3, time: '09:00:00' }, window: 7, quiet: true }).draft!
  assert.equal(result.plan.interval, 3)
  assert.equal(result.plan.start, '2026-12-21')
  assert.equal(result.window, 7)
  assert.equal(result.quiet, true)
})
test('能力不足与澄清不直接采用配置', () => {
  for (const status of ['unsupported', 'clarify'])
    assert.equal(candidate(JSON.stringify({ status, questions: ['检查哪类？'] }), t, []).draft, null)
})
test('拒绝越界配置、停用技能、非法时间和不可解析响应', () => {
  for (const patch of [
    { project: '' },
    { state: '已启用' },
    { consent: true },
    { skills: ['停用'] },
    { plan: { time: '25:00:00' } },
    { plan: { next: 1 } },
    { plan: { start: '2026-02-31' } },
    { plan: { days: [] } },
    { rule: 'other' },
    { rule: ['daily'] },
    { plan: { kind: ['weekly'] } },
    { plan: { time: ['08:30:00'] } },
    { instruction: 42 },
    { window: 0 },
  ])
    assert.throws(() => propose(patch))
  assert.throws(() => candidate('invalid', t, []))
  assert.ok(!validPlan({ ...t.plan, day: 32 }))
})
