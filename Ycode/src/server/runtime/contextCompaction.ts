import * as fs from 'node:fs'
import * as path from 'node:path'
import type {
  ChatContentBlock,
  ChatModelMessage,
  ChatModelRequest,
  RuntimeProviderSnapshot,
} from './types.js'

const DEFAULT_CONTEXT_WINDOW = 200_000
const DEFAULT_LOCAL_CONTEXT_WINDOW = 262_144
const DEFAULT_RESERVED_OUTPUT_TOKENS = 4_096
const DEFAULT_TARGET_INPUT_TOKENS = 24_000
const MIN_TARGET_INPUT_TOKENS = 4_000
const AUTOCOMPACT_BUFFER_TOKENS = 13_000
const MAX_RESERVED_OUTPUT_TOKENS = 20_000
const LOCAL_LLAMA_CONFIG_FILE = 'llama.cpp.env'
const TOOL_RESULT_PLACEHOLDER = '[Old tool result content cleared]'
const MESSAGE_OMISSION_NOTICE =
  '[Earlier conversation messages were omitted to fit the model context window.]'
const TEXT_TRUNCATION_NOTICE = '\n\n[Content truncated for model context]'
const TEXT_SEGMENT_LIMITS = [20_000, 12_000, 8_000, 4_000, 2_000, 1_000]

type CompactionOptions = {
  targetInputTokens?: number
}

type CompactionStats = {
  originalTokens: number
  compactedTokens: number
  originalMessages: number
  compactedMessages: number
  toolResultsCleared: number
  messagesOmitted: number
}

type MessageWithTokens = {
  message: ChatModelMessage
  tokens: number
}

let cachedLocalLlamaConfig: Record<string, string> | null | undefined

export function prepareRequestForContext(
  request: ChatModelRequest,
  snapshot: RuntimeProviderSnapshot,
  options?: CompactionOptions,
): ChatModelRequest {
  if (process.env.YCODE_DISABLE_CONTEXT_COMPACTION === '1') return request

  const requestForLimits = clampLocalMaxTokens(request, snapshot)
  const targetInputTokens = resolveTargetInputTokens(requestForLimits, snapshot, options)
  const result = compactMessagesForTokenBudget(requestForLimits.messages, targetInputTokens)
  if (!result.changed) return requestForLimits

  return {
    ...requestForLimits,
    messages: result.messages,
  }
}

export function compactMessagesForTokenBudget(
  messages: ChatModelMessage[],
  targetInputTokens: number = DEFAULT_TARGET_INPUT_TOKENS,
): { messages: ChatModelMessage[]; changed: boolean; stats: CompactionStats } {
  const normalizedTarget = Math.max(MIN_TARGET_INPUT_TOKENS, Math.floor(targetInputTokens))
  const originalTokens = estimateMessagesTokens(messages)
  const stats: CompactionStats = {
    originalTokens,
    compactedTokens: originalTokens,
    originalMessages: messages.length,
    compactedMessages: messages.length,
    toolResultsCleared: 0,
    messagesOmitted: 0,
  }

  if (originalTokens <= normalizedTarget) {
    return { messages, changed: false, stats }
  }

  const toolCompacted = clearOldToolResults(messages)
  let working = toolCompacted.messages
  stats.toolResultsCleared = toolCompacted.toolResultsCleared
  stats.compactedTokens = estimateMessagesTokens(working)

  if (stats.compactedTokens <= normalizedTarget) {
    stats.compactedMessages = working.length
    return { messages: working, changed: true, stats }
  }

  const trimmed = trimMiddleMessages(working, normalizedTarget)
  working = repairDanglingToolBlocks(trimmed.messages)
  stats.messagesOmitted = trimmed.messagesOmitted
  stats.compactedMessages = working.length
  stats.compactedTokens = estimateMessagesTokens(working)

  if (stats.compactedTokens > normalizedTarget) {
    working = truncateLargeTextSegments(working, normalizedTarget)
    stats.compactedMessages = working.length
    stats.compactedTokens = estimateMessagesTokens(working)
  }

  return { messages: working, changed: true, stats }
}

