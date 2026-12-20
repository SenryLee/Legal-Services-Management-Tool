import test from 'node:test'
import assert from 'node:assert/strict'
import { analyzeClientConflicts } from './conflict-analysis.ts'

test('部分名称、历史客户与历史相对方只提示人工核查', () => {
  const client = { id: 'C', module: 'client' as const, title: '青山商贸', status: '归档', fields: { opponents: '红山公司' } }
  for (const name of ['青山', '青山商贸']) {
    const [hit] = analyzeClientConflicts([client], { opposingParties: [name] })
    assert.equal(hit.severity, 'warn')
    assert.match(hit.reason, /归档/)
    assert.doesNotMatch(hit.reason, /拒绝接案/)
  }
  client.status = '在服'
  assert.equal(analyzeClientConflicts([client], { opposingParties: ['青山'] })[0].severity, 'warn')
  assert.equal(analyzeClientConflicts([client], { proposedClient: '红山公司' })[0].severity, 'warn')
  assert.equal(analyzeClientConflicts([client], { opposingParties: ['青山商贸'] })[0].severity, 'block')
})
