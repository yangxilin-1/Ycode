import { useEffect, useMemo, useState } from 'react'
import { mcpApi, type CreateMcpServerInput, type McpServerItem } from '../api/mcp'
import { Button } from '../components/shared/Button'
import { Input } from '../components/shared/Input'
import { useUIStore } from '../stores/uiStore'
import { useSessionStore } from '../stores/sessionStore'

type WritableScope = 'user' | 'project' | 'local'
type Transport = 'stdio' | 'http' | 'sse' | 'ws'

export function McpSettings() {
  const addToast = useUIStore((s) => s.addToast)
  const activeSessionId = useSessionStore((s) => s.activeSessionId)
  const sessions = useSessionStore((s) => s.sessions)
  const activeSession = sessions.find((session) => session.id === activeSessionId)
  const currentWorkDir = activeSession?.workDir || undefined
  const [servers, setServers] = useState<McpServerItem[]>([])
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [showAdd, setShowAdd] = useState(false)
  const [form, setForm] = useState({
    name: '',
    scope: 'user' as WritableScope,
    transport: 'stdio' as Transport,
    command: '',
    args: '',
    url: '',
    env: '{}',
    headers: '{}',
  })

  const editableCount = useMemo(
    () => servers.filter((server) => server.editable).length,
    [servers],
  )

  const load = async () => {
    setLoading(true)
    try {
      const result = await mcpApi.list(currentWorkDir)
      setServers(result.servers)
    } catch (error) {
      addToast({ type: 'error', message: getErrorMessage(error) })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [currentWorkDir])

  useEffect(() => {
    if (!currentWorkDir && form.scope !== 'user') {
      setForm((current) => ({ ...current, scope: 'user' }))
    }
  }, [currentWorkDir, form.scope])

  const handleCreate = async () => {
    setSaving(true)
    try {
      const input: CreateMcpServerInput = {
        name: form.name.trim(),
        scope: form.scope,
        projectRoot: currentWorkDir,
        transport: form.transport,
      }

      if (form.transport === 'stdio') {
        input.command = form.command.trim()
        input.args = splitArgs(form.args)
        input.env = parseJsonRecord(form.env, '环境变量 JSON')
      } else {
        input.url = form.url.trim()
        input.headers = parseJsonRecord(form.headers, '请求头 JSON')
      }

      await mcpApi.create(input)
      setForm((current) => ({ ...current, name: '', command: '', args: '', url: '' }))
      setShowAdd(false)
      await load()
      addToast({ type: 'success', message: 'MCP 服务已添加' })
    } catch (error) {
      addToast({ type: 'error', message: getErrorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  const handleToggle = async (server: McpServerItem) => {
    try {
      await mcpApi.setEnabled(server.name, !server.enabled, server.scope, currentWorkDir)
      await load()
    } catch (error) {
      addToast({ type: 'error', message: getErrorMessage(error) })
    }
  }

  const handleRemove = async (server: McpServerItem) => {
    if (!server.editable || !isWritableScope(server.scope)) return
    if (!window.confirm(`删除 MCP 服务 "${server.name}"？`)) return
    try {
      await mcpApi.remove(server.name, server.scope, currentWorkDir)
      await load()
    } catch (error) {
      addToast({ type: 'error', message: getErrorMessage(error) })
    }
  }

  return (
    <div className="max-w-3xl">
      <div className="mb-4 flex items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-[var(--color-text-primary)]">MCP 服务</h2>
          <p className="mt-0.5 text-sm text-[var(--color-text-tertiary)]">
            管理桌面端 user、project、local 范围的 MCP 服务，运行中会话需重启后完整刷新工具列表。
          </p>
          {!currentWorkDir && (
            <p className="mt-1 text-xs text-[var(--color-text-tertiary)]">
              打开代码会话后可编辑 project/local 范围。
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={load} loading={loading}>
            刷新
          </Button>
          <Button size="sm" onClick={() => setShowAdd((value) => !value)}>
            <span className="material-symbols-outlined text-[16px]">add</span>
            添加
          </Button>
        </div>
      </div>

      <div className="mb-3 grid grid-cols-3 gap-2">
        <SummaryCell label="总数" value={servers.length} />
        <SummaryCell label="可编辑" value={editableCount} />
        <SummaryCell label="已启用" value={servers.filter((server) => server.enabled).length} />
      </div>

      {showAdd && (
        <div className="mb-4 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-container-low)] p-4">
          <div className="grid grid-cols-2 gap-3">
            <Input label="名称" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="filesystem" />
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-[var(--color-text-secondary)]">范围</span>
              <select
                value={form.scope}
                onChange={(event) => setForm({ ...form, scope: event.target.value as WritableScope })}
                className="h-9 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 text-sm text-[var(--color-text-primary)]"
              >
                <option value="user">user</option>
                <option value="project" disabled={!currentWorkDir}>project</option>
                <option value="local" disabled={!currentWorkDir}>local</option>
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-[var(--color-text-secondary)]">传输</span>
              <select
                value={form.transport}
                onChange={(event) => setForm({ ...form, transport: event.target.value as Transport })}
                className="h-9 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 text-sm text-[var(--color-text-primary)]"
              >
                <option value="stdio">stdio</option>
                <option value="http">http</option>
                <option value="sse">sse</option>
                <option value="ws">ws</option>
              </select>
            </label>
            {form.transport === 'stdio' ? (
              <>
                <Input label="命令" value={form.command} onChange={(event) => setForm({ ...form, command: event.target.value })} placeholder="npx" />
                <Input label="参数" value={form.args} onChange={(event) => setForm({ ...form, args: event.target.value })} placeholder="-y @modelcontextprotocol/server-filesystem" />
              </>
            ) : (
              <Input label="URL" value={form.url} onChange={(event) => setForm({ ...form, url: event.target.value })} placeholder="https://example.com/mcp" />
            )}
          </div>
          <div className="mt-3 grid grid-cols-2 gap-3">
            {form.transport === 'stdio' ? (
              <JsonField label="环境变量 JSON" value={form.env} onChange={(value) => setForm({ ...form, env: value })} />
            ) : (
              <JsonField label="请求头 JSON" value={form.headers} onChange={(value) => setForm({ ...form, headers: value })} />
            )}
          </div>
          <div className="mt-3 flex justify-end">
            <Button size="sm" onClick={handleCreate} loading={saving}>保存 MCP</Button>
          </div>
        </div>
      )}

      <div className="divide-y divide-[var(--color-border)]/60 rounded-lg border border-[var(--color-border)]">
        {servers.length === 0 && (
          <div className="px-4 py-8 text-sm text-[var(--color-text-tertiary)]">
            {loading ? '正在读取 MCP 配置...' : '暂无 MCP 服务。'}
          </div>
        )}
        {servers.map((server) => (
          <McpServerRow
            key={`${server.scope}:${server.name}`}
            server={server}
            onToggle={() => void handleToggle(server)}
            onRemove={() => void handleRemove(server)}
          />
        ))}
      </div>
    </div>
  )
}

function McpServerRow({
  server,
  onToggle,
  onRemove,
}: {
  server: McpServerItem
  onToggle: () => void
  onRemove: () => void
}) {
  const summary = getServerSummary(server)
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${server.enabled ? 'bg-[var(--color-success)]' : 'bg-[var(--color-text-tertiary)]'}`} />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-semibold text-[var(--color-text-primary)]">{server.name}</span>
          <Badge>{server.scope}</Badge>
          <Badge>{server.transport}</Badge>
        </div>
        <div className="mt-0.5 truncate font-[var(--font-mono)] text-[11px] text-[var(--color-text-tertiary)]">
          {summary || '无可显示配置'}
        </div>
      </div>
      <Button variant="secondary" size="sm" onClick={onToggle}>
        {server.enabled ? '停用' : '启用'}
      </Button>
      {server.editable && (
        <Button variant="ghost" size="sm" onClick={onRemove}>
          删除
        </Button>
      )}
    </div>
  )
}

function SummaryCell({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-container-low)] px-3 py-2">
      <div className="text-[11px] text-[var(--color-text-tertiary)]">{label}</div>
      <div className="mt-1 text-lg font-semibold text-[var(--color-text-primary)]">{value}</div>
    </div>
  )
}

function Badge({ children }: { children: string }) {
  return (
    <span className="shrink-0 rounded border border-[var(--color-border)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--color-text-tertiary)]">
      {children}
    </span>
  )
}

function JsonField({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (value: string) => void
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-[var(--color-text-secondary)]">{label}</span>
      <textarea
        value={value}
        onChange={(event) => onChange(event.target.value)}
        rows={4}
        spellCheck={false}
        className="w-full resize-y rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-2 font-[var(--font-mono)] text-xs text-[var(--color-text-primary)] outline-none focus:border-[var(--color-brand)]"
      />
    </label>
  )
}

function getServerSummary(server: McpServerItem): string {
  const command = typeof server.config.command === 'string' ? server.config.command : ''
  const args = Array.isArray(server.config.args) ? server.config.args.join(' ') : ''
  const url = typeof server.config.url === 'string' ? server.config.url : ''
  return [command, args].filter(Boolean).join(' ') || url
}

function splitArgs(value: string): string[] {
  return value
    .split(/\s+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

function parseJsonRecord(value: string, label: string): Record<string, string> | undefined {
  if (!value.trim()) return undefined
  const parsed = JSON.parse(value)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${label} 必须是对象`)
  }
  const record: Record<string, string> = {}
  for (const [key, val] of Object.entries(parsed)) {
    if (typeof val !== 'string') throw new Error(`${label}.${key} 必须是字符串`)
    record[key] = val
  }
  return Object.keys(record).length > 0 ? record : undefined
}

function isWritableScope(scope: string): scope is WritableScope {
  return scope === 'user' || scope === 'project' || scope === 'local'
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