export function estimateMessagesTokens(messages: ChatModelMessage[]): number {
  return Math.ceil(messages.reduce((sum, message) => sum + estimateMessageTokens(message), 0) * 1.2)
}

function resolveTargetInputTokens(
  request: ChatModelRequest,
  snapshot: RuntimeProviderSnapshot,
  options?: CompactionOptions,
): number {
  const override = parsePositiveInteger(process.env.YCODE_CONTEXT_TARGET_TOKENS)
  if (override !== undefined) return override
  if (options?.targetInputTokens !== undefined) return options.targetInputTokens

  const contextWindow = resolveContextWindow(snapshot)
  const reservedOutput = resolveReservedOutputTokens(request, snapshot)
  return Math.max(
    MIN_TARGET_INPUT_TOKENS,
    contextWindow - reservedOutput - AUTOCOMPACT_BUFFER_TOKENS,
  )
}

function clampLocalMaxTokens(
  request: ChatModelRequest,
  snapshot: RuntimeProviderSnapshot,
): ChatModelRequest {
  if (!isLocalProvider(snapshot)) return request

  const maxTokens = resolveLocalMaxOutputTokens()
  if (!request.max_tokens || request.max_tokens <= maxTokens) return request
  return { ...request, max_tokens: maxTokens }
}

function resolveContextWindow(snapshot: RuntimeProviderSnapshot): number {
  const explicit =
    parsePositiveInteger(process.env.YCODE_CONTEXT_WINDOW_TOKENS) ??
    parsePositiveInteger(process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW)
  if (explicit !== undefined) return explicit

  if (isLocalProvider(snapshot)) {
    return resolveLocalContextWindow()
  }

  const modelWindow = contextWindowForModel(snapshot.model)
  if (modelWindow !== undefined) return modelWindow

  return contextWindowForProvider(snapshot) ?? DEFAULT_CONTEXT_WINDOW
}

function resolveReservedOutputTokens(
  request: ChatModelRequest,
  snapshot: RuntimeProviderSnapshot,
): number {
  const override = parsePositiveInteger(process.env.YCODE_CONTEXT_RESERVED_OUTPUT_TOKENS)
  if (override !== undefined) return override
  if (isLocalProvider(snapshot)) {
    return Math.min(
      Math.max(request.max_tokens || DEFAULT_RESERVED_OUTPUT_TOKENS, 1_024),
      resolveLocalMaxOutputTokens(),
    )
  }
  return Math.min(
    Math.max(request.max_tokens || DEFAULT_RESERVED_OUTPUT_TOKENS, 1_024),
    MAX_RESERVED_OUTPUT_TOKENS,
  )
}

function resolveLocalMaxOutputTokens(): number {
  return (
    parsePositiveInteger(process.env.YCODE_LOCAL_MAX_OUTPUT_TOKENS) ??
    readLocalLlamaConfigInteger('YCODE_LOCAL_MAX_OUTPUT_TOKENS') ??
    readLocalLlamaConfigInteger('LLAMA_CPP_N_PREDICT') ??
    Math.floor(resolveLocalContextWindow() / 2)
  )
}

function resolveLocalContextWindow(): number {
  return (
    parsePositiveInteger(process.env.YCODE_LOCAL_CONTEXT_WINDOW) ??
    parsePositiveInteger(process.env.LLAMA_CPP_CTX_SIZE) ??
    readLocalLlamaConfigInteger('LLAMA_CPP_CTX_SIZE') ??
    DEFAULT_LOCAL_CONTEXT_WINDOW
  )
}

function readLocalLlamaConfigInteger(name: string): number | undefined {
  return parsePositiveInteger(readLocalLlamaConfig()[name])
}

