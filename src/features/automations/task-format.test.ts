import assert from 'node:assert/strict'
import test from 'node:test'
import { stamp } from './task-format.ts'

test('stamp formats null as em-dash and unix seconds as readable timestamp', () => {
  assert.equal(stamp(null), '—')
  const formatted = stamp(1735000000)
  assert.match(formatted, /\d{2}\/\d{2}/)
})
