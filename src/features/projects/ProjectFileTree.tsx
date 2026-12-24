import { useState } from 'react'
import { ChevronDown, ChevronRight, FileText, FolderOpen } from 'lucide-react'
import { openInFinder } from '../../storage/attachments'
import type { FileNode } from './project-file-tree'

export function FileTreeItem({ node, depth, base }: { node: FileNode; depth: number; base: string }) {
  const [open, setOpen] = useState(depth < 1)
  if (node.isDir) {
    return (
      <div className="ft-dir">
        <button
          type="button"
          className="ft-row"
          style={{ paddingLeft: 10 + depth * 16 }}
          onClick={() => setOpen(v => !v)}
        >
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <FolderOpen size={14} />
          <span className="ft-name">{node.name}</span>
          <span className="ft-meta">{node.children.length}</span>
        </button>
        {open &&
          node.children.map(child => (
            <FileTreeItem key={child.path} node={child} depth={depth + 1} base={base} />
          ))}
      </div>
    )
  }
  return (
    <button
      type="button"
      className="ft-row ft-file"
      style={{ paddingLeft: 26 + depth * 16 }}
      onClick={() => void openInFinder(`${base}/${node.path}`)}
    >
      <FileText size={13} />
      <span className="ft-name">{node.name}</span>
      <span className="ft-meta">{node.size < 1024 ? `${node.size}B` : `${Math.round(node.size / 1024)}KB`}</span>
    </button>
  )
}