function readLocalLlamaConfig(): Record<string, string> {
  if (cachedLocalLlamaConfig !== undefined) return cachedLocalLlamaConfig ?? {}

  const configPath = localLlamaConfigPathCandidates().find((candidate) =>
    fs.existsSync(candidate)
  )
  if (!configPath) {
    cachedLocalLlamaConfig = null
    return {}
  }

  try {
    cachedLocalLlamaConfig = parseEnvFile(fs.readFileSync(configPath, 'utf-8'))
    return cachedLocalLlamaConfig
  } catch {
    cachedLocalLlamaConfig = null
    return {}
  }
}

function localLlamaConfigPathCandidates(): string[] {
  const configuredDirs = [
    process.env.YCODE_LOCAL_CONFIG_DIR,
    process.env.LOCAL_LLAMA_CONFIG_DIR,
    process.env.YCODE_LOCAL_DIR,
  ].filter((value): value is string => Boolean(value && value.trim()))

  const meta = import.meta as ImportMeta & { dir?: string; dirname?: string }
  const anchors = [
    process.cwd(),
    meta.dir,
    meta.dirname,
  ].filter((value): value is string => Boolean(value && value.trim()))

  const candidates = configuredDirs.map((dir) =>
    path.resolve(dir, LOCAL_LLAMA_CONFIG_FILE)
  )

  for (const anchor of anchors) {
    for (let depth = 0; depth <= 6; depth++) {
      const parents = Array.from({ length: depth }, () => '..')
      candidates.push(path.resolve(anchor, ...parents, 'ycode-local', LOCAL_LLAMA_CONFIG_FILE))
    }
  }

  return [...new Set(candidates)]
}

function parseEnvFile(raw: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const separator = trimmed.indexOf('=')
    if (separator === -1) continue

    const key = trimmed.slice(0, separator).trim()
    let value = trimmed.slice(separator + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    env[key] = value
  }
  return env
}

function isLocalProvider(snapshot: RuntimeProviderSnapshot): boolean {
  const baseUrl = snapshot.baseUrl.toLowerCase()
  return (
    snapshot.providerId === 'local-llama' ||
    snapshot.providerName.includes('本地') ||
    baseUrl.includes('127.0.0.1') ||
    baseUrl.includes('localhost')
  )
}

function contextWindowForProvider(snapshot: RuntimeProviderSnapshot): number | undefined {
  const providerId = snapshot.providerId.toLowerCase()
  const providerName = snapshot.providerName.toLowerCase()
  const baseUrl = snapshot.baseUrl.toLowerCase()

  if (providerId.includes('deepseek') || providerName.includes('deepseek') || baseUrl.includes('deepseek')) {
    return 64_000
  }
  if (providerId.includes('kimi') || providerName.includes('kimi') || baseUrl.includes('moonshot')) {
    return 128_000
  }
  if (providerId.includes('minimax') || providerName.includes('minimax') || baseUrl.includes('minimaxi')) {
    return 200_000
  }
  if (providerId.includes('zhipu') || providerName.includes('zhipu') || baseUrl.includes('bigmodel')) {
    return 128_000
  }

  return undefined
}

function contextWindowForModel(model: string): number | undefined {
  const normalized = model.toLowerCase()

  if (normalized.includes('[1m]')) return 1_000_000
  if (normalized.includes('claude') || normalized.includes('gpt-5')) return DEFAULT_CONTEXT_WINDOW
  if (normalized.includes('gpt-4.1')) return 1_000_000
  if (normalized.includes('gpt-4o') || normalized.includes('o3') || normalized.includes('o4')) return 128_000
  if (normalized.includes('deepseek')) return 64_000
  if (normalized.includes('kimi')) return 128_000
  if (normalized.includes('glm')) return 128_000
  if (normalized.includes('minimax')) return DEFAULT_CONTEXT_WINDOW
  if (normalized.includes('gemma-4-26b')) return DEFAULT_LOCAL_CONTEXT_WINDOW

  return undefined
}

