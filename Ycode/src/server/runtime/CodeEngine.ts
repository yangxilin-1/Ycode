import { sessionService, type MessageEntry } from '../services/sessionService.js'
import type { AttachmentRef, ServerMessage, TokenUsage } from '../ws/events.js'
import type {
  ChatContentBlock,
  ChatModelMessage,
  ChatModelRequest,
  ConversationEngine,
  ModelStreamEvent,
  RuntimeProviderSnapshot,
  SendMessageInput,
} from './types.js'
import { ProviderAdapter } from './ProviderAdapter.js'
import {
  permissionService,
  type PermissionService,
} from './PermissionService.js'
import {
  toolRuntime,
  type ToolDefinition,
  type ToolExecutionEvent,
  type ToolExecutionMetadata,
  type ToolRuntime,
} from './ToolRuntime.js'
import {
  hasComputerUseDirective,
  resolveComputerUseRouting,
  type ComputerUseRouting,
} from './computerUseRouting.js'
import {
  resolveComputerUseDirectIntent,
  toolResultReportsCompleted,
  type ComputerUseDirectIntentPlan,
} from './computerUseDirectIntent.js'
import { expandDesktopSlashCommandForRuntime } from './DesktopSlashCommands.js'
import {
  projectContextService,
  type ProjectContextService,
} from '../services/projectContextService.js'
import { recordFileCheckpointForTool } from '../services/sessionRewindService.js'
import {
  hookRuntime,
  type HookRuntime,
} from './HookRuntime.js'
import { buildDesktopIdentityPrompt } from './identityPrompt.js'
import { prepareRequestForContext } from './contextCompaction.js'

const DEFAULT_MAX_TOKENS = 32_000
const MAX_OUTPUT_TOKENS_UPPER_LIMIT = 64_000
const CAPPED_DEFAULT_MAX_TOKENS = 8_000
const MAX_OUTPUT_TOKENS_RECOVERY_LIMIT = 3
const MAX_OUTPUT_TOKENS_RECOVERY_PROMPT =
  'Output token limit hit. Resume directly - no apology, no recap of what you were doing. Pick up mid-thought if that is where the cut happened. Break remaining work into smaller pieces.'
const TOOL_INPUT_RECOVERY_PROMPT =
  'The previous tool call arguments were incomplete or invalid JSON. Retry the tool call with complete valid arguments. If the file content is large, break the work into smaller files or smaller edits.'

type CodeEngineOptions = {
  providerAdapter?: ProviderAdapter
  sessionStore?: typeof sessionService
  permissionService?: PermissionService
  toolRuntime?: ToolRuntime
  projectContextService?: ProjectContextService
  hookRuntime?: HookRuntime
}

type ToolCall = {
  id: string
  name: string
  input: Record<string, unknown>
  inputError?: string
}

type ToolExecutionResultContent = string | ChatContentBlock[]

type ActiveToolBlock = {
  id: string
  name: string
  inputJson: string
  initialInput: Record<string, unknown>
}

type ActiveThinkingBlock = {
  thinking: string
  signature?: string
}

type ParsedToolInput = {
  input: Record<string, unknown>
  error?: string
}

type SyntheticToolCallResult = {
  parentUuid: string | null
  toolCall: ToolCall
  content: ToolExecutionResultContent
  isError: boolean
}

type DirectIntentRunResult = {
  parentUuid: string | null
  shouldContinue: boolean
  modelMessages: ChatModelMessage[]
}

export class CodeEngine implements ConversationEngine {
  private providerAdapter: ProviderAdapter
  private sessionStore: typeof sessionService
  private permissions: PermissionService
  private tools: ToolRuntime
  private projectContexts: ProjectContextService
  private hooks: HookRuntime
  private sessionStartContexts = new Map<string, string>()
  private sessionStartPending = new Map<string, Promise<{ additionalContext?: string; blocked?: string }>>()

  constructor(options?: CodeEngineOptions) {
    this.providerAdapter = options?.providerAdapter ?? new ProviderAdapter()
    this.sessionStore = options?.sessionStore ?? sessionService
    this.permissions = options?.permissionService ?? permissionService
    this.tools = options?.toolRuntime ?? toolRuntime
    this.projectContexts = options?.projectContextService ?? projectContextService
    this.hooks = options?.hookRuntime ?? hookRuntime
  }

