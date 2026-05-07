import { useRef, useEffect, useMemo, useState, memo, type CSSProperties, type ReactNode } from 'react'
import { RotateCcw } from 'lucide-react'
import { useChatStore } from '../../stores/chatStore'
import { useTabStore } from '../../stores/tabStore'
import { useUIStore } from '../../stores/uiStore'
import { useTranslation } from '../../i18n'
import type { TranslationKey } from '../../i18n/locales/en'
import { sessionsApi, type SessionRewindResponse } from '../../api/sessions'
import { UserMessage } from './UserMessage'
import { AssistantMessage } from './AssistantMessage'
import { ThinkingBlock } from './ThinkingBlock'
import { ToolCallBlock } from './ToolCallBlock'
import { ToolCallGroup } from './ToolCallGroup'
import { ToolResultBlock } from './ToolResultBlock'
import { PermissionDialog } from './PermissionDialog'
import { AskUserQuestion } from './AskUserQuestion'
import { StreamingIndicator } from './StreamingIndicator'
import { InlineTaskSummary } from './InlineTaskSummary'
import { sanitizeAssistantText } from './sanitizeAssistantText'
import { DocumentArtifactCard } from './DocumentArtifactCard'
import { Modal } from '../shared/Modal'
import { Button } from '../shared/Button'
import type { AgentTaskNotification, DocumentArtifactMetadata, UIMessage } from '../../types/chat'

type ToolCall = Extract<UIMessage, { type: 'tool_use' }>
type ToolResult = Extract<UIMessage, { type: 'tool_result' }>
type UserTextMessage = Extract<UIMessage, { type: 'user_text' }>

type TurnFileChange = {
  id: string
  toolUseId: string
  path: string
  operation: 'create' | 'modify' | 'delete'
  additions: number
  deletions: number
  forwardPatch: string
  reversePatch: string
}

type RenderItem =
  | { kind: 'tool_group'; toolCalls: ToolCall[]; id: string }
  | { kind: 'message'; message: UIMessage; hideDocumentArtifactHints?: boolean }

type DisplayItem =
  | RenderItem
  | { kind: 'process_group'; id: string; items: RenderItem[] }
  | { kind: 'change_summary'; id: string; changes: TurnFileChange[] }
  | { kind: 'document_artifact'; id: string; document: DocumentArtifactMetadata }

type DiffLineType = 'add' | 'remove' | 'meta' | 'normal'

type DiffPreviewLine = {
  raw: string
  code: string
  marker: string
  type: DiffLineType
  displayNumber?: number
}

type DiffRenderRow =
  | { kind: 'line'; index: number; line: DiffPreviewLine }
  | { kind: 'collapse'; key: string; count: number }

type RenderModel = {
  renderItems: RenderItem[]
  toolResultMap: Map<string, ToolResult>
  childToolCallsByParent: Map<string, ToolCall[]>
}

const PROVIDER_ERROR_CODES = new Set([
  'INVALID_MODEL_ID',
  'PROVIDER_REQUEST_FAILED',
  'PROVIDER_NOT_CONFIGURED',
  'PROVIDER_AUTH_FAILED',
  'API_TIMEOUT',
])
const DIFF_CONTEXT_COLLAPSE_THRESHOLD = 8
const DIFF_CONTEXT_EDGE_LINES = 3

function appendChildToolCall(
  childToolCallsByParent: Map<string, ToolCall[]>,
  parentToolUseId: string,
  toolCall: ToolCall,
) {
  const siblings = childToolCallsByParent.get(parentToolUseId)
  if (siblings) {
    siblings.push(toolCall)
  } else {
    childToolCallsByParent.set(parentToolUseId, [toolCall])
  }
}

export function buildRenderModel(messages: UIMessage[]): RenderModel {
  const items: RenderItem[] = []
  const toolResultMap = new Map<string, ToolResult>()
  const childToolCallsByParent = new Map<string, ToolCall[]>()
  const toolUseIds = new Set<string>()
  let pendingToolCalls: ToolCall[] = []
  const inlineParentToolUseIds = new Set<string>()

  const flushGroup = (resetInlineParents = false) => {
    if (pendingToolCalls.length > 0) {
      items.push({
        kind: 'tool_group',
        toolCalls: [...pendingToolCalls],
        id: `group-${pendingToolCalls[0]!.id}`,
      })
      for (const toolCall of pendingToolCalls) {
        inlineParentToolUseIds.add(toolCall.toolUseId)
      }
      pendingToolCalls = []
    }

    if (resetInlineParents) {
      inlineParentToolUseIds.clear()
    }
  }

  for (const msg of messages) {
    if (msg.type === 'tool_use') {
      toolUseIds.add(msg.toolUseId)
    }
    if (msg.type === 'tool_result') {
      toolResultMap.set(msg.toolUseId, msg)
    }
  }

  for (const msg of messages) {
    if (msg.type === 'tool_result' && toolUseIds.has(msg.toolUseId)) {
      continue
    }

    if (msg.type === 'tool_use') {
      const parentIsPending = msg.parentToolUseId
        ? pendingToolCalls.some((toolCall) => toolCall.toolUseId === msg.parentToolUseId)
        : false

      if (msg.parentToolUseId && (inlineParentToolUseIds.has(msg.parentToolUseId) || parentIsPending)) {
        flushGroup()
        appendChildToolCall(childToolCallsByParent, msg.parentToolUseId, msg)
        inlineParentToolUseIds.add(msg.toolUseId)
        continue
      }
      if (msg.toolName === 'AskUserQuestion') {
        flushGroup(true)
        items.push({ kind: 'message', message: msg })
      } else {
        pendingToolCalls.push(msg)
      }
    } else {
      flushGroup(true)
      items.push({ kind: 'message', message: msg })
    }
  }

  flushGroup()
  return { renderItems: items, toolResultMap, childToolCallsByParent }
}

function isProcessRenderItem(item: RenderItem): boolean {
  return item.kind === 'tool_group' ||
    (item.kind === 'message' && item.message.type === 'thinking')
}

function shouldCollapseProcessGroup(nextItem: RenderItem | undefined, chatState: string): boolean {
  if (chatState !== 'idle') return false
  if (!nextItem) return true
  return nextItem.kind === 'message' && (
    nextItem.message.type === 'user_text' ||
    nextItem.message.type === 'assistant_text' ||
    nextItem.message.type === 'error' ||
    nextItem.message.type === 'task_summary' ||
    nextItem.message.type === 'system'
  )
}

function hasLaterProcessBeforeNextUser(renderItems: RenderItem[], startIndex: number): boolean {
  for (let index = startIndex; index < renderItems.length; index += 1) {
    const item = renderItems[index]
    if (!item) continue
    if (item.kind === 'message' && item.message.type === 'user_text') return false
    if (isProcessRenderItem(item)) return true
  }
  return false
}

