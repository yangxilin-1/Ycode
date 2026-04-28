import { useEffect, useMemo, useState } from 'react'
import { memoryApi, type MemoryFileItem } from '../api/memory'
import { Button } from '../components/shared/Button'
import { useUIStore } from '../stores/uiStore'
import { useSessionStore } from '../stores/sessionStore'

export function MemorySettings() {
  const addToast = useUIStore((s) => s.addToast)
  const activeSessionId = useSessionStore((s) => s.activeSessionId)
  const sessions = useSessionStore((s) => s.sessions)
  const activeSession = sessions.find((session) => session.id === activeSessionId)
  const currentWorkDir = activeSession?.workDir || undefined
  const [files, setFiles] = useState<MemoryFileItem[]>([])
  const [selectedPath, setSelectedPath] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)

  const selected = useMemo(
    () => files.find((file) => file.path === selectedPath) ?? null,
    [files, selectedPath],
  )

  const load = async () => {
    setLoading(true)
    try {
      const result = await memoryApi.list(currentWorkDir)
      setFiles(result.files)
      const nextSelected = selectedPath && result.files.some((file) => file.path === selectedPath)
        ? selectedPath
        : result.files[0]?.path ?? null
      setSelectedPath(nextSelected)
      setDraft(result.files.find((file) => file.path === nextSelected)?.content ?? '')
    } catch (error) {
      addToast({ type: 'error', message: getErrorMessage(error) })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [currentWorkDir])

  const handleSelect = (file: MemoryFileItem) => {
    setSelectedPath(file.path)
    setDraft(file.content)
  }

  const handleSave = async () => {
    if (!selected) return
    setSaving(true)
    try {
      const result = await memoryApi.updateFile(selected.path, draft, currentWorkDir)
      setFiles((current) => current.map((file) => file.path === selected.path ? result.file : file))
      addToast({ type: 'success', message: 'Memory 已保存' })
    } catch (error) {
      addToast({ type: 'error', message: getErrorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="max-w-5xl">
      <div className="mb-4 flex items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-[var(--color-text-primary)]">Memory</h2>
          <p className="mt-0.5 text-sm text-[var(--color-text-tertiary)]">
            查看和编辑桌面端会加载的用户、项目与本地记忆文件。
          </p>
          {!currentWorkDir && (
            <p className="mt-1 text-xs text-[var(--color-text-tertiary)]">
              打开代码会话后可编辑 project/local 记忆。
            </p>
          )}
        </div>
        <Button variant="secondary" size="sm" onClick={load} loading={loading}>刷新</Button>
      </div>

      <div className="grid min-h-[560px] grid-cols-[300px_minmax(0,1fr)] overflow-hidden rounded-lg border border-[var(--color-border)]">
        <div className="border-r border-[var(--color-border)] bg-[var(--color-surface-container-low)]">
          <div className="border-b border-[var(--color-border)] px-3 py-2 text-[12px] font-medium text-[var(--color-text-secondary)]">
            文件
          </div>
          <div className="max-h-[520px] overflow-y-auto p-2">
            {files.map((file) => (
              <button
                key={file.path}
                type="button"
                onClick={() => handleSelect(file)}
                className={`mb-1 flex w-full flex-col rounded-md px-2 py-2 text-left transition-colors ${
                  file.path === selectedPath
                    ? 'bg-[var(--color-surface-selected)]'
                    : 'hover:bg-[var(--color-surface-hover)]'
                }`}
              >
                <span className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-[var(--color-text-primary)]">{file.type}</span>
                  {!file.exists && <Badge>new</Badge>}
                  {!file.editable && <Badge>read-only</Badge>}
                </span>
                <span className="mt-1 line-clamp-2 break-all font-[var(--font-mono)] text-[11px] text-[var(--color-text-tertiary)]">
                  {file.path}
                </span>
              </button>
            ))}
          </div>
        </div>

        <div className="flex min-w-0 flex-col">
          {selected ? (
            <>
              <div className="border-b border-[var(--color-border)] px-4 py-3">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-[var(--color-text-primary)]">{selected.type} Memory</span>
                  {!selected.exists && <Badge>将创建</Badge>}
                  {!selected.editable && <Badge>只读</Badge>}
                </div>
                <div className="mt-1 truncate font-[var(--font-mono)] text-[11px] text-[var(--color-text-tertiary)]">
                  {selected.path}
                </div>
              </div>
              <textarea
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                disabled={!selected.editable}
                spellCheck={false}
                className="min-h-0 flex-1 resize-none bg-[var(--color-code-bg)] px-4 py-3 font-[var(--font-mono)] text-[12px] leading-6 text-[var(--color-code-fg)] outline-none disabled:opacity-70"
              />
              <div className="flex items-center justify-between border-t border-[var(--color-border)] px-4 py-3">
                <span className="text-[12px] text-[var(--color-text-tertiary)]">
                  {draft.length.toLocaleString()} chars
                </span>
                <Button size="sm" onClick={handleSave} disabled={!selected.editable} loading={saving}>
                  保存
                </Button>
              </div>
            </>
          ) : (
            <div className="px-5 py-6 text-sm text-[var(--color-text-tertiary)]">
              {loading ? '正在读取 Memory...' : '没有发现 Memory 文件。'}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function Badge({ children }: { children: string }) {
  return (
    <span className="rounded border border-[var(--color-border)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--color-text-tertiary)]">
      {children}
    </span>
  )
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
