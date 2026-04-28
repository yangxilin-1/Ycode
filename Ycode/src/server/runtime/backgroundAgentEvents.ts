import type { ToolExecutionMetadata } from './ToolRuntime.js'

export type BackgroundAgentStatus = 'running' | 'completed' | 'failed' | 'stopped'

export type BackgroundAgentProgressEvent =
  | { type: 'content_start'; blockType: 'tool_use'; toolName: string; toolUseId: string; parentToolUseId?: string }
  | { type: 'tool_use_complete'; toolName: string; toolUseId: string; input: unknown; parentToolUseId?: string }
  | { type: 'tool_result'; toolUseId: string; content: unknown; isError: boolean; parentToolUseId?: string; metadata?: ToolExecutionMetadata }

export type BackgroundAgentNotification = {
  sessionId: string
  taskId: string
  toolUseId: string
  status: BackgroundAgentStatus
  agentType: string
  description?: string
  summary?: string
  outputFile?: string
}

export type BackgroundAgentProgress = {
  sessionId: string
  taskId: string
  toolUseId: string
  event: BackgroundAgentProgressEvent
}

type BackgroundAgentListener = (notification: BackgroundAgentNotification) => void
type BackgroundAgentProgressListener = (progress: BackgroundAgentProgress) => void

const listeners = new Set<BackgroundAgentListener>()
const progressListeners = new Set<BackgroundAgentProgressListener>()
const activeTasks = new Map<string, {
  sessionId: string
  taskId: string
  toolUseId: string
  controller: AbortController
}>()

export function registerBackgroundAgentTask(task: {
  sessionId: string
  taskId: string
  toolUseId: string
  controller: AbortController
}): void {
  activeTasks.set(task.taskId, task)
}

export function unregisterBackgroundAgentTask(taskId: string): void {
  activeTasks.delete(taskId)
}

export function cancelBackgroundAgentTask(args: {
  sessionId: string
  taskId?: string
  toolUseId?: string
}): boolean {
  if (!args.taskId && !args.toolUseId) return false
  for (const task of activeTasks.values()) {
    if (task.sessionId !== args.sessionId) continue
    if (args.taskId && task.taskId !== args.taskId) continue
    if (args.toolUseId && task.toolUseId !== args.toolUseId) continue
    task.controller.abort()
    return true
  }
  return false
}

export function subscribeBackgroundAgentNotifications(
  listener: BackgroundAgentListener,
): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function subscribeBackgroundAgentProgress(
  listener: BackgroundAgentProgressListener,
): () => void {
  progressListeners.add(listener)
  return () => {
    progressListeners.delete(listener)
  }
}

export function emitBackgroundAgentNotification(
  notification: BackgroundAgentNotification,
): void {
  for (const listener of [...listeners]) {
    try {
      listener(notification)
    } catch {
      // Notification delivery must not fail the background task.
    }
  }
}

export function emitBackgroundAgentProgress(progress: BackgroundAgentProgress): void {
  for (const listener of [...progressListeners]) {
    try {
      listener(progress)
    } catch {
      // Progress delivery must not fail the background task.
    }
  }
}