export function buildDisplayItems(
  renderItems: RenderItem[],
  chatState: string,
  resultMap: Map<string, ToolResult>,
): DisplayItem[] {
  const displayItems: DisplayItem[] = []
  let processItems: RenderItem[] = []
  let turnChanges: TurnFileChange[] = []
  let turnDocuments: DocumentArtifactMetadata[] = []
  let turnDisplayStartIndex = 0

  const flushProcessItems = (nextItem?: RenderItem) => {
    if (processItems.length === 0) return

    if (shouldCollapseProcessGroup(nextItem, chatState)) {
      const first = processItems[0]
      const id = first?.kind === 'tool_group'
        ? first.id
        : first?.message.id ?? 'process'
      displayItems.push({
        kind: 'process_group',
        id: `process-${id}`,
        items: processItems,
      })
    } else {
      displayItems.push(...processItems)
    }

    processItems = []
  }

  const flushTurnChanges = (anchorId: string) => {
    if (turnChanges.length === 0) return
    if (chatState !== 'idle') return
    displayItems.push({
      kind: 'change_summary',
      id: `changes-${anchorId}`,
      changes: mergeTurnFileChanges(turnChanges),
    })
    turnChanges = []
  }

  const markCurrentTurnAssistantTextWithDocumentArtifacts = () => {
    for (const displayItem of displayItems.slice(turnDisplayStartIndex)) {
      if (
        displayItem.kind === 'message' &&
        displayItem.message.type === 'assistant_text'
      ) {
        displayItem.hideDocumentArtifactHints = true
      }
    }
  }

  const flushTurnDocuments = () => {
    if (turnDocuments.length === 0) return
    if (chatState !== 'idle') return
    markCurrentTurnAssistantTextWithDocumentArtifacts()
    for (const document of turnDocuments) {
      displayItems.push({
        kind: 'document_artifact',
        id: `document-${document.id}`,
        document,
      })
    }
    turnDocuments = []
  }

  for (let index = 0; index < renderItems.length; index += 1) {
    const item = renderItems[index]!

    if (item.kind === 'message' && item.message.type === 'user_text') {
      flushProcessItems(item)
      flushTurnChanges(item.message.id)
      flushTurnDocuments()
      displayItems.push(item)
      turnChanges = []
      turnDocuments = []
      turnDisplayStartIndex = displayItems.length
      continue
    }

    if (
      item.kind === 'message' &&
      item.message.type === 'assistant_text' &&
      hasLaterProcessBeforeNextUser(renderItems, index + 1)
    ) {
      processItems.push(item)
      continue
    }

    if (isProcessRenderItem(item)) {
      if (item.kind === 'tool_group') {
        turnChanges.push(...collectTurnFileChanges(item.toolCalls, resultMap))
        turnDocuments.push(...collectTurnDocuments(item.toolCalls, resultMap))
      }
      processItems.push(item)
      continue
    }

    flushProcessItems(item)
    displayItems.push(item)
  }

  flushProcessItems()
  if (chatState === 'idle') {
    flushTurnChanges('tail')
    flushTurnDocuments()
  }
  return displayItems
}

export function MessageList() {
  const t = useTranslation()
  const activeTabId = useTabStore((s) => s.activeTabId)
  const sessionState = useChatStore((s) => activeTabId ? s.sessions[activeTabId] : undefined)
  const loadHistory = useChatStore((s) => s.loadHistory)
  const addToast = useUIStore((s) => s.addToast)
  const messages = sessionState?.messages ?? []
  const chatState = sessionState?.chatState ?? 'idle'
  const streamingText = sessionState?.streamingText ?? ''
  const activeThinkingId = sessionState?.activeThinkingId ?? null
  const agentTaskNotifications = sessionState?.agentTaskNotifications ?? {}
  const bottomRef = useRef<HTMLDivElement>(null)
  const previousMessageCountRef = useRef(messages.length)
  const showActivityIndicator = chatState !== 'idle'
  const [rewindTarget, setRewindTarget] = useState<{
    message: Extract<UIMessage, { type: 'user_text' }>
    userMessageIndex: number
  } | null>(null)
  const [rewindPreview, setRewindPreview] = useState<SessionRewindResponse | null>(null)
  const [rewindError, setRewindError] = useState<string | null>(null)
  const [isLoadingRewindPreview, setIsLoadingRewindPreview] = useState(false)
  const [isExecutingRewind, setIsExecutingRewind] = useState(false)

  useEffect(() => {
    const messageCountChanged = previousMessageCountRef.current !== messages.length
    previousMessageCountRef.current = messages.length
    bottomRef.current?.scrollIntoView?.({
      behavior: messageCountChanged ? 'smooth' : 'auto',
      block: 'end',
    })
  }, [messages.length, streamingText, chatState, activeThinkingId])

  const { toolResultMap, childToolCallsByParent, renderItems } = useMemo(
    () => buildRenderModel(messages),
    [messages],
  )
  const displayItems = useMemo(
    () => buildDisplayItems(renderItems, chatState, toolResultMap),
    [chatState, renderItems, toolResultMap],
  )
  const rewindableUserIndexes = useMemo(() => {
    const indexes = new Map<string, number>()
    let index = 0
    for (const message of messages) {
      if (message.type === 'user_text' && !message.pending) {
        indexes.set(message.id, index)
        index++
      }
    }
    return indexes
  }, [messages])

  useEffect(() => {
    if (!activeTabId || !rewindTarget) return
    let cancelled = false
    setRewindPreview(null)
    setRewindError(null)
    setIsLoadingRewindPreview(true)

    sessionsApi.rewind(activeTabId, {
      targetUserMessageId: rewindTarget.message.id,
      userMessageIndex: rewindTarget.userMessageIndex,
      expectedContent: rewindTarget.message.content,
      dryRun: true,
    }).then((result) => {
      if (!cancelled) setRewindPreview(result)
    }).catch((error) => {
      if (!cancelled) setRewindError(getErrorMessage(error))
    }).finally(() => {
      if (!cancelled) setIsLoadingRewindPreview(false)
    })

    return () => {
      cancelled = true
    }
  }, [activeTabId, rewindTarget])

  const closeRewindModal = () => {
    if (isExecutingRewind) return
    setRewindTarget(null)
    setRewindPreview(null)
    setRewindError(null)
  }

  const executeRewind = async () => {
    if (!activeTabId || !rewindTarget || isExecutingRewind) return
    setIsExecutingRewind(true)
    setRewindError(null)
    try {
      const result = await sessionsApi.rewind(activeTabId, {
        targetUserMessageId: rewindTarget.message.id,
        userMessageIndex: rewindTarget.userMessageIndex,
        expectedContent: rewindTarget.message.content,
      })
      await loadHistory(activeTabId, { force: true })
      addToast({
        type: 'success',
        message: result.code.available
          ? t('chat.rewindSuccessWithCode', { count: result.conversation.messagesRemoved })
          : t('chat.rewindSuccessConversationOnly', { count: result.conversation.messagesRemoved }),
      })
      setRewindTarget(null)
      setRewindPreview(null)
    } catch (error) {
      const message = getErrorMessage(error)
      setRewindError(message)
      addToast({ type: 'error', message })
    } finally {
      setIsExecutingRewind(false)
    }
  }

  const renderConversationItem = (
    item: RenderItem,
    keyOverride?: string,
    options?: { compact?: boolean },
  ) => {
    if (item.kind === 'tool_group') {
      return (
        <ToolCallGroup
          key={keyOverride ?? item.id}
          toolCalls={item.toolCalls}
          resultMap={toolResultMap}
          childToolCallsByParent={childToolCallsByParent}
          agentTaskNotifications={agentTaskNotifications}
          isStreaming={
            chatState === 'tool_executing' &&
            item.toolCalls.some((tc) => !toolResultMap.has(tc.toolUseId))
          }
          compact={options?.compact}
        />
      )
    }

    const msg = item.message
    const rewindableUserIndex = msg.type === 'user_text' && chatState === 'idle'
      ? rewindableUserIndexes.get(msg.id)
      : undefined
    return (
      <MessageBlock
        key={keyOverride ?? msg.id}
        message={msg}
        activeThinkingId={activeThinkingId}
        agentTaskNotifications={agentTaskNotifications}
        compact={options?.compact}
        hideDocumentArtifactHints={item.hideDocumentArtifactHints}
        rewindableUserIndex={rewindableUserIndex}
        onRequestRewind={(message, userMessageIndex) => {
          setRewindTarget({ message, userMessageIndex })
        }}
        toolResult={
          msg.type === 'tool_use'
            ? (() => {
                const r = toolResultMap.get(msg.toolUseId)
                return r ? { content: r.content, isError: r.isError, metadata: r.metadata } : null
              })()
            : null
        }
      />
    )
  }

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
        <div className="mx-auto max-w-[860px]">
          {displayItems.map((item) => {
            if (item.kind === 'process_group') {
              return (
                <ProcessGroup
                  key={item.id}
                  items={item.items}
                  resultMap={toolResultMap}
                >
                  {item.items.map((processItem, index) =>
                    renderConversationItem(processItem, `${item.id}-${index}`, { compact: true }),
                  )}
                </ProcessGroup>
              )
            }

            if (item.kind === 'change_summary') {
              return (
                <ChangeSummaryCard
                  key={item.id}
                  changes={item.changes}
                />
              )
            }

            if (item.kind === 'document_artifact') {
              return (
                <DocumentArtifactCard
                  key={item.id}
                  document={item.document}
                  artifact
                />
              )
            }

            return renderConversationItem(item)
          })}

          {showActivityIndicator && (
            <StreamingIndicator />
          )}

          {streamingText && (
            <AssistantMessage content={streamingText} isStreaming={chatState === 'streaming'} />
          )}

          <div ref={bottomRef} />
        </div>
      </div>
      <Modal
        open={Boolean(rewindTarget)}
        onClose={closeRewindModal}
        title={t('chat.rewindModalTitle')}
        width={540}
        footer={(
          <>
            <Button
              type="button"
              variant="secondary"
              onClick={closeRewindModal}
              disabled={isExecutingRewind}
            >
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              variant="danger"
              onClick={executeRewind}
              loading={isExecutingRewind}
              disabled={isLoadingRewindPreview || Boolean(rewindError)}
              icon={<RotateCcw className="h-4 w-4" aria-hidden="true" />}
            >
              {t('chat.rewindConfirm')}
            </Button>
          </>
        )}
      >
        <RewindPreviewPanel
          targetMessage={rewindTarget?.message ?? null}
          preview={rewindPreview}
          error={rewindError}
          isLoading={isLoadingRewindPreview}
        />
      </Modal>
    </>
  )
}

