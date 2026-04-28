import { api } from './client'

export type McpScope = 'user' | 'project' | 'local'
export type McpTransport = 'stdio' | 'http' | 'sse' | 'ws' | 'sdk' | string

export type McpServerItem = {
  name: string
  scope: McpScope
  enabled: boolean
  editable: boolean
  transport: McpTransport
  config: Record<string, unknown>
}

export type CreateMcpServerInput = {
  name: string
  scope: 'user' | 'project' | 'local'
  projectRoot?: string
  transport: 'stdio' | 'http' | 'sse' | 'ws'
  command?: string
  args?: string[]
  url?: string
  env?: Record<string, string>
  headers?: Record<string, string>
}

export const mcpApi = {
  list(projectRoot?: string) {
    return api.get<{ servers: McpServerItem[]; errors?: unknown[] }>(withProjectRoot('/api/mcp', projectRoot))
  },

  create(input: CreateMcpServerInput) {
    return api.post<{ ok: true }>('/api/mcp', input)
  },

  setEnabled(name: string, enabled: boolean, scope: 'user' | 'project' | 'local', projectRoot?: string) {
    return api.put<{ ok: true; enabled: boolean }>(
      `/api/mcp/${encodeURIComponent(name)}/enabled`,
      { enabled, scope, projectRoot },
    )
  },

  remove(name: string, scope: 'user' | 'project' | 'local', projectRoot?: string) {
    return api.delete<{ ok: true }>(
      withProjectRoot(`/api/mcp/${encodeURIComponent(name)}?scope=${encodeURIComponent(scope)}`, projectRoot),
    )
  },
}

function withProjectRoot(path: string, projectRoot?: string): string {
  if (!projectRoot) return path
  const separator = path.includes('?') ? '&' : '?'
  return `${path}${separator}projectRoot=${encodeURIComponent(projectRoot)}`
}