  async *sendMessage(input: SendMessageInput): AsyncIterable<ServerMessage> {
    try {
      const launchInfo = await this.sessionStore.getSessionLaunchInfo(input.sessionId)
      const workDir = launchInfo?.workDir
      if (!workDir) {
        yield {
          type: 'error',
          code: 'PROJECT_REQUIRED',
          message: 'Code mode requires a valid project folder.',
        }
        yield { type: 'status', state: 'idle' }
        return
      }

      const sessionStartHook = await this.ensureSessionStarted({
        sessionId: input.sessionId,
        workDir,
        signal: input.signal,
      })
      if (sessionStartHook.blocked) {
        yield* this.blockHook({
          eventName: 'SessionStart',
          reason: sessionStartHook.blocked,
        })
        return
      }

      const promptHook = await this.hooks.runUserPromptSubmit({
        sessionId: input.sessionId,
        workDir,
        prompt: input.content,
        attachments: input.attachments,
        signal: input.signal,
      }).catch((err) => ({
        blocked: `UserPromptSubmit hook failed: ${err instanceof Error ? err.message : String(err)}`,
      }))
      if (promptHook.blocked) {
        yield* this.blockHook({
          eventName: 'UserPromptSubmit',
          reason: promptHook.blocked,
        })
        return
      }

      const snapshot = await this.providerAdapter.resolveSnapshot(input.settings?.model)
      const history = await this.loadHistory(input.sessionId)
      const rawUserMessage = buildUserMessage(input.content, input.attachments)
      const userUuid = await this.sessionStore.appendUserMessage(
        input.sessionId,
        rawUserMessage.content as string | Array<Record<string, unknown>>,
      )
      const expandedContent = await expandDesktopSlashCommandForRuntime(
        input.content,
        'code',
        workDir,
      )
      const promptForModel = appendUserPromptHookContext(
        expandedContent,
        promptHook.additionalContext,
      )
      const modelUserMessage = promptForModel === input.content
        ? rawUserMessage
        : buildUserMessage(promptForModel, input.attachments)

      const messages: ChatModelMessage[] = [...history, modelUserMessage]
      const usage: TokenUsage = { input_tokens: 0, output_tokens: 0 }
      await this.prepareTools(workDir)
      const requestedComputerUse = hasComputerUseDirective(expandedContent)
      const allToolDefinitions = this.tools.getDefinitions({ includeComputerUse: true })
      const toolDefinitions = filterWriteDocumentTool(
        this.tools.getDefinitions({ includeComputerUse: requestedComputerUse }),
        input.content,
      )
      const computerUseRouting = requestedComputerUse
        ? resolveComputerUseRouting(expandedContent, allToolDefinitions)
        : null
      let parentUuid = userUuid
      let loop = 0
      let maxOutputTokensRecoveryCount = 0

      const directIntent = requestedComputerUse
        ? resolveComputerUseDirectIntent(expandedContent, allToolDefinitions)
        : null
      if (directIntent) {
        const directResult = yield* this.runComputerUseDirectIntent({
          input,
          snapshot,
          workDir,
          parentUuid,
          directIntent,
        })
        parentUuid = directResult.parentUuid
        if (!directResult.shouldContinue) {
          yield* this.completeMessage({
            input,
            workDir,
            usage,
            reason: 'direct_intent_completed',
          })
          return
        }
        messages.push(...directResult.modelMessages)
        loop = 2
      }

      while (true) {
        const assistantTurn = yield* this.runAssistantTurn({
          input,
          snapshot,
          messages,
          usage,
          toolDefinitions,
          workDir,
          sessionStartContext: sessionStartHook.additionalContext,
          computerUseRouting,
          loop,
        })

        if (assistantTurn.failed) return

        const maxOutputStop = isRecoverableMaxOutputStop(assistantTurn.stopReason)
        const invalidToolInput = this.getRecoverableToolInputError(assistantTurn.toolCalls)
        if (maxOutputStop || invalidToolInput) {
          if (maxOutputTokensRecoveryCount >= MAX_OUTPUT_TOKENS_RECOVERY_LIMIT) {
            yield {
              type: 'error',
              code: maxOutputStop ? 'MAX_OUTPUT_TOKENS' : 'INVALID_TOOL_INPUT',
              message: maxOutputStop
                ? 'Claude stopped because it reached the output token limit before finishing the response.'
                : invalidToolInput ||
                'Claude stopped because it reached the output token limit before finishing the response.',
            }
            yield* this.completeMessage({
              input,
              workDir,
              usage,
              reason: maxOutputStop ? 'max_output_tokens' : 'invalid_tool_input',
            })
            return
          }

          const resumableBlocks = assistantTurn.blocks.filter(
            (block) => block.type !== 'tool_use',
          )
          if (resumableBlocks.length > 0) {
            parentUuid = await this.sessionStore.appendAssistantMessage(
              input.sessionId,
              resumableBlocks as Array<Record<string, unknown>>,
              { model: snapshot.model, parentUuid },
            )
            messages.push({ role: 'assistant', content: resumableBlocks })
          }
          messages.push({
            role: 'user',
            content: maxOutputStop
              ? MAX_OUTPUT_TOKENS_RECOVERY_PROMPT
              : TOOL_INPUT_RECOVERY_PROMPT,
          })
          maxOutputTokensRecoveryCount++
          continue
        }

        maxOutputTokensRecoveryCount = 0

        if (assistantTurn.blocks.length > 0) {
          parentUuid = await this.sessionStore.appendAssistantMessage(
            input.sessionId,
            assistantTurn.blocks as Array<Record<string, unknown>>,
            { model: snapshot.model, parentUuid },
          )
          messages.push({ role: 'assistant', content: assistantTurn.blocks })
        }

        if (assistantTurn.toolCalls.length === 0) {
          yield* this.completeMessage({
            input,
            workDir,
            usage,
            reason: 'assistant_turn_completed',
          })
          return
        }

        const modelToolResults: ChatContentBlock[] = []
        const persistedToolResults: Array<Record<string, unknown>> = []
        for (const toolCall of assistantTurn.toolCalls) {
          const result = yield* this.executeToolCall({
            input,
            toolCall,
            workDir,
            checkpointMessageId: userUuid,
          })
          modelToolResults.push({
            type: 'tool_result',
            tool_use_id: toolCall.id,
            content: result.content,
            is_error: result.isError,
          })
          persistedToolResults.push({
            type: 'tool_result',
            tool_use_id: toolCall.id,
            content: result.content,
            is_error: result.isError,
            ...(result.metadata ? { metadata: result.metadata } : {}),
          })
        }

        await this.sessionStore.appendUserMessage(
          input.sessionId,
          persistedToolResults,
        )
        messages.push({ role: 'user', content: modelToolResults })
        loop++
      }
    } finally {
      await Promise.resolve(
        (this.tools as Partial<Pick<ToolRuntime, 'cleanupSessionTurn'>>)
          .cleanupSessionTurn?.(input.sessionId),
      ).catch(() => undefined)
    }
  }

  async stop(sessionId: string): Promise<void> {
    this.sessionStartContexts.delete(sessionId)
    this.sessionStartPending.delete(sessionId)
    this.permissions.cancelSession(sessionId)
    ;(this.tools as Partial<Pick<ToolRuntime, 'cancelSession'>>)
      .cancelSession?.(sessionId)
  }