function ProcessGroup({
  items,
  resultMap,
  children,
}: {
  items: RenderItem[]
  resultMap: Map<string, ToolResult>
  children: ReactNode
}) {
  const t = useTranslation()
  const summary = getProcessGroupSummary(items, t)
  const hasErrors = processGroupHasErrors(items, resultMap)
  const isComplete = processGroupIsComplete(items, resultMap)
  const [expanded, setExpanded] = useState(hasErrors)
  const statusLabel = hasErrors
    ? t('processGroup.failed')
    : isComplete
      ? t('processGroup.completed')
      : t('processGroup.running')

  return (
    <div className="mb-3">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        className="group inline-flex min-h-8 max-w-full items-center gap-2 rounded-md border border-[var(--color-border)]/35 bg-[var(--color-surface-container-lowest)]/72 px-2.5 py-1.5 text-left text-[12px] shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition-colors hover:border-[var(--color-border)]/70 hover:bg-[var(--color-surface-hover)]/55"
      >
        <svg className="h-3.5 w-3.5 shrink-0 text-[var(--color-text-tertiary)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          {expanded ? (<polyline points="18 15 12 9 6 15" />) : (<polyline points="6 9 12 15 18 9" />)}
        </svg>
        <span className="shrink-0 font-medium text-[var(--color-text-secondary)]">
          {t('processGroup.title')}
        </span>
        <span className="min-w-0 truncate text-[11px] text-[var(--color-text-tertiary)]">
          {statusLabel}
          {summary ? ' · ' : ''}
          {summary}
        </span>
        {hasErrors ? (
          <svg className="h-3.5 w-3.5 shrink-0 text-[var(--color-error)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9" /><line x1="15" y1="9" x2="9" y2="15" /><line x1="9" y1="9" x2="15" y2="15" /></svg>
        ) : !isComplete ? (
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-brand)] animate-pulse-dot" />
        ) : (
          null
        )}
      </button>
      {expanded && (
        <div className="ml-4 mt-1.5 max-w-full rounded-lg border border-[var(--color-border)]/35 bg-[var(--color-surface-container-lowest)]/60 p-1">
          {children}
        </div>
      )}
    </div>
  )
}

function getProcessGroupSummary(
  items: RenderItem[],
  t: (key: TranslationKey, params?: Record<string, string | number>) => string,
): string {
  const toolCalls = getProcessToolCalls(items)
  const thinkingCount = items.filter((item) =>
    item.kind === 'message' && item.message.type === 'thinking',
  ).length
  const stepCount = toolCalls.length + thinkingCount
  const primary = toolCalls.length === 1
    ? getProcessToolTitle(toolCalls[0]!, t)
    : summarizeProcessTools(toolCalls, t)
  const stepLabel = stepCount > 0
    ? t('processGroup.stepCount', { count: stepCount })
    : ''

  return [stepLabel, primary].filter(Boolean).join(' · ')
}

function getProcessToolCalls(items: RenderItem[]): ToolCall[] {
  return items.flatMap((item) => item.kind === 'tool_group' ? item.toolCalls : [])
}

