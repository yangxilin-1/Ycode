import { useState, useRef, useEffect } from 'react'
import { createPortal } from 'react-dom'
import {
  ChevronDown,
  CircleCheck,
  DraftingCompass,
  Gavel,
  ShieldCheck,
  Zap,
  type LucideIcon,
} from 'lucide-react'
import { useSettingsStore } from '../../stores/settingsStore'
import { useChatStore } from '../../stores/chatStore'
import { useTabStore } from '../../stores/tabStore'
import { useTranslation } from '../../i18n'
import type { PermissionMode } from '../../types/settings'

const MODE_ICONS: Record<PermissionMode, LucideIcon> = {
  default: ShieldCheck,
  acceptEdits: Zap,
  plan: DraftingCompass,
  bypassPermissions: Gavel,
  dontAsk: Gavel,
}

type Props = {
  workDir?: string
  /** Controlled mode: override current value */
  value?: PermissionMode
  /** Controlled mode: called on change instead of updating global store */
  onChange?: (mode: PermissionMode) => void
}

export function PermissionModeSelector({ value, onChange }: Props = {}) {
  const t = useTranslation()
  const { permissionMode: storeMode, setPermissionMode } = useSettingsStore()
  const setSessionPermissionMode = useChatStore((s) => s.setSessionPermissionMode)
  const activeTabId = useTabStore((s) => s.activeTabId)
  const [open, setOpen] = useState(false)
  const [confirmDialog, setConfirmDialog] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  const isControlled = value !== undefined
  const currentMode = isControlled ? value : storeMode

  const PERMISSION_ITEMS: Array<{
    value: PermissionMode
    label: string
    description: string
    icon: LucideIcon
    color?: string
  }> = [
    {
      value: 'default',
      label: t('permMode.askPermissions'),
      description: t('permMode.askPermDesc'),
      icon: ShieldCheck,
    },
    {
      value: 'acceptEdits',
      label: t('permMode.autoAccept'),
      description: t('permMode.autoAcceptDesc'),
      icon: Zap,
    },
    {
      value: 'plan',
      label: t('permMode.planMode'),
      description: t('permMode.planModeDesc'),
      icon: DraftingCompass,
      color: 'text-[var(--color-tertiary)]',
    },
    {
      value: 'bypassPermissions',
      label: t('permMode.bypass'),
      description: t('permMode.bypassDesc'),
      icon: Gavel,
      color: 'text-[var(--color-error)]',
    },
  ]

  const MODE_LABELS: Record<PermissionMode, string> = {
    default: t('permMode.label.default'),
    acceptEdits: t('permMode.label.acceptEdits'),
    plan: t('permMode.label.plan'),
    bypassPermissions: t('permMode.label.bypassPermissions'),
    dontAsk: t('permMode.label.dontAsk'),
  }

  const CurrentIcon = MODE_ICONS[currentMode]

  useEffect(() => {
    if (!open) return
    const handleClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', handleClick)
    document.addEventListener('keydown', handleEsc)
    return () => {
      document.removeEventListener('mousedown', handleClick)
      document.removeEventListener('keydown', handleEsc)
    }
  }, [open])

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1.5 px-2.5 py-1.5 bg-[var(--color-surface-container-low)] hover:bg-[var(--color-surface-hover)] rounded-full text-xs font-medium text-[var(--color-text-secondary)] transition-colors"
      >
        <CurrentIcon size={15} strokeWidth={2} className="text-[var(--color-text-tertiary)]" />
        <span>{MODE_LABELS[currentMode]}</span>
        <ChevronDown size={14} strokeWidth={2} className="text-[var(--color-text-tertiary)]" />
      </button>

      {open && (
        <div className="absolute left-0 bottom-full mb-2 w-[320px] rounded-xl bg-[var(--color-surface-container-lowest)] border border-[var(--color-border)] shadow-[var(--shadow-dropdown)] z-50 py-2">
          <div className="px-4 py-2 text-[10px] font-bold uppercase tracking-widest text-[var(--color-text-tertiary)]">
            {t('permMode.executionPermissions')}
          </div>
          {PERMISSION_ITEMS.map((item) => {
            const ItemIcon = item.icon
            return (
              <button
                key={item.value}
                onClick={() => {
                  if (item.value === 'bypassPermissions') {
                    setOpen(false)
                    setConfirmDialog(true)
                    return
                  }
                  if (isControlled) {
                    onChange?.(item.value)
                  } else {
                    void setPermissionMode(item.value)
                    if (activeTabId) setSessionPermissionMode(activeTabId, item.value)
                  }
                  setOpen(false)
                }}
                className="w-full flex items-start gap-3 px-4 py-3 text-left transition-colors hover:text-[var(--color-text-primary)]"
              >
                <span className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center ${item.color || 'text-[var(--color-text-tertiary)]'}`}>
                  <ItemIcon size={20} strokeWidth={2} />
                </span>
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-semibold text-[var(--color-text-primary)]">{item.label}</div>
                  <div className="text-xs text-[var(--color-text-tertiary)] mt-0.5">{item.description}</div>
                </div>
                {item.value === currentMode && (
                  <CircleCheck size={18} strokeWidth={2.2} className="mt-0.5 shrink-0 text-[var(--color-brand)]" />
                )}
              </button>
            )
          })}
        </div>
      )}

      {/* Full access confirmation dialog */}
      {confirmDialog && createPortal(
        <div className="fixed inset-0 z-[100] flex items-start justify-center bg-black/18 px-6 pt-14" onClick={() => setConfirmDialog(false)}>
          <div
            className="w-full max-w-[650px] rounded-[22px] border border-[var(--color-border)] bg-[var(--color-surface-container-lowest)] px-6 py-6 shadow-[var(--shadow-dropdown)]"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="text-[22px] font-bold leading-tight text-[var(--color-text-primary)]">
              {t('permMode.enableBypassTitle')}
            </h2>
            <div className="mt-4 space-y-4 text-sm leading-6 text-[var(--color-text-secondary)]">
              <p>{t('permMode.enableBypassBody')}</p>
              <p>{t('permMode.enableBypassWarning')}</p>
            </div>

            <div className="mt-8 flex items-center justify-end gap-3">
              <button
                onClick={() => setConfirmDialog(false)}
                className="rounded-xl bg-[var(--color-inverse-surface)] px-5 py-2.5 text-sm font-semibold text-[var(--color-inverse-on-surface)] transition-opacity hover:opacity-90"
              >
                {t('common.cancel')}
              </button>
              <button
                onClick={() => {
                  if (isControlled) {
                    onChange?.('bypassPermissions')
                  } else {
                    void setPermissionMode('bypassPermissions')
                    if (activeTabId) setSessionPermissionMode(activeTabId, 'bypassPermissions')
                  }
                  setConfirmDialog(false)
                }}
                className="rounded-xl bg-[var(--color-error-container)] px-5 py-2.5 text-sm font-semibold text-[var(--color-error)] transition-opacity hover:opacity-90"
              >
                {t('permMode.enableBypassBtn')}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}