  private normalizeToolCall(toolCall: ToolCall): ToolCall {
    const normalizer = (this.tools as Partial<{
      normalizeToolCall(toolName: string, input: unknown): { toolName: string; input: Record<string, unknown> }
    }>).normalizeToolCall
    if (typeof normalizer !== 'function') return toolCall

    const normalized = normalizer.call(this.tools, toolCall.name, toolCall.input)
    return {
      id: toolCall.id,
      name: normalized.toolName,
      input: normalized.input,
      inputError: toolCall.inputError,
    }
  }

  private async *blockHook(args: {
    eventName: string
    reason: string
  }): AsyncIterable<ServerMessage> {
    yield {
      type: 'error',
      code: 'HOOK_BLOCKED',
      message: `${args.eventName} hook blocked the request: ${args.reason}`,
    }
    yield {
      type: 'message_complete',
      usage: { input_tokens: 0, output_tokens: 0 },
    }
  }

  private async ensureSessionStarted(args: {
    sessionId: string
    workDir: string
    signal: AbortSignal
  }): Promise<{ additionalContext?: string; blocked?: string }> {
    const cached = this.sessionStartContexts.get(args.sessionId)
    if (cached !== undefined) return cached ? { additionalContext: cached } : {}

    const runner = (this.hooks as Partial<HookRuntime>).runSessionStart
    if (typeof runner !== 'function') {
      this.sessionStartContexts.set(args.sessionId, '')
      return {}
    }

    const pending = this.sessionStartPending.get(args.sessionId)
    if (pending) return pending

    const run = runner.call(this.hooks, {
      sessionId: args.sessionId,
      workDir: args.workDir,
      source: 'desktop',
      mode: 'code',
      signal: args.signal,
    }).then((result) => {
      if (!result.blocked) {
        this.sessionStartContexts.set(args.sessionId, result.additionalContext ?? '')
      }
      return result
    }).catch((err) => ({
      blocked: `SessionStart hook failed: ${err instanceof Error ? err.message : String(err)}`,
    })).finally(() => {
      this.sessionStartPending.delete(args.sessionId)
    })
    this.sessionStartPending.set(args.sessionId, run)
    return run
  }

  private async *completeMessage(args: {
    input: SendMessageInput
    workDir: string
    usage: TokenUsage
    reason: string
  }): AsyncIterable<ServerMessage> {
    const hookResult = await this.hooks.runStop({
      sessionId: args.input.sessionId,
      workDir: args.workDir,
      reason: args.reason,
      signal: args.input.signal,
    }).catch(() => null)
    const message = hookFeedbackMessage(hookResult)
    if (message) {
      yield {
        type: 'system_notification',
        subtype: 'hook_feedback',
        message,
        data: {
          hook_event_name: 'Stop',
          reason: args.reason,
          blocked: hookResult?.blocked,
          additionalContext: hookResult?.additionalContext,
        },
      }
    }
    yield { type: 'message_complete', usage: args.usage }
  }

