import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { AgentService, type AgentDefinition } from '../services/agentService.js'
import { skillService, type SkillService } from '../services/skillService.js'
import {
  projectContextService,
  type ProjectContextService,
} from '../services/projectContextService.js'
import {
  BUILT_IN_AGENTS,
  getBuiltInAgent,
  normalizeAgentName,
} from '../config/builtInAgents.js'
import { getAppDataDir } from '../utils/paths.js'
import {
  emitBackgroundAgentNotification,
  emitBackgroundAgentProgress,
  registerBackgroundAgentTask,
  unregisterBackgroundAgentTask,
} from './backgroundAgentEvents.js'
import { ProviderAdapter } from './ProviderAdapter.js'
import {
  hookRuntime,
  type HookRuntime,
} from './HookRuntime.js'
import type {
  ChatContentBlock,
  ChatModelMessage,
  ChatModelRequest,
  ModelStreamEvent,
  RuntimeProviderSnapshot,
} from './types.js'
import { prepareRequestForContext } from './contextCompaction.js'
import type {
  ToolDefinition,
  ToolExecutionContext,
  ToolExecutionEvent,
  ToolExecutionResult,
} from './ToolRuntime.js'

const DEFAULT_AGENT_TYPE = 'general-purpose'
const DEFAULT_MAX_TURNS = 8
const MAX_AGENT_OUTPUT_CHARS = 80_000
const MAX_TOTAL_SKILL_CHARS = 36_000

export type AgentRunInput = {
  description?: string
  prompt: string
  subagent_type?: string
  model?: string
  run_in_background?: boolean
}