function clearOldToolResults(messages: ChatModelMessage[]): {
  messages: ChatModelMessage[]
  toolResultsCleared: number
} {
  const toolResultIds = collectToolResultIds(messages)
  if (toolResultIds.length <= 2) return { messages, toolResultsCleared: 0 }

  const keepIds = new Set(toolResultIds.slice(-2))
  let toolResultsCleared = 0
  const compacted = messages.map((message) => {
    if (!Array.isArray(message.content)) return message

    let changed = false
    const content = message.content.map((block) => {
      if (block.type !== 'tool_result' || keepIds.has(block.tool_use_id)) return block
      if (block.content === TOOL_RESULT_PLACEHOLDER) return block
      changed = true
      toolResultsCleared++
      return {
        ...block,
        content: TOOL_RESULT_PLACEHOLDER,
      }
    })

    return changed ? { ...message, content } : message
  })

  return { messages: compacted, toolResultsCleared }
}

function trimMiddleMessages(messages: ChatModelMessage[], targetInputTokens: number): {
  messages: ChatModelMessage[]
  messagesOmitted: number
} {
  if (messages.length <= 3) {
    return { messages, messagesOmitted: 0 }
  }

  const tokenized = messages.map((message): MessageWithTokens => ({
    message,
    tokens: estimateMessageTokens(message),
  }))
  const first = tokenized[0]
  const last = tokenized[tokenized.length - 1]
  if (!first || !last) return { messages, messagesOmitted: 0 }

  const notice = createOmissionNotice()
  const noticeTokens = estimateMessageTokens(notice)
  const budget = Math.max(0, targetInputTokens - first.tokens - last.tokens - noticeTokens)
  const keptTail: ChatModelMessage[] = []
  let used = 0

  for (let index = tokenized.length - 2; index >= 1; index--) {
    const item = tokenized[index]
    if (!item) continue
    if (used + item.tokens > budget) break
    keptTail.unshift(item.message)
    used += item.tokens
  }

  const messagesOmitted = Math.max(0, messages.length - keptTail.length - 2)
  if (messagesOmitted <= 0) return { messages, messagesOmitted: 0 }

  return {
    messages: [first.message, notice, ...keptTail, last.message],
    messagesOmitted,
  }
}

function repairDanglingToolBlocks(messages: ChatModelMessage[]): ChatModelMessage[] {
  const toolUseIds = new Set<string>()
  const toolResultIds = new Set<string>()

  for (const message of messages) {
    if (!Array.isArray(message.content)) continue
    for (const block of message.content) {
      if (message.role === 'assistant' && block.type === 'tool_use') {
        toolUseIds.add(block.id)
      } else if (message.role === 'user' && block.type === 'tool_result') {
        toolResultIds.add(block.tool_use_id)
      }
    }
  }

  let changed = false
  const repaired = messages.map((message) => {
    if (!Array.isArray(message.content)) return message

    let messageChanged = false
    const content: ChatContentBlock[] = message.content.map((block) => {
      if (
        message.role === 'user' &&
        block.type === 'tool_result' &&
        !toolUseIds.has(block.tool_use_id)
      ) {
        messageChanged = true
        return {
          type: 'text',
          text: formatOrphanToolResult(block),
        }
      }

      if (
        message.role === 'assistant' &&
        block.type === 'tool_use' &&
        !toolResultIds.has(block.id)
      ) {
        messageChanged = true
        return {
          type: 'text',
          text: `[Tool call omitted during context compaction: ${block.name}]`,
        }
      }

      return block
    })

    if (!messageChanged) return message
    changed = true
    return { ...message, content }
  })

  return changed ? repaired : messages
}

function createOmissionNotice(): ChatModelMessage {
  return {
    role: 'user',
    content: MESSAGE_OMISSION_NOTICE,
  }
}

function truncateLargeTextSegments(
  messages: ChatModelMessage[],
  targetInputTokens: number,
): ChatModelMessage[] {
  let working = messages

  for (const maxChars of TEXT_SEGMENT_LIMITS) {
    working = working.map((message) => truncateMessageText(message, maxChars))
    if (estimateMessagesTokens(working) <= targetInputTokens) return working
  }

  return working
}

