// Adapted from Frisket core/format.ts (MIT). Only the Markdown toolbar operations.
export type FormatRequest =
  | { id: 'wrap'; before: string; after: string }
  | { id: 'heading'; level: number }
  | { id: 'quote' }
  | { id: 'bullet' }
  | { id: 'ordered' }
  | { id: 'task' }
  | { id: 'hr' }

/** 一次替换。anchor/head 是替换完成后的选区。 */
export interface TextEdit {
  from: number
  to: number
  insert: string
  anchor: number
  head: number
}

interface LineSpan {
  from: number
  to: number
  text: string
}

export function editFor(
  doc: string,
  from: number,
  to: number,
  request: FormatRequest,
): TextEdit | null {
  const start = clamp(Math.min(from, to), 0, doc.length)
  const end = clamp(Math.max(from, to), 0, doc.length)

  switch (request.id) {
    case 'wrap':
      return toggleWrap(doc, start, end, request.before, request.after)
    case 'heading':
      return mapLines(doc, start, end, (text) => setHeading(text, request.level))
    case 'quote':
      return togglePrefix(doc, start, end, quoteLine)
    case 'bullet':
      return togglePrefix(doc, start, end, bulletLine)
    case 'ordered':
      return toggleOrdered(doc, start, end)
    case 'task':
      return togglePrefix(doc, start, end, taskLine)
    case 'hr':
      return insertRule(doc, start)
    default:
      return null
  }
}
function toggleWrap(
  doc: string,
  from: number,
  to: number,
  before: string,
  after: string,
  allowUnwrap = true,
): TextEdit {
  const selected = doc.slice(from, to)
  const wrappedInside =
    selected.startsWith(before) &&
    selected.endsWith(after) &&
    selected.length >= before.length + after.length
  const wrappedOutside =
    from >= before.length &&
    doc.slice(from - before.length, from) === before &&
    doc.slice(to, to + after.length) === after

  if (allowUnwrap && wrappedInside && selected.length > before.length + after.length) {
    const inner = selected.slice(before.length, selected.length - after.length)
    return {
      from,
      to,
      insert: inner,
      anchor: from,
      head: from + inner.length,
    }
  }

  if (allowUnwrap && wrappedOutside) {
    const insert = selected
    return {
      from: from - before.length,
      to: to + after.length,
      insert,
      anchor: from - before.length,
      head: from - before.length + insert.length,
    }
  }

  const insert = before + selected + after
  const anchor = from + before.length
  const head = anchor + selected.length
  return { from, to, insert, anchor, head }
}

function mapLines(
  doc: string,
  from: number,
  to: number,
  mapLine: (text: string, index: number) => string,
): TextEdit {
  const lines = linesOverlapping(doc, from, to)
  const blockFrom = lines[0]?.from ?? from
  const last = lines[lines.length - 1]
  const blockTo = last?.to ?? to
  const next = lines.map((line, index) => mapLine(line.text, index))
  const insert = next.join('\n')
  const caret = mapCaret(lines, next, from)
  return { from: blockFrom, to: blockTo, insert, anchor: blockFrom + caret, head: blockFrom + caret }
}

function togglePrefix(
  doc: string,
  from: number,
  to: number,
  transform: (text: string, remove: boolean) => string,
): TextEdit {
  const lines = linesOverlapping(doc, from, to)
  const populated = lines.filter((line) => line.text.trim() !== '')
  if (!populated.length) return mapLines(doc, from, to, text => transform(text, false))
  const remove = populated.every((line) => isPrefixed(line.text, transform))
  return mapLines(doc, from, to, (text) => (text.trim() === '' ? text : transform(text, remove)))
}

function isPrefixed(text: string, transform: (text: string, remove: boolean) => string): boolean {
  return transform(text, true) !== text
}

