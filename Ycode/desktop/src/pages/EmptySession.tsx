import { useEffect, useMemo, useRef, useState } from 'react'
import { skillsApi } from '../api/skills'
import { useTranslation } from '../i18n'
import { useSessionStore } from '../stores/sessionStore'
import { useChatStore } from '../stores/chatStore'
import { useUIStore } from '../stores/uiStore'
import { useTabStore } from '../stores/tabStore'
import { useModeStore } from '../stores/modeStore'
import { useProjectStore } from '../stores/projectStore'
import { useSettingsStore } from '../stores/settingsStore'
import { getPathLabel } from '../lib/pathLabel'
import { DirectoryPicker } from '../components/shared/DirectoryPicker'
import { PermissionModeSelector } from '../components/controls/PermissionModeSelector'
import { ModelSelector } from '../components/controls/ModelSelector'
import { AttachmentGallery } from '../components/chat/AttachmentGallery'
import { FileSearchMenu, type FileSearchMenuAction, type FileSearchMenuHandle } from '../components/chat/FileSearchMenu'
import {
  filterSlashCommands,
  findAtTrigger,
  findSlashToken,
  getFallbackSlashCommands,
  insertSlashTrigger,
  mergeSlashCommands,
  replaceAtToken,
  replaceSlashCommand,
} from '../components/chat/composerUtils'
import type { AttachmentRef } from '../types/chat'
import type { SlashCommandOption } from '../components/chat/composerUtils'

type Attachment = {
  id: string
  name: string
  type: 'image' | 'file'
  mimeType?: string
  previewUrl?: string
  data?: string
}

