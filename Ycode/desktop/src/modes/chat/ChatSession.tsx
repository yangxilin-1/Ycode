import { useEffect } from 'react'
import { useChatStore } from '../../stores/chatStore'
import { MessageList } from '../../components/chat/MessageList'
import { ChatInput } from '../../components/chat/ChatInput'
import { ComputerUsePermissionModal } from '../../components/chat/ComputerUsePermissionModal'

interface ChatSessionProps {
  sessionId: string
}

export function ChatSession({ sessionId }: ChatSessionProps) {
  const connectToSession = useChatStore((s) => s.connectToSession)
  const sessionState = useChatStore((s) => s.sessions[sessionId])
  const pendingComputerUsePermission = sessionState?.pendingComputerUsePermission ?? null

  useEffect(() => {
    if (sessionId) {
      connectToSession(sessionId)
    }
  }, [sessionId, connectToSession])

  const messages = sessionState?.messages ?? []
  const streamingText = sessionState?.streamingText ?? ''
  const isEmpty = messages.length === 0 && !streamingText

  return (
    <div className="relative flex h-full min-h-0 flex-col overflow-hidden bg-[var(--color-surface)] text-on-surface">
      {isEmpty ? (
        <div className="flex flex-1 items-center justify-center px-6 py-10">
          <div className="flex w-full max-w-[920px] -translate-y-6 flex-col items-center">
            <h1 className="mb-7 text-center text-[32px] font-semibold leading-tight text-[var(--color-text-primary)]" style={{ fontFamily: 'var(--font-headline)' }}>
              Chat Mode
            </h1>
            <ChatInput variant="hero" mode="chat" />
          </div>
        </div>
      ) : (
        <MessageList />
      )}

      {!isEmpty && <ChatInput variant="default" mode="chat" />}

      <ComputerUsePermissionModal
        sessionId={sessionId}
        request={pendingComputerUsePermission?.request ?? null}
      />
    </div>
  )
}
