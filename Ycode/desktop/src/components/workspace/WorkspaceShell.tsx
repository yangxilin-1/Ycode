import { useEffect, useState } from 'react'
import { useUIStore } from '../../stores/uiStore'
import { useSessionStore } from '../../stores/sessionStore'
import { WorkspacePanel } from './WorkspacePanel'
import { WorkspaceTerminal } from './WorkspaceTerminal'

type Props = {
  sessionId: string
  mode?: 'code' | 'chat'
  children: React.ReactNode
}

export function WorkspaceShell({ sessionId, mode = 'code', children }: Props) {
  const panels = useUIStore((s) => s.activeWorkspacePanels)
  const openPanel = useUIStore((s) => s.openWorkspacePanel)
  const closePanel = useUIStore((s) => s.closeWorkspacePanel)
  const terminalOpen = useUIStore((s) => s.terminalOpen)
  const clearDocumentPreview = useUIStore((s) => s.clearDocumentPreview)
  const session = useSessionStore((s) => s.sessions.find((item) => item.id === sessionId))
  const [selectedFile, setSelectedFile] = useState<string | null>(null)
  const [selectedReviewFile, setSelectedReviewFile] = useState<string | null>(null)

  useEffect(() => {
    setSelectedFile(null)
    setSelectedReviewFile(null)
    clearDocumentPreview()
  }, [clearDocumentPreview, sessionId])

  const handleSelectFile = (path: string) => {
    setSelectedFile(path)
    openPanel('preview')
  }

  const handleSelectReviewFile = (path: string) => {
    setSelectedReviewFile(path)
    setSelectedFile(null)
    openPanel('preview')
  }

  const handleClearSelectedFile = () => {
    setSelectedFile(null)
  }

  const isChatMode = mode === 'chat'

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-0 flex-1">
        <div className="min-h-0 min-w-0 flex-1">
          {children}
        </div>
        {!isChatMode && panels.includes('files') && (
          <WorkspacePanel
            sessionId={sessionId}
            panel="files"
            mode={mode}
            selectedFile={selectedFile}
            selectedReviewFile={selectedReviewFile}
            onSelectFile={handleSelectFile}
            onSelectReviewFile={handleSelectReviewFile}
            onClose={() => closePanel('files')}
          />
        )}
        {panels.includes('preview') && (
          <WorkspacePanel
            sessionId={sessionId}
            panel="preview"
            mode={mode}
            selectedFile={selectedFile}
            selectedReviewFile={selectedReviewFile}
            onSelectFile={handleSelectFile}
            onSelectReviewFile={handleSelectReviewFile}
            onClearSelectedFile={handleClearSelectedFile}
            onClose={() => closePanel('preview')}
          />
        )}
        {!isChatMode && panels.includes('timeline') && (
          <WorkspacePanel
            sessionId={sessionId}
            panel="timeline"
            mode={mode}
            selectedFile={selectedFile}
            selectedReviewFile={selectedReviewFile}
            onSelectFile={handleSelectFile}
            onSelectReviewFile={handleSelectReviewFile}
            onClose={() => closePanel('timeline')}
          />
        )}
      </div>
      {!isChatMode && terminalOpen && (
        <WorkspaceTerminal sessionId={sessionId} workDir={session?.workDir} />
      )}
    </div>
  )
}
