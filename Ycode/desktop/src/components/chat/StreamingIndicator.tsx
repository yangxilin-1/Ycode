import { useEffect, useMemo, useRef, useState } from 'react'
import { useChatStore } from '../../stores/chatStore'
import { useTabStore } from '../../stores/tabStore'
import { useTranslation } from '../../i18n'
import {
  getEditNewString,
  getEditOldString,
  getPatchInput,
  getPreviewFilePath,
  getWriteFileContent,
  inferCodeLanguage,
  parseStreamingPreviewInput,
} from './toolInputPreview'

function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return `${m}m ${s}s`
}

export function StreamingIndicator() {
  const [expanded, setExpanded] = useState(false)
  const t = useTranslation()
  const activeTabId = useTabStore((s) => s.activeTabId)
  const sessionState = useChatStore((s) => activeTabId ? s.sessions[activeTabId] : undefined)
  const chatState = sessionState?.chatState ?? 'idle'
  const statusVerb = sessionState?.statusVerb ?? ''
  const activeToolName = sessionState?.activeToolName ?? ''
  const streamingToolInput = sessionState?.streamingToolInput ?? ''
  const elapsedSeconds = sessionState?.elapsedSeconds ?? 0
  const tokenUsage = sessionState?.tokenUsage ?? { input_tokens: 0, output_tokens: 0 }
  const label = getStatusLabel({
    chatState,
    statusVerb,
    activeToolName,
    streamingToolInput,
    t,
  })
  const preview = useMemo(
    () => renderStreamingToolPreview(activeToolName, streamingToolInput),
    [activeToolName, streamingToolInput],
  )
  const canExpand = Boolean(preview)
  const showPulse = !expanded
  const statusContent = (
    <>
      <span
        className="relative flex h-4 w-4 shrink-0 items-center justify-center"
        aria-hidden="true"
      >
        {showPulse && (
          <span className="absolute h-4 w-4 rounded-full bg-[var(--color-brand)]/16 animate-ping" />
        )}
        <span className="h-2 w-2 rounded-full bg-[var(--color-brand)] ring-4 ring-[var(--color-brand)]/8" />
      </span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className="font-semibold text-[var(--color-tool-text-active)]">{label}</span>
        {elapsedSeconds > 0 && (
          <span className="text-[11px] text-[var(--color-tool-text-muted)]">
            {formatElapsed(elapsedSeconds)}
          </span>
        )}
        {tokenUsage.output_tokens > 0 && (
          <span className="text-[11px] text-[var(--color-tool-text-muted)]">
            · ↓ {tokenUsage.output_tokens}
          </span>
        )}
      </div>
      {canExpand && (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center text-[var(--color-tool-text-muted)]">
          <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            {expanded ? (<polyline points="18 15 12 9 6 15" />) : (<polyline points="6 9 12 15 18 9" />)}
          </svg>
        </span>
      )}
    </>
  )

  return (
    <div
      role="status"
      aria-live="polite"
      className="mb-4 max-w-full text-[12px] text-[var(--color-tool-text-muted)]"
    >
      {canExpand ? (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className="inline-flex min-h-7 max-w-full items-center gap-2 px-1 text-left"
          aria-expanded={expanded}
        >
          {statusContent}
        </button>
      ) : (
        <div className="inline-flex min-h-7 max-w-full items-center gap-2 px-1 text-left">
          {statusContent}
        </div>
      )}
      {canExpand && expanded && (
        <div className="ml-7 mt-1.5 max-w-[760px] border-l border-[var(--color-border)]/60 px-3 py-2">
          {preview}
        </div>
      )}
    </div>
  )
}

function renderStreamingToolPreview(toolName: string, streamingToolInput: string) {
  const name = normalizeStreamingToolName(toolName || extractToolNameFromInput(streamingToolInput))
  if (!name || !streamingToolInput.trim()) return null

  const input = parseStreamingPreviewInput(name, streamingToolInput)
  const filePath = getPreviewFilePath(input) || 'file'

  if (name === 'write_file') {
    const content = getWriteFileContent(input)
    if (content === undefined) return null
    return <StreamingCodePreview filePath={filePath} code={content} />
  }

  if (name === 'edit_file') {
    const oldString = getEditOldString(input)
    const newString = getEditNewString(input)
    if (oldString === undefined || newString === undefined) return null
    return <StreamingCodePreview filePath={filePath} code={newString} />
  }

  if (name === 'apply_patch') {
    const patch = getPatchInput(input)
    if (patch === undefined) return null
    return <StreamingCodePreview filePath="patch" code={patch} language="diff" />
  }

  return null
}