  private async *runAssistantTurn(args: {
    input: SendMessageInput
    snapshot: RuntimeProviderSnapshot
    messages: ChatModelMessage[]
    usage: TokenUsage
    toolDefinitions: ToolDefinition[]
    workDir: string
    sessionStartContext?: string
    computerUseRouting: ComputerUseRouting | null
    loop: number
  }): AsyncIterable<ServerMessage, {
    blocks: ChatContentBlock[]
    toolCalls: ToolCall[]
    failed: boolean
    stopReason: string | null
  }> {
    yield { type: 'status', state: 'thinking' }

    const blocks: ChatContentBlock[] = []
    const toolCalls: ToolCall[] = []
    const activeToolBlocks = new Map<number, ActiveToolBlock>()
    const activeThinkingBlocks = new Map<number, ActiveThinkingBlock>()
    const activeBlockTypes = new Map<number, 'text' | 'thinking' | 'tool_use'>()
    let currentText = ''
    let failed = false
    let stopReason: string | null = null
    const systemHints = [
      buildDesktopIdentityPrompt(args.snapshot.model),
      ...await this.loadSystemHints(args.workDir),
    ]
    if (args.sessionStartContext) {
      systemHints.push(formatLifecycleHookContext('SessionStart', args.sessionStartContext))
    }
    if (args.computerUseRouting) {
      systemHints.push(args.computerUseRouting.systemHint)
    }

    const request: ChatModelRequest = {
      model: args.snapshot.model,
      max_tokens: resolveMaxTokensForCodeModel(args.snapshot.model),
      stream: true,
      system: systemHints.join('\n\n'),
      messages: cloneModelMessages(args.messages),
      tools: args.toolDefinitions.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.input_schema,
      })),
      tool_choice: { type: 'auto' },
    }
    if (args.computerUseRouting) {
      if (args.loop === 0 && args.computerUseRouting.forceInitialToolChoice) {
        request.tool_choice = args.computerUseRouting.forceInitialToolChoice
      }
    }

    const compactedRequest = prepareRequestForContext(request, args.snapshot)

    for await (const event of this.providerAdapter.stream(
      compactedRequest,
      args.snapshot,
      args.input.signal,
    )) {
      const out = translateCodeModelEvent(event, {
        usage: args.usage,
        activeToolBlocks,
        activeThinkingBlocks,
        activeBlockTypes,
        appendText(text) {
          currentText += text
        },
        closeTextBlock() {
          if (!currentText) return
          blocks.push({ type: 'text', text: currentText })
          currentText = ''
        },
        setStopReason(reason) {
          stopReason = reason
        },
        normalizeToolCall: (toolCall) => {
          return this.normalizeToolCall(toolCall)
        },
        addToolCall(toolCall) {
          blocks.push({
            type: 'tool_use',
            id: toolCall.id,
            name: toolCall.name,
            input: toolCall.input,
          })
          toolCalls.push(toolCall)
        },
        addThinkingBlock(block) {
          blocks.push(block)
        },
      })

      for (const message of out) {
        yield message
        if (message.type === 'error') failed = true
      }

      if (failed) {
        return { blocks, toolCalls, failed: true, stopReason }
      }
    }

    if (currentText) {
      blocks.push({ type: 'text', text: currentText })
    }

    return { blocks, toolCalls, failed: false, stopReason }
  }

  private async loadSystemHints(workDir: string): Promise<string[]> {
    const hints: string[] = []
    const projectHint = await this.projectContexts.getSystemHint(workDir).catch(() => '')
    if (projectHint.trim()) hints.push(projectHint)

    const provider = this.tools as Partial<{
      getSystemHints(workDir: string): Promise<string[]>
    }>
    if (typeof provider.getSystemHints !== 'function') return hints
    try {
      hints.push(...(await provider.getSystemHints(workDir)).filter((hint) => hint.trim()))
    } catch {
      // Tool hints are optional; project instructions should still be applied.
    }
    return hints
  }

  private async prepareTools(workDir: string): Promise<void> {
    const provider = this.tools as Partial<{
      prepare(workDir: string): Promise<void>
    }>
    if (typeof provider.prepare !== 'function') return
    await provider.prepare(workDir).catch((err) => {
      console.warn(
        '[CodeEngine] failed to prepare tool runtime:',
        err instanceof Error ? err.message : String(err),
      )
    })
  }

  private async *executeToolCall(args: {
    input: SendMessageInput
    toolCall: ToolCall
    workDir: string
    checkpointMessageId?: string | null
  }): AsyncIterable<ServerMessage, {
    content: ToolExecutionResultContent
    isError: boolean
    metadata?: ToolExecutionMetadata
  }> {
    const toolCall = this.normalizeToolCall(args.toolCall)
    const allowComputerUse = hasComputerUseDirective(args.input.content)
    if (!allowComputerUse && this.isComputerUseTool(toolCall.name)) {
      const content = 'Computer Use tools require the user to explicitly include @Computer Use in this turn.'
      yield {
        type: 'tool_result',
        toolUseId: toolCall.id,
        content,
        isError: true,
      }
      return { content, isError: true, metadata: { summary: 'Computer Use not requested' } }
    }

    const invalidInput = toolCall.inputError || this.getRequiredInputError(toolCall)
    if (invalidInput) {
      yield {
        type: 'tool_result',
        toolUseId: toolCall.id,
        content: invalidInput,
        isError: true,
      }
      return { content: invalidInput, isError: true }
    }

    const risk = this.tools.getRisk(toolCall.name)
    if (!risk) {
      const content = `Unknown tool: ${toolCall.name}`
      yield {
        type: 'tool_result',
        toolUseId: toolCall.id,
        content,
        isError: true,
      }
      return { content, isError: true }
    }

    let toolInput = toolCall.input
    const requestId = crypto.randomUUID()
    const permissionRequest = {
      requestId,
      sessionId: args.input.sessionId,
      projectPath: args.workDir,
      toolUseId: toolCall.id,
      toolName: toolCall.name,
      input: toolInput,
      risk,
      description: describeToolCall(toolCall.name, toolInput),
    }

    if (this.permissions.shouldAsk(permissionRequest, args.input.settings?.permissionMode)) {
      yield {
        type: 'permission_request',
        requestId,
        toolName: toolCall.name,
        toolUseId: toolCall.id,
        input: toolInput,
        description: permissionRequest.description,
      }

      const decision = await this.permissions.waitForDecision(
        permissionRequest,
        args.input.signal,
        args.input.settings?.permissionMode,
      )
      if (!decision.allowed) {
        const content = 'User denied this tool call.'
        yield {
          type: 'tool_result',
          toolUseId: toolCall.id,
          content,
          isError: true,
        }
        return { content, isError: true }
      }
      if (decision.updatedInput) {
        toolInput = this.normalizeToolCall({
          id: toolCall.id,
          name: toolCall.name,
          input: asToolInput(decision.updatedInput),
        }).input
      }
    }

    yield {
      type: 'status',
      state: 'tool_executing',
      verb: describeToolCall(toolCall.name, toolInput),
    }
    await recordFileCheckpointForTool({
      sessionId: args.input.sessionId,
      messageId: args.checkpointMessageId,
      workDir: args.workDir,
      toolUseId: toolCall.id,
      toolName: toolCall.name,
      input: toolInput,
    }).catch((err) => {
      console.warn(
        '[CodeEngine] failed to record file checkpoint:',
        err instanceof Error ? err.message : String(err),
      )
    })
    const result = yield* this.executeToolWithProgress({
      input: args.input,
      toolCall,
      toolInput,
      workDir: args.workDir,
    })
    const isError = result.isError === true
    yield {
      type: 'tool_result',
      toolUseId: toolCall.id,
      content: result.content,
      isError,
      metadata: result.metadata,
    }
    return { content: result.content, isError, metadata: result.metadata }
  }

  private async *executeToolWithProgress(args: {
    input: SendMessageInput
    toolCall: ToolCall
    toolInput: Record<string, unknown>
    workDir: string
  }): AsyncIterable<ServerMessage, {
    content: ToolExecutionResultContent
    isError?: boolean
    metadata?: ToolExecutionMetadata
  }> {
    const progressEvents: ServerMessage[] = []
    let wake: (() => void) | null = null

    const enqueue = (event: ToolExecutionEvent) => {
      progressEvents.push(event as ServerMessage)
      if (wake) {
        const resolve = wake
        wake = null
        resolve()
      }
    }

    const execution = this.tools.execute(args.toolCall.name, args.toolInput, {
      sessionId: args.input.sessionId,
      workDir: args.workDir,
      signal: args.input.signal,
      toolUseId: args.toolCall.id,
      allowComputerUse: hasComputerUseDirective(args.input.content),
      onEvent: enqueue,
    })

    let done = false
    let finalResult: {
      content: ToolExecutionResultContent
      isError?: boolean
      metadata?: ToolExecutionMetadata
    } | null = null

    execution
      .then((result) => {
        finalResult = result
      })
      .catch((err) => {
        finalResult = {
          content: err instanceof Error ? err.message : String(err),
          isError: true,
        }
      })
      .finally(() => {
        done = true
        if (wake) {
          const resolve = wake
          wake = null
          resolve()
        }
      })

    while (!done || progressEvents.length > 0) {
      while (progressEvents.length > 0) {
        yield progressEvents.shift()!
      }
      if (done) break
      await new Promise<void>((resolve) => {
        wake = resolve
      })
    }

    return finalResult ?? {
      content: 'Tool finished without a result.',
      isError: true,
    }
  }

  private getRequiredInputError(toolCall: ToolCall): string {
    const definition = this.tools.getDefinitions()
      .find((tool) => tool.name === toolCall.name)
    const required = definition?.input_schema?.required
    if (!Array.isArray(required)) return ''

    const missing = required
      .filter((field): field is string => typeof field === 'string')
      .filter((field) => !(field in toolCall.input))
    if (missing.length === 0) return ''

    const fields = missing.join(', ')
    return [
      `Invalid tool input for ${toolCall.name}: missing required field${missing.length === 1 ? '' : 's'} ${fields}.`,
      'The model started this tool call without complete arguments. For large file writes, this usually means the output token limit cut off the tool JSON before it finished.',
    ].join(' ')
  }

  private isComputerUseTool(toolName: string): boolean {
    const checker = (this.tools as Partial<Pick<ToolRuntime, 'isComputerUseTool'>>).isComputerUseTool
    return typeof checker === 'function' ? checker.call(this.tools, toolName) : false
  }

  private getRecoverableToolInputError(toolCalls: ToolCall[]): string {
    for (const toolCall of toolCalls) {
      const normalized = this.normalizeToolCall(toolCall)
      const error = normalized.inputError || this.getRequiredInputError(normalized)
      if (error) return error
    }
    return ''
  }

  private async loadHistory(sessionId: string): Promise<ChatModelMessage[]> {
    const messages = await this.sessionStore.getSessionMessages(sessionId).catch(() => [])
    return messages
      .map((message) => normalizeHistoryMessage(message))
      .filter((message): message is ChatModelMessage => message !== null)
  }

  private async *runComputerUseDirectIntent(args: {
    input: SendMessageInput
    snapshot: RuntimeProviderSnapshot
    workDir: string
    parentUuid: string | null
    directIntent: ComputerUseDirectIntentPlan
  }): AsyncIterable<ServerMessage, DirectIntentRunResult> {
    let parentUuid = args.parentUuid
    const modelMessages: ChatModelMessage[] = []

    const accessResult = yield* this.executeSyntheticToolCall({
      input: args.input,
      snapshot: args.snapshot,
      workDir: args.workDir,
      parentUuid,
      checkpointMessageId: args.parentUuid,
      name: args.directIntent.requestAccess.name,
      toolInput: args.directIntent.requestAccess.input,
    })
    parentUuid = accessResult.parentUuid
    modelMessages.push(syntheticAssistantMessage(accessResult), syntheticToolResultMessage(accessResult))
    if (accessResult.isError) {
      parentUuid = await this.persistAssistantText({
        sessionId: args.input.sessionId,
        snapshot: args.snapshot,
        parentUuid,
        text: args.directIntent.failureText,
      })
      yield { type: 'content_start', blockType: 'text' }
      yield { type: 'content_delta', text: args.directIntent.failureText }
      return { parentUuid, shouldContinue: false, modelMessages }
    }

    const intentResult = yield* this.executeSyntheticToolCall({
      input: args.input,
      snapshot: args.snapshot,
      workDir: args.workDir,
      parentUuid,
      checkpointMessageId: args.parentUuid,
      name: args.directIntent.desktopIntent.name,
      toolInput: args.directIntent.desktopIntent.input,
    })
    parentUuid = intentResult.parentUuid
    modelMessages.push(syntheticAssistantMessage(intentResult), syntheticToolResultMessage(intentResult))

    const completed = !intentResult.isError && toolResultReportsCompleted(intentResult.content)
    if (!completed) {
      return { parentUuid, shouldContinue: true, modelMessages }
    }

    const text = args.directIntent.successText
    parentUuid = await this.persistAssistantText({
      sessionId: args.input.sessionId,
      snapshot: args.snapshot,
      parentUuid,
      text,
    })
    yield { type: 'content_start', blockType: 'text' }
    yield { type: 'content_delta', text }

    return { parentUuid, shouldContinue: false, modelMessages }
  }

  private async *executeSyntheticToolCall(args: {
    input: SendMessageInput
    snapshot: RuntimeProviderSnapshot
    workDir: string
    parentUuid: string | null
    checkpointMessageId?: string | null
    name: string
    toolInput: Record<string, unknown>
  }): AsyncIterable<ServerMessage, {
    parentUuid: string | null
    toolCall: ToolCall
    content: ToolExecutionResultContent
    isError: boolean
  }> {
    const toolCall = this.normalizeToolCall({
      id: `toolu_direct_${crypto.randomUUID()}`,
      name: args.name,
      input: args.toolInput,
    })

    yield {
      type: 'content_start',
      blockType: 'tool_use',
      toolName: toolCall.name,
      toolUseId: toolCall.id,
    }
    yield {
      type: 'tool_use_complete',
      toolName: toolCall.name,
      toolUseId: toolCall.id,
      input: toolCall.input,
    }

    const parentUuid = await this.sessionStore.appendAssistantMessage(
      args.input.sessionId,
      [{
        type: 'tool_use',
        id: toolCall.id,
        name: toolCall.name,
        input: toolCall.input,
      }],
      { model: args.snapshot.model, parentUuid: args.parentUuid },
    ) ?? args.parentUuid

    const result = yield* this.executeToolCall({
      input: args.input,
      toolCall,
      workDir: args.workDir,
      checkpointMessageId: args.checkpointMessageId,
    })

    await this.sessionStore.appendUserMessage(args.input.sessionId, [{
      type: 'tool_result',
      tool_use_id: toolCall.id,
      content: result.content,
      is_error: result.isError,
      ...(result.metadata ? { metadata: result.metadata } : {}),
    }])

    return {
      parentUuid,
      toolCall,
      content: result.content,
      isError: result.isError,
    }
  }

  private async persistAssistantText(args: {
    sessionId: string
    snapshot: RuntimeProviderSnapshot
    parentUuid: string | null
    text: string
  }): Promise<string | null> {
    return await this.sessionStore.appendAssistantMessage(
      args.sessionId,
      [{ type: 'text', text: args.text }],
      { model: args.snapshot.model, parentUuid: args.parentUuid },
    ) ?? args.parentUuid
  }
}

