import type { ReactNode } from 'react'

type Props = {
  title?: string
  children: ReactNode
  className?: string
}

/**
 * Compact terminal-style wrapper for Bash commands, tool results, and code viewers.
 */
export function TerminalChrome({ title, children, className = '' }: Props) {
  return (
    <div className={`overflow-hidden rounded-2xl border border-[var(--color-outline-variant)]/20 bg-[var(--color-surface-dim)] ${className}`}>
      {/* Title bar */}
      <div className="flex items-center gap-2 border-b border-[var(--color-terminal-border)] bg-[var(--color-terminal-header)] px-3 py-2">
        {title && (
          <span className="truncate font-[var(--font-mono)] text-[10px] text-[var(--color-terminal-muted)]">
            {title}
          </span>
        )}
      </div>
      {/* Content */}
      <div className="bg-[var(--color-terminal-bg)] text-[var(--color-terminal-fg)]">
        {children}
      </div>
    </div>
  )
}
