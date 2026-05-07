import { useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import {
  Circle,
  CircleCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Download,
  FileText,
  FolderOpen,
  History,
  ListTree,
  Maximize2,
  RefreshCw,
  RotateCcw,
  Search,
  TriangleAlert,
  X,
} from 'lucide-react'
import { Highlight, type PrismTheme } from 'prism-react-renderer'
import { documentsApi } from '../../api/documents'
import { isTauriRuntime } from '../../lib/desktopRuntime'
import {
  workspaceApi,
  type WorkspaceChangeFile,
  type WorkspaceChangeStatus,
  type WorkspaceChangesResponse,
} from '../../api/workspace'
import { useChatStore } from '../../stores/chatStore'
import { useDesktopTaskStore } from '../../stores/desktopTaskStore'
import { useUIStore, type WorkspacePanel as WorkspacePanelKind } from '../../stores/uiStore'
import type { DocumentArtifactMetadata, DocumentArtifactPreview, DocumentPreviewBlock, ToolResultMetadata, UIMessage } from '../../types/chat'
import { FolderLineIcon, PreviewLineIcon } from '../shared/LineIcons'
import { WorkspaceFileIcon, WorkspaceFileTree } from './WorkspaceFileTree'

type Props = {
  sessionId: string
  panel: WorkspacePanelKind
  mode?: 'code' | 'chat'
  selectedFile: string | null
  selectedReviewFile: string | null
  onSelectFile: (path: string) => void
  onSelectReviewFile: (path: string) => void
  onClearSelectedFile?: () => void
  onClose: () => void
}

type ConversationChange = {
  path: string
  patch?: string
  additions?: number
  deletions?: number
}

type TimelinePatchFile = {
  path: string
  operation: string
  additions: number
  deletions: number
}

type TimelinePatch = {
  id: string
  toolUseId: string
  toolName: string
  timestamp: number
  files: TimelinePatchFile[]
  forwardPatch: string
  reversePatch: string
}

type TimelineTurn = {
  id: string
  title: string
  timestamp: number
  patches: TimelinePatch[]
}

type DisplayChangeFile = WorkspaceChangeFile & {
  source: 'git' | 'conversation' | 'mixed'
}

type WorkspaceChangeState = {
  changes: WorkspaceChangesResponse | null
  loading: boolean
  error: string | null
  refresh: () => void
}

export function WorkspacePanel({
  sessionId,
  panel,
  mode = 'code',
  selectedFile,
  selectedReviewFile,
  onSelectFile,
  onSelectReviewFile,
  onClearSelectedFile,
  onClose,
}: Props) {
  const messages = useChatStore((s) => s.sessions[sessionId]?.messages ?? [])
  const activeDocumentPreview = useUIStore((s) => s.activeDocumentPreview)
  const panelWidth = useUIStore((s) => s.workspacePanelWidth)
  const setPanelWidth = useUIStore((s) => s.setWorkspacePanelWidth)
  const [resizing, setResizing] = useState(false)
  const conversationChanges = useMemo(() => extractConversationChanges(messages), [messages])
  const conversationKey = useMemo(
    () => conversationChanges.map((change) => change.path).join('|'),
    [conversationChanges],
  )
  const workspaceChanges = useWorkspaceChanges(sessionId, conversationKey)
  const changedFiles = useMemo(
    () => mergeChangedFiles(workspaceChanges.changes?.files ?? [], conversationChanges),
    [workspaceChanges.changes?.files, conversationChanges],
  )
  const conversationPatches = useMemo(() => {
    const patches = new Map<string, string>()
    for (const change of conversationChanges) {
      if (change.patch) patches.set(change.path, change.patch)
    }
    return patches
  }, [conversationChanges])
  const isDocumentPreviewSurface = panel === 'preview' && mode === 'chat' && Boolean(activeDocumentPreview)

  const startResize = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    const startX = event.clientX
    const startWidth = panelWidth
    setResizing(true)

    const handlePointerMove = (moveEvent: PointerEvent) => {
      setPanelWidth(startWidth + startX - moveEvent.clientX)
    }
    const handlePointerUp = () => {
      setResizing(false)
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
    }

    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
  }, [panelWidth, setPanelWidth])

  return (
    <aside
      className={`relative shrink-0 border-l border-[var(--color-border)] bg-[var(--color-surface)] ${resizing ? 'select-none' : ''}`}
      style={{ width: panelWidth }}
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="调整预览宽度"
        title="拖拽调整预览宽度"
        onPointerDown={startResize}
        className="absolute bottom-0 left-0 top-0 z-20 w-2 -translate-x-1 cursor-col-resize"
      >
        <div className={`mx-auto h-full w-px transition-colors ${resizing ? 'bg-[var(--color-brand)]' : 'bg-transparent hover:bg-[var(--color-brand)]/55'}`} />
      </div>
      <div className="flex h-full min-h-0 flex-col">
        {!isDocumentPreviewSurface && (
          <div className="flex h-12 shrink-0 items-center gap-2 border-b border-[var(--color-border)]/60 px-4">
            <span className="text-[var(--color-text-tertiary)]">
              {panel === 'files'
                ? <FolderLineIcon size={18} />
                : panel === 'timeline'
                  ? <History size={18} />
                  : <PreviewLineIcon size={18} />}
            </span>
            <span className="flex-1 text-sm font-semibold text-[var(--color-text-primary)]">
              {panel === 'files'
                ? (changedFiles.length > 0 ? '项目文件' : '所有文件')
                : panel === 'timeline'
                  ? '代码时间线'
                  : '预览'}
            </span>
            <button
              type="button"
              onClick={onClose}
              className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--color-text-tertiary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]"
              aria-label="关闭面板"
              title="关闭面板"
            >
              <X size={16} strokeWidth={2} />
            </button>
          </div>
        )}

        {panel === 'files' ? (
          <FilesPanel
            sessionId={sessionId}
            selectedFile={selectedFile}
            selectedReviewFile={selectedReviewFile}
            changedFiles={changedFiles}
            changesState={workspaceChanges}
            onSelectFile={onSelectFile}
            onSelectReviewFile={onSelectReviewFile}
          />
        ) : panel === 'timeline' ? (
          <TimelinePanel
            sessionId={sessionId}
            messages={messages}
            onSelectFile={onSelectFile}
          />
        ) : (
          <PreviewPanel
            sessionId={sessionId}
            mode={mode}
            selectedFile={selectedFile}
            selectedReviewFile={selectedReviewFile}
            document={activeDocumentPreview}
            changedFiles={changedFiles}
            changesState={workspaceChanges}
            conversationPatches={conversationPatches}
            onSelectFile={onSelectFile}
            onSelectReviewFile={onSelectReviewFile}
            onClearSelectedFile={onClearSelectedFile}
            onClosePanel={onClose}
          />
        )}
      </div>
    </aside>
  )
}

