import { MarkdownRenderer } from '../markdown/MarkdownRenderer'
import { MessageActionBar } from './MessageActionBar'
import { InlineImageGallery } from './InlineImageGallery'
import { sanitizeAssistantText } from './sanitizeAssistantText'

type Props = {
  content: string
  isStreaming?: boolean
  hideDocumentArtifactHints?: boolean
}

export function AssistantMessage({ content, isStreaming, hideDocumentArtifactHints }: Props) {
  const displayContent = sanitizeAssistantText(content, { hideDocumentArtifactHints })
  if (!displayContent) return null

  return (
    <div className="group mb-4 flex w-full items-start gap-2">
      <div className="min-w-0 flex-1 pr-1">
        <div className="w-full overflow-visible px-1 py-0.5 text-[15px] leading-[1.62] text-[var(--color-text-primary)]">
          {isStreaming ? (
            <div className="w-full max-w-none whitespace-pre-wrap break-words">
              {displayContent}
            </div>
          ) : (
            <MarkdownRenderer
              content={displayContent}
              className="w-full max-w-none break-words [&_*]:max-w-full [&>p]:max-w-none"
            />
          )}
          {!isStreaming && <InlineImageGallery text={displayContent} />}
          {isStreaming && (
            <span className="ml-0.5 inline-block h-4 w-0.5 animate-shimmer bg-[var(--color-brand)] align-text-bottom" />
          )}
        </div>
      </div>

      <MessageActionBar
        copyText={isStreaming ? undefined : displayContent}
        copyLabel="Copy reply"
      />
    </div>
  )
}
