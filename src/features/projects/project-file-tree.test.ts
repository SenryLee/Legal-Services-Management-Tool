import assert from 'node:assert/strict'
import test from 'node:test'
import { buildFileTree } from './project-file-tree.ts'

test('buildFileTree nests paths and sorts directories before files', () => {
  const tree = buildFileTree([
    { name: '起诉状.docx', path: '起诉状.docx', isDir: false, size: 2048, modified: 0, extension: 'docx' },
    { name: '合同.pdf', path: '01_证据/合同.pdf', isDir: false, size: 4096, modified: 0, extension: 'pdf' },
    { name: '补充协议.pdf', path: '01_证据/02_补充/补充协议.pdf', isDir: false, size: 1024, modified: 0, extension: 'pdf' },
  ])
  assert.equal(tree.length, 2)
  assert.equal(tree[0].name, '01_证据')
  assert.equal(tree[0].isDir, true)
  assert.equal(tree[0].children[0].name, '02_补充')
  assert.equal(tree[0].children[1].name, '合同.pdf')
  assert.equal(tree[1].name, '起诉状.docx')
  assert.equal(tree[1].isDir, false)
})