function toggleOrdered(doc: string, from: number, to: number): TextEdit {
  const lines = linesOverlapping(doc, from, to)
  const populated = lines.filter((line) => line.text.trim() !== '')
  const remove = populated.length > 0 && populated.every((line) => /^\s*\d+[.)]\s+/.test(line.text))
  let index = 1
  return mapLines(doc, from, to, (text) => {
    if (text.trim() === '') return populated.length ? text : '1. '
    if (remove) return text.replace(/^(\s*)\d+[.)]\s+/, '$1')
    const indent = /^(\s*)/.exec(text)?.[1] ?? ''
    const body = text.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').replace(/^\s+/, '')
    const rendered = `${indent}${index}. ${body}`
    index += 1
    return rendered
  })
}

function setHeading(text: string, level: number, toggle = true): string {
  const safe = clamp(Math.trunc(level), 1, 6)
  const body = text.replace(/^(#{1,6})(?:\s+|$)/, '').trimStart()
  const current = headingLevel(text)
  if (toggle && current === safe) return body
  if (body === '') return `${'#'.repeat(safe)} `
  return `${'#'.repeat(safe)} ${body}`
}

function headingLevel(text: string): number | null {
  const match = /^(#{1,6})(?:\s+|$)/.exec(text)
  return match?.[1] ? match[1].length : null
}

function quoteLine(text: string, remove: boolean): string {
  if (remove) return text.replace(/^>\s?/, '')
  if (/^>\s?/.test(text)) return text
  return `> ${text}`
}

function bulletLine(text: string, remove: boolean): string {
  if (remove) return text.replace(/^(\s*)[-*+]\s+/, '$1')
  if (/^\s*[-*+]\s+/.test(text)) return text
  const indent = /^(\s*)/.exec(text)?.[1] ?? ''
  const body = text.replace(/^\s*(?:\d+[.)]\s+)?/, '')
  return `${indent}- ${body}`
}

function taskLine(text: string, remove: boolean): string {
  const checked = /^(\s*(?:[-*+]|\d+[.)])\s+)\[([ xX])\]\s+/
  const match = checked.exec(text)
  if (match) {
    if (remove) return text.replace(checked, '$1')
    const mark = match[2]?.toLowerCase() === 'x' ? ' ' : 'x'
    return text.replace(checked, `$1[${mark}] `)
  }
  if (remove) return text
  if (/^\s*[-*+]\s+/.test(text)) return text.replace(/^(\s*[-*+]\s+)/, '$1[ ] ')
  const indent = /^(\s*)/.exec(text)?.[1] ?? ''
  return `${indent}- [ ] ${text.trimStart()}`
}

function linesOverlapping(doc: string, from: number, to: number): LineSpan[] {
  const all = splitLines(doc)
  const end = from === to ? from : Math.max(from, to - 1)
  const picked = all.filter((line) => line.to >= from && line.from <= end)
  return picked.length > 0 ? picked : [lineAt(doc, from)]
}

function splitLines(doc: string): LineSpan[] {
  const lines: LineSpan[] = []
  let from = 0
  const parts = doc.split('\n')
  for (const text of parts) {
    lines.push({ from, to: from + text.length, text })
    from += text.length + 1
  }
  return lines
}

function lineAt(doc: string, index: number): LineSpan {
  const lines = splitLines(doc)
  return lines.find((line) => index >= line.from && index <= line.to) ?? lines[lines.length - 1] ?? {
    from: 0,
    to: 0,
    text: '',
  }
}

function mapCaret(before: readonly LineSpan[], after: readonly string[], caret: number): number {
  let offset = 0
  for (let index = 0; index < before.length; index += 1) {
    const line = before[index]
    if (!line) continue
    const next = after[index] ?? ''
    if (caret < line.from) return offset
    if (caret <= line.to) {
      const column = Math.min(caret - line.from, next.length)
      return offset + column
    }
    offset += next.length + 1
  }
  return Math.max(0, offset - 1)
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high)
}

function insertRule(doc: string, at: number): TextEdit {
  const line = lineAt(doc, at)
  if (line.text.trim() === '') {
    return { from: line.from, to: line.to, insert: '---', anchor: line.from + 3, head: line.from + 3 }
  }
  const insert = '\n---'
  return { from: line.to, to: line.to, insert, anchor: at, head: at }
}