function truncateMessageText(message: ChatModelMessage, maxChars: number): ChatModelMessage {
  if (typeof message.content === 'string') {
    const content = truncateTextMiddle(message.content, maxChars)
    return content === message.content ? message : { ...message, content }
  }

  if (!Array.isArray(message.content)) return message

  let changed = false
  const content = message.content.map((block) => {
    const next = truncateBlockText(block, maxChars)
    if (next !== block) changed = true
    return next
  })

  return changed ? { ...message, content } : message
}

function truncateBlockText(block: ChatContentBlock, maxChars: number): ChatContentBlock {
  if (block.type === 'text') {
    const text = truncateTextMiddle(block.text, maxChars)
    return text === block.text ? block : { ...block, text }
  }

  if (block.type === 'thinking') {
    const thinking = truncateTextMiddle(block.thinking, maxChars)
    return thinking === block.thinking ? block : { ...block, thinking }
  }

  if (block.type === 'tool_result') {
    if (typeof block.content === 'string') {
      const content = truncateTextMiddle(block.content, maxChars)
      return content === block.content ? block : { ...block, content }
    }

    let changed = false
    const content = block.content.map((child) => {
      const next = truncateBlockText(child, maxChars)
      if (next !== child) changed = true
      return next
    })
    return changed ? { ...block, content } : block
  }

  return block
}

function truncateTextMiddle(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text

  const notice = TEXT_TRUNCATION_NOTICE
  if (maxChars <= notice.length + 20) {
    return `${text.slice(0, Math.max(0, maxChars - notice.length))}${notice}`
  }

  const remaining = maxChars - notice.length
  const headLength = Math.ceil(remaining * 0.65)
  const tailLength = Math.max(0, remaining - headLength)
  return `${text.slice(0, headLength)}${notice}${tailLength > 0 ? text.slice(-tailLength) : ''}`
}

function collectToolResultIds(messages: ChatModelMessage[]): string[] {
  const ids: string[] = []
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue
    for (const block of message.content) {
      if (block.type === 'tool_result') ids.push(block.tool_use_id)
    }
  }
  return ids
}

function estimateMessageTokens(message: ChatModelMessage): number {
  return 4 + estimateTextTokens(message.role) + estimateContentTokens(message.content)
}

function estimateContentTokens(content: ChatModelMessage['content']): number {
  if (typeof content === 'string') return estimateTextTokens(content)
  if (!Array.isArray(content)) return 0
  return content.reduce((sum, block) => sum + estimateBlockTokens(block), 0)
}

function estimateBlockTokens(block: ChatContentBlock): number {
  switch (block.type) {
    case 'text':
      return estimateTextTokens(block.text)
    case 'image':
      return 2_000
    case 'thinking':
      return estimateTextTokens(block.thinking)
    case 'tool_use':
      return estimateTextTokens(block.name) + estimateTextTokens(JSON.stringify(block.input ?? {})) + 8
    case 'tool_result':
      return estimateTextTokens(block.tool_use_id) + estimateToolResultTokens(block.content) + 8
  }
}

function estimateToolResultTokens(content: string | ChatContentBlock[]): number {
  if (typeof content === 'string') return estimateTextTokens(content)
  return content.reduce((sum, block) => sum + estimateBlockTokens(block), 0)
}

function formatOrphanToolResult(block: Extract<ChatContentBlock, { type: 'tool_result' }>): string {
  const content = typeof block.content === 'string'
    ? block.content
    : block.content
        .map((item) => item.type === 'text' ? item.text : `[${item.type} content omitted]`)
        .join('\n')
  return [
    `[Tool result converted to text during context compaction: ${block.tool_use_id}]`,
    content,
  ].filter(Boolean).join('\n')
}

function estimateTextTokens(text: string): number {
  if (!text) return 0

  const asciiChars = text.match(/[\x00-\x7F]/g)?.length ?? 0
  const nonAsciiChars = text.length - asciiChars
  const asciiTokens = Math.ceil(asciiChars / 4)
  const nonAsciiTokens = Math.ceil(nonAsciiChars * 1.5)
  return asciiTokens + nonAsciiTokens
}

function parsePositiveInteger(value: string | undefined): number | undefined {
  if (!value) return undefined
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}
