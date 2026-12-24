export interface LogEntry {
  level: 'warn' | 'error'
  scope: string
  message: string
  error?: unknown
  timestamp: string
}

const recentLogs: LogEntry[] = []
const MAX_LOGS = 100

const formatError = (error: unknown): string => {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  try {
    return JSON.stringify(error)
  } catch {
    // 序列化错误对象失败时退回 String()
    return String(error)
  }
}

const push = (entry: LogEntry) => {
  recentLogs.push(entry)
  if (recentLogs.length > MAX_LOGS) recentLogs.shift()
}

export const logWarn = (scope: string, message: string, error?: unknown): void => {
  const entry: LogEntry = { level: 'warn', scope, message, error, timestamp: new Date().toISOString() }
  push(entry)
  if (error !== undefined) {
    console.warn(`[LegalBiz:${scope}] ${message}:`, formatError(error))
  } else {
    console.warn(`[LegalBiz:${scope}] ${message}`)
  }
}

export const logError = (scope: string, message: string, error?: unknown): void => {
  const entry: LogEntry = { level: 'error', scope, message, error, timestamp: new Date().toISOString() }
  push(entry)
  if (error !== undefined) {
    console.error(`[LegalBiz:${scope}] ${message}:`, formatError(error))
  } else {
    console.error(`[LegalBiz:${scope}] ${message}`)
  }
}

export const getRecentLogs = (): readonly LogEntry[] => recentLogs

export const clearRecentLogs = (): void => {
  recentLogs.length = 0
}
