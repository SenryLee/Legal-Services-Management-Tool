import test from 'node:test'
import assert from 'node:assert/strict'
import type { FieldDefinition, RecordSummary } from '../domain'
import { buildRelationIndex, prepareRecord, relationOptionsForField, relationPatchForField, relationTargetForField } from './relations.ts'

const contract = { type: 'matter_ref', key: 'contract_title' } as FieldDefinition
const title = '常年法律顾问合同'
const rows: RecordSummary[] = [
  { module: 'service_contract', id: 'A', title, fields: { title, client_name: '甲', amount: 1000 } },
  { module: 'service_contract', id: 'B', title, fields: { title, client_name: '乙', amount: 5000 } },
]

test('同名合同全部保留，旧数据无 ID 时不自动选中或带入金额', () => {
  for (const list of [rows, rows.toReversed()]) {
    const index = buildRelationIndex(list)
    assert.equal(relationOptionsForField('invoice', contract, index).length, 2)
    assert.equal(relationTargetForField('invoice', contract, title, index), null)
    assert.deepEqual(relationPatchForField('invoice', 'contract_title', title, { client_name: '乙' }, index), {})
  }
})

test('按合同 ID 填值，改名后仍可跳转，已删除的 ID 不回退给同名记录', () => {
  const index = buildRelationIndex(rows)
  const fields = { contract_id: 'B', contract_title: title, paid_amount: 0 }
  const patch = relationPatchForField('invoice', 'contract_title', title, fields, index)
  assert.equal(patch.receivable_amount, 5000)
  assert.equal(patch.client_name, '乙')
  assert.equal(patch.paid_amount, undefined)
  const renamed = buildRelationIndex([rows[0], { ...rows[1], title: '修改后', fields: { title: '修改后' } }])
  assert.equal(relationTargetForField('invoice', contract, title, renamed, fields)?.label, '修改后')
  const remaining = buildRelationIndex([rows[0]])
  assert.equal(relationTargetForField('invoice', contract, title, remaining, fields), null)
  assert.deepEqual(relationPatchForField('invoice', 'contract_title', title, fields, remaining), {})
})

test('已填另一客户时不混入合同金额，关联 ID 优先于曾用名', () => {
  const index = buildRelationIndex([rows[0]])
  assert.deepEqual(relationPatchForField('invoice', 'contract_title', title, { client_name: '乙' }, index), {})
  const source = { ...rows[0], fields: { ...rows[0].fields, client_id: 'CLI1' } }
  const updated = buildRelationIndex([source])
  const fields = { client_name: '甲（新名称）', client_id: 'CLI1' }
  assert.equal(relationPatchForField('invoice', 'contract_title', title, fields, updated).receivable_amount, 1000)
})

test('收件箱建档与台账保存共用合同校验，重名不猜编号，错配不放行', () => {
  const index = buildRelationIndex(rows)
  const fields = { client_name: '甲', contract_title: title }
  assert.equal(prepareRecord('invoice', [contract], fields, index).fields.contract_id, undefined)
  assert.ok(prepareRecord('invoice', [contract], { ...fields, contract_id: 'B' }, index).issues.contract_title)
  assert.deepEqual(prepareRecord('invoice', [contract], { ...fields, contract_id: 'A' }, index).issues, {})
  assert.equal(prepareRecord('invoice', [contract], fields, buildRelationIndex([rows[0]])).fields.contract_id, 'A')
})
