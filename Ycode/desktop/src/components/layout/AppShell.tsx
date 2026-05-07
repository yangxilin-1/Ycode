import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Folder as FolderIcon,
  History,
  PanelLeft,
  PanelRight,
  SquarePen,
  SquareTerminal,
} from 'lucide-react'
import { Sidebar } from './Sidebar'
import { ContentRouter } from './ContentRouter'
import { ToastContainer } from '../shared/Toast'
import { UpdateChecker } from '../shared/UpdateChecker'
import { useSettingsStore } from '../../stores/settingsStore'
import { useUIStore } from '../../stores/uiStore'
import { useKeyboardShortcuts } from '../../hooks/useKeyboardShortcuts'
import { initializeDesktopServerUrl } from '../../lib/desktopRuntime'
import { ModeSelector } from '../../modes/ModeSelector'
import { useModeStore } from '../../stores/modeStore'
import { useProjectStore } from '../../stores/projectStore'
import { useTabStore, SETTINGS_TAB_ID, type Tab } from '../../stores/tabStore'
import { useChatStore } from '../../stores/chatStore'
import { useSessionStore } from '../../stores/sessionStore'
import { useTranslation } from '../../i18n'
import { workspaceApi } from '../../api/workspace'

const isTauri = typeof window !== 'undefined' && ('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform)
type NavigationEntry = string | null

export function AppShell() {
  const fetchSettings = useSettingsStore((s) => s.fetchAll)
  const sidebarOpen = useUIStore((s) => s.sidebarOpen)
  const setSidebarOpen = useUIStore((s) => s.setSidebarOpen)
  const activeWorkspacePanels = useUIStore((s) => s.activeWorkspacePanels)
  const terminalOpen = useUIStore((s) => s.terminalOpen)
  const toggleWorkspacePanel = useUIStore((s) => s.toggleWorkspacePanel)
  const toggleTerminal = useUIStore((s) => s.toggleTerminal)
  const addToast = useUIStore((s) => s.addToast)
  const tabs = useTabStore((s) => s.tabs)
  const activeTabId = useTabStore((s) => s.activeTabId)
  const sessions = useSessionStore((s) => s.sessions)
  const currentMode = useModeStore((s) => s.currentMode)
  const [ready, setReady] = useState(false)
  const [startupError, setStartupError] = useState<string | null>(null)
  const [navigationVersion, bumpNavigationVersion] = useState(0)
  const currentNavigationRef = useRef<NavigationEntry | undefined>(undefined)
  const backStackRef = useRef<NavigationEntry[]>([])
  const forwardStackRef = useRef<NavigationEntry[]>([])
  const skipHistoryRef = useRef(false)
  const t = useTranslation()
  const activeTab = tabs.find((tab) => tab.sessionId === activeTabId)
  const activeSession = sessions.find((session) => session.id === activeTabId)
  const isSettingsSurface = activeTab?.type === 'settings'
  const isSessionSurface = !activeTab || activeTab.type === 'session'
  const surfaceMode = activeSession?.mode ?? currentMode
  const isCodeSurface = isSessionSurface && surfaceMode === 'code'
  const isChatSurface = isSessionSurface && surfaceMode === 'chat'
  const topToolCount = isCodeSurface ? 4 : isChatSurface ? 1 : 0
  const canNavigateBack = navigationVersion >= 0 && hasValidNavigationTarget(backStackRef.current, tabs)
  const canNavigateForward = navigationVersion >= 0 && hasValidNavigationTarget(forwardStackRef.current, tabs)

  const handleNewSession = () => {
    if (currentMode === 'code' && activeSession?.mode !== 'chat' && activeSession?.workDir) {
      useProjectStore.getState().setSelectedWorkDir(activeSession.workDir)
    } else if (currentMode === 'chat') {
      useProjectStore.getState().setSelectedWorkDir(null)
    }
    useSessionStore.setState({ activeSessionId: null, currentView: 'empty' })
    useTabStore.setState({ activeTabId: null })
  }

  const navigateHistory = (direction: -1 | 1) => {
    const sourceStack = direction === -1 ? backStackRef.current : forwardStackRef.current
    const target = popValidNavigationTarget(sourceStack, useTabStore.getState().tabs)
    if (target === undefined) return

    const destinationStack = direction === -1 ? forwardStackRef.current : backStackRef.current
    destinationStack.push(currentNavigationRef.current ?? activeTabId ?? null)
    skipHistoryRef.current = true
    currentNavigationRef.current = target
    activateNavigationTarget(target)
    bumpNavigationVersion((version) => version + 1)
  }

  useEffect(() => {
    let cancelled = false

    const bootstrap = async () => {
      try {
        await initializeDesktopServerUrl()
        await fetchSettings()
        useModeStore.getState().restoreModes()

        // Restore tabs from localStorage
        await useTabStore.getState().restoreTabs()
        const activeId = useTabStore.getState().activeTabId
        if (activeId) {
          useChatStore.getState().connectToSession(activeId)
        }
        if (!cancelled) {
          setReady(true)
        }
      } catch (error) {
        if (!cancelled) {
          setStartupError(error instanceof Error ? error.message : String(error))
          setReady(false)
        }
      }
    }

    void bootstrap()

    return () => {
      cancelled = true
    }
  }, [fetchSettings])

  // Listen for native menu navigation events.
  useEffect(() => {
    let unlisten: (() => void) | undefined
    import(/* @vite-ignore */ '@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<string>('native-menu-navigate', () => {
          useTabStore.getState().openTab(SETTINGS_TAB_ID, 'Settings', 'settings')
        }),
      )
      .then((fn) => { unlisten = fn })
      .catch(() => {})
    return () => { unlisten?.() }
  }, [])

  useEffect(() => {
    if (!ready) return

    const next = activeTabId ?? null
    if (currentNavigationRef.current === undefined) {
      currentNavigationRef.current = next
      bumpNavigationVersion((version) => version + 1)
      return
    }

    if (skipHistoryRef.current) {
      skipHistoryRef.current = false
      currentNavigationRef.current = next
      bumpNavigationVersion((version) => version + 1)
      return
    }

    const previous = currentNavigationRef.current
    if (previous === next) return

    backStackRef.current.push(previous)
    if (backStackRef.current.length > 80) backStackRef.current.shift()
    forwardStackRef.current = []
    currentNavigationRef.current = next
    bumpNavigationVersion((version) => version + 1)
  }, [activeTabId, ready])

  useKeyboardShortcuts()

  if (startupError) {
    return (
      <div className="h-screen flex items-center justify-center bg-[var(--color-surface)] px-6">
        <div className="max-w-xl rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface-container-low)] p-6">
          <h1 className="text-lg font-semibold text-[var(--color-text-primary)]">
            {t('app.serverFailed')}
          </h1>
          <p className="mt-2 text-sm text-[var(--color-text-secondary)]">
            {startupError}
          </p>
        </div>
      </div>
    )
  }

  if (!ready) {
    return (
      <div className="h-screen flex items-center justify-center bg-[var(--color-surface)] text-[var(--color-text-secondary)]">
        {t('app.launching')}
      </div>
    )
  }

  return (
    <div className="relative h-screen overflow-hidden bg-[var(--color-surface-sidebar)]">
      <TopAppBar
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen(!sidebarOpen)}
        canNavigateBack={canNavigateBack}
        canNavigateForward={canNavigateForward}
        onNavigateBack={() => navigateHistory(-1)}
        onNavigateForward={() => navigateHistory(1)}
        t={t}
      />
      <div
        data-testid="sidebar-shell"
        data-state={sidebarOpen ? 'open' : 'closed'}
        className="sidebar-shell absolute bottom-0 left-0 top-[var(--app-topbar-height)] z-10"
        aria-hidden={!sidebarOpen}
      >
        <Sidebar />
      </div>
      <main
        id="content-area"
        data-sidebar-state={sidebarOpen ? 'open' : 'closed'}
        className="app-content-card absolute bottom-0 right-0 top-[var(--app-topbar-height)] z-20 flex flex-col overflow-hidden rounded-tl-[18px] transition-[left] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
        style={{ left: sidebarOpen ? 'var(--sidebar-width)' : '0px' }}
      >
        <div
          data-tauri-drag-region
          className={`content-surface-header relative h-[40px] flex items-center justify-center flex-shrink-0 select-none ${
            isSessionSurface ? 'content-surface-header--conversation' : ''
          }`}
        >
          {!sidebarOpen && (
            <div className="absolute left-2 top-1/2 -translate-y-1/2 flex items-center">
              <HeaderIconButton
                icon={<SquarePen size={16} strokeWidth={1.9} />}
                active={false}
                label={t('sidebar.newSession')}
                onClick={handleNewSession}
              />
            </div>
          )}
          <div
            data-tauri-drag-region
            className="absolute top-0 flex h-full min-w-0 items-center"
            style={{
              left: sidebarOpen ? 18 : 48,
              right: topToolCount > 0 ? 18 + topToolCount * 36 : 16,
            }}
          >
            {!isSettingsSurface && (
              <SessionHeaderTitle
                title={activeSession?.title || activeTab?.title || ''}
                workDir={isCodeSurface ? activeSession?.workDir : null}
                onOpenFolder={() => {
                  if (!activeSession?.id || !activeSession.workDir) return
                  void revealProjectFolder(activeSession.id, activeSession.workDir, (message) => {
                    addToast({ type: 'error', message })
                  })
                }}
              />
            )}
          </div>
          {topToolCount > 0 && (
            <div className="absolute right-4 top-0 flex h-full items-center gap-3">
              {isCodeSurface && (
                <HeaderIconButton
                  icon={<SquareTerminal size={16} strokeWidth={2} />}
                  active={terminalOpen}
                  label="终端"
                  onClick={toggleTerminal}
                />
              )}
              {isCodeSurface && (
                <HeaderIconButton
                  icon={<FolderIcon size={16} strokeWidth={2} />}
                  active={activeWorkspacePanels.includes('files')}
                  label="文件"
                  onClick={() => toggleWorkspacePanel('files')}
                />
              )}
              {isCodeSurface && (
                <HeaderIconButton
                  icon={<History size={16} strokeWidth={2} />}
                  active={activeWorkspacePanels.includes('timeline')}
                  label="时间线"
                  onClick={() => toggleWorkspacePanel('timeline')}
                />
              )}
              <HeaderIconButton
                icon={<PanelRight size={16} strokeWidth={2} />}
                active={activeWorkspacePanels.includes('preview')}
                label="预览"
                onClick={() => toggleWorkspacePanel('preview')}
              />
            </div>
          )}
        </div>
        <ContentRouter />
      </main>
      <ToastContainer />
      <UpdateChecker />
    </div>
  )
}

