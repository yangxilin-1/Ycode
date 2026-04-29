import { useState, useRef, useEffect } from 'react'
import { CircleCheck, ChevronDown } from 'lucide-react'
import { useSettingsStore } from '../../stores/settingsStore'
import { useTranslation } from '../../i18n'
import type { EffortLevel } from '../../types/settings'

const MODEL_ICONS = {
  opus: 'diamond',
  sonnet: 'auto_awesome',
  haiku: 'bolt',
} as const

type Props = {
  /** Controlled mode: model ID override */
  value?: string
  /** Controlled mode: called on change instead of updating global store */
  onChange?: (modelId: string) => void
}

export function ModelSelector({ value, onChange }: Props = {}) {
  const t = useTranslation()
  const {
    currentModel: storeModel,
    availableModels,
    effortLevel,
    activeProviderName,
    setModel,
    setEffort,
  } = useSettingsStore()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  const EFFORT_OPTIONS: { value: EffortLevel; label: string }[] = [
    { value: 'low', label: t('settings.general.effort.low') },
    { value: 'medium', label: t('settings.general.effort.medium') },
    { value: 'high', label: t('settings.general.effort.high') },
    { value: 'max', label: t('settings.general.effort.max') },
  ]

  const isControlled = value !== undefined
  const selectedModel = isControlled ? availableModels.find((m) => m.id === value) || null : storeModel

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

  const getModelIcon = (id: string): string => {
    const lower = id.toLowerCase()
    if (lower.includes('opus')) return MODEL_ICONS.opus
    if (lower.includes('sonnet')) return MODEL_ICONS.sonnet
    if (lower.includes('haiku')) return MODEL_ICONS.haiku
    return 'smart_toy'
  }

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex max-w-[240px] items-center gap-1.5 rounded-full border border-[var(--color-border)]/75 bg-[var(--color-surface-container-low)] px-2.5 py-1.5 text-xs font-medium text-[var(--color-text-secondary)] transition-all hover:border-[var(--color-border)] hover:bg-[var(--color-surface-hover)]"
      >
        <span className="material-symbols-outlined shrink-0 text-[15px] text-[var(--color-brand)] font-light">auto_awesome</span>
        <span className="truncate">{selectedModel?.name ?? t('model.selectModel')}</span>
        <ChevronDown size={14} strokeWidth={2} className="shrink-0 text-[var(--color-text-tertiary)]" />
      </button>

      {open && (
        <div className="absolute right-0 bottom-full z-50 mb-2 w-[320px] overflow-hidden rounded-[20px] border border-[var(--color-surface-glass-border)] bg-[var(--color-surface-glass)] shadow-[var(--shadow-dropdown)] backdrop-blur-xl">
          {/* Models */}
          <div className="border-b border-[var(--color-border)]/70 bg-[var(--color-surface-container-low)]/68 px-4 py-3">
            <div className="text-[10px] font-bold uppercase tracking-widest text-[var(--color-text-tertiary)]">
              {t('model.configuration')}
            </div>
            {activeProviderName && (
              <div className="mt-1 text-xs text-[var(--color-text-tertiary)]">
                {activeProviderName}
              </div>
            )}
          </div>
          <div className="p-2">
            <div className="max-h-[320px] space-y-1 overflow-y-auto pr-1">
              {availableModels.map((model) => {
                const isSelected = model.id === selectedModel?.id
                return (
                  <button
                    key={model.id}
                    onClick={() => {
                      if (isControlled) {
                        onChange?.(model.id)
                      } else {
                        setModel(model.id)
                      }
                      setOpen(false)
                    }}
                    className={`
                      w-full rounded-2xl border px-3 py-2.5 text-left transition-all
                      ${isSelected
                        ? 'border-[var(--color-brand)]/18 bg-[var(--color-primary-fixed)]'
                        : 'border-transparent hover:bg-[var(--color-surface-hover)]'
                      }
                    `}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="material-symbols-outlined shrink-0 text-[16px] text-[var(--color-text-secondary)]">
                          {getModelIcon(model.id)}
                        </span>
                        <div className="min-w-0 truncate text-sm font-medium text-[var(--color-text-primary)]">
                          {model.name}
                        </div>
                      </div>
                      {isSelected && (
                        <CircleCheck size={18} strokeWidth={2.2} className="shrink-0 text-[var(--color-brand)]" />
                      )}
                    </div>
                  </button>
                )
              })}
            </div>
          </div>

          {/* Effort — hidden in controlled mode (not relevant for task creation) */}
          {!isControlled && (
            <div className="border-t border-[var(--color-border)]/70 p-3">
              <div className="mb-2 px-1 text-[10px] font-bold uppercase tracking-widest text-[var(--color-text-tertiary)]">
                {t('model.effort')}
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {EFFORT_OPTIONS.map((opt) => {
                  const isSelected = opt.value === effortLevel
                  return (
                    <button
                      key={opt.value}
                      onClick={() => { setEffort(opt.value); setOpen(false) }}
                      className={`
                        rounded-xl border px-2 py-2 text-center text-xs font-semibold transition-all
                        ${isSelected
                          ? 'border-[var(--color-brand)] bg-[var(--color-brand)] text-white shadow-[var(--shadow-button-primary)]'
                          : 'border-[var(--color-border)]/70 bg-[var(--color-surface-container-low)] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)]'
                        }
                      `}
                    >
                      {opt.label}
                    </button>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
