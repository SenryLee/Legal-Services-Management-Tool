import test from 'node:test'
import assert from 'node:assert/strict'
import { editFor } from './format.ts'

test('Frisket 编辑器保留中文选区并能取消加粗', () => {
  const wrap = { id: 'wrap' as const, before: '**', after: '**' }
  const bold = editFor('甲方付款', 0, 2, wrap)!
  assert.equal(bold.insert, '**甲方**')
  assert.equal(editFor(bold.insert, bold.anchor, bold.head, wrap)?.insert, '甲方')
  assert.equal(editFor('', 0, 0, { id: 'task' })?.insert, '- [ ] ')
})
