import { useEffect, useRef, useLayoutEffect } from 'react'
import { EditorView, placeholder, keymap } from '@codemirror/view'
import { Compartment, EditorState, Transaction } from '@codemirror/state'
import { history, historyKeymap, defaultKeymap, indentWithTab } from '@codemirror/commands'
import { syntaxHighlighting, HighlightStyle } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { Bold, Code, Heading1, Heading2, Heading3, Italic, Link2, List, ListChecks, ListOrdered, Minus, Quote, Strikethrough } from 'lucide-react'
import { formatKeymap, run } from '../frisket/format-keys'
import type { FormatRequest } from '../frisket/format'
import type { MarkdownProps } from './MarkdownEditor'

const actions: [string, typeof Bold, FormatRequest][] = [
  ['一级标题', Heading1, { id: 'heading', level: 1 }],
  ['二级标题', Heading2, { id: 'heading', level: 2 }],
  ['三级标题', Heading3, { id: 'heading', level: 3 }],
  ['加粗', Bold, { id: 'wrap', before: '**', after: '**' }],
  ['斜体', Italic, { id: 'wrap', before: '*', after: '*' }],
  ['删除线', Strikethrough, { id: 'wrap', before: '~~', after: '~~' }],
  ['无序列表', List, { id: 'bullet' }],
  ['有序列表', ListOrdered, { id: 'ordered' }],
  ['待办清单', ListChecks, { id: 'task' }],
  ['引用', Quote, { id: 'quote' }],
  ['链接', Link2, { id: 'wrap', before: '[', after: '](url)' }],
  ['代码', Code, { id: 'wrap', before: '`', after: '`' }],
  ['分隔线', Minus, { id: 'hr' }],
]

const highlighting = syntaxHighlighting(HighlightStyle.define([
  { tag: tags.heading, fontWeight: '650', color: 'var(--accent)' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.link, textDecoration: 'underline', color: 'var(--accent)' },
  { tag: [tags.quote, tags.processingInstruction, tags.url], color: 'var(--muted)' },
]))

export default function MarkdownSurface({ value, onChange, placeholder: hint }: MarkdownProps) {
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<EditorView | null>(null)
  const latest = useRef({ value, onChange })
  useLayoutEffect(() => {
    latest.current = { value, onChange }
    const view = editor.current
    if (view && value !== view.state.doc.toString()) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value }, annotations: Transaction.addToHistory.of(false) })
    }
  }, [value, onChange])

  useEffect(() => {
    const language = new Compartment()
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: latest.current.value,
        extensions: [
          EditorView.contentAttributes.of({ 'aria-label': 'Markdown 正文', spellcheck: 'false' }),
          placeholder(hint || '开始输入 Markdown 正文…'), EditorView.lineWrapping,
          language.of([]), highlighting, history(), formatKeymap,
          keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
          EditorView.updateListener.of(update => {
            if (!update.docChanged) return
            const text = update.state.doc.toString()
            if (text !== latest.current.value) latest.current.onChange(text)
          }),
        ],
      }),
    })
    editor.current = view
    Promise.all([import('@codemirror/lang-markdown'), import('@lezer/markdown')]).then(([{ markdown }, { GFM }]) => {
      if (editor.current !== view) return
      view.dispatch({ effects: language.reconfigure(markdown({ extensions: GFM, completeHTMLTags: false })) })
    }).catch(error => console.warn('Markdown 语法高亮加载失败', error))
    return () => { editor.current = null; view.destroy() }
  }, [hint])

  return <div className="md-surface">
    <div className="md-tools" role="group" aria-label="Markdown 格式">
      {actions.map(([label, Icon, request]) => <button type="button" className="ghost" title={label}
        key={label} aria-label={label} onMouseDown={event => event.preventDefault()} onClick={() => {
          const view = editor.current
          if (view) { run(request)(view); view.focus() }
        }}><Icon size={15} /></button>)}
    </div>
    <div className="md-host" ref={host} />
  </div>
}
