import type { UIAttachment } from '../../types/chat'
import { AttachmentGallery } from './AttachmentGallery'
import { MessageActionBar } from './MessageActionBar'

type Props = {
  content: string
  attachments?: UIAttachment[]
  onRewind?: () => void
  rewindLabel?: string
}

export function UserMessage({ content, attachments, onRewind, rewindLabel }: Props) {
  const hasText = content.trim().length > 0

  return (
    <div className="group mb-6 flex items-end justify-end gap-3">
      <div className="min-w-0 max-w-[75%] space-y-2">
        {attachments && attachments.length > 0 && (
          <AttachmentGallery attachments={attachments} variant="message" />
        )}

        {hasText && (
          <div
            className="border border-[var(--color-user-msg-border)] bg-[var(--color-surface-user-msg)] px-5 py-3.5 text-[15px] leading-[1.65] text-[var(--color-text-primary)] whitespace-pre-wrap break-words"
            style={{ borderRadius: '20px 6px 20px 20px', boxShadow: 'var(--shadow-user-msg)' }}
          >
            {content}
          </div>
        )}
      </div>

      {(hasText || onRewind) && (
        <MessageActionBar
          copyText={content}
          copyLabel="Copy prompt"
          onRewind={onRewind}
          rewindLabel={rewindLabel}
        />
      )}
    </div>
  )
}
