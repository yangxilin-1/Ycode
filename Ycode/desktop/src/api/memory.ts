import { api } from './client'

export type MemoryType = 'User' | 'Project' | 'Local'

export type MemoryFileItem = {
  path: string
  type: MemoryType
  content: string
  exists: boolean
  editable: boolean
  parent?: string
  globs?: string[]
  contentDiffersFromDisk?: boolean
}

export const memoryApi = {
  list(projectRoot?: string) {
    return api.get<{ files: MemoryFileItem[] }>(withProjectRoot('/api/memory', projectRoot))
  },

  updateFile(path: string, content: string, projectRoot?: string) {
    return api.put<{ ok: true; file: MemoryFileItem }>('/api/memory/file', { path, content, projectRoot })
  },
}

function withProjectRoot(path: string, projectRoot?: string): string {
  if (!projectRoot) return path
  const separator = path.includes('?') ? '&' : '?'
  return `${path}${separator}projectRoot=${encodeURIComponent(projectRoot)}`
}
