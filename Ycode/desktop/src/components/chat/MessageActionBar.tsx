import { RotateCcw } from 'lucide-react'
import { CopyButton } from '../shared/CopyButton'

type Props = {
  copyText?: string
  copyLabel: string
  onRewind?: () => void
  rewindLabel?: string
}

export function MessageActionBar({
  copyText,
  copyLabel,
  onRewind,
  rewindLabel = 'Rewind to here',
}: Props) {
  const hasCopy = Boolean(copyText?.trim())

  if (!hasCopy && !onRewind) return null

  return (
    <div className="flex shrink-0 flex-col gap-1 pb-3 pt-1 opacity-0 transition-opacity duration-200 group-hover:opacity-100">
      {onRewind && (
        <button
          type="button"
          onClick={onRewind}
          className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-tertiary)] transition-colors hover:border-[var(--color-brand)]/40 hover:text-[var(--color-brand)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand)]/30"
          aria-label={rewindLabel}
          title={rewindLabel}
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
      {hasCopy && (
        <CopyButton
          text={copyText!}
          label={copyLabel}
          className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-tertiary)] transition-colors hover:border-[var(--color-brand)]/40 hover:text-[var(--color-brand)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand)]/30"
        />
      )}
    </div>
  )
}
