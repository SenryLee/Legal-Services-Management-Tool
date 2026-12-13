import { lazy, Suspense } from 'react'

const Editor = lazy(() => import('./MarkdownSurface'))

export interface MarkdownProps {
  value: string
  onChange: (value: string) => void
  placeholder?: string
}

export default function MarkdownEditor(props: MarkdownProps) {
  return <Suspense fallback={<div className="muted">正在打开编辑器…</div>}><Editor {...props} /></Suspense>
}