export type AgentToolHost = {
  getDefinitions(): ToolDefinition[]
  execute(
    toolName: string,
    input: unknown,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult>
}

type ToolCall = {
  id: string
  name: string
  input: Record<string, unknown>
}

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

type AgentPromptContext = {
  projectInstructions: string
  skillSections: string[]
  missingSkills: string[]
}

type AgentRuntimeOptions = {
  providerAdapter?: ProviderAdapter
  agentService?: AgentService
  skillService?: SkillService
  projectContextService?: ProjectContextService
  hookRuntime?: HookRuntime
  toolHost: AgentToolHost
}

export class AgentRuntime {
  private providerAdapter: ProviderAdapter
  private agentService: AgentService
  private skillService: SkillService
  private projectContexts: ProjectContextService
  private hooks: HookRuntime
  private toolHost: AgentToolHost

  constructor(options: AgentRuntimeOptions) {
    this.providerAdapter = options.providerAdapter ?? new ProviderAdapter()
    this.agentService = options.agentService ?? new AgentService()
    this.skillService = options.skillService ?? skillService
    this.projectContexts = options.projectContextService ?? projectContextService
    this.hooks = options.hookRuntime ?? hookRuntime
    this.toolHost = options.toolHost
  }

  getDefinition(): ToolDefinition {
    return {
      name: 'agent',
      description: [
        'Launch a Ycode Desktop subagent for a focused task.',
        'Use subagent_type to choose one of the available agents listed in the system instructions, such as general-purpose, statusline-setup, ycode-guide, or a custom desktop agent.',
        'Each subagent starts with its own context and returns a concise result to this conversation.',
      ].join(' '),
      risk: 'write',
      input_schema: {
        type: 'object',
        required: ['prompt'],
        properties: {
          description: {
            type: 'string',
            description: 'Short 3-5 word description of the delegated task.',
          },
          prompt: {
            type: 'string',
            description: 'Complete task instructions for the subagent. Include all relevant context because the subagent starts fresh.',
          },
          subagent_type: {
            type: 'string',
            description: 'Agent type to use. If omitted, general-purpose is used.',
          },
          model: {
            type: 'string',
            description: 'Optional model id override for this subagent.',
          },
          run_in_background: {
            type: 'boolean',
            description: 'Run this agent in the background and return immediately. A task notification is sent when it completes.',
          },
        },
      },
    }
  }

  async getSystemHint(workDir: string): Promise<string> {
    const agents = await this.listActiveAgents(workDir)
    const lines = agents.map((agent) =>
      `- ${agent.name}: ${agent.description || 'No description provided.'} (Tools: ${formatAgentTools(agent)})`,
    )

    return [
      '## Ycode Desktop Agents',
      '',
      'Use the agent tool when a task benefits from a focused subagent: broad codebase search, multi-file investigation, independent review, documentation/API guidance, or a specialized custom agent listed below.',
      'Do not use an agent for a tiny one-step edit or a question you can answer directly with the current context.',
      'When launching a fresh agent, include enough context in prompt because it starts without the parent conversation. Specify subagent_type when a specialized agent fits; omit it only when the general-purpose agent is appropriate.',
      'For long-running independent work, set run_in_background to true so the parent conversation can continue; do not guess the result until the completion notification arrives.',
      '',
      'Available agent types:',
      ...lines,
    ].join('\n')
  }

  async run(input: AgentRunInput | unknown, context: ToolExecutionContext): Promise<ToolExecutionResult> {
    const request = toAgentRunInput(input)
    const prompt = request.prompt.trim()
    if (!prompt) {
      return { content: 'Agent prompt is required.', isError: true }
    }

    const agent = await this.resolveAgent(request.subagent_type, context.workDir)
    if (!agent) {
      const available = await this.availableAgentNames(context.workDir)
      return {
        content: `Agent type "${request.subagent_type || DEFAULT_AGENT_TYPE}" not found. Available agents: ${available.join(', ')}`,
        isError: true,
        metadata: { summary: 'Agent not found' },
      }
    }

    if (request.run_in_background === true || agent.background === true) {
      return this.launchBackgroundAgent(request, agent, context)
    }

    return await this.runAgentToCompletion(request, agent, context)
  }

  private async runAgentToCompletion(
    request: AgentRunInput,
    agent: AgentDefinition,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult> {
    const snapshot = await this.providerAdapter.resolveSnapshot(resolveModelOverride(request, agent))
    const allowedTools = this.resolveAllowedTools(agent)
    const maxTurns = clampInteger(agent.maxTurns, 1, 20, DEFAULT_MAX_TURNS)
    const promptContext = await this.loadAgentPromptContext(agent, context.workDir)
    const messages: ChatModelMessage[] = [{
      role: 'user',
      content: buildAgentUserPrompt(request, agent, context.workDir),
    }]

    const transcript: string[] = []
    let totalToolCalls = 0
    let lastText = ''

    for (let turn = 0; turn < maxTurns; turn++) {
      const assistantTurn = await this.runAssistantTurn({
        snapshot,
        messages,
        tools: allowedTools,
        system: buildAgentSystemPrompt(agent, allowedTools, promptContext),
        signal: context.signal,
      })

      if (assistantTurn.text) {
        lastText = assistantTurn.text
        transcript.push(assistantTurn.text)
      }

      if (assistantTurn.blocks.length > 0) {
        messages.push({ role: 'assistant', content: assistantTurn.blocks })
      }

      if (assistantTurn.toolCalls.length === 0) {
        return await this.applySubagentStopHook({
          agent,
          context,
          status: 'completed',
          result: {
            content: formatAgentResult(agent, lastText || transcript.join('\n\n')),
            metadata: {
              summary: `${agent.name} completed`,
              matches: totalToolCalls,
            },
          },
        })
      }

      const toolResults: ChatContentBlock[] = []
      for (const toolCall of assistantTurn.toolCalls) {
        totalToolCalls++
        const result = await this.executeAgentTool(toolCall, context, allowedTools)
        transcript.push(formatToolTranscript(toolCall, result))
        toolResults.push({
          type: 'tool_result',
          tool_use_id: toolCall.id,
          content: result.content,
          is_error: result.isError === true,
        })
      }
      messages.push({ role: 'user', content: toolResults })
    }

    return await this.applySubagentStopHook({
      agent,
      context,
      status: 'turn_limit',
      result: {
        content: truncateText(
          formatAgentResult(
            agent,
            [
              lastText || 'Agent reached its turn limit before producing a final answer.',
              '',
              'Recent activity:',
              ...transcript.slice(-6),
            ].join('\n'),
          ),
        ),
        isError: false,
        metadata: {
          summary: `${agent.name} reached turn limit`,
          matches: totalToolCalls,
          outputTruncated: transcript.join('\n').length > MAX_AGENT_OUTPUT_CHARS,
        },
      },
    })
  }

  private async applySubagentStopHook(args: {
    agent: AgentDefinition
    context: ToolExecutionContext
    status: string
    result: ToolExecutionResult
  }): Promise<ToolExecutionResult> {
    const hookResult = await this.hooks.runSubagentStop({
      sessionId: args.context.sessionId,
      workDir: args.context.workDir,
      agentName: args.agent.name,
      status: args.status,
      result: {
        content: args.result.content,
        isError: args.result.isError === true,
        metadata: args.result.metadata,
      },
      signal: args.context.signal,
    }).catch(() => ({}))
    return appendLifecycleHookContext(args.result, 'SubagentStop', hookResult.additionalContext)
  }

  private launchBackgroundAgent(
    request: AgentRunInput,
    agent: AgentDefinition,
    context: ToolExecutionContext,
  ): ToolExecutionResult {
    const taskId = `agent_${crypto.randomUUID()}`
    const toolUseId = context.toolUseId || taskId
    const outputFile = getBackgroundAgentOutputPath(taskId)
    const description = request.description?.trim()
    const controller = new AbortController()

    registerBackgroundAgentTask({
      sessionId: context.sessionId,
      taskId,
      toolUseId,
      controller,
    })
    emitBackgroundAgentNotification({
      sessionId: context.sessionId,
      taskId,
      toolUseId,
      status: 'running',
      agentType: agent.name,
      description,
      summary: `${agent.name} running in background`,
      outputFile,
    })

    void this.runBackgroundAgent({
      request,
      agent,
      parentContext: context,
      taskId,
      toolUseId,
      outputFile,
      description,
      controller,
    })

    return {
      content: [
        'Async agent launched successfully.',
        `agentId: ${taskId} (internal ID - do not mention to user.)`,
        'The agent is working in the background. You will be notified automatically when it completes.',
        `Output file: ${outputFile}`,
      ].join('\n'),
      metadata: {
        summary: `${agent.name} running in background`,
        taskId,
        outputFile,
        status: 'async_launched',
      },
    }
  }

  private async runBackgroundAgent(args: {
    request: AgentRunInput
    agent: AgentDefinition
    parentContext: ToolExecutionContext
    taskId: string
    toolUseId: string
    outputFile: string
    description?: string
    controller: AbortController
  }): Promise<void> {
    let status: 'completed' | 'failed' | 'stopped' = 'completed'
    let summary = ''

    try {
      if (args.controller.signal.aborted) {
        throw new DOMException('Aborted', 'AbortError')
      }
      const result = await this.runAgentToCompletion(args.request, args.agent, {
        sessionId: `${args.parentContext.sessionId}:background:${args.taskId}`,
        workDir: args.parentContext.workDir,
        signal: args.controller.signal,
        toolUseId: args.toolUseId,
        onEvent: (event) => {
          const progressEvent = toBackgroundProgressEvent(event, args.toolUseId)
          if (!progressEvent) return
          emitBackgroundAgentProgress({
            sessionId: args.parentContext.sessionId,
            taskId: args.taskId,
            toolUseId: args.toolUseId,
            event: progressEvent,
          })
        },
      })
      status = result.isError ? 'failed' : 'completed'
      summary = summarizeBackgroundResult(result, args.agent)
      await writeBackgroundAgentOutput(args.outputFile, formatBackgroundOutput(result))
    } catch (err) {
      status = args.controller.signal.aborted ? 'stopped' : 'failed'
      summary = status === 'stopped'
        ? `Agent ${args.agent.name} was stopped.`
        : err instanceof Error ? err.message : String(err)
      await writeBackgroundAgentOutput(args.outputFile, [
        status === 'stopped'
          ? `Agent ${args.agent.name} stopped.`
          : `Agent ${args.agent.name} failed.`,
        '',
        summary,
      ].join('\n')).catch(() => undefined)
    } finally {
      unregisterBackgroundAgentTask(args.taskId)
      emitBackgroundAgentNotification({
        sessionId: args.parentContext.sessionId,
        taskId: args.taskId,
        toolUseId: args.toolUseId,
        status,
        agentType: args.agent.name,
        description: args.description,
        summary,
        outputFile: args.outputFile,
      })
    }
  }

  private async resolveAgent(
    requestedType: string | undefined,
    workDir: string,
  ): Promise<AgentDefinition | null> {
    const agentType = requestedType?.trim() || DEFAULT_AGENT_TYPE
    return await this.agentService.getAgent(agentType, workDir) ?? getBuiltInAgent(agentType)
  }

  private async availableAgentNames(workDir: string): Promise<string[]> {
    return (await this.listActiveAgents(workDir))
      .map((agent) => agent.name)
      .sort((a, b) => a.localeCompare(b))
  }

  private async listActiveAgents(workDir: string): Promise<AgentDefinition[]> {
    const byName = new Map<string, AgentDefinition>()
    for (const agent of BUILT_IN_AGENTS) {
      byName.set(normalizeAgentName(agent.name), agent)
    }
    for (const agent of await this.agentService.listStoredAgents(workDir)) {
      byName.set(normalizeAgentName(agent.name), agent)
    }
    return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))
  }

  private resolveAllowedTools(agent: AgentDefinition): ToolDefinition[] {
    const allTools = this.toolHost.getDefinitions()
      .filter((tool) => tool.name !== 'agent')
    const allowed = new Set((agent.tools ?? []).map(normalizeToolName))
    const denied = new Set((agent.disallowedTools ?? []).map(normalizeToolName))
    const allowedTools = allowed.size === 0 || allowed.has('*')
      ? allTools
      : allTools.filter((tool) => allowed.has(normalizeToolName(tool.name)))
    if (denied.has('*')) return []
    if (denied.size === 0) return allowedTools
    return allowedTools.filter((tool) => !denied.has(normalizeToolName(tool.name)))
  }

  private async loadAgentPromptContext(
    agent: AgentDefinition,
    workDir: string,
  ): Promise<AgentPromptContext> {
    const skillNames = (agent.skills ?? [])
      .map((skill) => skill.trim())
      .filter(Boolean)
    const projectInstructions = await this.projectContexts.getSystemHint(workDir).catch(() => '')
    if (skillNames.length === 0) {
      return { projectInstructions, skillSections: [], missingSkills: [] }
    }

    const skillSections: string[] = []
    const missingSkills: string[] = []
    let totalChars = 0

    for (const skillName of skillNames) {
      const resolved = await this.skillService.resolveSkillPrompt(skillName, workDir).catch(() => null)
      if (!resolved) {
        missingSkills.push(skillName)
        continue
      }

      const remaining = MAX_TOTAL_SKILL_CHARS - totalChars
      if (remaining <= 0) break
      const body = resolved.content.length > remaining
        ? `${resolved.content.slice(0, remaining)}\n\n[skill content truncated]`
        : resolved.content
      totalChars += body.length
      skillSections.push([
        `### ${resolved.meta.name} (${resolved.meta.source})`,
        '',
        body,
      ].join('\n'))
    }

    return { projectInstructions, skillSections, missingSkills }
  }

  private async runAssistantTurn(args: {
    snapshot: RuntimeProviderSnapshot
    messages: ChatModelMessage[]
    tools: ToolDefinition[]
    system: string
    signal: AbortSignal
  }): Promise<{
    blocks: ChatContentBlock[]
    toolCalls: ToolCall[]
    text: string
  }> {
    const blocks: ChatContentBlock[] = []
    const toolCalls: ToolCall[] = []
    const activeToolBlocks = new Map<number, ActiveToolBlock>()
    const activeThinkingBlocks = new Map<number, ActiveThinkingBlock>()
    const activeBlockTypes = new Map<number, 'text' | 'thinking' | 'tool_use'>()
    let currentText = ''

    const request: ChatModelRequest = {
      model: args.snapshot.model,
      max_tokens: 8192,
      stream: true,
      system: args.system,
      messages: cloneModelMessages(args.messages),
      ...(args.tools.length > 0
        ? {
            tools: args.tools.map((tool) => ({
              name: tool.name,
              description: tool.description,
              input_schema: tool.input_schema,
            })),
            tool_choice: { type: 'auto' },
          }
        : {}),
    }

    const compactedRequest = prepareRequestForContext(request, args.snapshot)

    for await (const event of this.providerAdapter.stream(compactedRequest, args.snapshot, args.signal)) {
      translateAgentEvent(event, {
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
    }

    if (currentText) {
      blocks.push({ type: 'text', text: currentText })
    }

    return {
      blocks,
      toolCalls,
      text: blocks
        .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
        .map((block) => block.text)
        .join('\n'),
    }
  }

  private async executeAgentTool(
    toolCall: ToolCall,
    context: ToolExecutionContext,
    allowedTools: ToolDefinition[],
  ): Promise<ToolExecutionResult> {
    if (!allowedTools.some((tool) => tool.name === toolCall.name)) {
      return {
        content: `Tool "${toolCall.name}" is not available to this agent.`,
        isError: true,
      }
    }

    const parentToolUseId = context.toolUseId
    context.onEvent?.({
      type: 'content_start',
      blockType: 'tool_use',
      toolName: toolCall.name,
      toolUseId: toolCall.id,
      ...(parentToolUseId ? { parentToolUseId } : {}),
    })
    context.onEvent?.({
      type: 'tool_use_complete',
      toolName: toolCall.name,
      toolUseId: toolCall.id,
      input: toolCall.input,
      ...(parentToolUseId ? { parentToolUseId } : {}),
    })

    const result = await this.toolHost.execute(toolCall.name, toolCall.input, {
      sessionId: `${context.sessionId}:agent`,
      workDir: context.workDir,
      signal: context.signal,
      toolUseId: parentToolUseId,
      onEvent: context.onEvent,
    })
    context.onEvent?.({
      type: 'tool_result',
      toolUseId: toolCall.id,
      content: result.content,
      isError: result.isError === true,
      ...(parentToolUseId ? { parentToolUseId } : {}),
      ...(result.metadata ? { metadata: result.metadata } : {}),
    })
    return result
  }
}

type TranslateContext = {
  activeToolBlocks: Map<number, ActiveToolBlock>
  activeThinkingBlocks: Map<number, ActiveThinkingBlock>
  activeBlockTypes: Map<number, 'text' | 'thinking' | 'tool_use'>
  appendText(text: string): void
  closeTextBlock(): void
  addToolCall(toolCall: ToolCall): void
  addThinkingBlock(block: ChatContentBlock): void
}

function translateAgentEvent(
  event: ModelStreamEvent,
  context: TranslateContext,
): void {
  switch (event.event) {
    case 'content_block_start': {
      const index = numberFromUnknown(event.data.index) ?? 0
      const block = event.data.content_block as Record<string, unknown> | undefined
      if (!block) return

      if (block.type === 'text') {
        context.activeBlockTypes.set(index, 'text')
        return
      }

      if (block.type === 'thinking') {
        context.activeBlockTypes.set(index, 'thinking')
        context.activeThinkingBlocks.set(index, {
          thinking: typeof block.thinking === 'string' ? block.thinking : '',
          signature: typeof block.signature === 'string' ? block.signature : undefined,
        })
        return
      }

      if (block.type === 'tool_use') {
        context.closeTextBlock()
        context.activeBlockTypes.set(index, 'tool_use')
        context.activeToolBlocks.set(index, {
          id: typeof block.id === 'string' ? block.id : `toolu_agent_${crypto.randomUUID()}`,
          name: typeof block.name === 'string' ? block.name : 'unknown_tool',
          inputJson: '',
          initialInput: block.input && typeof block.input === 'object'
            ? block.input as Record<string, unknown>
            : {},
        })
      }
      return
    }

    case 'content_block_delta': {
      const index = numberFromUnknown(event.data.index) ?? 0
      const delta = event.data.delta as Record<string, unknown> | undefined
      if (!delta) return

      if (delta.type === 'text_delta' && typeof delta.text === 'string') {
        context.appendText(delta.text)
        return
      }

      if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
        const thinking = context.activeThinkingBlocks.get(index) ?? { thinking: '' }
        thinking.thinking += delta.thinking
        context.activeThinkingBlocks.set(index, thinking)
        return
      }

      if (delta.type === 'signature_delta' && typeof delta.signature === 'string') {
        const thinking = context.activeThinkingBlocks.get(index) ?? { thinking: '' }
        thinking.signature = `${thinking.signature ?? ''}${delta.signature}`
        context.activeThinkingBlocks.set(index, thinking)
        return
      }

      if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
        const tool = context.activeToolBlocks.get(index)
        if (tool) tool.inputJson += delta.partial_json
      }
      return
    }

    case 'content_block_stop': {
      const index = numberFromUnknown(event.data.index) ?? 0
      const blockType = context.activeBlockTypes.get(index)
      context.activeBlockTypes.delete(index)
      if (blockType === 'text') {
        context.closeTextBlock()
        return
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
        return
      }
      if (blockType === 'tool_use') {
        const tool = context.activeToolBlocks.get(index)
        context.activeToolBlocks.delete(index)
        if (!tool) return
        context.addToolCall({
          id: tool.id,
          name: tool.name,
          input: parseToolInput(tool),
        })
      }
      return
    }
  }
}