function syntheticAssistantMessage(result: SyntheticToolCallResult): ChatModelMessage {
  return {
    role: 'assistant',
    content: [{
      type: 'tool_use',
      id: result.toolCall.id,
      name: result.toolCall.name,
      input: result.toolCall.input,
    }],
  }
}

function syntheticToolResultMessage(result: SyntheticToolCallResult): ChatModelMessage {
  return {
    role: 'user',
    content: [{
      type: 'tool_result',
      tool_use_id: result.toolCall.id,
      content: result.content,
      is_error: result.isError,
    }],
  }
}

type TranslateContext = {
  usage: TokenUsage
  activeToolBlocks: Map<number, ActiveToolBlock>
  activeThinkingBlocks: Map<number, ActiveThinkingBlock>
  activeBlockTypes: Map<number, 'text' | 'thinking' | 'tool_use'>
  appendText(text: string): void
  closeTextBlock(): void
  setStopReason(reason: string | null): void
  normalizeToolCall(toolCall: ToolCall): ToolCall
  addToolCall(toolCall: ToolCall): void
  addThinkingBlock(block: ChatContentBlock): void
}

function translateCodeModelEvent(
  event: ModelStreamEvent,
  context: TranslateContext,
): ServerMessage[] {
  switch (event.event) {
    case 'message_start': {
      const message = event.data.message as Record<string, unknown> | undefined
      copyUsage(message?.usage as Record<string, unknown> | undefined, context.usage)
      return []
    }

    case 'content_block_start': {
      const index = numberFromUnknown(event.data.index) ?? 0
      const block = event.data.content_block as Record<string, unknown> | undefined
      if (!block) return []

      if (block.type === 'text') {
        context.activeBlockTypes.set(index, 'text')
        return [{ type: 'content_start', blockType: 'text' }]
      }

      if (block.type === 'thinking') {
        context.activeBlockTypes.set(index, 'thinking')
        context.activeThinkingBlocks.set(index, {
          thinking: typeof block.thinking === 'string' ? block.thinking : '',
          signature: typeof block.signature === 'string' ? block.signature : undefined,
        })
        return []
      }

      if (block.type === 'tool_use') {
        context.closeTextBlock()
        const id = typeof block.id === 'string' ? block.id : `toolu_${crypto.randomUUID()}`
        const name = typeof block.name === 'string' ? block.name : 'unknown_tool'
        const initialInput = block.input && typeof block.input === 'object'
          ? block.input as Record<string, unknown>
          : {}
        context.activeBlockTypes.set(index, 'tool_use')
        context.activeToolBlocks.set(index, {
          id,
          name,
          inputJson: '',
          initialInput,
        })
        return [{
          type: 'content_start',
          blockType: 'tool_use',
          toolName: name,
          toolUseId: id,
        }]
      }

      return []
    }

    case 'content_block_delta': {
      const index = numberFromUnknown(event.data.index) ?? 0
      const delta = event.data.delta as Record<string, unknown> | undefined
      if (!delta) return []

      if (delta.type === 'text_delta' && typeof delta.text === 'string') {
        context.appendText(delta.text)
        return [{ type: 'content_delta', text: delta.text }]
      }

      if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
        const thinking = context.activeThinkingBlocks.get(index) ?? { thinking: '' }
        thinking.thinking += delta.thinking
        context.activeThinkingBlocks.set(index, thinking)
        return [{ type: 'thinking', text: delta.thinking }]
      }

      if (delta.type === 'signature_delta' && typeof delta.signature === 'string') {
        const thinking = context.activeThinkingBlocks.get(index) ?? { thinking: '' }
        thinking.signature = `${thinking.signature ?? ''}${delta.signature}`
        context.activeThinkingBlocks.set(index, thinking)
        return []
      }

      if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
        const tool = context.activeToolBlocks.get(index)
        if (tool) tool.inputJson += delta.partial_json
        return [{ type: 'content_delta', toolInput: delta.partial_json }]
      }

      return []
    }

    case 'content_block_stop': {
      const index = numberFromUnknown(event.data.index) ?? 0
      const blockType = context.activeBlockTypes.get(index)
      context.activeBlockTypes.delete(index)

      if (blockType === 'text') {
        context.closeTextBlock()
        return []
      }

      if (blockType === 'tool_use') {
        const tool = context.activeToolBlocks.get(index)
        context.activeToolBlocks.delete(index)
        if (!tool) return []
        const parsed = parseToolInput(tool)
        const normalized = context.normalizeToolCall({
          id: tool.id,
          name: tool.name,
          input: parsed.input,
          inputError: parsed.error,
        })
        context.addToolCall(normalized)
        return [{
          type: 'tool_use_complete',
          toolName: normalized.name,
          toolUseId: tool.id,
          input: normalized.input,
        }]
      }

      if (blockType === 'thinking') {
        const thinking = context.activeThinkingBlocks.get(index)
        context.activeThinkingBlocks.delete(index)
        if (thinking?.thinking) {
          context.addThinkingBlock({
            type: 'thinking',
            thinking: thinking.thinking,
            ...(thinking.signature ? { signature: thinking.signature } : {}),
          })
        }
        return []
      }

      return []
    }

    case 'message_delta': {
      copyUsage(event.data.usage as Record<string, unknown> | undefined, context.usage)
      const delta = event.data.delta as Record<string, unknown> | undefined
      context.setStopReason(typeof delta?.stop_reason === 'string' ? delta.stop_reason : null)
      return []
    }

    case 'message_stop':
      return []

    case 'error': {
      const error = event.data.error as Record<string, unknown> | undefined
      return [{
        type: 'error',
        code: typeof error?.type === 'string' ? error.type : 'PROVIDER_ERROR',
        message: typeof error?.message === 'string'
          ? error.message
          : 'Provider returned an error.',
      }]
    }

    default:
      return []
  }
}