function hasValidNavigationTarget(stack: NavigationEntry[], tabs: Tab[]): boolean {
  return stack.some((entry) => isValidNavigationTarget(entry, tabs))
}

function popValidNavigationTarget(stack: NavigationEntry[], tabs: Tab[]): NavigationEntry | undefined {
  while (stack.length > 0) {
    const entry = stack.pop() ?? null
    if (isValidNavigationTarget(entry, tabs)) return entry
  }
  return undefined
}

function isValidNavigationTarget(entry: NavigationEntry, tabs: Tab[]): boolean {
  return entry === null || tabs.some((tab) => tab.sessionId === entry)
}

function activateNavigationTarget(entry: NavigationEntry) {
  if (entry === null) {
    useTabStore.setState({ activeTabId: null })
    useTabStore.getState().saveTabs()
    useSessionStore.getState().setActiveSession(null)
    useSessionStore.getState().setCurrentView('empty')
    return
  }

  const tab = useTabStore.getState().tabs.find((item) => item.sessionId === entry)
  if (!tab) return

  useTabStore.getState().setActiveTab(entry)
  if (tab.type === 'session') {
    useSessionStore.getState().setActiveSession(entry)
    useSessionStore.getState().setCurrentView('session')
    useChatStore.getState().connectToSession(entry)
    return
  }

  useSessionStore.getState().setActiveSession(null)
  useSessionStore.getState().setCurrentView(tab.type)
}