function buildAgentSystemPrompt(
  agent: AgentDefinition,
  tools: ToolDefinition[],
  promptContext: AgentPromptContext,
): string {
  return [
    agent.systemPrompt || `You are the ${agent.name} agent.`,
    '',
    'You are running inside Ycode Desktop as an independent subagent.',
    'You start with no parent conversation context except the task prompt below.',
    'Use tools when needed, keep work focused, and return a concise final result.',
    'Do not claim success for edits or commands unless you used tools or have direct evidence.',
    '',
    'Available tools:',
    ...tools.map((tool) => `- ${tool.name}: ${tool.description}`),
    '',
    agent.memory ? ['Agent memory:', agent.memory.trim()].join('\n') : '',
    promptContext.projectInstructions,
    promptContext.skillSections.length > 0
      ? [
          'Selected agent skills:',
          'Use these instructions when they are relevant to the task. If a skill references files by relative path, resolve them from its base directory.',
          '',
          ...promptContext.skillSections,
        ].join('\n')
      : '',
    promptContext.missingSkills.length > 0
      ? `Configured skills not found: ${promptContext.missingSkills.join(', ')}`
      : '',
  ].join('\n')
}

function buildAgentUserPrompt(
  input: AgentRunInput,
  agent: AgentDefinition,
  workDir: string,
): string {
  return [
    `Agent: ${agent.name}`,
    input.description ? `Task summary: ${input.description}` : '',
    `Workspace: ${workDir}`,
    '',
    agent.initialPrompt ? ['Agent initial instructions:', agent.initialPrompt, ''].join('\n') : '',
    'Task:',
    input.prompt,
  ].filter(Boolean).join('\n')
}

