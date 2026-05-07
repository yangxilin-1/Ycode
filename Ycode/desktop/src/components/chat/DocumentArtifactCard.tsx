import { FileText, PanelRightOpen } from 'lucide-react'
import { useUIStore } from '../../stores/uiStore'
import type { DocumentArtifactMetadata } from '../../types/chat'

type Props = {
  document: DocumentArtifactMetadata
  compact?: boolean
  artifact?: boolean
}

export function DocumentArtifactCard({ document, compact = false, artifact = false }: Props) {
  const openWorkspacePanel = useUIStore((s) => s.openWorkspacePanel)
  const setDocumentPreview = useUIStore((s) => s.setDocumentPreview)

  const openPreview = () => {
    setDocumentPreview(document)
    openWorkspacePanel('preview')
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={openPreview}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          openPreview()
        }
      }}
      className={`${compact ? 'max-w-[520px]' : 'max-w-[560px]'} ${artifact ? 'mb-5 mt-2' : ''} group cursor-pointer overflow-hidden rounded-lg border border-[var(--color-border)]/70 bg-[var(--color-surface-container-lowest)] shadow-[0_6px_18px_rgba(15,23,42,0.04)] transition-colors hover:border-[var(--color-brand)]/45 hover:bg-[var(--color-surface-container-low)]/45`}
      aria-label={`预览 ${document.fileName}`}
    >
      <div className="flex items-start gap-2.5 bg-[var(--color-surface-container-low)] px-3 py-2.5">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[var(--color-border)]/60 bg-[var(--color-surface)] text-[var(--color-brand)]">
          <FileText size={15} strokeWidth={1.9} aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-semibold text-[var(--color-text-primary)]">
            {document.title}
          </div>
          <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-[var(--color-text-tertiary)]">
            <span>{document.fileName}</span>
            <span>{formatFileSize(document.bytes)}</span>
            <span>约 {document.charCount} 字</span>
          </div>
        </div>
        <div className="flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] text-[var(--color-text-tertiary)] transition-colors group-hover:bg-[var(--color-surface)] group-hover:text-[var(--color-text-secondary)]">
          <PanelRightOpen size={13} strokeWidth={1.9} aria-hidden="true" />
          <span>DOCX</span>
        </div>
      </div>
    </div>
  )
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