function collectTurnFileChanges(
  toolCalls: ToolCall[],
  resultMap: Map<string, ToolResult>,
): TurnFileChange[] {
  const changes: TurnFileChange[] = []
  for (const toolCall of toolCalls) {
    const result = resultMap.get(toolCall.toolUseId)
    if (!result || result.isError) continue

    const patch = result.metadata?.patch
    if (patch?.forwardPatch && patch.reversePatch && Array.isArray(patch.files)) {
      for (const file of patch.files) {
        changes.push({
          id: `${toolCall.toolUseId}:${file.path}`,
          toolUseId: toolCall.toolUseId,
          path: file.path,
          operation: file.operation,
          additions: file.additions,
          deletions: file.deletions,
          forwardPatch: patch.forwardPatch,
          reversePatch: patch.reversePatch,
        })
      }
      continue
    }

    const path = result.metadata?.filePath
    if (path && isWriteTool(toolCall.toolName)) {
      const fallbackPatch = buildFallbackChangePatch(toolCall, path)
      changes.push({
        id: `${toolCall.toolUseId}:${path}`,
        toolUseId: toolCall.toolUseId,
        path,
        operation: fallbackPatch.operation,
        additions: result.metadata?.additions ?? result.metadata?.lines ?? 0,
        deletions: result.metadata?.deletions ?? 0,
        forwardPatch: fallbackPatch.forwardPatch,
        reversePatch: fallbackPatch.reversePatch,
      })
      continue
    }

    const files = Array.isArray(result.metadata?.files) ? result.metadata.files : []
    if (files.length > 0 && isWriteTool(toolCall.toolName)) {
      for (const filePath of files) {
        if (typeof filePath !== 'string' || !filePath.trim()) continue
        const fallbackPatch = buildFallbackChangePatch(toolCall, filePath)
        changes.push({
          id: `${toolCall.toolUseId}:${filePath}`,
          toolUseId: toolCall.toolUseId,
          path: filePath,
          operation: fallbackPatch.operation,
          additions: result.metadata?.additions ?? 0,
          deletions: result.metadata?.deletions ?? 0,
          forwardPatch: fallbackPatch.forwardPatch,
          reversePatch: fallbackPatch.reversePatch,
        })
      }
    }
  }
  return mergeTurnFileChanges(changes)
}

function collectTurnDocuments(
  toolCalls: ToolCall[],
  resultMap: Map<string, ToolResult>,
): DocumentArtifactMetadata[] {
  const documents: DocumentArtifactMetadata[] = []
  const seen = new Set<string>()
  for (const toolCall of toolCalls) {
    if (toolCall.toolName !== 'write_document') continue
    const result = resultMap.get(toolCall.toolUseId)
    const document = result && !result.isError ? result.metadata?.document : null
    if (!document || seen.has(document.id)) continue
    seen.add(document.id)
    documents.push(document)
  }
  return documents
}

function isWriteTool(toolName: string): boolean {
  return toolName === 'Write' ||
    toolName === 'write_file' ||
    toolName === 'Edit' ||
    toolName === 'edit_file' ||
    toolName === 'apply_patch'
}

function buildFallbackChangePatch(
  toolCall: ToolCall,
  fallbackPath: string,
): { operation: TurnFileChange['operation']; forwardPatch: string; reversePatch: string } {
  const input = toolCall.input && typeof toolCall.input === 'object'
    ? toolCall.input as Record<string, unknown>
    : {}
  const path = getInputFilePath(input) || fallbackPath

  if (toolCall.toolName === 'apply_patch' && typeof input.patch === 'string') {
    return {
      operation: 'modify',
      forwardPatch: input.patch,
      reversePatch: '',
    }
  }

  const writeContent = getInputString(input, ['content', 'text', 'new_content', 'newContent'])
  if ((toolCall.toolName === 'Write' || toolCall.toolName === 'write_file') && writeContent !== undefined) {
    return {
      operation: 'create',
      forwardPatch: buildWholeFileDisplayPatch({
        oldPath: null,
        oldContent: null,
        newPath: path,
        newContent: writeContent,
      }),
      reversePatch: buildWholeFileDisplayPatch({
        oldPath: path,
        oldContent: writeContent,
        newPath: null,
        newContent: null,
      }),
    }
  }

  const oldString = getInputString(input, ['old_string', 'oldString', 'old'])
  const newString = getInputString(input, ['new_string', 'newString', 'new'])
  if (
    (toolCall.toolName === 'Edit' || toolCall.toolName === 'edit_file') &&
    oldString !== undefined &&
    newString !== undefined
  ) {
    return {
      operation: 'modify',
      forwardPatch: buildReplacementDisplayPatch(path, oldString, newString),
      reversePatch: buildReplacementDisplayPatch(path, newString, oldString),
    }
  }

  return { operation: 'modify', forwardPatch: '', reversePatch: '' }
}

function getInputFilePath(input: Record<string, unknown>): string {
  const value = input.file_path ?? input.filePath ?? input.path
  if (typeof value === 'string') return value
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    if (typeof record.path === 'string') return record.path
    if (typeof record.file_path === 'string') return record.file_path
  }
  return ''
}

function getInputString(input: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = input[key]
    if (typeof value === 'string') return value
    if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>
      if (typeof record.value === 'string') return record.value
      if (typeof record.text === 'string') return record.text
    }
  }
  return undefined
}