function formatAgentTools(agent: AgentDefinition): string {
  const allowed = agent.tools?.filter(Boolean) ?? []
  const denied = agent.disallowedTools?.filter(Boolean) ?? []
  const allowedText = allowed.length > 0 ? allowed.join(', ') : 'All tools'
  if (denied.length === 0) return allowedText
  if (allowed.length === 0 || allowed.includes('*')) {
    return `All tools except ${denied.join(', ')}`
  }
  return `${allowedText}; excludes ${denied.join(', ')}`
}

function formatAgentResult(agent: AgentDefinition, text: string): string {
  return truncateText([
    `Agent ${agent.name} completed.`,
    '',
    text.trim() || '(no text result)',
  ].join('\n'))
}

function appendLifecycleHookContext(
  result: ToolExecutionResult,
  eventName: string,
  additionalContext: string | undefined,
): ToolExecutionResult {
  if (!additionalContext) return result
  const contextText = `\n\n${eventName} hook additional context:\n${additionalContext}`
  return {
    ...result,
    content: typeof result.content === 'string'
      ? `${result.content}${contextText}`
      : [...result.content, { type: 'text', text: contextText }],
    metadata: {
      ...result.metadata,
      summary: result.metadata?.summary ?? `${eventName} hook context added`,
    },
  }
}