function TopAppBar({
  sidebarOpen,
  onToggleSidebar,
  canNavigateBack,
  canNavigateForward,
  onNavigateBack,
  onNavigateForward,
  t,
}: {
  sidebarOpen: boolean
  onToggleSidebar: () => void
  canNavigateBack: boolean
  canNavigateForward: boolean
  onNavigateBack: () => void
  onNavigateForward: () => void
  t: ReturnType<typeof useTranslation>
}) {
  return (
    <div
      data-tauri-drag-region
      className="absolute inset-x-0 top-0 z-40 h-[var(--app-topbar-height)] select-none"
      style={{ background: 'var(--color-surface-sidebar)' }}
    >
      <div className="relative flex h-full items-center justify-center" data-tauri-drag-region>
        <div
          className="absolute top-0 flex h-full items-center gap-1"
          style={{ left: isTauri && isMac ? 78 : 10 }}
        >
          <TopBarIconButton
            label={sidebarOpen ? t('sidebar.collapse') : t('sidebar.expand')}
            onClick={onToggleSidebar}
            icon={<PanelLeft size={16} strokeWidth={1.8} />}
          />
          <TopBarIconButton
            label={t('titlebar.previousTab')}
            onClick={onNavigateBack}
            disabled={!canNavigateBack}
            icon={<ArrowLeft size={17} strokeWidth={1.65} />}
          />
          <TopBarIconButton
            label={t('titlebar.nextTab')}
            onClick={onNavigateForward}
            disabled={!canNavigateForward}
            icon={<ArrowRight size={17} strokeWidth={1.65} />}
          />
        </div>
        <ModeSelector />
        {isTauri && !isMac && <WindowControls />}
      </div>
    </div>
  )
}