function parseToolInput(tool: ActiveToolBlock): ParsedToolInput {
  if (!tool.inputJson.trim()) return { input: tool.initialInput }
  try {
    const parsed = JSON.parse(tool.inputJson)
    return {
      input: parsed && typeof parsed === 'object'
        ? parsed as Record<string, unknown>
        : {},
    }
  } catch (err) {
    return {
      input: tool.initialInput,
      error: [
        `Invalid tool input for ${tool.name}: streamed tool JSON could not be parsed.`,
        `Details: ${err instanceof Error ? err.message : String(err)}.`,
        'This usually happens when a large tool call is cut off before the JSON arguments finish.',
      ].join(' '),
    }
  }
}

function asToolInput(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object'
    ? input as Record<string, unknown>
    : {}
}

function buildUserMessage(
  content: string,
  attachments?: AttachmentRef[],
): ChatModelMessage {
  const blocks: ChatContentBlock[] = []
  if (content.trim()) blocks.push({ type: 'text', text: content })

  for (const attachment of attachments ?? []) {
    if (attachment.type !== 'image' || !attachment.data) continue
    const match = attachment.data.match(/^data:(.+?);base64,(.*)$/)
    blocks.push({
      type: 'image',
      source: {
        type: 'base64',
        media_type: match?.[1] || attachment.mimeType || 'image/png',
        data: match?.[2] || attachment.data,
      },
    })
  }

  return {
    role: 'user',
    content: blocks.length === 1 && blocks[0]?.type === 'text'
      ? blocks[0].text
      : blocks,
  }
}