function toBackgroundProgressEvent(
  event: ToolExecutionEvent,
  parentToolUseId: string,
) {
  if (event.type === 'status') return null
  const eventParent = event.parentToolUseId || parentToolUseId
  return {
    ...event,
    parentToolUseId: eventParent,
  }
}

function formatToolTranscript(toolCall: ToolCall, result: ToolExecutionResult): string {
  const status = result.isError ? 'failed' : 'completed'
  const summary = result.metadata?.summary ? ` (${result.metadata.summary})` : ''
  return `Tool ${toolCall.name} ${status}${summary}.`
}

function parseToolInput(tool: ActiveToolBlock): Record<string, unknown> {
  if (!tool.inputJson.trim()) return tool.initialInput
  try {
    const parsed = JSON.parse(tool.inputJson)
    return parsed && typeof parsed === 'object'
      ? parsed as Record<string, unknown>
      : {}
  } catch {
    return tool.initialInput
  }
}

function cloneModelMessages(messages: ChatModelMessage[]): ChatModelMessage[] {
  return messages.map((message) => ({
    ...message,
    content: Array.isArray(message.content)
      ? message.content.map((block) => ({ ...block }))
      : message.content,
  }))
}

function toAgentRunInput(input: AgentRunInput | unknown): AgentRunInput {
  const obj = input && typeof input === 'object'
    ? input as Record<string, unknown>
    : {}
  return {
    prompt: typeof obj.prompt === 'string' ? obj.prompt : '',
    description: typeof obj.description === 'string' ? obj.description : undefined,
    subagent_type: typeof obj.subagent_type === 'string' ? obj.subagent_type : undefined,
    model: typeof obj.model === 'string' ? obj.model : undefined,
    run_in_background: typeof obj.run_in_background === 'boolean'
      ? obj.run_in_background
      : undefined,
  }
}

