import type { ReactNode } from 'react'
import { Code2, MessagesSquare } from 'lucide-react'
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
      className="mode-switcher"
    >
      <span
        aria-hidden="true"
        className="mode-switcher-indicator pointer-events-none"
        style={{ transform: currentMode === 'code' ? 'translateX(calc(100% + 8px))' : 'translateX(0)' }}
      />
      <ModeTab
        active={currentMode === 'chat'}
        onClick={() => handleSwitch('chat')}
        label="Chat"
        icon={<MessagesSquare size={14} strokeWidth={1.9} />}
      />
      <ModeTab
        active={currentMode === 'code'}
        onClick={() => handleSwitch('code')}
        label="Code"
        icon={<Code2 size={14} strokeWidth={1.9} />}
      />
    </div>
  )
}

function ModeTab({
  active,
  onClick,
  label,
  icon,
}: {
  active: boolean
  onClick: () => void
  label: string
  icon: ReactNode
}) {
  return (
    <button
      role="tab"
      aria-selected={active}
      onClick={onClick}
      data-active={active}
      className="mode-switcher-tab focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand)]/35"
    >
      {icon}
      {label}
    </button>
  )
}
