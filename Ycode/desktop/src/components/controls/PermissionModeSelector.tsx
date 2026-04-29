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

const MODE_ACCENTS: Partial<Record<PermissionMode, {
  icon: string
  hover: string
  selected: string
}>> = {
  plan: {
    icon: 'text-[var(--color-tertiary)]',
    hover: 'hover:bg-[var(--color-tertiary-container)]/12',
    selected: 'border-[var(--color-tertiary)]/18 bg-[var(--color-tertiary-container)]/14',
  },
  bypassPermissions: {
    icon: 'text-[var(--color-error)]',
    hover: 'hover:bg-[var(--color-error-container)]/22',
    selected: 'border-[var(--color-error)]/18 bg-[var(--color-error-container)]/18',
  },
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
        aria-expanded={open}
        className="flex items-center gap-1.5 rounded-full border border-[var(--color-border)]/75 bg-[var(--color-surface-container-low)] px-2.5 py-1.5 text-xs font-medium text-[var(--color-text-secondary)] transition-all hover:border-[var(--color-border)] hover:bg-[var(--color-surface-hover)]"
      >
        <CurrentIcon size={15} strokeWidth={2} className="text-[var(--color-text-tertiary)]" />
        <span>{MODE_LABELS[currentMode]}</span>
        <ChevronDown size={14} strokeWidth={2} className="text-[var(--color-text-tertiary)]" />
      </button>

      {open && (
        <div
          className="absolute left-0 bottom-full z-50 mb-2 w-[340px] overflow-hidden rounded-[20px] border border-[var(--color-surface-glass-border)] bg-[var(--color-surface-glass)] shadow-[var(--shadow-dropdown)] backdrop-blur-xl"
        >
          <div className="border-b border-[var(--color-border)]/70 bg-[var(--color-surface-container-low)]/68 px-4 py-3">
            <div className="text-[10px] font-bold uppercase tracking-widest text-[var(--color-text-tertiary)]">
              {t('permMode.executionPermissions')}
            </div>
          </div>
          <div className="space-y-1 p-2">
            {PERMISSION_ITEMS.map((item) => {
              const ItemIcon = item.icon
              const isSelected = item.value === currentMode
              const accent = MODE_ACCENTS[item.value]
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
                  className={[
                    'w-full rounded-2xl border px-4 py-3 text-left transition-all',
                    isSelected
                      ? accent?.selected ?? 'border-[var(--color-brand)]/16 bg-[var(--color-primary-fixed)]'
                      : `border-transparent ${accent?.hover ?? 'hover:bg-[var(--color-surface-hover)]'}`,
                  ].join(' ')}
                >
                  <div className="flex items-start gap-3">
                    <span className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--color-surface-container-low)] ${accent?.icon ?? item.color ?? 'text-[var(--color-text-tertiary)]'}`}>
                      <ItemIcon size={18} strokeWidth={2} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-3">
                        <div className="text-sm font-semibold text-[var(--color-text-primary)]">{item.label}</div>
                        {isSelected && (
                          <CircleCheck size={18} strokeWidth={2.2} className="shrink-0 text-[var(--color-brand)]" />
                        )}
                      </div>
                      <div className="mt-1 text-xs leading-5 text-[var(--color-text-tertiary)]">{item.description}</div>
                    </div>
                  </div>
                </button>
              )
            })}
          </div>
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
            <p className="mt-2 text-sm text-[var(--color-text-tertiary)]">
              {t('permMode.enableBypassSubtitle')}
            </p>
            <div className="mt-4 space-y-4 text-sm leading-6 text-[var(--color-text-secondary)]">
              <p>{t('permMode.enableBypassBody')}</p>
              <div className="rounded-2xl border border-[var(--color-error)]/12 bg-[var(--color-error-container)]/18 p-4">
                <div className="text-sm font-semibold text-[var(--color-error)]">{t('permMode.bypass')}</div>
                <div className="mt-2 space-y-1 text-sm text-[var(--color-text-secondary)]">
                  <p>{t('permMode.permReadWrite')}</p>
                  <p>{t('permMode.permShell')}</p>
                  <p>{t('permMode.permPackages')}</p>
                </div>
              </div>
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