function normalizeToolName(value: string): string {
  const normalized = normalizeAgentName(value).replace(/\s+/g, '_')
  const aliases: Record<string, string> = {
    '*': '*',
    read: 'read_file',
    file_read: 'read_file',
    fileread: 'read_file',
    grep: 'search_text',
    glob: 'list_files',
    bash: 'run_command',
    powershell: 'run_command',
    edit: 'edit_file',
    file_edit: 'edit_file',
    fileedit: 'edit_file',
    write: 'write_file',
    file_write: 'write_file',
    filewrite: 'write_file',
    webfetch: 'web_fetch',
    web_fetch: 'web_fetch',
    websearch: 'web_search',
    web_search: 'web_search',
  }
  return aliases[normalized] ?? normalized
}

function resolveModelOverride(
  input: AgentRunInput,
  agent: AgentDefinition,
): string | undefined {
  if (input.model?.trim()) return input.model.trim()
  const model = agent.model?.trim()
  if (!model || ['inherit', 'haiku', 'sonnet', 'opus'].includes(model.toLowerCase())) {
    return undefined
  }
  return model
}

function clampInteger(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(min, Math.min(max, Math.floor(value)))
}

function getBackgroundAgentOutputPath(taskId: string): string {
  return path.join(getAppDataDir(), 'agent-runs', `${taskId}.txt`)
}

async function writeBackgroundAgentOutput(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, content, 'utf-8')
}

function formatBackgroundOutput(result: ToolExecutionResult): string {
  if (typeof result.content === 'string') return result.content
  return JSON.stringify(result.content, null, 2)
}

function summarizeBackgroundResult(
  result: ToolExecutionResult,
  agent: AgentDefinition,
): string {
  if (result.metadata?.summary) return result.metadata.summary
  const text = formatBackgroundOutput(result).replace(/\s+/g, ' ').trim()
  if (!text) return `Agent ${agent.name} completed`
  return text.length > 320 ? `${text.slice(0, 320)}...` : text
}

function numberFromUnknown(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function truncateText(value: string): string {
  if (value.length <= MAX_AGENT_OUTPUT_CHARS) return value
  return `${value.slice(0, MAX_AGENT_OUTPUT_CHARS)}\n\n[agent output truncated]`
}