function StreamingCodePreview({
  filePath,
  code,
  language,
}: {
  filePath: string
  code: string
  language?: string
}) {
  const scrollRef = useRef<HTMLPreElement>(null)
  const lineCount = code.split('\n').length
  const languageLabel = language || inferCodeLanguage(filePath)

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [code])

  return (
    <div className="overflow-hidden rounded-[var(--radius-lg)] border border-[var(--color-outline-variant)]/45 bg-[var(--color-surface-container-low)]">
      <div className="flex min-h-8 items-center justify-between gap-3 border-b border-[var(--color-outline-variant)]/35 bg-[var(--color-surface-container)] px-3 text-[11px] text-[var(--color-text-tertiary)]">
        <span className="min-w-0 truncate font-[var(--font-mono)]">{filePath}</span>
        <span className="shrink-0 uppercase tracking-[0.14em]">{languageLabel} · {lineCount} lines</span>
      </div>
      <pre
        ref={scrollRef}
        className="m-0 max-h-[420px] overflow-auto bg-[var(--color-code-bg)] px-3 py-2 font-[var(--font-mono)] text-[12px] leading-[1.35] text-[var(--color-code-fg)]"
      >
        <code className="whitespace-pre-wrap break-words">{code}</code>
      </pre>
    </div>
  )
}

function normalizeStreamingToolName(toolName: string): string {
  switch (toolName) {
    case 'Write':
      return 'write_file'
    case 'Edit':
      return 'edit_file'
    default:
      return toolName
  }
}

function getStatusLabel(args: {
  chatState: string
  statusVerb: string
  activeToolName: string
  streamingToolInput: string
  t: ReturnType<typeof useTranslation>
}): string {
  const explicit = args.statusVerb.trim()
  if (explicit && explicit !== 'Thinking') return explicit

  if (args.chatState === 'permission_pending') {
    return args.t('agentStatus.waitingApproval')
  }

  if (args.chatState === 'tool_executing') {
    const toolName = args.activeToolName || extractToolNameFromInput(args.streamingToolInput)
    return getFriendlyToolStatus(toolName || 'tool', args.t)
  }

  if (args.chatState === 'streaming') return args.t('agentStatus.writing')
  return args.t('agentStatus.thinking')
}

function getFriendlyToolStatus(toolName: string, t: ReturnType<typeof useTranslation>): string {
  const known: Record<string, string> = {
    Write: t('agentStatus.writingFile'),
    write_file: t('agentStatus.writingFile'),
    Edit: t('agentStatus.editingFile'),
    edit_file: t('agentStatus.editingFile'),
    Read: t('agentStatus.readingFile'),
    read_file: t('agentStatus.readingFile'),
    Bash: t('agentStatus.runningCommand'),
    run_command: t('agentStatus.runningCommand'),
    apply_patch: t('agentStatus.applyingChanges'),
    TodoWrite: t('agentStatus.updatingTasks'),
  }
  return known[toolName] ?? t('agentStatus.usingTool', { toolName: formatToolName(toolName, t) })
}

function extractToolNameFromInput(value: string): string {
  if (!value.trim()) return ''
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>
    return typeof parsed.tool === 'string' ? parsed.tool : ''
  } catch {
    return ''
  }
}

function formatToolName(toolName: string, t: ReturnType<typeof useTranslation>): string {
  const known: Record<string, string> = {
    get_current_time: t('toolName.time'),
    calculate: t('toolName.calculator'),
    get_weather: t('toolName.weather'),
    web_search: t('toolName.webSearch'),
    web_fetch: t('toolName.webFetch'),
    read_file: t('toolName.readFile'),
    list_files: t('toolName.listFiles'),
    search_text: t('toolName.search'),
    write_file: t('toolName.writeFile'),
    edit_file: t('toolName.editFile'),
    apply_patch: t('toolName.patch'),
    run_command: t('toolName.shell'),
  }
  return known[toolName] ?? toolName
}