function FilesPanel({
  sessionId,
  selectedFile,
  selectedReviewFile,
  changedFiles,
  changesState,
  onSelectFile,
  onSelectReviewFile,
}: {
  sessionId: string
  selectedFile: string | null
  selectedReviewFile: string | null
  changedFiles: DisplayChangeFile[]
  changesState: WorkspaceChangeState
  onSelectFile: (path: string) => void
  onSelectReviewFile: (path: string) => void
}) {
  const [view, setView] = useState<'changed' | 'all'>(changedFiles.length > 0 ? 'changed' : 'all')

  useEffect(() => {
    setView(changedFiles.length > 0 ? 'changed' : 'all')
  }, [sessionId, changedFiles.length])

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {changedFiles.length > 0 && (
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-[var(--color-border)]/50 px-3">
          <PanelTab active={view === 'changed'} onClick={() => setView('changed')} icon={<ClipboardCheck size={15} />}>
            已更改
          </PanelTab>
          <PanelTab active={view === 'all'} onClick={() => setView('all')} icon={<ListTree size={15} />}>
            所有文件
          </PanelTab>
          <div className="flex-1" />
          <IconButton
            label="刷新"
            onClick={changesState.refresh}
            disabled={changesState.loading}
            icon={<RefreshCw size={14} className={changesState.loading ? 'animate-spin' : ''} />}
          />
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {view === 'changed' && changedFiles.length > 0 ? (
          <ChangedFilesList
            files={changedFiles}
            selectedPath={selectedReviewFile}
            loading={changesState.loading}
            error={changesState.error}
            onSelectFile={onSelectReviewFile}
            onRefresh={changesState.refresh}
          />
        ) : (
          <WorkspaceFileTree
            sessionId={sessionId}
            selectedPath={selectedFile}
            onSelectFile={onSelectFile}
          />
        )}
      </div>
    </div>
  )
}

function PreviewPanel({
  sessionId,
  mode,
  selectedFile,
  selectedReviewFile,
  document,
  changedFiles,
  changesState,
  conversationPatches,
  onSelectFile,
  onSelectReviewFile,
  onClearSelectedFile,
  onClosePanel,
}: {
  sessionId: string
  mode: 'code' | 'chat'
  selectedFile: string | null
  selectedReviewFile: string | null
  document: DocumentArtifactMetadata | null
  changedFiles: DisplayChangeFile[]
  changesState: WorkspaceChangeState
  conversationPatches: Map<string, string>
  onSelectFile: (path: string) => void
  onSelectReviewFile: (path: string) => void
  onClearSelectedFile?: () => void
  onClosePanel: () => void
}) {
  const clearDocumentPreview = useUIStore((s) => s.clearDocumentPreview)
  const isChatMode = mode === 'chat'
  const [activeTab, setActiveTab] = useState<'review' | 'overview' | 'file' | 'document'>(
    document ? 'document' : isChatMode ? 'overview' : changedFiles.length > 0 ? 'review' : 'overview',
  )

  useEffect(() => {
    if (document) {
      setActiveTab('document')
    } else if (isChatMode) {
      setActiveTab('overview')
    } else if (!selectedFile) {
      setActiveTab(changedFiles.length > 0 ? 'review' : 'overview')
    }
  }, [sessionId, changedFiles.length, document, isChatMode, selectedFile])

  useEffect(() => {
    if (selectedFile) setActiveTab('file')
  }, [selectedFile])

  useEffect(() => {
    if (selectedReviewFile && changedFiles.some((file) => file.path === selectedReviewFile)) {
      setActiveTab('review')
    }
  }, [changedFiles, selectedReviewFile])

  useEffect(() => {
    if (!selectedFile && activeTab === 'file') {
      setActiveTab(changedFiles.length > 0 ? 'review' : 'overview')
    }
  }, [activeTab, changedFiles.length, selectedFile])

  const closeSelectedFile = () => {
    onClearSelectedFile?.()
    setActiveTab(changedFiles.length > 0 ? 'review' : 'overview')
  }

  const closeDocumentPreview = () => {
    clearDocumentPreview()
    setActiveTab(!isChatMode && selectedFile ? 'file' : !isChatMode && changedFiles.length > 0 ? 'review' : 'overview')
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {!isChatMode && (
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-[var(--color-border)]/50 px-3">
        {!isChatMode && changedFiles.length > 0 && (
          <PanelTab active={activeTab === 'review'} onClick={() => setActiveTab('review')} icon={<ClipboardCheck size={15} />}>
            审查
          </PanelTab>
        )}
        {!isChatMode && (
          <PanelTab active={activeTab === 'overview'} onClick={() => setActiveTab('overview')} icon={<ListTree size={15} />}>
            概览
          </PanelTab>
        )}
        {!isChatMode && selectedFile && (
          <PanelTab
            active={activeTab === 'file'}
            onClick={() => setActiveTab('file')}
            onClose={closeSelectedFile}
            closeLabel="关闭预览文件"
            icon={<WorkspaceFileIcon path={selectedFile} size={15} />}
          >
            {selectedFile.split('/').pop()}
          </PanelTab>
        )}
        {document && (
          <PanelTab
            active={activeTab === 'document'}
            onClick={() => setActiveTab('document')}
            onClose={closeDocumentPreview}
            closeLabel="关闭文档预览"
            icon={<FileText size={15} strokeWidth={1.9} />}
          >
            {document.title}
          </PanelTab>
        )}
        <div className="flex-1" />
        <span className="text-[var(--color-text-tertiary)]">
          <Maximize2 size={15} strokeWidth={2} />
        </span>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {activeTab === 'document' && document ? (
          <DocumentPreviewContent document={document} onClosePanel={onClosePanel} />
        ) : activeTab === 'review' && !isChatMode ? (
          <ReviewContent
            sessionId={sessionId}
            changedFiles={changedFiles}
            changesState={changesState}
            conversationPatches={conversationPatches}
            selectedPath={selectedReviewFile}
            onSelectReviewFile={onSelectReviewFile}
            onSelectFile={onSelectFile}
          />
        ) : activeTab === 'overview' && !isChatMode ? (
          <OverviewContent sessionId={sessionId} onSelectFile={onSelectFile} />
        ) : selectedFile && !isChatMode ? (
          <FilePreview sessionId={sessionId} path={selectedFile} />
        ) : isChatMode ? (
          <PanelHint text="点击对话里的文档卡片，在这里预览生成的 Word 文档。" />
        ) : (
          <div className="px-4 py-6 text-sm text-[var(--color-text-tertiary)]">
            从文件列表选择一个文件进行预览。
          </div>
        )}
      </div>

    </div>
  )
}

function TimelinePanel({
  sessionId,
  messages,
  onSelectFile,
}: {
  sessionId: string
  messages: UIMessage[]
  onSelectFile: (path: string) => void
}) {
  const turns = useMemo(() => extractPatchTimeline(messages), [messages])
  const rollbackPatch = useChatStore((s) => s.rollbackPatch)
  const chatState = useChatStore((s) => s.sessions[sessionId]?.chatState)
  const rollbackDisabled =
    chatState === 'thinking' ||
    chatState === 'streaming' ||
    chatState === 'tool_executing' ||
    chatState === 'permission_pending'

  if (turns.length === 0) {
    return (
      <div className="px-5 py-6 text-sm text-[var(--color-text-tertiary)]">
        暂无可回溯的代码修改。使用 apply_patch 完成的改动会显示在这里。
      </div>
    )
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
      <div className="space-y-3">
        {turns.map((turn) => (
          <div key={turn.id} className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-container-low)]">
            <div className="border-b border-[var(--color-border)]/60 px-3 py-2">
              <div className="line-clamp-2 text-[13px] font-medium leading-5 text-[var(--color-text-primary)]">
                {turn.title}
              </div>
              <div className="mt-1 text-[11px] text-[var(--color-text-tertiary)]">
                {formatTimelineTime(turn.timestamp)} · {turn.patches.length} 次 patch
              </div>
            </div>

            <div className="divide-y divide-[var(--color-border)]/50">
              {turn.patches.map((patch) => (
                <div key={patch.id} className="px-3 py-3">
                  <div className="mb-2 flex items-center gap-2">
                    <span className="rounded border border-[var(--color-border)] px-1.5 py-0.5 font-[var(--font-mono)] text-[10px] text-[var(--color-text-tertiary)]">
                      {patch.toolName}
                    </span>
                    <span className="text-[11px] text-[var(--color-text-tertiary)]">
                      {formatTimelineTime(patch.timestamp)}
                    </span>
                    <div className="flex-1" />
                    {patch.reversePatch.trim() && (
                      <button
                        type="button"
                        onClick={() => rollbackPatch(sessionId, patch.toolUseId, patch.reversePatch)}
                        disabled={rollbackDisabled}
                        className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--color-border)] px-2 text-[11px] font-medium text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
                        title="回滚这次 patch"
                      >
                        <RotateCcw size={13} />
                        回滚
                      </button>
                    )}
                  </div>

                  <div className="space-y-1">
                    {patch.files.map((file) => (
                      <button
                        key={`${patch.id}:${file.path}`}
                        type="button"
                        onClick={() => onSelectFile(file.path)}
                        className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[12px] text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]"
                        title={file.path}
                      >
                        <WorkspaceFileIcon path={file.path} size={15} />
                        <span className="min-w-0 flex-1 truncate">{file.path}</span>
                        <span className="shrink-0 rounded px-1 text-[10px] text-[var(--color-text-tertiary)]">{operationLabel(file.operation)}</span>
                        {(file.additions > 0 || file.deletions > 0) && (
                          <span className="shrink-0 font-[var(--font-mono)] text-[10px] text-[var(--color-text-tertiary)]">
                            {formatTimelineStats(file)}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function ReviewContent({
  sessionId,
  changedFiles,
  changesState,
  conversationPatches,
  selectedPath,
  onSelectReviewFile,
  onSelectFile,
}: {
  sessionId: string
  changedFiles: DisplayChangeFile[]
  changesState: WorkspaceChangeState
  conversationPatches: Map<string, string>
  selectedPath: string | null
  onSelectReviewFile: (path: string) => void
  onSelectFile: (path: string) => void
}) {
  const [activePath, setActivePath] = useState<string | null>(selectedPath ?? changedFiles[0]?.path ?? null)

  useEffect(() => {
    if (changedFiles.length === 0) {
      setActivePath(null)
      return
    }
    if (selectedPath && changedFiles.some((file) => file.path === selectedPath)) {
      setActivePath(selectedPath)
      return
    }
    if (!activePath || !changedFiles.some((file) => file.path === activePath)) {
      setActivePath(changedFiles[0]?.path ?? null)
    }
  }, [activePath, changedFiles, selectedPath])

  if (changesState.loading && changedFiles.length === 0) {
    return <PanelHint text="正在读取工作区修改..." />
  }

  if (changedFiles.length === 0) {
    return (
      <div className="px-5 py-6">
        <PanelHint text={changesState.error ? `无法读取修改：${changesState.error}` : '当前没有检测到代码修改。'} />
      </div>
    )
  }

  const activeFile = changedFiles.find((file) => file.path === activePath) ?? changedFiles[0]

  return (
    <div className="flex min-h-full flex-col">
      <div className="shrink-0 border-b border-[var(--color-border)]/50 px-3 py-3">
        <div className="mb-2 flex items-center gap-2">
          <span className="text-[12px] font-medium text-[var(--color-text-secondary)]">
            {changedFiles.length} 个文件有改动
          </span>
          <div className="flex-1" />
          <IconButton
            label="刷新"
            onClick={changesState.refresh}
            disabled={changesState.loading}
            icon={<RefreshCw size={14} className={changesState.loading ? 'animate-spin' : ''} />}
          />
        </div>
        {changesState.error && (
          <div className="mb-2 flex items-center gap-1.5 text-[12px] text-[var(--color-warning)]">
            <TriangleAlert size={14} />
            <span className="truncate">{changesState.error}</span>
          </div>
        )}
        <div className="max-h-[160px] overflow-y-auto">
          <ChangedFilesList
            files={changedFiles}
            selectedPath={activeFile?.path ?? null}
            compact
            onSelectFile={(path) => {
              setActivePath(path)
              onSelectReviewFile(path)
            }}
            onOpenFile={onSelectFile}
          />
        </div>
      </div>

      <div className="min-h-0 flex-1">
        {activeFile ? (
          <ReviewDiff
            sessionId={sessionId}
            path={activeFile.path}
            fallbackPatch={conversationPatches.get(activeFile.path)}
          />
        ) : (
          <PanelHint text="选择一个已更改文件查看审查内容。" />
        )}
      </div>
    </div>
  )
}

function ChangedFilesList({
  files,
  selectedPath,
  loading = false,
  error = null,
  compact = false,
  onSelectFile,
  onOpenFile,
  onRefresh,
}: {
  files: DisplayChangeFile[]
  selectedPath?: string | null
  loading?: boolean
  error?: string | null
  compact?: boolean
  onSelectFile: (path: string) => void
  onOpenFile?: (path: string) => void
  onRefresh?: () => void
}) {
  return (
    <div className="space-y-0.5">
      {error && !compact && (
        <button
          type="button"
          onClick={onRefresh}
          className="mb-2 flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-[12px] text-[var(--color-warning)] transition-colors hover:bg-[var(--color-surface-hover)]"
        >
          <TriangleAlert size={15} />
          <span className="min-w-0 flex-1 truncate">无法刷新 Git 状态，点击重试</span>
        </button>
      )}
      {files.map((file) => (
        <button
          type="button"
          key={file.path}
          onClick={() => onSelectFile(file.path)}
          onDoubleClick={() => onOpenFile?.(file.path)}
          className={`group flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] transition-colors ${
            selectedPath === file.path
              ? 'bg-[var(--color-surface-selected)] text-[var(--color-text-primary)]'
              : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]'
          }`}
          title={file.path}
        >
          <WorkspaceFileIcon path={file.path} size={17} />
          <span className="min-w-0 flex-1 truncate">{file.path}</span>
          <ChangeBadge status={file.status} />
          {(file.additions > 0 || file.deletions > 0) && (
            <span className="shrink-0 font-[var(--font-mono)] text-[11px] text-[var(--color-text-tertiary)]">
              {formatStats(file)}
            </span>
          )}
        </button>
      ))}
      {loading && files.length > 0 && (
        <div className="px-2 py-2 text-[12px] text-[var(--color-text-tertiary)]">正在刷新...</div>
      )}
    </div>
  )
}

function PanelTab({
  active,
  onClick,
  onClose,
  closeLabel,
  icon,
  children,
}: {
  active: boolean
  onClick: () => void
  onClose?: () => void
  closeLabel?: string
  icon: ReactNode
  children: ReactNode
}) {
  return (
    <div
      className={`group inline-flex h-8 min-w-0 max-w-[170px] items-center overflow-hidden rounded-md text-[12px] transition-colors ${
        active
          ? 'bg-[var(--color-surface-selected)] text-[var(--color-text-primary)] shadow-sm ring-1 ring-[var(--color-border)]'
          : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]'
      }`}
    >
      <button
        type="button"
        onClick={onClick}
        className="inline-flex h-full min-w-0 flex-1 items-center gap-1.5 px-2 text-left"
      >
        <span className="shrink-0">{icon}</span>
        <span className="truncate">{children}</span>
      </button>
      {onClose && (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation()
            onClose()
          }}
          className="mr-1 flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--color-text-tertiary)] opacity-0 transition-opacity hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] focus:opacity-100 group-hover:opacity-100"
          aria-label={closeLabel ?? '关闭'}
          title={closeLabel ?? '关闭'}
        >
          <X size={13} strokeWidth={2.2} />
        </button>
      )}
    </div>
  )
}

function IconButton({
  label,
  icon,
  disabled,
  onClick,
}: {
  label: string
  icon: ReactNode
  disabled?: boolean
  onClick?: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--color-text-tertiary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] disabled:cursor-wait disabled:opacity-60"
      aria-label={label}
      title={label}
    >
      {icon}
    </button>
  )
}

const DOCUMENT_PREVIEW_PAGE_WIDTH = 760
const DOCUMENT_PREVIEW_PAGE_MIN_HEIGHT = 980
const DOCUMENT_PREVIEW_RIGHT_GUTTER = 16

function DocumentPreviewContent({
  document,
  onClosePanel,
}: {
  document: DocumentArtifactMetadata
  onClosePanel: () => void
}) {
  const [preview, setPreview] = useState<DocumentArtifactPreview | null>(null)
  const [loading, setLoading] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState<'open' | 'download' | 'reveal' | ''>('')
  const [zoom, setZoom] = useState(75)
  const panelWidth = useUIStore((s) => s.workspacePanelWidth)
  const pageLayout = useMemo(() => {
    const scale = zoom / 100
    const scaledWidth = DOCUMENT_PREVIEW_PAGE_WIDTH * scale
    const scaledHeight = DOCUMENT_PREVIEW_PAGE_MIN_HEIGHT * scale
    const availableWidth = Math.max(0, panelWidth - DOCUMENT_PREVIEW_RIGHT_GUTTER)
    return {
      scale,
      scaledWidth,
      scaledHeight,
      leftOffset: Math.max(0, Math.floor((availableWidth - scaledWidth) / 2)),
    }
  }, [panelWidth, zoom])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setPreviewError(null)
    setActionError(null)
    setPreview(null)
    documentsApi.preview(document)
      .then((result) => {
        if (!cancelled) setPreview(result)
      })
      .catch((err) => {
        if (!cancelled) setPreviewError(toDocumentPreviewError(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [document])

  const openSystemDocument = async () => {
    setBusyAction('open')
    setActionError(null)
    try {
      const result = await documentsApi.open(document)
      if (!result.ok) setActionError(result.error || '文档操作失败')
    } catch (err) {
      setActionError(toDocumentPreviewError(err))
    } finally {
      setBusyAction('')
    }
  }

  const saveDocumentAs = async () => {
    setBusyAction('download')
    setActionError(null)
    try {
      if (isTauriRuntime()) {
        const { save } = await import('@tauri-apps/plugin-dialog')
        const selected = await save({
          title: '另存为 Word 文档',
          defaultPath: document.fileName,
          filters: [{ name: 'Word 文档', extensions: ['docx'] }],
        })
        if (typeof selected !== 'string' || !selected) return
        const result = await documentsApi.save(document, ensureDocxPath(selected))
        if (!result.ok) setActionError(result.error || '文档保存失败')
        return
      }

      await downloadDocumentBlob(document)
    } catch (err) {
      setActionError(toDocumentPreviewError(err))
    } finally {
      setBusyAction('')
    }
  }

  const revealSystemDocument = async () => {
    setBusyAction('reveal')
    setActionError(null)
    try {
      const result = await documentsApi.reveal(document)
      if (!result.ok) setActionError(result.error || '无法打开文件所在位置')
    } catch (err) {
      setActionError(toDocumentPreviewError(err))
    } finally {
      setBusyAction('')
    }
  }

  const blocks = preview?.blocks?.length
    ? preview.blocks
    : document.previewText
      ? [{ kind: 'paragraph', text: document.previewText } as DocumentPreviewBlock]
      : []
  const hasPreviewFallback = Boolean(previewError && blocks.length > 0)

  return (
    <div className="flex min-h-full flex-col bg-[var(--color-surface-container-lowest)] text-[var(--color-text-primary)]">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-[var(--color-border)]/50 bg-[var(--color-surface)] px-3">
        <div className="flex h-8 min-w-0 max-w-[210px] items-center gap-2 rounded-lg border border-[var(--color-border)]/50 bg-[var(--color-surface-container-low)] px-2">
          <FileText size={15} strokeWidth={1.9} className="shrink-0 text-[var(--color-brand)]" aria-hidden="true" />
          <span className="min-w-0 truncate text-[12px] font-medium text-[var(--color-text-primary)]">
            {document.fileName}
          </span>
        </div>
        <button
          type="button"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[var(--color-text-tertiary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]"
          aria-label="搜索文档"
          title="搜索文档"
        >
          <Search size={15} strokeWidth={1.9} aria-hidden="true" />
        </button>
        <div className="flex-1" />
        <button
          type="button"
          onClick={onClosePanel}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[var(--color-text-tertiary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]"
          aria-label="关闭文档预览"
          title="关闭文档预览"
        >
          <X size={16} strokeWidth={2} />
        </button>
      </div>

      <div className="flex h-11 shrink-0 items-center gap-3 border-b border-[var(--color-border)]/45 bg-[var(--color-surface)] px-4">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="min-w-0 truncate text-[13px] font-semibold text-[var(--color-text-primary)]">
            {document.title}
          </span>
          <span className="shrink-0 text-[12px] text-[var(--color-text-tertiary)]">DOC</span>
        </div>
        <div className="hidden items-center gap-3 text-[12px] text-[var(--color-text-tertiary)] sm:flex">
          <button type="button" className="rounded p-1 opacity-45" aria-label="上一页" disabled>
            <ChevronLeft size={15} strokeWidth={1.9} />
          </button>
          <span className="font-medium text-[var(--color-text-primary)]">1/1</span>
          <button type="button" className="rounded p-1 opacity-45" aria-label="下一页" disabled>
            <ChevronRight size={15} strokeWidth={1.9} />
          </button>
        </div>
        <select
          value={zoom}
          onChange={(event) => setZoom(Number(event.target.value))}
          className="h-8 rounded-md border border-transparent bg-transparent px-1 text-[12px] font-medium text-[var(--color-text-secondary)] outline-none transition-colors hover:border-[var(--color-border)] hover:bg-[var(--color-surface-hover)]"
          aria-label="缩放比例"
        >
          <option value={60}>60%</option>
          <option value={75}>75%</option>
          <option value={90}>90%</option>
          <option value={100}>100%</option>
        </select>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => void revealSystemDocument()}
            disabled={busyAction !== ''}
            className="flex h-8 w-8 items-center justify-center rounded-md border border-[var(--color-border)]/70 bg-[var(--color-surface)] text-[var(--color-text-secondary)] shadow-sm transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] disabled:cursor-not-allowed disabled:opacity-55"
            aria-label="打开文件所在位置"
            title="打开文件所在位置"
          >
            <FolderOpen size={14} strokeWidth={1.9} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => void saveDocumentAs()}
            disabled={busyAction !== ''}
            className="flex h-8 w-8 items-center justify-center rounded-md border border-[var(--color-border)]/70 bg-[var(--color-surface)] text-[var(--color-text-secondary)] shadow-sm transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] disabled:cursor-not-allowed disabled:opacity-55"
            aria-label="另存为 Word 文档"
            title="另存为 Word 文档"
          >
            <Download size={14} strokeWidth={1.9} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => void openSystemDocument()}
            disabled={busyAction !== ''}
            className="inline-flex h-8 shrink-0 items-center rounded-md border border-[var(--color-border)]/70 bg-[var(--color-surface)] px-2.5 text-[12px] font-medium text-[var(--color-text-primary)] shadow-sm transition-colors hover:bg-[var(--color-surface-hover)] disabled:cursor-not-allowed disabled:opacity-55"
            title="打开 Word 文档"
          >
            {busyAction === 'open' ? '打开中' : '打开'}
          </button>
        </div>
      </div>

      {(actionError || hasPreviewFallback) && (
        <div className={`shrink-0 border-b px-4 py-2 text-[12px] ${
          actionError
            ? 'border-[var(--color-error)]/20 bg-[var(--color-error-container)]/28 text-[var(--color-error)]'
            : 'border-[var(--color-border)]/50 bg-[var(--color-surface-container-low)] text-[var(--color-text-tertiary)]'
        }`}>
          {actionError || '无法读取完整文档文件，当前显示对话中保存的预览内容。'}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden bg-[var(--color-surface-container-low)] py-8">
        {loading && !preview ? (
          <PanelHint text="正在加载文档预览..." />
        ) : blocks.length > 0 ? (
          <div
            className="min-w-0"
            style={{
              height: pageLayout.scaledHeight,
              paddingLeft: pageLayout.leftOffset,
            }}
          >
            <div
              className="min-h-[980px] w-[760px] origin-top-left border border-[var(--color-border)] bg-[var(--color-surface)] px-[88px] py-[74px] text-[var(--color-text-primary)] shadow-[0_1px_5px_rgba(15,23,42,0.14)]"
              style={{
                transform: `scale(${pageLayout.scale})`,
                transformOrigin: 'top left',
              }}
            >
              <div className="space-y-4 text-[15px] leading-7 sm:text-[16px] sm:leading-8">
                {blocks.map((block, index) => renderDocumentPreviewBlock(block, index))}
              </div>
              <div className="mt-[min(28vh,340px)] text-center text-[11px] text-[var(--color-text-tertiary)]">{document.title}</div>
            </div>
          </div>
        ) : (
          <PanelHint text={previewError || '这个文档暂时没有可显示的预览内容。'} />
        )}
      </div>
    </div>
  )
}

function toDocumentPreviewError(error: unknown): string {
  if (error instanceof Error) {
    if (/Document not found/i.test(error.message)) {
      return '找不到这个文档文件，可能是旧会话文档目录已变化或文件已被删除。'
    }
    return error.message.replace(/^API error \d+:\s*/i, '')
  }
  return String(error)
}

function ensureDocxPath(path: string): string {
  return /\.docx$/i.test(path) ? path : `${path}.docx`
}

async function downloadDocumentBlob(document: DocumentArtifactMetadata): Promise<void> {
  const response = await fetch(documentsApi.fileUrl(document), { cache: 'no-store' })
  if (!response.ok) {
    const errorText = await response.text().catch(() => '')
    throw new Error(errorText || `文档下载失败：${response.status}`)
  }

  const blob = await response.blob()
  const url = URL.createObjectURL(blob)
  const link = window.document.createElement('a')
  link.href = url
  link.download = document.fileName
  link.rel = 'noopener'
  window.document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function renderDocumentPreviewBlock(block: DocumentPreviewBlock, index: number) {
  switch (block.kind) {
    case 'heading':
      return (
        <h3 key={index} className={`${block.level <= 1 ? 'text-[20px]' : 'text-[16px]'} m-0 pt-2 font-semibold text-[var(--color-text-primary)]`}>
          {block.text}
        </h3>
      )
    case 'quote':
      return (
        <blockquote key={index} className="m-0 border-l-2 border-[var(--color-brand)]/60 pl-3 text-[var(--color-text-secondary)]">
          {block.text}
        </blockquote>
      )
    case 'list_item':
      return (
        <div key={index} className="flex gap-2">
          <span className="shrink-0 text-[var(--color-text-tertiary)]">{block.ordered ? `${block.index}.` : '-'}</span>
          <span>{block.text}</span>
        </div>
      )
    case 'table':
      return (
        <div key={index} className="overflow-x-auto rounded-md border border-[var(--color-border)]/55">
          <table className="min-w-full border-collapse text-left text-[13px]">
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex} className={rowIndex < block.headerRows ? 'bg-[var(--color-surface-container-low)]' : ''}>
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex} className="border-b border-r border-[var(--color-border)]/40 px-3 py-2 last:border-r-0">
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    case 'paragraph':
    default:
      return <p key={index} className="m-0 whitespace-pre-wrap">{block.text}</p>
  }
}

function OverviewContent({ sessionId, onSelectFile }: { sessionId: string; onSelectFile: (path: string) => void }) {
  const tasks = useDesktopTaskStore((s) => s.sessionId === sessionId ? s.tasks : [])
  const messages = useChatStore((s) => s.sessions[sessionId]?.messages ?? [])
  const generatedFiles = useMemo(() => extractConversationChanges(messages).map((change) => change.path), [messages])
  const completed = tasks.filter((task) => task.status === 'completed').length

  return (
    <div className="space-y-7 px-5 py-5">
      <section>
        <h3 className="mb-3 text-[13px] font-medium text-[var(--color-text-secondary)]">进度</h3>
        {tasks.length > 0 ? (
          <div className="space-y-2">
            <div className="h-1.5 overflow-hidden rounded-full bg-[var(--color-border)]">
              <div
                className="h-full rounded-full bg-[var(--color-success)] transition-all"
                style={{ width: `${Math.round((completed / tasks.length) * 100)}%` }}
              />
            </div>
            {tasks.map((task) => (
              <div key={task.id} className="flex items-start gap-2 text-[13px]">
                <span className={`mt-1 ${
                  task.status === 'completed'
                    ? 'text-[var(--color-success)]'
                    : task.status === 'in_progress'
                      ? 'text-[var(--color-warning)]'
                      : 'text-[var(--color-text-tertiary)]'
                }`}>
                  {task.status === 'completed'
                    ? <CircleCheck size={15} />
                    : task.status === 'in_progress'
                      ? <Circle size={15} />
                      : <Circle size={15} />}
                </span>
                <span className="leading-6 text-[var(--color-text-secondary)]">{task.subject}</span>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-[13px] text-[var(--color-text-tertiary)]">暂无明确任务进度。</p>
        )}
      </section>

      <section>
        <h3 className="mb-3 text-[13px] font-medium text-[var(--color-text-secondary)]">生成结果</h3>
        {generatedFiles.length > 0 ? (
          <div className="space-y-1">
            {generatedFiles.map((file) => (
              <button
                type="button"
                key={file}
                onClick={() => onSelectFile(file)}
                className="flex w-full items-center gap-2 rounded-md px-1 py-1.5 text-left text-[13px] text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]"
                title={file}
              >
                <WorkspaceFileIcon path={file} size={17} />
                <span className="min-w-0 flex-1 truncate">{file}</span>
              </button>
            ))}
          </div>
        ) : (
          <p className="text-[13px] text-[var(--color-text-tertiary)]">还没有检测到新生成或编辑的文件。</p>
        )}
      </section>

      <section>
        <h3 className="mb-3 text-[13px] font-medium text-[var(--color-text-secondary)]">来源</h3>
        <p className="text-[13px] text-[var(--color-text-tertiary)]">跟踪所用来源会在工具调用完成后显示。</p>
      </section>
    </div>
  )
}

function FilePreview({ sessionId, path }: { sessionId: string; path: string }) {
  const [content, setContent] = useState<string>('')
  const [language, setLanguage] = useState<string>(inferLanguageFromPath(path))
  const [binary, setBinary] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [mode, setMode] = useState<'source' | 'preview'>('source')
  const isHtml = /\.(html|htm)$/i.test(path)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    setContent('')
    setLanguage(inferLanguageFromPath(path))
    setBinary(false)
    setMode(isHtml ? 'preview' : 'source')
    workspaceApi.file(sessionId, path)
      .then((result) => {
        if (cancelled) return
        setContent(result.content || '')
        setLanguage(result.language || inferLanguageFromPath(path))
        setBinary(result.binary)
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [isHtml, path, sessionId])

  if (loading) {
    return <div className="px-5 py-6 text-sm text-[var(--color-text-tertiary)]">加载预览中...</div>
  }

  if (error) {
    return <div className="px-5 py-6 text-sm text-[var(--color-error)]">无法预览：{error}</div>
  }

  if (binary) {
    return (
      <div className="px-5 py-6 text-sm text-[var(--color-text-tertiary)]">
        这个文件不是文本格式，暂不支持直接预览。
      </div>
    )
  }

  return (
    <div className="flex min-h-full flex-col">
      {isHtml && (
        <div className="flex h-10 shrink-0 items-center gap-1 border-b border-[var(--color-border)]/50 px-3">
          <button
            type="button"
            onClick={() => setMode('preview')}
            className={`rounded-md px-2 py-1 text-[12px] ${mode === 'preview' ? 'bg-[var(--color-surface-selected)] text-[var(--color-text-primary)]' : 'text-[var(--color-text-secondary)]'}`}
          >
            预览
          </button>
          <button
            type="button"
            onClick={() => setMode('source')}
            className={`rounded-md px-2 py-1 text-[12px] ${mode === 'source' ? 'bg-[var(--color-surface-selected)] text-[var(--color-text-primary)]' : 'text-[var(--color-text-secondary)]'}`}
          >
            源码
          </button>
        </div>
      )}

      {isHtml && mode === 'preview' ? (
        <iframe
          title={path}
          src={workspaceApi.rawFileUrl(sessionId, path)}
          className="min-h-[520px] flex-1 bg-white"
          sandbox="allow-scripts allow-forms allow-modals"
        />
      ) : (
        <CodePreview code={content} language={language} />
      )}
    </div>
  )
}

function ReviewDiff({
  sessionId,
  path,
  fallbackPatch,
}: {
  sessionId: string
  path: string
  fallbackPatch?: string
}) {
  const [diff, setDiff] = useState<string>(fallbackPatch ?? '')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    setDiff(fallbackPatch ?? '')
    workspaceApi.diff(sessionId, path)
      .then((result) => {
        if (cancelled) return
        setDiff(result.diff.trim() ? result.diff : fallbackPatch ?? '')
        if (result.error) setError(result.error)
      })
      .catch((err) => {
        if (cancelled) return
        if (!fallbackPatch) setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [fallbackPatch, path, sessionId])

  if (loading && !diff) {
    return <PanelHint text="正在生成审查内容..." />
  }

  if (!diff) {
    return <PanelHint text={error ? `无法读取 diff：${error}` : '这个文件暂时没有可显示的 diff。'} />
  }

  return (
    <div className="min-h-full">
      {error && (
        <div className="border-b border-[var(--color-border)]/50 px-4 py-2 text-[12px] text-[var(--color-warning)]">
          {error}
        </div>
      )}
      <DiffCodePreview code={diff} path={path} />
    </div>
  )
}

const workspaceSyntaxTheme: PrismTheme = {
  plain: {
    color: 'var(--color-code-fg)',
    backgroundColor: 'transparent',
  },
  styles: [
    { types: ['comment', 'prolog', 'doctype', 'cdata'], style: { color: 'var(--color-code-comment)', fontStyle: 'italic' as const } },
    { types: ['string', 'attr-value', 'template-string'], style: { color: 'var(--color-code-string)' } },
    { types: ['keyword', 'selector', 'important', 'atrule'], style: { color: 'var(--color-code-keyword)' } },
    { types: ['function'], style: { color: 'var(--color-code-function)' } },
    { types: ['tag'], style: { color: 'var(--color-code-keyword)' } },
    { types: ['number', 'boolean'], style: { color: 'var(--color-code-number)' } },
    { types: ['operator'], style: { color: 'var(--color-code-fg)' } },
    { types: ['punctuation'], style: { color: 'var(--color-code-punctuation)' } },
    { types: ['variable', 'parameter'], style: { color: 'var(--color-code-fg)' } },
    { types: ['property', 'attr-name'], style: { color: 'var(--color-code-property)' } },
    { types: ['builtin', 'class-name', 'constant', 'symbol'], style: { color: 'var(--color-code-type)' } },
    { types: ['regex'], style: { color: 'var(--color-primary-container)' } },
    { types: ['inserted'], style: { color: 'var(--color-code-inserted)' } },
    { types: ['deleted'], style: { color: 'var(--color-code-deleted)' } },
  ],
}

function CodePreview({ code, language }: { code: string; language: string }) {
  const safeCode = code || ' '
  const normalizedLanguage = normalizeHighlightLanguage(language)
  return (
    <Highlight theme={workspaceSyntaxTheme} code={safeCode} language={normalizedLanguage}>
      {({ tokens, getTokenProps }) => (
        <pre className="m-0 min-w-full bg-[var(--color-code-bg)] px-4 py-3 font-[var(--font-mono)] text-[12px] leading-6 text-[var(--color-code-fg)]">
          {tokens.map((line, index) => (
            <div key={index} className="grid grid-cols-[42px_minmax(0,1fr)] gap-3">
              <span className="select-none text-right text-[var(--color-text-tertiary)]">{index + 1}</span>
              <code className="min-w-0 whitespace-pre-wrap break-words">
                {line.length > 0
                  ? line.map((token, key) => (
                      <span key={key} {...getTokenProps({ token })} />
                    ))
                  : ' '}
              </code>
            </div>
          ))}
        </pre>
      )}
    </Highlight>
  )
}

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

const DIFF_CONTEXT_COLLAPSE_THRESHOLD = 8
const DIFF_CONTEXT_EDGE_LINES = 3

function DiffCodePreview({ code, path }: { code: string; path?: string }) {
  const lines = useMemo(() => parseDiffPreviewLines(code), [code])
  const language = normalizeHighlightLanguage(inferLanguageFromPath(path || inferPathFromDiff(code)))
  const highlightCode = lines.map((line) => line.code || ' ').join('\n') || ' '
  const [expandedContext, setExpandedContext] = useState<Set<string>>(() => new Set())
  const rows = useMemo(
    () => buildDiffRenderRows(lines, expandedContext),
    [expandedContext, lines],
  )

  useEffect(() => {
    setExpandedContext(new Set())
  }, [code])

  if (rows.length === 0) {
    return <PanelHint text="这个 diff 只包含文件元信息，没有可显示的代码修改。" />
  }

  return (
    <Highlight theme={workspaceSyntaxTheme} code={highlightCode} language={language}>
      {({ tokens, getTokenProps }) => (
        <pre className="m-0 min-w-full bg-[var(--color-code-bg)] py-3 font-[var(--font-mono)] text-[12px] leading-5 text-[var(--color-code-fg)]">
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
                    aria-label={`展开 ${row.count} 行未修改内容`}
                    title={`展开 ${row.count} 行未修改内容`}
                  >
                    <ChevronDown size={13} strokeWidth={2} />
                    <span>{row.count} 行未修改</span>
                  </button>
                </div>
              )
            }

            const { index, line } = row
            const tokenLine = tokens[index] ?? []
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
                  {line.type === 'meta'
                    ? line.raw || ' '
                    : tokenLine.length > 0
                      ? tokenLine.map((token, key) => (
                          <span key={key} {...getTokenProps({ token })} />
                        ))
                      : line.code || ' '}
                </code>
              </div>
            )
          })}
        </pre>
      )}
    </Highlight>
  )
}

function PanelHint({ text }: { text: string }) {
  return (
    <div className="px-5 py-6 text-sm text-[var(--color-text-tertiary)]">
      {text}
    </div>
  )
}

function ChangeBadge({ status }: { status: WorkspaceChangeStatus }) {
  const label = statusLabel(status)
  return (
    <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium text-[var(--color-text-tertiary)]">
      {label}
    </span>
  )
}

function statusLabel(status: WorkspaceChangeStatus): string {
  switch (status) {
    case 'added':
      return '新增'
    case 'deleted':
      return '删除'
    case 'renamed':
      return '重命名'
    case 'copied':
      return '复制'
    case 'untracked':
      return '未跟踪'
    case 'modified':
      return '修改'
    default:
      return '变更'
  }
}

function formatStats(file: WorkspaceChangeFile): string {
  const additions = file.additions > 0 ? `+${file.additions}` : ''
  const deletions = file.deletions > 0 ? `-${file.deletions}` : ''
  return [additions, deletions].filter(Boolean).join(' ')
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

function inferPathFromDiff(diff: string): string {
  for (const line of diff.split('\n')) {
    if ((line.startsWith('+++ ') || line.startsWith('--- ')) && !line.includes('/dev/null')) {
      return line.replace(/^(?:\+\+\+|---)\s+/, '').replace(/^[ab]\//, '').trim()
    }
    if (line.startsWith('diff --git ')) {
      const parts = line.split(/\s+/)
      const candidate = parts[3] || parts[2] || ''
      return candidate.replace(/^[ab]\//, '').trim()
    }
  }
  return ''
}

function inferLanguageFromPath(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() ?? ''
  const languages: Record<string, string> = {
    bat: 'batch',
    c: 'c',
    cmd: 'batch',
    cpp: 'cpp',
    cs: 'csharp',
    css: 'css',
    go: 'go',
    h: 'c',
    html: 'html',
    htm: 'html',
    java: 'java',
    js: 'javascript',
    json: 'json',
    jsx: 'jsx',
    md: 'markdown',
    mjs: 'javascript',
    ps1: 'powershell',
    py: 'python',
    rs: 'rust',
    scss: 'scss',
    sh: 'bash',
    sql: 'sql',
    svg: 'svg',
    toml: 'toml',
    ts: 'typescript',
    tsx: 'tsx',
    vue: 'vue',
    xml: 'xml',
    yaml: 'yaml',
    yml: 'yaml',
  }
  return languages[ext] ?? 'text'
}

function normalizeHighlightLanguage(language: string): string {
  const normalized = language.toLowerCase()
  if (normalized === 'html' || normalized === 'htm' || normalized === 'xml' || normalized === 'svg') {
    return 'markup'
  }
  if (normalized === 'shell') return 'bash'
  if (normalized === 'text' || normalized === 'plaintext') return 'text'
  return normalized
}

function useWorkspaceChanges(sessionId: string, refreshKey: string): WorkspaceChangeState {
  const [changes, setChanges] = useState<WorkspaceChangesResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [refreshCount, setRefreshCount] = useState(0)
  const refresh = useCallback(() => setRefreshCount((value) => value + 1), [])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    workspaceApi.changes(sessionId)
      .then((result) => {
        if (cancelled) return
        setChanges(result)
        setError(result.error ?? null)
      })
      .catch((err) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : String(err))
        setChanges(null)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [refreshCount, refreshKey, sessionId])

  return { changes, loading, error, refresh }
}

function mergeChangedFiles(
  gitFiles: WorkspaceChangeFile[],
  conversationChanges: ConversationChange[],
): DisplayChangeFile[] {
  const files = new Map<string, DisplayChangeFile>()
  for (const file of gitFiles) {
    files.set(file.path, { ...file, source: 'git' })
  }
  for (const change of conversationChanges) {
    const existing = files.get(change.path)
    if (existing) {
      existing.source = 'mixed'
      existing.additions = existing.additions || change.additions || 0
      existing.deletions = existing.deletions || change.deletions || 0
      continue
    }
    files.set(change.path, {
      path: change.path,
      status: 'changed',
      indexStatus: ' ',
      worktreeStatus: 'M',
      staged: false,
      unstaged: true,
      additions: change.additions ?? 0,
      deletions: change.deletions ?? 0,
      source: 'conversation',
    })
  }
  return [...files.values()].sort((a, b) => a.path.localeCompare(b.path)).slice(0, 200)
}

function extractPatchTimeline(messages: UIMessage[]): TimelineTurn[] {
  const turns: TimelineTurn[] = []
  const toolNames = new Map<string, string>()
  let currentTurn: TimelineTurn | null = null

  const ensureTurn = (message: UIMessage): TimelineTurn => {
    if (currentTurn) return currentTurn
    currentTurn = {
      id: `turn-${message.id}`,
      title: '历史修改',
      timestamp: message.timestamp,
      patches: [],
    }
    turns.push(currentTurn)
    return currentTurn
  }

  for (const message of messages) {
    if (message.type === 'user_text') {
      currentTurn = {
        id: `turn-${message.id}`,
        title: summarizePrompt(message.content),
        timestamp: message.timestamp,
        patches: [],
      }
      turns.push(currentTurn)
      continue
    }

    if (message.type === 'tool_use') {
      toolNames.set(message.toolUseId, message.toolName)
      continue
    }

    if (message.type !== 'tool_result' || !message.metadata?.patch) continue

    const patch = message.metadata.patch
    const files = patch.files.map((file) => ({
      path: normalizeWorkspacePath(file.path),
      operation: file.operation,
      additions: file.additions,
      deletions: file.deletions,
    }))
    if (files.length === 0) continue

    ensureTurn(message).patches.push({
      id: `${message.toolUseId}:${message.timestamp}`,
      toolUseId: message.toolUseId,
      toolName: toolNames.get(message.toolUseId) ?? 'apply_patch',
      timestamp: message.timestamp,
      files,
      forwardPatch: patch.forwardPatch,
      reversePatch: patch.reversePatch,
    })
  }

  return turns
    .filter((turn) => turn.patches.length > 0)
    .map((turn) => ({
      ...turn,
      patches: [...turn.patches].reverse(),
    }))
    .reverse()
    .slice(0, 80)
}

function summarizePrompt(content: string): string {
  const normalized = content.replace(/\s+/g, ' ').trim()
  if (!normalized) return '用户请求'
  return normalized.length > 88 ? `${normalized.slice(0, 88)}...` : normalized
}

function formatTimelineTime(timestamp: number): string {
  if (!Number.isFinite(timestamp)) return ''
  return new Date(timestamp).toLocaleString(undefined, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function operationLabel(operation: string): string {
  switch (operation) {
    case 'create':
      return '新增'
    case 'delete':
      return '删除'
    case 'modify':
      return '修改'
    default:
      return operation || '变更'
  }
}

function formatTimelineStats(file: TimelinePatchFile): string {
  return [
    file.additions > 0 ? `+${file.additions}` : '',
    file.deletions > 0 ? `-${file.deletions}` : '',
  ].filter(Boolean).join(' ')
}

function extractConversationChanges(messages: UIMessage[]): ConversationChange[] {
  const changes = new Map<string, ConversationChange>()
  const toolNames = new Map<string, string>()

  for (const message of messages) {
    if (message.type === 'tool_use') {
      toolNames.set(message.toolUseId, message.toolName)
      collectToolUseChange(message.toolName, message.input, changes)
    }
  }

  for (const message of messages) {
    if (message.type !== 'tool_result') continue
    const toolName = toolNames.get(message.toolUseId)
    if (!toolName || !isWriteTool(toolName)) continue
    collectMetadataChange(message.metadata, changes)
  }

  return [...changes.values()].slice(-50)
}

function collectToolUseChange(
  toolName: string,
  input: unknown,
  changes: Map<string, ConversationChange>,
) {
  if (!isWriteTool(toolName)) return
  const obj = input && typeof input === 'object' ? input as Record<string, unknown> : {}
  const patch = typeof obj.patch === 'string' ? obj.patch : undefined

  if (patch) {
    for (const filePath of pathsFromPatch(patch)) addConversationChange(changes, filePath, { patch })
  }

  const directPath = typeof obj.file_path === 'string'
    ? obj.file_path
    : typeof obj.path === 'string'
      ? obj.path
      : ''
  if (!directPath) return

  if ((toolName === 'Write' || toolName === 'write_file') && typeof obj.content === 'string') {
    addConversationChange(changes, directPath, {
      patch: buildNewFilePatch(directPath, obj.content),
      additions: obj.content.split(/\r?\n/).length,
    })
    return
  }

  addConversationChange(changes, directPath, {})
}

function collectMetadataChange(
  metadata: ToolResultMetadata | undefined,
  changes: Map<string, ConversationChange>,
) {
  if (!metadata) return
  if (metadata.patch) {
    for (const file of metadata.patch.files) {
      addConversationChange(changes, file.path, {
        patch: metadata.patch.forwardPatch,
        additions: file.additions,
        deletions: file.deletions,
      })
    }
    return
  }
  if (metadata.filePath) {
    addConversationChange(changes, metadata.filePath, {
      additions: metadata.additions,
      deletions: metadata.deletions,
    })
  }
  for (const filePath of metadata.files ?? []) {
    addConversationChange(changes, filePath, {
      additions: metadata.additions,
      deletions: metadata.deletions,
    })
  }
}

function addConversationChange(
  changes: Map<string, ConversationChange>,
  filePath: string,
  next: Omit<ConversationChange, 'path'>,
) {
  const normalized = normalizeWorkspacePath(filePath)
  if (!normalized) return
  const existing = changes.get(normalized)
  changes.set(normalized, {
    path: normalized,
    patch: next.patch ?? existing?.patch,
    additions: next.additions ?? existing?.additions,
    deletions: next.deletions ?? existing?.deletions,
  })
}

function isWriteTool(toolName: string): boolean {
  return [
    'Edit',
    'MultiEdit',
    'Write',
    'NotebookEdit',
    'edit_file',
    'write_file',
    'apply_patch',
  ].includes(toolName)
}

function pathsFromPatch(patch: string): string[] {
  const files = new Set<string>()
  for (const line of patch.split(/\r?\n/)) {
    if (!line.startsWith('+++ ') && !line.startsWith('--- ')) continue
    if (line.includes('/dev/null')) continue
    const filePath = line
      .replace(/^(?:\+\+\+|---)\s+/, '')
      .replace(/^[ab]\//, '')
      .trim()
    if (filePath) files.add(filePath)
  }
  return [...files]
}

function buildNewFilePatch(filePath: string, content: string): string {
  const normalized = normalizeWorkspacePath(filePath)
  const lines = content.split(/\r?\n/)
  return [
    '--- /dev/null',
    `+++ b/${normalized}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
  ].join('\n')
}

function normalizeWorkspacePath(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/^\.\//, '').trim()
}
