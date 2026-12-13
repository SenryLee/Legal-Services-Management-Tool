import { useEffect, useRef, useState } from 'react'
import { Search, X, CornerDownLeft } from 'lucide-react'
import type { RecordSummary, WorkspaceSnapshot } from '../domain'
import { moduleIcons } from '../shared/constants'
import { matchesText, useBodyMatches } from '../shared/search'

export function WorkspaceSearch({ snapshot, onSelect }: { snapshot: WorkspaceSnapshot; onSelect: (r: RecordSummary) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [text, setText] = useState('')
  const [index, setIndex] = useState(0)
  const query = text.trim().toLowerCase()
  const { matches, error } = useBodyMatches(snapshot, query)
  const results = query ? snapshot.records.filter(r => matchesText(r, query, matches)).slice(0, 50) : snapshot.records.slice(0, 6)
  const open = () => { setText(''); setIndex(0); dialog.current?.showModal() }
  const select = (r: RecordSummary) => { dialog.current?.close(); onSelect(r) }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !document.querySelector('dialog[open]')) {
        e.preventDefault()
        open()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return <>
    <button type="button" className="search-trigger" onClick={open}>
      <Search size={15} />
      <span>搜索工作区…</span>
      <kbd>{/Mac/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd>
    </button>
    <dialog
      ref={dialog}
      className="app-dialog search-dialog"
      aria-label="搜索工作区"
      onClose={() => setText('')}
      onClick={e => { if (e.target === e.currentTarget) dialog.current?.close() }}
    >
      <div className="search-input">
        <Search size={18} />
        <input
          autoFocus
          aria-label="搜索工作区"
          placeholder="搜索案件名称、客户、案号或正文…"
          value={text}
          onChange={e => { setText(e.target.value); setIndex(0) }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || !results.length) return
            if (e.key === 'Enter') { e.preventDefault(); select(results[index] ?? results[0]) }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              const next = (index + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length
              setIndex(next)
              dialog.current?.querySelectorAll('.search-result')[next]?.scrollIntoView({ block: 'nearest' })
            }
          }}
        />
        <button type="button" className="ghost icon-ctl-sm" aria-label="关闭搜索" onClick={() => dialog.current?.close()}><X size={16} /></button>
      </div>
      <div className="search-results">
        {error && <p role="alert">{error}</p>}
        {!results.length && <p className="empty-state">没有匹配的业务记录</p>}
        {results.map((r, i) => {
          const Icon = moduleIcons[r.module]
          return (
            <button
              type="button"
              key={r.path ?? r.id}
              className={'search-result ghost' + (index === i ? ' chosen' : '')}
              onClick={() => select(r)}
              onMouseMove={() => setIndex(i)}
            >
              <span className="search-result-icon" aria-hidden="true">{Icon && <Icon size={15} />}</span>
              <span className="search-result-title">{r.title}</span>
              <small>{r.id}</small>
              {index === i && <kbd className="search-enter"><CornerDownLeft size={12} /></kbd>}
            </button>
          )
        })}
      </div>
    </dialog>
  </>
}