export function EmptySession() {
  const t = useTranslation()
  const [input, setInput] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [workDir, setWorkDir] = useState('')
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [plusMenuOpen, setPlusMenuOpen] = useState(false)
  const [slashMenuOpen, setSlashMenuOpen] = useState(false)
  const [fileSearchOpen, setFileSearchOpen] = useState(false)
  const [atFilter, setAtFilter] = useState('')
  const [atCursorPos, setAtCursorPos] = useState(-1)
  const [slashFilter, setSlashFilter] = useState('')
  const [slashSelectedIndex, setSlashSelectedIndex] = useState(0)
  const [slashCommands, setSlashCommands] = useState<SlashCommandOption[]>([])
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const plusMenuRef = useRef<HTMLDivElement>(null)
  const slashMenuRef = useRef<HTMLDivElement>(null)
  const fileSearchRef = useRef<FileSearchMenuHandle>(null)
  const slashItemRefs = useRef<(HTMLButtonElement | null)[]>([])
  const createSession = useSessionStore((state) => state.createSession)
  const sendMessage = useChatStore((state) => state.sendMessage)
  const connectToSession = useChatStore((state) => state.connectToSession)
  const setActiveView = useUIStore((state) => state.setActiveView)
  const addToast = useUIStore((state) => state.addToast)
  const currentMode = useModeStore((state) => state.currentMode)
  const selectedWorkDir = useProjectStore((state) => state.selectedWorkDir)
  const locale = useSettingsStore((state) => state.locale)
  const isChatMode = currentMode === 'chat'
  const canUseSessionTools = true
  const canUseProjectTools = currentMode === 'code'
  const canUseAtMentions = canUseSessionTools
  const canUseAttachments = canUseSessionTools
  const canUseSlashCommands = canUseSessionTools

  // 项目选择自动同步到输入框底部的目录
  useEffect(() => {
    if (currentMode === 'code' && selectedWorkDir) {
      setWorkDir(selectedWorkDir)
    }
  }, [selectedWorkDir, currentMode])

  // Chat 模式下只保留会话级输入能力，不保留项目目录上下文。
  useEffect(() => {
    if (currentMode === 'chat' && workDir) {
      setWorkDir('')
    }
    if (!canUseAtMentions) {
      setFileSearchOpen(false)
      setAtFilter('')
      setAtCursorPos(-1)
    }
  }, [canUseAtMentions, currentMode, workDir])

  useEffect(() => {
    textareaRef.current?.focus()
  }, [])

  useEffect(() => {
    if (!plusMenuOpen) return
    const handleClick = (event: MouseEvent) => {
      if (plusMenuRef.current && !plusMenuRef.current.contains(event.target as Node)) {
        setPlusMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [plusMenuOpen])

  useEffect(() => {
    if (!slashMenuOpen) return
    const handleClick = (event: MouseEvent) => {
      if (
        slashMenuRef.current &&
        !slashMenuRef.current.contains(event.target as Node) &&
        textareaRef.current &&
        !textareaRef.current.contains(event.target as Node)
      ) {
        setSlashMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [slashMenuOpen])

  useEffect(() => {
    if (!fileSearchOpen) return
    const handleClick = (event: MouseEvent) => {
      const menu = document.getElementById('file-search-menu')
      if (
        menu &&
        !menu.contains(event.target as Node) &&
        textareaRef.current &&
        !textareaRef.current.contains(event.target as Node)
      ) {
        setFileSearchOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [fileSearchOpen])

  useEffect(() => {
    let cancelled = false

    if (!canUseProjectTools) {
      setSlashCommands([])
      return () => {
        cancelled = true
      }
    }

    skillsApi.list(workDir || undefined)
      .then(({ skills }) => {
        if (cancelled) return
        setSlashCommands(
          skills
            .filter((skill) => skill.userInvocable)
            .map((skill) => ({
              name: skill.name,
              description: skill.description,
            })),
        )
      })
      .catch(() => {
        if (!cancelled) {
          setSlashCommands([])
        }
      })

    return () => {
      cancelled = true
    }
  }, [workDir, canUseProjectTools])

  const filteredCommands = useMemo(() => {
    const fallback = getFallbackSlashCommands(locale, isChatMode ? 'chat' : 'code')
    const source = mergeSlashCommands(slashCommands, fallback)
    return filterSlashCommands(source, slashFilter)
  }, [isChatMode, locale, slashCommands, slashFilter])

  const atActions: FileSearchMenuAction[] = useMemo(() => [
    {
      id: 'computer-use',
      label: 'Computer Use',
      description: locale === 'zh'
        ? '控制本机应用、屏幕、键盘和鼠标'
        : 'Control local apps, screen, keyboard, and mouse',
      insertText: 'Computer Use',
      aliases: ['computer', 'use', 'desktop', '电脑', '桌面', '控制', '应用'],
    },
  ], [locale])

  useEffect(() => {
    setSlashSelectedIndex(0)
  }, [slashFilter])

  useEffect(() => {
    const activeItem = slashMenuOpen ? slashItemRefs.current[slashSelectedIndex] : null
    if (typeof activeItem?.scrollIntoView === 'function') {
      activeItem.scrollIntoView({ block: 'nearest' })
    }
  }, [slashMenuOpen, slashSelectedIndex])

  const handleSubmit = async () => {
    const hasText = input.trim().length > 0
    if ((!hasText && (!canUseAttachments || attachments.length === 0)) || isSubmitting) return

    setIsSubmitting(true)
    try {
      const effectiveWorkDir = currentMode === 'chat' ? undefined : (workDir || undefined)
      const sessionId = await createSession(effectiveWorkDir, currentMode)
      setActiveView('code')
      useTabStore.getState().openTab(sessionId, 'New Session')
      connectToSession(sessionId)
      const attachmentPayload: AttachmentRef[] = canUseAttachments
        ? attachments.map((attachment) => ({
            type: attachment.type,
            name: attachment.name,
            data: attachment.data,
            mimeType: attachment.mimeType,
          }))
        : []
      sendMessage(sessionId, input, attachmentPayload)
      setInput('')
      setAttachments([])
    } catch (error) {
      addToast({
        type: 'error',
        message: error instanceof Error ? error.message : t('empty.failedToCreate'),
      })
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleInputChange = (value: string, cursorPos: number) => {
    setInput(value)

    if (!canUseSlashCommands) {
      setSlashMenuOpen(false)
    } else {
      const token = findSlashToken(value, cursorPos)
      if (!token) {
        setSlashMenuOpen(false)
      } else {
        setSlashFilter(token.filter)
        setSlashMenuOpen(true)
      }
    }

    if (!canUseAtMentions) {
      setFileSearchOpen(false)
      setAtFilter('')
      setAtCursorPos(-1)
      return
    }

    const token = findAtTrigger(value, cursorPos)
    if (!token) {
      setFileSearchOpen(false)
      setAtFilter('')
      setAtCursorPos(-1)
    } else {
      setAtFilter(token.filter)
      setAtCursorPos(cursorPos)
      setSlashMenuOpen(false)
      setFileSearchOpen(true)
    }
  }

  const handleKeyDown = (event: React.KeyboardEvent) => {
    // Ignore key events during IME composition (e.g. Chinese input method)
    if (event.nativeEvent.isComposing) return

    // Route file search navigation keys to FileSearchMenu
    if (fileSearchOpen) {
      const key = event.key
      if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Enter' || key === 'Tab' || key === 'Escape') {
        event.preventDefault()
        if (key === 'Escape') {
          setFileSearchOpen(false)
          setAtFilter('')
          setAtCursorPos(-1)
          return
        }
        fileSearchRef.current?.handleKeyDown(event.nativeEvent)
        return
      }
      return
    }

    if (slashMenuOpen && filteredCommands.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setSlashSelectedIndex((prev) => (prev + 1) % filteredCommands.length)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setSlashSelectedIndex((prev) => (prev - 1 + filteredCommands.length) % filteredCommands.length)
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        const selected = filteredCommands[slashSelectedIndex]
        if (selected) selectSlashCommand(selected.name)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setSlashMenuOpen(false)
        return
      }
    }

    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      handleSubmit()
    }
  }

  const handlePaste = (event: React.ClipboardEvent) => {
    if (!canUseAttachments) return
    const items = event.clipboardData?.items
    if (!items) return

    let hasImage = false
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]
      if (!item || !item.type.startsWith('image/')) continue

      hasImage = true
      event.preventDefault()
      const file = item.getAsFile()
      if (!file) continue
      const id = `att-${Date.now()}-${Math.random().toString(36).slice(2)}`
      const reader = new FileReader()
      reader.onload = () => {
        setAttachments((prev) => [
          ...prev,
          {
            id,
            name: `pasted-image-${Date.now()}.png`,
            type: 'image',
            mimeType: file.type || undefined,
            previewUrl: reader.result as string,
            data: reader.result as string,
          },
        ])
      }
      reader.readAsDataURL(file)
    }

    if (!hasImage) return
  }

  const handleFileSelect = (event: React.ChangeEvent<HTMLInputElement>) => {
    if (!canUseAttachments) return
    const files = event.target.files
    if (!files) return

    Array.from(files).forEach((file) => {
      const id = `att-${Date.now()}-${Math.random().toString(36).slice(2)}`
      const isImage = file.type.startsWith('image/')
      const reader = new FileReader()
      reader.onload = () => {
        setAttachments((prev) => [
          ...prev,
          {
            id,
            name: file.name,
            type: isImage ? 'image' : 'file',
            mimeType: file.type || undefined,
            previewUrl: isImage ? (reader.result as string) : undefined,
            data: reader.result as string,
          },
        ])
      }
      reader.readAsDataURL(file)
    })

    event.target.value = ''
  }

  const handleDrop = (event: React.DragEvent) => {
    event.preventDefault()
    if (!canUseAttachments) return
    const files = event.dataTransfer.files
    if (files.length > 0) {
      const fakeEvent = { target: { files } } as React.ChangeEvent<HTMLInputElement>
      handleFileSelect(fakeEvent)
    }
  }

  const removeAttachment = (id: string) => {
    setAttachments((prev) => prev.filter((attachment) => attachment.id !== id))
  }

  const selectSlashCommand = (command: string) => {
    const el = textareaRef.current
    if (!el) return
    const cursorPos = el.selectionStart ?? input.length
    const replacement = replaceSlashCommand(input, cursorPos, command)
    if (!replacement) return
    setInput(replacement.value)
    setSlashMenuOpen(false)
    requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(replacement.cursorPos, replacement.cursorPos)
    })
  }

  const insertSlashCommand = () => {
    if (!canUseSlashCommands) return
    const el = textareaRef.current
    const cursorPos = el?.selectionStart ?? input.length
    const replacement = insertSlashTrigger(input, cursorPos)
    setInput(replacement.value)
    setPlusMenuOpen(false)
    setSlashFilter('')
    setSlashMenuOpen(true)
    requestAnimationFrame(() => {
      textareaRef.current?.focus()
      textareaRef.current?.setSelectionRange(replacement.cursorPos, replacement.cursorPos)
    })
  }

  const heroProjectName = getPathLabel(workDir || selectedWorkDir, 'Ycode')
  const projectContextBar = canUseProjectTools ? (
    <div className="flex min-h-10 flex-wrap items-center gap-x-5 gap-y-2 px-4 pb-1 pt-2 text-xs text-[var(--color-text-tertiary)]">
      <DirectoryPicker value={workDir} onChange={setWorkDir} />
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        <span className="material-symbols-outlined text-[15px]">computer</span>
        {t('composer.localMode')}
      </span>
    </div>
  ) : null

  return (
    <div className="relative flex flex-1 flex-col overflow-hidden bg-[var(--color-surface)]">
      <div className="flex flex-1 items-center justify-center px-6 py-10">
        <div className="flex w-full max-w-[900px] -translate-y-8 flex-col items-center">
          <h1 className="mb-8 text-center text-[30px] font-bold tracking-tight leading-[1.2] text-[var(--color-text-primary)]" style={{ fontFamily: 'var(--font-headline)' }}>
            {isChatMode ? t('empty.title') : t('empty.heroQuestion', { project: heroProjectName })}
          </h1>

          <div className="w-full max-w-[760px]">
          <div
            className="relative rounded-[24px] bg-[var(--color-surface-container-low)] p-2 shadow-[var(--shadow-float)] border border-[var(--color-border)]"
            onDragOver={(event) => event.preventDefault()}
            onDrop={handleDrop}
          >
            <div className="relative flex flex-col rounded-[20px] bg-[var(--color-surface-container-lowest)]">
            {canUseAtMentions && fileSearchOpen && (
              <FileSearchMenu
                ref={fileSearchRef}
                cwd={workDir || ''}
                enableFileSearch={canUseProjectTools}
                actions={atActions}
                filter={atFilter}
                onSelect={(_path, name) => {
                  if (atCursorPos >= 0) {
                    const replacement = replaceAtToken(input, atCursorPos, name)
                    if (!replacement) return
                    setInput(replacement.value)
                    setFileSearchOpen(false)
                    setAtFilter('')
                    setAtCursorPos(-1)
                    void textareaRef.current?.focus()
                    requestAnimationFrame(() => {
                      textareaRef.current?.setSelectionRange(replacement.cursorPos, replacement.cursorPos)
                    })
                  }
                }}
              />
            )}

            {canUseSlashCommands && slashMenuOpen && filteredCommands.length > 0 && (
              <div
                ref={slashMenuRef}
                className="absolute bottom-full left-0 right-0 z-50 mb-2 overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-container-lowest)] shadow-[var(--shadow-dropdown)]"
              >
                <div className="max-h-[260px] overflow-y-auto py-1">
                  {filteredCommands.map((command, index) => (
                    <button
                      key={command.name}
                      ref={(el) => { slashItemRefs.current[index] = el }}
                      onClick={() => selectSlashCommand(command.name)}
                      onMouseEnter={() => setSlashSelectedIndex(index)}
                      className={`flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors ${
                        index === slashSelectedIndex ? 'bg-[var(--color-surface-hover)]' : 'hover:bg-[var(--color-surface-hover)]'
                      }`}
                    >
                      <span className="shrink-0 text-sm font-semibold text-[var(--color-text-primary)]">/{command.name}</span>
                      <span className="min-w-0 flex-1 truncate text-xs text-[var(--color-text-tertiary)]">{command.description}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {canUseAttachments && attachments.length > 0 && (
              <div className="px-4 pt-3">
                <AttachmentGallery attachments={attachments} variant="composer" onRemove={removeAttachment} />
              </div>
            )}

            <textarea
              ref={textareaRef}
              value={input}
              onChange={(event) => handleInputChange(event.target.value, event.target.selectionStart ?? event.target.value.length)}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              className="min-h-[72px] w-full resize-none border-none bg-transparent px-5 pb-3 pt-4 text-[15px] leading-[1.65] text-[var(--color-text-primary)] outline-none placeholder:text-[var(--color-text-tertiary)]"
              style={{ fontFamily: 'var(--font-body)' }}
              placeholder={t('empty.placeholder')}
              rows={2}
            />

            <div className="flex flex-wrap items-center justify-between gap-2 px-4 pb-3 pt-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                {canUseSessionTools && (
                  <>
                    <div ref={plusMenuRef} className="relative">
                      <button
                        onClick={() => setPlusMenuOpen((prev) => !prev)}
                        aria-label="Open composer tools"
                        className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]"
                      >
                        <span className="material-symbols-outlined text-[15px] font-light">add</span>
                      </button>

                      {plusMenuOpen && (
                        <div className="absolute bottom-full left-0 mb-2 w-[240px] rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-container-lowest)] py-1 shadow-[var(--shadow-dropdown)]">
                          <button
                            onClick={() => {
                              fileInputRef.current?.click()
                              setPlusMenuOpen(false)
                            }}
                            className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm text-[var(--color-text-primary)] transition-colors hover:bg-[var(--color-surface-hover)]"
                          >
                            <span className="material-symbols-outlined text-[15px] text-[var(--color-text-secondary)] font-light">attach_file</span>
                            {t('empty.addFiles')}
                          </button>
                          <button
                            onClick={insertSlashCommand}
                            className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm text-[var(--color-text-primary)] transition-colors hover:bg-[var(--color-surface-hover)]"
                          >
                            <span className="w-5 text-center text-[18px] font-bold text-[var(--color-text-secondary)]">/</span>
                            {t('empty.slashCommands')}
                          </button>
                        </div>
                      )}
                    </div>

                    <PermissionModeSelector workDir={workDir} />
                  </>
                )}
              </div>

              <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
                <ModelSelector />
                <button
                  onClick={handleSubmit}
                  disabled={(!input.trim() && (!canUseAttachments || attachments.length === 0)) || isSubmitting}
                  aria-label={isChatMode ? t('common.send') : t('common.run')}
                  title={isChatMode ? t('common.send') : t('common.run')}
                  className="flex h-8 w-8 items-center justify-center rounded-lg bg-[image:var(--gradient-btn-primary)] text-[var(--color-btn-primary-fg)] shadow-[var(--shadow-button-primary)] transition-all hover:brightness-105 disabled:opacity-30"
                >
                  <span className="material-symbols-outlined text-[15px] font-light">arrow_upward</span>
                </button>
              </div>
            </div>
            </div>

            {projectContextBar}
          </div>
          </div>
        </div>
      </div>

      {canUseAttachments && (
        <input ref={fileInputRef} type="file" multiple className="hidden" onChange={handleFileSelect} />
      )}
    </div>
  )
}
