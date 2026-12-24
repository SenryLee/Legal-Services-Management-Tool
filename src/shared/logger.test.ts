import assert from 'node:assert/strict'
import test from 'node:test'
import { clearRecentLogs, getRecentLogs, logError, logWarn } from './logger.ts'

test('logger records warn/error entries, enforces ring buffer limit, and handles circular objects', () => {
  clearRecentLogs()
  const origWarn = console.warn
  const origError = console.error
  console.warn = () => {}
  console.error = () => {}
  try {
    const circular: Record<string, unknown> = {}
    circular.self = circular
    logWarn('test.scope', 'warn msg', circular)
    logError('test.scope', 'err msg', new Error('boom'))
    const logs = getRecentLogs()
    assert.equal(logs.length, 2)
    assert.equal(logs[0].level, 'warn')
    assert.equal(logs[0].scope, 'test.scope')
    assert.equal(logs[1].level, 'error')

    for (let i = 0; i < 120; i += 1) {
      logWarn('bulk', 'msg ' + i)
    }
    assert.equal(getRecentLogs().length, 100)
  } finally {
    console.warn = origWarn
    console.error = origError
    clearRecentLogs()
  }
})