function TopBarIconButton({
  icon,
  label,
  onClick,
  disabled = false,
}: {
  icon: ReactNode
  label: string
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
        disabled
          ? 'cursor-default text-[var(--color-text-tertiary)]/35'
          : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]'
      }`}
    >
      {icon}
    </button>
  )
}

function SessionHeaderTitle({
  title,
  workDir,
  onOpenFolder,
}: {
  title: string
  workDir?: string | null
  onOpenFolder: () => void
}) {
  if (!title && !workDir) return null

  return (
    <div className="flex min-w-0 items-center gap-2" data-tauri-drag-region>
      {title && (
        <span className="min-w-0 truncate text-sm font-semibold text-[var(--color-text-primary)]">
          {title}
        </span>
      )}
      {workDir && (
        <button
          type="button"
          onClick={onOpenFolder}
          className="inline-flex min-w-0 max-w-[190px] items-center gap-1 truncate rounded px-1 py-0.5 text-[12px] text-[var(--color-text-tertiary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]"
          title={`打开所在文件夹：${workDir}`}
        >
          <span className="truncate">{folderName(workDir)}</span>
        </button>
      )}
    </div>
  )
}

function HeaderIconButton({
  icon,
  active,
  label,
  onClick,
}: {
  icon: ReactNode
  active: boolean
  label: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
        active
          ? 'bg-[var(--color-surface-selected)] text-[var(--color-text-primary)] shadow-sm'
          : 'text-[var(--color-text-tertiary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]'
      }`}
      aria-label={label}
      title={label}
    >
      {icon}
    </button>
  )
}

function folderName(workDir: string): string {
  const normalized = workDir.replace(/\\/g, '/')
  return normalized.split('/').filter(Boolean).pop() || workDir
}

async function revealProjectFolder(
  sessionId: string,
  workDir: string,
  fallback: (message: string) => void,
) {
  try {
    const result = await workspaceApi.reveal(sessionId)
    if (!result.ok) throw new Error(result.error || '无法打开文件夹')
  } catch (error) {
    try {
      const { open } = await import(/* @vite-ignore */ '@tauri-apps/plugin-shell')
      await open(workDir)
      return
    } catch { /* fallback below */ }
    fallback(error instanceof Error ? error.message : `无法打开文件夹：${workDir}`)
  }
}

function WindowControls() {
  const handleMinimize = async () => {
    try {
      const { getCurrentWindow } = await import(/* @vite-ignore */ '@tauri-apps/api/window')
      await getCurrentWindow().minimize()
    } catch { /* noop */ }
  }
  const handleToggleMaximize = async () => {
    try {
      const { getCurrentWindow } = await import(/* @vite-ignore */ '@tauri-apps/api/window')
      await getCurrentWindow().toggleMaximize()
    } catch { /* noop */ }
  }
  const handleClose = async () => {
    try {
      const { getCurrentWindow } = await import(/* @vite-ignore */ '@tauri-apps/api/window')
      await getCurrentWindow().close()
    } catch { /* noop */ }
  }
  return (
    <div className="absolute right-0 top-0 h-full flex items-stretch">
      <button
        type="button"
        onClick={handleMinimize}
        aria-label="Minimize"
        title="Minimize"
        className="flex h-full w-11 items-center justify-center text-[var(--color-text-tertiary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]"
      >
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2">
          <line x1="2" y1="6" x2="10" y2="6" />
        </svg>
      </button>
      <button
        type="button"
        onClick={handleToggleMaximize}
        aria-label="Maximize"
        title="Maximize"
        className="flex h-full w-11 items-center justify-center text-[var(--color-text-tertiary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]"
      >
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2">
          <rect x="2.5" y="2.5" width="7" height="7" />
        </svg>
      </button>
      <button
        type="button"
        onClick={handleClose}
        aria-label="Close"
        title="Close"
        className="flex h-full w-11 items-center justify-center text-[var(--color-text-tertiary)] transition-colors hover:bg-[var(--color-error)] hover:text-white"
      >
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2">
          <line x1="2.5" y1="2.5" x2="9.5" y2="9.5" />
          <line x1="9.5" y1="2.5" x2="2.5" y2="9.5" />
        </svg>
      </button>
    </div>
  )
}