function normalizeHistoryMessage(message: MessageEntry): ChatModelMessage | null {
  if (message.type === 'user') {
    const content = normalizeHistoryContent(message.content)
    return content ? { role: 'user', content } : null
  }

  if (message.type === 'assistant' || message.type === 'tool_use') {
    const content = normalizeHistoryContent(message.content)
    return content ? { role: 'assistant', content } : null
  }

  if (message.type === 'tool_result') {
    const content = normalizeHistoryContent(message.content)
    return content ? { role: 'user', content } : null
  }

  return null
}

function cloneModelMessages(messages: ChatModelMessage[]): ChatModelMessage[] {
  return messages.map((message) => ({
    ...message,
    content: Array.isArray(message.content)
      ? message.content.map((block) => ({ ...block }))
      : message.content,
  }))
}

function normalizeHistoryContent(
  content: unknown,
): ChatModelMessage['content'] | null {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return null

  const blocks: ChatContentBlock[] = []
  for (const block of content as Array<Record<string, unknown>>) {
    if (block.type === 'text' && typeof block.text === 'string') {
      blocks.push({ type: 'text', text: block.text })
    } else if (
      block.type === 'thinking' &&
      typeof block.thinking === 'string'
    ) {
      blocks.push({
        type: 'thinking',
        thinking: block.thinking,
        ...(typeof block.signature === 'string' ? { signature: block.signature } : {}),
      })
    } else if (
      block.type === 'tool_use' &&
      typeof block.id === 'string' &&
      typeof block.name === 'string'
    ) {
      blocks.push({
        type: 'tool_use',
        id: block.id,
        name: block.name,
        input: block.input && typeof block.input === 'object'
          ? block.input as Record<string, unknown>
          : {},
      })
    } else if (
      block.type === 'tool_result' &&
      typeof block.tool_use_id === 'string'
    ) {
      blocks.push({
        type: 'tool_result',
        tool_use_id: block.tool_use_id,
        content: normalizeToolResultContent(block.content),
        is_error: block.is_error === true,
      })
    }
  }

  if (blocks.length === 0) return null
  if (blocks.length === 1 && blocks[0]?.type === 'text') return blocks[0].text
  return blocks
}

function normalizeToolResultContent(content: unknown): string | ChatContentBlock[] {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return JSON.stringify(content ?? '')

  const blocks: ChatContentBlock[] = []
  for (const block of content as Array<Record<string, unknown>>) {
    if (block.type === 'text' && typeof block.text === 'string') {
      blocks.push({ type: 'text', text: block.text })
      continue
    }
    if (block.type === 'image' && block.source && typeof block.source === 'object') {
      const source = block.source as Record<string, unknown>
      if (
        source.type === 'base64' &&
        typeof source.media_type === 'string' &&
        typeof source.data === 'string'
      ) {
        blocks.push({
          type: 'image',
          source: {
            type: 'base64',
            media_type: source.media_type,
            data: source.data,
          },
        })
      }
    }
  }

  return blocks.length > 0 ? blocks : JSON.stringify(content)
}

