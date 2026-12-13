import { useEffect, useState } from 'react'
import type { RecordSummary, WorkspaceSnapshot } from '../domain'
import { isTauri } from '../storage'
import { searchBodies } from '../storage/records'

export function matchesText(r: RecordSummary, query: string, bodies: Set<string>) {
  return !query || bodies.has(r.path ?? '') || r.title.toLowerCase().includes(query) ||
    r.id.toLowerCase().includes(query) || r.date?.includes(query) || r.status?.toLowerCase().includes(query) ||
    Object.values(r.fields).some(value => String(value ?? '').toLowerCase().includes(query)) ||
    r.body?.toLowerCase().includes(query)
}

export function useBodyMatches(snapshot: WorkspaceSnapshot | null, query: string) {
  const [hits, setHits] = useState<{query: string; path: string; matches: Set<string>; error?: string}>()
  const path = snapshot?.workspacePath
  useEffect(() => {
    if (!path || !query || !isTauri()) return
    let cancelled = false
    const timer = setTimeout(() => {
      searchBodies(path, query).then(ids => {
        if (!cancelled) setHits({ query, path, matches: new Set(ids) })
      }).catch(() => {
        if (!cancelled) setHits({ query, path, matches: new Set(), error: '正文搜索暂时不可用，请重读工作区。' })
      })
    }, 140)
    return () => { clearTimeout(timer); cancelled = true }
  }, [path, query, snapshot?.records])
  return hits && hits.path === path && hits.query === query ? hits : { matches: EMPTY, error: '' }
}
const EMPTY = new Set<string>()
