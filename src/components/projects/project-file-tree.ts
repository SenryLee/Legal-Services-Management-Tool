import type { ProjectFileEntry } from '../../storage/projects'

export interface FileNode {
  name: string
  path: string
  isDir: boolean
  size: number
  children: FileNode[]
}

export const buildFileTree = (entries: ProjectFileEntry[]): FileNode[] => {
  const root: FileNode = { name: '', path: '', isDir: true, size: 0, children: [] }
  const map = new Map<string, FileNode>([['', root]])
  for (const entry of entries) {
    const parts = entry.path.split('/').filter(Boolean)
    let cur = ''
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]
      const next = cur ? `${cur}/${part}` : part
      const isLast = i === parts.length - 1
      let node = map.get(next)
      if (!node) {
        node = {
          name: part,
          path: next,
          isDir: isLast ? entry.isDir : true,
          size: isLast ? entry.size : 0,
          children: [],
        }
        map.set(next, node)
        map.get(cur)?.children.push(node)
      }
      cur = next
    }
  }
  const sort = (node: FileNode) => {
    node.children.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name, 'zh-CN'))
    node.children.forEach(sort)
  }
  sort(root)
  return root.children
}