function buildReplacementDisplayPatch(path: string, oldString: string, newString: string): string {
  const oldLines = splitDisplayPatchLines(oldString)
  const newLines = splitDisplayPatchLines(newString)
  const oldStart = oldLines.length > 0 ? 1 : 0
  const newStart = newLines.length > 0 ? 1 : 0
  return [
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${oldStart},${oldLines.length} +${newStart},${newLines.length} @@`,
    ...oldLines.map((line) => `-${line}`),
    ...newLines.map((line) => `+${line}`),
    '',
  ].join('\n')
}

function buildWholeFileDisplayPatch(args: {
  oldPath: string | null
  oldContent: string | null
  newPath: string | null
  newContent: string | null
}): string {
  const oldLines = splitDisplayPatchLines(args.oldContent ?? '')
  const newLines = splitDisplayPatchLines(args.newContent ?? '')
  const oldStart = oldLines.length > 0 ? 1 : 0
  const newStart = newLines.length > 0 ? 1 : 0
  return [
    `--- ${args.oldPath === null ? '/dev/null' : `a/${args.oldPath}`}`,
    `+++ ${args.newPath === null ? '/dev/null' : `b/${args.newPath}`}`,
    `@@ -${oldStart},${oldLines.length} +${newStart},${newLines.length} @@`,
    ...oldLines.map((line) => `-${line}`),
    ...newLines.map((line) => `+${line}`),
    '',
  ].join('\n')
}

function splitDisplayPatchLines(value: string): string[] {
  if (!value) return []
  const normalized = value.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  return normalized.endsWith('\n')
    ? normalized.slice(0, -1).split('\n')
    : normalized.split('\n')
}

function mergeTurnFileChanges(changes: TurnFileChange[]): TurnFileChange[] {
  const byPath = new Map<string, TurnFileChange>()
  for (const change of changes) {
    const existing = byPath.get(change.path)
    if (!existing) {
      byPath.set(change.path, change)
      continue
    }
    byPath.set(change.path, {
      ...existing,
      operation: existing.operation === 'create' ? 'create' : change.operation,
      additions: existing.additions + change.additions,
      deletions: existing.deletions + change.deletions,
      forwardPatch: [existing.forwardPatch, change.forwardPatch].filter(Boolean).join('\n'),
      reversePatch: [change.reversePatch, existing.reversePatch].filter(Boolean).join('\n'),
    })
  }
  return [...byPath.values()]
}

function processGroupHasErrors(items: RenderItem[], resultMap: Map<string, ToolResult>): boolean {
  return getProcessToolCalls(items).some((toolCall) => resultMap.get(toolCall.toolUseId)?.isError)
}

function processGroupIsComplete(items: RenderItem[], resultMap: Map<string, ToolResult>): boolean {
  const toolCalls = getProcessToolCalls(items)
  return toolCalls.length === 0 || toolCalls.every((toolCall) => resultMap.has(toolCall.toolUseId))
}

function summarizeProcessTools(
  toolCalls: ToolCall[],
  t: (key: TranslationKey, params?: Record<string, string | number>) => string,
): string {
  if (toolCalls.length === 0) return ''

  const counts = new Map<string, number>()
  for (const toolCall of toolCalls) {
    const bucket = getProcessToolBucket(toolCall.toolName)
    counts.set(bucket, (counts.get(bucket) ?? 0) + 1)
  }

  const labels: string[] = []
  for (const [bucket, count] of counts) {
    labels.push(getProcessBucketLabel(bucket, count, t))
  }
  return labels.slice(0, 3).join(' · ')
}

function getProcessToolBucket(toolName: string): string {
  if (toolName === 'Write' || toolName === 'write_file') return 'write'
  if (toolName === 'Edit' || toolName === 'edit_file' || toolName === 'apply_patch') return 'edit'
  if (toolName === 'Read' || toolName === 'read_file') return 'read'
  if (toolName === 'Bash' || toolName === 'run_command') return 'command'
  if (toolName === 'Grep' || toolName === 'search_text' || toolName === 'Glob' || toolName === 'list_files') return 'search'
  if (toolName === 'TodoWrite' || toolName === 'TaskCreate' || toolName === 'TaskUpdate') return 'task'
  if (toolName === 'Agent' || toolName === 'agent') return 'agent'
  return 'tool'
}

function getProcessBucketLabel(
  bucket: string,
  count: number,
  t: (key: TranslationKey, params?: Record<string, string | number>) => string,
): string {
  switch (bucket) {
    case 'write':
      return t('processGroup.wroteFiles', { count })
    case 'edit':
      return t('processGroup.changedFiles', { count })
    case 'read':
      return t('processGroup.readFiles', { count })
    case 'command':
      return t('processGroup.ranCommands', { count })
    case 'search':
      return t('processGroup.searched', { count })
    case 'task':
      return t('processGroup.updatedTasks', { count })
    case 'agent':
      return t('processGroup.usedAgents', { count })
    default:
      return t('processGroup.toolCount', { count })
  }
}

function getProcessToolTitle(
  toolCall: ToolCall,
  t: (key: TranslationKey, params?: Record<string, string | number>) => string,
): string {
  const input = toolCall.input && typeof toolCall.input === 'object'
    ? toolCall.input as Record<string, unknown>
    : {}
  const target = getToolTarget(input)

  switch (toolCall.toolName) {
    case 'Write':
    case 'write_file':
      return target ? t('processGroup.writeTarget', { target }) : t('toolName.writeFile')
    case 'Edit':
    case 'edit_file':
    case 'apply_patch':
      return target ? t('processGroup.editTarget', { target }) : t('toolName.editFile')
    case 'Read':
    case 'read_file':
      return target ? t('processGroup.readTarget', { target }) : t('toolName.readFile')
    case 'Bash':
    case 'run_command':
      return typeof input.description === 'string' && input.description.trim()
        ? input.description.trim()
        : t('toolName.shell')
    case 'TodoWrite':
    case 'TaskCreate':
    case 'TaskUpdate':
      return t('processGroup.updateTasks')
    case 'Grep':
    case 'search_text':
      return typeof input.pattern === 'string' && input.pattern.trim()
        ? t('processGroup.searchTarget', { target: input.pattern.trim() })
        : t('toolName.search')
    case 'Glob':
    case 'list_files':
      return typeof input.pattern === 'string' && input.pattern.trim()
        ? t('processGroup.searchTarget', { target: input.pattern.trim() })
        : t('toolName.listFiles')
    default:
      return toolCall.toolName
  }
}

function getToolTarget(input: Record<string, unknown>): string {
  const path = typeof input.file_path === 'string'
    ? input.file_path
    : typeof input.path === 'string'
      ? input.path
      : ''
  if (!path) return ''
  return path.split(/[\\/]/).filter(Boolean).pop() || path
}

function RewindPreviewPanel({
  targetMessage,
  preview,
  error,
  isLoading,
}: {
  targetMessage: UserTextMessage | null
  preview: SessionRewindResponse | null
  error: string | null
  isLoading: boolean
}) {
  const t = useTranslation()
  const targetContent = targetMessage?.content.trim()
  const files = preview?.code.filesChanged ?? []
  const visibleFiles = files.slice(0, 5)
  const hiddenFileCount = Math.max(0, files.length - visibleFiles.length)

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-[var(--color-border)]/55 bg-[var(--color-surface-container-lowest)] px-4 py-3">
        <div className="mb-2 text-[12px] font-medium text-[var(--color-text-tertiary)]">
          {t('chat.rewindPromptLabel')}
        </div>
        <div className="max-h-28 overflow-auto whitespace-pre-wrap break-words text-[13px] leading-5 text-[var(--color-text-primary)]">
          {targetContent || t('chat.rewindAttachmentOnly')}
        </div>
      </div>

      {isLoading && (
        <div className="rounded-lg border border-[var(--color-border)]/50 bg-[var(--color-surface-container-low)] px-4 py-4 text-sm text-[var(--color-text-secondary)]">
          {t('chat.rewindLoading')}
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-[var(--color-error)]/25 bg-[var(--color-error-container)]/28 px-4 py-3 text-sm leading-5 text-[var(--color-error)]">
          {error}
        </div>
      )}

      {preview && !isLoading && !error && (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-lg border border-[var(--color-border)]/55 bg-[var(--color-surface-container-lowest)] px-4 py-3">
            <div className="mb-1 text-[13px] font-semibold text-[var(--color-text-primary)]">
              {t('chat.rewindConversationCardTitle')}
            </div>
            <div className="text-[12px] leading-5 text-[var(--color-text-secondary)]">
              {t('chat.rewindConversationCardBody', {
                count: preview.conversation.messagesRemoved,
              })}
            </div>
          </div>

          <div className="rounded-lg border border-[var(--color-border)]/55 bg-[var(--color-surface-container-lowest)] px-4 py-3">
            <div className="mb-1 text-[13px] font-semibold text-[var(--color-text-primary)]">
              {t('chat.rewindCodeCardTitle')}
            </div>
            {preview.code.available ? (
              <div className="space-y-1 text-[12px] leading-5 text-[var(--color-text-secondary)]">
                <div>{t('chat.rewindCodeFiles', { count: files.length })}</div>
                <div className="flex flex-wrap gap-x-3 gap-y-1">
                  <span className="text-[var(--color-diff-added-text)]">
                    {t('chat.rewindCodeInsertions', { count: preview.code.insertions })}
                  </span>
                  <span className="text-[var(--color-diff-removed-text)]">
                    {t('chat.rewindCodeDeletions', { count: preview.code.deletions })}
                  </span>
                </div>
              </div>
            ) : (
              <div className="text-[12px] leading-5 text-[var(--color-text-secondary)]">
                {preview.code.reason || t('chat.rewindCodeUnavailable')}
              </div>
            )}
          </div>

          {files.length > 0 && (
            <div className="sm:col-span-2 rounded-lg border border-[var(--color-border)]/55 bg-[var(--color-surface-container-lowest)] px-4 py-3">
              <div className="mb-2 text-[12px] font-medium text-[var(--color-text-tertiary)]">
                {t('chat.rewindFilesLabel')}
              </div>
              <div className="space-y-1.5">
                {visibleFiles.map((file) => (
                  <div
                    key={file}
                    className="truncate font-[var(--font-mono)] text-[12px] text-[var(--color-text-secondary)]"
                    title={file}
                  >
                    {file}
                  </div>
                ))}
                {hiddenFileCount > 0 && (
                  <div className="text-[12px] text-[var(--color-text-tertiary)]">
                    {t('chat.rewindFilesMore', { count: hiddenFileCount })}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export const MessageBlock = memo(function MessageBlock({
  message,
  activeThinkingId,
  agentTaskNotifications,
  toolResult,
  compact = false,
  hideDocumentArtifactHints = false,
  rewindableUserIndex,
  onRequestRewind,
}: {
  message: UIMessage
  activeThinkingId: string | null
  agentTaskNotifications: Record<string, AgentTaskNotification>
  toolResult?: { content: unknown; isError: boolean; metadata?: ToolResult['metadata'] } | null
  compact?: boolean
  hideDocumentArtifactHints?: boolean
  rewindableUserIndex?: number
  onRequestRewind?: (message: UserTextMessage, userMessageIndex: number) => void
}) {
  const t = useTranslation()

  switch (message.type) {
    case 'user_text':
      return (
        <UserMessage
          content={message.content}
          attachments={message.attachments}
          onRewind={
            !compact && typeof rewindableUserIndex === 'number' && onRequestRewind
              ? () => onRequestRewind(message, rewindableUserIndex)
              : undefined
          }
          rewindLabel={t('chat.rewindAction')}
        />
      )
    case 'assistant_text':
      if (compact) {
        return <ProcessNote content={message.content} />
      }
      return (
        <AssistantMessage
          content={message.content}
          hideDocumentArtifactHints={hideDocumentArtifactHints}
        />
      )
    case 'thinking':
      return <ThinkingBlock content={message.content} isActive={message.id === activeThinkingId} compact={compact} />
    case 'tool_use':
      if (message.toolName === 'AskUserQuestion') {
        return (
          <AskUserQuestion
            toolUseId={message.toolUseId}
            input={message.input}
            result={toolResult?.content}
          />
        )
      }
      return (
        <ToolCallBlock
          toolName={message.toolName}
          input={message.input}
          result={toolResult}
          compact={compact}
          agentTaskNotification={
            isAgentToolName(message.toolName)
              ? agentTaskNotifications[message.toolUseId]
              : undefined
          }
        />
      )
    case 'tool_result':
      return (
        <ToolResultBlock
          content={message.content}
          isError={message.isError}
          standalone
        />
      )
    case 'permission_request':
      return (
        <PermissionDialog
          requestId={message.requestId}
          toolName={message.toolName}
          input={message.input}
          description={message.description}
        />
      )
    case 'error': {
      const normalizedCode = normalizeErrorCode(message.code, message.message)
      const errorKey = normalizedCode ? `error.${normalizedCode}` as TranslationKey : null
      const errorText = errorKey ? t(errorKey) : null
      const displayMessage = (errorText && errorText !== errorKey) ? errorText : message.message
      const rawDetail = message.detail ?? message.message
      const showRawDetail = message.detail
        ? rawDetail.trim() !== '' && rawDetail.trim() !== displayMessage
        : shouldShowRawErrorDetail(
            normalizedCode,
            rawDetail,
            displayMessage,
          )
      return (
        <div
          role="alert"
          className="mb-4 flex items-start gap-3 rounded-lg border border-[var(--color-error)]/20 bg-[var(--color-error-container)]/28 px-4 py-3 text-sm text-[var(--color-error)]"
        >
          <span
            className="material-symbols-outlined mt-0.5 text-[18px]"
            aria-hidden="true"
          >
            error
          </span>
          <div className="min-w-0 flex-1">
            <div className="font-semibold leading-6">{displayMessage}</div>
            {showRawDetail && (
              <div className="mt-1 whitespace-pre-wrap break-words text-xs leading-5 text-[var(--color-on-error-container)]/85">
                {rawDetail}
              </div>
            )}
          </div>
        </div>
      )
    }
    case 'task_summary':
      return <InlineTaskSummary tasks={message.tasks} />
    case 'system':
      return (
        <div className="mb-3 text-center text-xs text-[var(--color-text-tertiary)]">
          {message.content}
        </div>
      )
  }
})

function ProcessNote({ content }: { content: string }) {
  const displayContent = sanitizeAssistantText(content)
  if (!displayContent) return null

  return (
    <div className="flex min-h-7 w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-[12px] text-[var(--color-text-tertiary)]">
      <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-text-tertiary)]/55" />
      <div className="min-w-0 flex-1 whitespace-pre-wrap break-words leading-5">
        {displayContent}
      </div>
    </div>
  )
}

function ChangeSummaryCard({ changes }: { changes: TurnFileChange[] }) {
  const t = useTranslation()
  const activeSessionId = useTabStore((s) => s.activeTabId)
  const chatState = useChatStore((s) => activeSessionId ? s.sessions[activeSessionId]?.chatState : undefined)
  const rollbackPatch = useChatStore((s) => s.rollbackPatch)
  const totalAdditions = changes.reduce((sum, change) => sum + change.additions, 0)
  const totalDeletions = changes.reduce((sum, change) => sum + change.deletions, 0)
  const allChangesRollbackable = changes.every((change) => change.reversePatch.trim())
  const reversePatch = changes
    .map((change) => change.reversePatch)
    .filter(Boolean)
    .reverse()
    .join('\n')
  const canRollback = Boolean(activeSessionId && allChangesRollbackable && reversePatch.trim())
  const rollbackDisabled = !canRollback ||
    chatState === 'thinking' ||
    chatState === 'streaming' ||
    chatState === 'tool_executing' ||
    chatState === 'permission_pending'

  const handleRollback = () => {
    if (!activeSessionId || !reversePatch.trim() || rollbackDisabled) return
    rollbackPatch(activeSessionId, `turn-${changes.map((change) => change.toolUseId).join('-')}`, reversePatch)
  }

  return (
    <div className="mb-6 mt-2 overflow-hidden rounded-lg border border-[var(--color-border)]/50 bg-[var(--color-surface-container-lowest)] shadow-[0_8px_24px_rgba(15,23,42,0.035)]">
      <div className="flex min-h-11 items-center gap-3 bg-[var(--color-surface-container-low)]/62 px-3 py-2 text-[12px]">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="shrink-0 font-medium text-[var(--color-text-secondary)]">
            {t('changes.title', { count: changes.length })}
          </span>
          <span className="shrink-0 text-[var(--color-diff-added-text)]">+{totalAdditions}</span>
          <span className="shrink-0 text-[var(--color-diff-removed-text)]">-{totalDeletions}</span>
        </div>
        {canRollback && (
          <button
            type="button"
            onClick={handleRollback}
            disabled={rollbackDisabled}
            className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-[var(--color-border)]/55 px-2 text-[11px] font-medium text-[var(--color-text-tertiary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            {t('changes.rollback')}
          </button>
        )}
      </div>

      <div className="divide-y divide-[var(--color-border)]/35">
        {changes.map((change) => (
          <ChangeSummaryRow
            key={change.id}
            change={change}
          />
        ))}
      </div>
    </div>
  )
}

function ChangeSummaryRow({
  change,
}: {
  change: TurnFileChange
}) {
  const t = useTranslation()
  const [open, setOpen] = useState(false)
  const isOpen = open
  const patch = getSingleFilePatch(change.forwardPatch, change.path) || change.forwardPatch

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-9 w-full items-center gap-3 px-3 py-2 text-left text-[12px] transition-colors hover:bg-[var(--color-surface-hover)]/45"
      >
        <span className="material-symbols-outlined shrink-0 text-[16px] text-[var(--color-text-tertiary)]" aria-hidden="true">
          {getChangeIcon(change.path)}
        </span>
        <span className="min-w-0 flex-1 truncate font-[var(--font-mono)] text-[var(--color-text-secondary)]">
          {change.path}
        </span>
        <span className="shrink-0 text-[11px] text-[var(--color-diff-added-text)]">+{change.additions}</span>
        <span className="shrink-0 text-[11px] text-[var(--color-diff-removed-text)]">-{change.deletions}</span>
        <svg className="h-3.5 w-3.5 shrink-0 text-[var(--color-text-tertiary)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          {isOpen ? (<polyline points="18 15 12 9 6 15" />) : (<polyline points="6 9 12 15 18 9" />)}
        </svg>
      </button>
      {isOpen && patch && (
        <div className="px-3 pb-3">
          <ReviewDiffPreview code={patch} path={change.path} />
        </div>
      )}
      {isOpen && !patch && (
        <div className="px-3 pb-3">
          <div className="rounded-lg border border-dashed border-[var(--color-border)]/60 bg-[var(--color-surface-container-low)] px-3 py-4 text-[12px] text-[var(--color-text-tertiary)]">
            {t('changes.noDiff')}
          </div>
        </div>
      )}
    </div>
  )
}

function ReviewDiffPreview({ code, path }: { code: string; path: string }) {
  const t = useTranslation()
  const lines = useMemo(() => parseDiffPreviewLines(code), [code])
  const [expandedContext, setExpandedContext] = useState<Set<string>>(() => new Set())
  const rows = useMemo(
    () => buildDiffRenderRows(lines, expandedContext),
    [expandedContext, lines],
  )

  useEffect(() => {
    setExpandedContext(new Set())
  }, [code])

  if (rows.length === 0) {
    return (
      <div className="rounded-lg border border-[var(--color-border)]/45 bg-[var(--color-surface-container-low)] px-3 py-4 text-[12px] text-[var(--color-text-tertiary)]">
        {t('changes.noVisibleChanges')}
      </div>
    )
  }

  return (
    <div className="overflow-hidden rounded-lg border border-[var(--color-border)]/45 bg-[var(--color-code-bg)]">
      <div className="flex min-h-8 items-center justify-between gap-3 border-b border-[var(--color-border)]/35 bg-[var(--color-surface-container-low)] px-3 text-[11px] text-[var(--color-text-tertiary)]">
        <span className="min-w-0 truncate font-[var(--font-mono)]">{path}</span>
        <span className="shrink-0">{t('changes.lineCount', { count: rows.length })}</span>
      </div>
      <pre className="m-0 max-h-[460px] min-w-full overflow-auto bg-[var(--color-code-bg)] py-2 font-[var(--font-mono)] text-[12px] leading-5 text-[var(--color-code-fg)]">
        {rows.map((row) => {
          if (row.kind === 'collapse') {
            return (
              <div
                key={`collapse-${row.key}`}
                className="grid grid-cols-[38px_22px_minmax(0,1fr)] gap-2 px-3 py-1"
                style={{
                  background: 'var(--color-diff-highlight-bg)',
                  boxShadow: 'inset 3px 0 0 var(--color-diff-highlight-gutter)',
                }}
              >
                <span />
                <button
                  type="button"
                  onClick={() => {
                    setExpandedContext((value) => {
                      const next = new Set(value)
                      next.add(row.key)
                      return next
                    })
                  }}
                  className="col-span-2 flex h-7 items-center gap-2 rounded-md px-2 text-[12px] text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]"
                  title={t('changes.unchangedLines', { count: row.count })}
                >
                  <svg className="h-3.5 w-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="6 9 12 15 18 9" />
                  </svg>
                  <span>{t('changes.unchangedLines', { count: row.count })}</span>
                </button>
              </div>
            )
          }

          const { index, line } = row
          return (
            <div
              key={index}
              className={`grid grid-cols-[38px_22px_minmax(0,1fr)] gap-2 px-3 ${
                line.type === 'meta' ? 'text-[var(--color-diff-title-color)]' : ''
              }`}
              style={getDiffLineStyle(line.type)}
            >
              <span className="select-none text-right text-[var(--color-text-tertiary)]">
                {line.displayNumber ?? ''}
              </span>
              <span className={`select-none font-semibold ${getDiffMarkerClass(line.type)}`}>
                {line.marker || ' '}
              </span>
              <code className="min-w-0 whitespace-pre-wrap break-words">
                {line.type === 'meta' ? line.raw : line.code || ' '}
              </code>
            </div>
          )
        })}
      </pre>
    </div>
  )
}

function getSingleFilePatch(patch: string, filePath: string): string {
  if (!patch.trim()) return ''
  const lines = patch.split('\n')
  const sections: string[][] = []
  let current: string[] = []
  for (const line of lines) {
    if (line.startsWith('--- ') && current.length > 0) {
      sections.push(current)
      current = [line]
    } else {
      current.push(line)
    }
  }
  if (current.length > 0) sections.push(current)
  const match = sections.find((section) =>
    section.some((line) => line === `--- a/${filePath}` || line === `+++ b/${filePath}`),
  )
  return match?.join('\n') ?? ''
}

function parseDiffPreviewLines(diff: string): DiffPreviewLine[] {
  const rawLines = diff.split('\n')
  let oldLine: number | null = null
  let newLine: number | null = null

  return rawLines.map((raw, index) => {
    const type = getDiffLineType(raw)
    const marker = type === 'add' ? '+' : type === 'remove' ? '-' : ''
    const code = shouldStripDiffMarker(raw, type) ? raw.slice(1) : raw
    const isTrailingSplitLine = raw === '' && index === rawLines.length - 1

    if (raw.startsWith('@@')) {
      const hunk = raw.match(/^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/)
      oldLine = hunk ? Number(hunk[1]) : null
      newLine = hunk ? Number(hunk[2]) : null
      return { raw, code, marker, type }
    }

    if (isTrailingSplitLine) {
      return { raw, code, marker, type }
    }

    if (type === 'add') {
      const displayNumber = newLine ?? undefined
      if (newLine !== null) newLine += 1
      return { raw, code, marker, type, displayNumber }
    }

    if (type === 'remove') {
      const displayNumber = oldLine ?? undefined
      if (oldLine !== null) oldLine += 1
      return { raw, code, marker, type, displayNumber }
    }

    if (type === 'normal') {
      const displayNumber = newLine ?? oldLine ?? undefined
      if (oldLine !== null) oldLine += 1
      if (newLine !== null) newLine += 1
      return { raw, code, marker, type, displayNumber }
    }

    return { raw, code, marker, type }
  })
}

function buildDiffRenderRows(lines: DiffPreviewLine[], expandedContext: Set<string>): DiffRenderRow[] {
  const rows: DiffRenderRow[] = []

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (!line) continue
    if (line.type === 'meta') continue
    if (line.type !== 'normal') {
      rows.push({ kind: 'line', index, line })
      continue
    }

    let end = index
    while (end < lines.length && lines[end]?.type === 'normal') end += 1

    const count = end - index
    const key = `${index}:${end}`
    if (count > DIFF_CONTEXT_COLLAPSE_THRESHOLD && !expandedContext.has(key)) {
      const visibleHeadEnd = index + DIFF_CONTEXT_EDGE_LINES
      const visibleTailStart = end - DIFF_CONTEXT_EDGE_LINES

      for (let current = index; current < visibleHeadEnd; current += 1) {
        rows.push({ kind: 'line', index: current, line: lines[current]! })
      }
      rows.push({ kind: 'collapse', key, count: visibleTailStart - visibleHeadEnd })
      for (let current = visibleTailStart; current < end; current += 1) {
        rows.push({ kind: 'line', index: current, line: lines[current]! })
      }
    } else {
      for (let current = index; current < end; current += 1) {
        rows.push({ kind: 'line', index: current, line: lines[current]! })
      }
    }

    index = end - 1
  }

  return rows
}

function shouldStripDiffMarker(line: string, type: DiffLineType): boolean {
  return type === 'add' || type === 'remove' || (type === 'normal' && line.startsWith(' '))
}

function getDiffLineType(line: string): DiffLineType {
  if (
    line.startsWith('diff --git') ||
    line.startsWith('index ') ||
    line.startsWith('new file mode') ||
    line.startsWith('deleted file mode') ||
    line.startsWith('similarity index') ||
    line.startsWith('rename from ') ||
    line.startsWith('rename to ') ||
    line.startsWith('Binary files ') ||
    line.startsWith('GIT binary patch') ||
    line.startsWith('+++') ||
    line.startsWith('---') ||
    line.startsWith('@@') ||
    line.startsWith('\\')
  ) {
    return 'meta'
  }
  if (line.startsWith('+')) return 'add'
  if (line.startsWith('-')) return 'remove'
  return 'normal'
}

function getDiffLineStyle(type: DiffLineType): CSSProperties | undefined {
  if (type === 'add') {
    return {
      background: 'linear-gradient(90deg, var(--color-diff-added-gutter), var(--color-diff-added-bg))',
      boxShadow: 'inset 3px 0 0 var(--color-diff-added-text)',
    }
  }
  if (type === 'remove') {
    return {
      background: 'linear-gradient(90deg, var(--color-diff-removed-gutter), var(--color-diff-removed-bg))',
      boxShadow: 'inset 3px 0 0 var(--color-diff-removed-text)',
    }
  }
  if (type === 'meta') {
    return {
      background: 'var(--color-diff-title-bg)',
      boxShadow: 'inset 3px 0 0 var(--color-diff-title-border)',
    }
  }
  return undefined
}

function getDiffMarkerClass(type: DiffLineType): string {
  if (type === 'add') return 'text-[var(--color-diff-added-text)]'
  if (type === 'remove') return 'text-[var(--color-diff-removed-text)]'
  return 'text-[var(--color-text-tertiary)]'
}

function getChangeIcon(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase()
  if (ext === 'vue' || ext === 'tsx' || ext === 'jsx') return 'view_quilt'
  if (ext === 'ts' || ext === 'js') return 'data_object'
  if (ext === 'json') return 'settings'
  if (ext === 'css' || ext === 'scss') return 'palette'
  if (ext === 'md') return 'article'
  if (ext === 'html') return 'language'
  return 'draft'
}

function isAgentToolName(toolName: string): boolean {
  return toolName === 'Agent' || toolName === 'agent'
}

function normalizeErrorCode(code: string | undefined, message: string): string | null {
  if (code === 'INVALID_MODEL_ID' || isInvalidModelError(message)) {
    return 'INVALID_MODEL_ID'
  }
  return code || null
}

function isInvalidModelError(message: string): boolean {
  return /\bINVALID_MODEL_ID\b/i.test(message) || /\binvalid model\b/i.test(message)
}

function shouldShowRawErrorDetail(
  normalizedCode: string | null,
  message: string,
  displayMessage: string,
): boolean {
  const trimmed = message.trim()
  if (!trimmed || trimmed === displayMessage) return false

  if (normalizedCode && PROVIDER_ERROR_CODES.has(normalizedCode)) {
    return normalizedCode === 'PROVIDER_REQUEST_FAILED' ||
      normalizedCode === 'API_TIMEOUT'
  }

  if (looksLikeProviderPayload(trimmed)) {
    return false
  }

  return true
}

function looksLikeProviderPayload(message: string): boolean {
  return (
    message.includes('Provider request failed') ||
    message.includes('"error"') ||
    message.includes('上游 API 调用失败') ||
    message.includes('流式 API 请求失败')
  )
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
