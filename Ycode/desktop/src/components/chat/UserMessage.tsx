import type { UIAttachment } from '../../types/chat'
import { AttachmentGallery } from './AttachmentGallery'
import { MessageActionBar } from './MessageActionBar'

type Props = {
  content: string
  attachments?: UIAttachment[]
}

export function UserMessage({ content, attachments }: Props) {
  const hasText = content.trim().length > 0

  return (
    <div className="group mb-6 flex items-end justify-end gap-3">
      <div className="min-w-0 max-w-[75%] space-y-2">
        {attachments && attachments.length > 0 && (
          <AttachmentGallery attachments={attachments} variant="message" />
        )}

        {hasText && (
          <div
            className="bg-[var(--color-surface-user-msg)] px-5 py-3.5 text-[15px] leading-[1.65] text-[var(--color-text-primary)] whitespace-pre-wrap break-words"
            style={{ borderRadius: '20px 6px 20px 20px', boxShadow: '0 1px 2px rgba(124,111,217,0.08)' }}
          >
            {content}
          </div>
        )}
      </div>

      {hasText && (
        <MessageActionBar
          copyText={content}
          copyLabel="Copy prompt"
        />
      )}
    </div>
  )
}
