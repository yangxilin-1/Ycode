import { useModeStore } from '../stores/modeStore'
import { useSessionStore } from '../stores/sessionStore'
import { useTabStore } from '../stores/tabStore'
import type { SessionMode } from './types'

export function ModeSelector() {
  const currentMode = useModeStore((s) => s.currentMode)
  const setCurrentMode = useModeStore((s) => s.setCurrentMode)

  const handleSwitch = (newMode: SessionMode) => {
    if (newMode === currentMode) return
    setCurrentMode(newMode)
    useSessionStore.getState().setActiveSession(null)
    useSessionStore.getState().setCurrentView('empty')
    useTabStore.setState({ activeTabId: null })
  }

  return (
    <div
      role="tablist"
      aria-label="Mode switcher"
      className="relative inline-grid h-8 w-32 grid-cols-2 items-center rounded-lg border border-[var(--color-border)]/70 bg-[var(--color-surface-container-low)]/80 p-1 shadow-[inset_0_1px_1px_rgba(255,255,255,0.55),0_1px_2px_rgba(15,23,42,0.04)] backdrop-blur-sm"
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute left-1 top-1 h-6 w-[60px] rounded-md border border-[var(--color-border)]/60 bg-[var(--color-surface)] shadow-[0_1px_2px_rgba(15,23,42,0.10),0_4px_10px_rgba(15,23,42,0.06)] transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]"
        style={{ transform: currentMode === 'code' ? 'translateX(60px)' : 'translateX(0)' }}
      />
      <ModeTab
        active={currentMode === 'chat'}
        onClick={() => handleSwitch('chat')}
        label="Chat"
      />
      <ModeTab
        active={currentMode === 'code'}
        onClick={() => handleSwitch('code')}
        label="Code"
      />
    </div>
  )
}

function ModeTab({
  active,
  onClick,
  label,
}: {
  active: boolean
  onClick: () => void
  label: string
}) {
  return (
    <button
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={[
        'relative z-10 flex h-6 min-w-0 items-center justify-center rounded-md px-3 text-[12px] font-medium leading-none',
        'transition-[color,text-shadow] duration-150',
        'focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand)]/40',
        active
          ? 'text-[var(--color-text-primary)]'
          : 'text-[var(--color-text-tertiary)] hover:text-[var(--color-text-secondary)]',
      ].join(' ')}
    >
      {label}
    </button>
  )
}