function describeToolCall(name: string, input: Record<string, unknown>): string {
  if (name === 'read_file' && typeof input.file_path === 'string') {
    return `Read ${input.file_path}`
  }
  if (name === 'list_files') return 'List project files'
  if (name === 'search_text' && typeof input.pattern === 'string') {
    return `Search for ${input.pattern}`
  }
  if (name === 'write_file' && typeof input.file_path === 'string') {
    return `Write ${input.file_path}`
  }
  if (name === 'edit_file' && typeof input.file_path === 'string') {
    return `Edit ${input.file_path}`
  }
  if (name === 'apply_patch') return 'Apply patch'
  if (name === 'run_command' && typeof input.command === 'string') {
    return `Run ${input.command}`
  }
  if (name === 'agent') {
    const agentType = typeof input.subagent_type === 'string' ? input.subagent_type : 'general-purpose'
    const description = typeof input.description === 'string' && input.description.trim()
      ? `: ${input.description.trim()}`
      : ''
    return `Run ${agentType} agent${description}`
  }
  return name
}

function copyUsage(
  source: Record<string, unknown> | undefined,
  target: TokenUsage,
): void {
  if (!source) return
  const inputTokens = numberFromUnknown(source.input_tokens)
  const outputTokens = numberFromUnknown(source.output_tokens)
  const cacheRead = numberFromUnknown(source.cache_read_input_tokens)
  const cacheCreation = numberFromUnknown(source.cache_creation_input_tokens)

  if (inputTokens !== undefined) target.input_tokens = inputTokens
  if (outputTokens !== undefined) target.output_tokens = outputTokens
  if (cacheRead !== undefined) target.cache_read_tokens = cacheRead
  if (cacheCreation !== undefined) target.cache_creation_tokens = cacheCreation
}

function numberFromUnknown(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function resolveMaxTokensForCodeModel(model: string): number {
  const limits = getModelMaxOutputTokens(model)
  const capEnabled = isEnvTruthy(process.env.YCODE_CODE_CAP_OUTPUT_TOKENS)
  const defaultTokens = capEnabled
    ? Math.min(limits.defaultTokens, CAPPED_DEFAULT_MAX_TOKENS)
    : limits.defaultTokens
  const override = numberFromEnv(process.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS)
  if (override !== undefined) {
    return Math.min(override, limits.upperLimit)
  }

  return defaultTokens
}

function getModelMaxOutputTokens(model: string): {
  defaultTokens: number
  upperLimit: number
} {
  const normalized = model.toLowerCase()
  if (normalized.includes('opus-4-6')) {
    return { defaultTokens: 64_000, upperLimit: 128_000 }
  }
  if (normalized.includes('sonnet-4-6')) {
    return { defaultTokens: 32_000, upperLimit: 128_000 }
  }
  if (
    normalized.includes('opus-4-5') ||
    normalized.includes('sonnet-4') ||
    normalized.includes('haiku-4')
  ) {
    return { defaultTokens: 32_000, upperLimit: 64_000 }
  }
  if (normalized.includes('opus-4-1') || normalized.includes('opus-4')) {
    return { defaultTokens: 32_000, upperLimit: 32_000 }
  }
  if (normalized.includes('claude-3-opus')) {
    return { defaultTokens: 4_096, upperLimit: 4_096 }
  }
  if (normalized.includes('claude-3-sonnet')) {
    return { defaultTokens: 8_192, upperLimit: 8_192 }
  }
  if (normalized.includes('claude-3-haiku')) {
    return { defaultTokens: 4_096, upperLimit: 4_096 }
  }
  if (
    normalized.includes('3-5-sonnet') ||
    normalized.includes('3-5-haiku')
  ) {
    return { defaultTokens: 8_192, upperLimit: 8_192 }
  }
  if (normalized.includes('3-7-sonnet')) {
    return { defaultTokens: 32_000, upperLimit: 64_000 }
  }

  return {
    defaultTokens: DEFAULT_MAX_TOKENS,
    upperLimit: MAX_OUTPUT_TOKENS_UPPER_LIMIT,
  }
}

function numberFromEnv(value: string | undefined): number | undefined {
  if (!value) return undefined
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

function isEnvTruthy(value: string | undefined): boolean {
  return value === '1' || value === 'true' || value === 'yes' || value === 'on'
}

function isRecoverableMaxOutputStop(stopReason: string | null): boolean {
  return stopReason === 'max_tokens' || stopReason === 'model_context_window_exceeded'
}

function filterWriteDocumentTool(
  tools: ToolDefinition[],
  userPrompt: string,
): ToolDefinition[] {
  if (shouldExposeWriteDocument(userPrompt)) return tools
  return tools.filter((tool) => tool.name !== 'write_document')
}

function shouldExposeWriteDocument(userPrompt: string): boolean {
  return /生成\s*(文档|word|docx)|创建\s*(文档|word|docx)|保存\s*成\s*(文件|文档|word|docx)|导出|下载|word\s+document|docx\s+file|document\s+artifact/i
    .test(userPrompt)
}

function hookFeedbackMessage(
  result: { blocked?: string; additionalContext?: string } | null,
): string {
  if (!result) return ''
  return [
    result.blocked ? `Stop hook feedback: ${result.blocked}` : '',
    result.additionalContext ?? '',
  ].filter(Boolean).join('\n\n')
}

function appendUserPromptHookContext(
  prompt: string,
  additionalContext: string | undefined,
): string {
  if (!additionalContext) return prompt
  return [
    prompt,
    '',
    'UserPromptSubmit hook additional context:',
    additionalContext,
  ].join('\n')
}

function formatLifecycleHookContext(eventName: string, additionalContext: string): string {
  return `${eventName} hook additional context:\n${additionalContext}`
}

export const codeEngine = new CodeEngine()
