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
      className="inline-flex items-center gap-0"
    >
      <ModeTab
        active={currentMode === 'code'}
        onClick={() => handleSwitch('code')}
        label="Code"
      />
      <ModeTab
        active={currentMode === 'chat'}
        onClick={() => handleSwitch('chat')}
        label="Chat"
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
        'relative px-3 py-1 text-[12px] font-medium leading-none rounded-md',
        'transition-all duration-150',
        'focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand)]/40',
        active
          ? 'text-[var(--color-brand)]'
          : 'text-[var(--color-text-tertiary)] hover:text-[var(--color-text-secondary)]',
      ].join(' ')}
    >
      {label}
      {active && (
        <span className="absolute inset-x-2 -bottom-px h-[2px] rounded-full bg-[var(--color-brand)]" />
      )}
    </button>
  )
}
