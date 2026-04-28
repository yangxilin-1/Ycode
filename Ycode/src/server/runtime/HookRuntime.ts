import picomatch from 'picomatch'
import type {
  ToolExecutionContext,
  ToolExecutionResult,
} from './ToolRuntime.js'

export type HookEventName =
  | 'SessionStart'
  | 'SessionEnd'
  | 'UserPromptSubmit'
  | 'PreToolUse'
  | 'PostToolUse'
  | 'PostToolUseFailure'
  | 'SubagentStop'
  | 'PreCompact'
  | 'Stop'
  | 'Notification'

export type HookCommand = {
  type?: string
  command?: string
  if?: string
  timeout?: number
  async?: boolean
  statusMessage?: string
}

export type HookMatcher = {
  matcher?: string
  hooks?: HookCommand[]
}

export type HookSettings = Partial<Record<HookEventName, HookMatcher[]>>

export type HookCommandRunInput = {
  command: string
  cwd: string
  stdin: string
  env: Record<string, string>
  timeoutMs: number
  signal: AbortSignal
}

export type HookCommandRunResult = {
  stdout: string
  stderr: string
  exitCode: number
  timedOut?: boolean
}

export type HookRuntimeOptions = {
  commandRunner?: (input: HookCommandRunInput) => Promise<HookCommandRunResult>
  builtInHooks?: HookSettings | ((workDir: string) => HookSettings | Promise<HookSettings>)
}

export type PreToolHookResult = {
  blocked?: string
  updatedInput?: Record<string, unknown>
  additionalContext?: string
}

export type PostToolHookResult = {
  additionalContext?: string
  updatedResult?: ToolExecutionResult
}

export type LifecycleHookResult = {
  additionalContext?: string
  blocked?: string
}

export type SessionHookResult = LifecycleHookResult
export type UserPromptHookResult = LifecycleHookResult

type HookExecutionInput = {
  hook_event_name: HookEventName
  session_id: string
  cwd: string
  source?: string
  mode?: string
  prompt?: string
  attachments?: unknown
  tool_name?: string
  tool_input?: unknown
  tool_response?: unknown
  tool_error?: boolean
  agent_name?: string
  status?: string
  result?: unknown
  trigger?: string
  context?: unknown
  custom_instructions?: string
  reason?: string
  transcript?: unknown
  message?: string
  data?: unknown
}

type HookCommandOutput = {
  hook: HookCommand
  stdout: string
  stderr: string
  exitCode: number
  timedOut?: boolean
}

const DEFAULT_HOOK_TIMEOUT_MS = 30_000

export class HookRuntime {
  constructor(private options: HookRuntimeOptions = {}) {}

  async runSessionStart(args: {
    sessionId: string
    workDir: string
    source?: string
    mode?: string
    signal: AbortSignal
  }): Promise<SessionHookResult> {
    const hookInput: HookExecutionInput = {
      hook_event_name: 'SessionStart',
      session_id: args.sessionId,
      cwd: args.workDir,
      source: args.source,
      mode: args.mode,
    }
    const outputs = await this.runHooks({
      eventName: 'SessionStart',
      matcherName: 'SessionStart',
      matcherInput: {
        source: args.source,
        mode: args.mode,
      },
      sessionId: args.sessionId,
      workDir: args.workDir,
      signal: args.signal,
      input: hookInput,
    })
    return foldLifecycleHookOutputs(outputs, 'SessionStart')
  }

  async runSessionEnd(args: {
    sessionId: string
    workDir: string
    reason?: string
    mode?: string
    signal: AbortSignal
  }): Promise<SessionHookResult> {
    const hookInput: HookExecutionInput = {
      hook_event_name: 'SessionEnd',
      session_id: args.sessionId,
      cwd: args.workDir,
      reason: args.reason,
      mode: args.mode,
    }
    const outputs = await this.runHooks({
      eventName: 'SessionEnd',
      matcherName: 'SessionEnd',
      matcherInput: {
        reason: args.reason,
        mode: args.mode,
      },
      sessionId: args.sessionId,
      workDir: args.workDir,
      signal: args.signal,
      input: hookInput,
    })
    return foldLifecycleHookOutputs(outputs, 'SessionEnd')
  }

  async runUserPromptSubmit(args: {
    sessionId: string
    workDir: string
    prompt: string
    attachments?: unknown
    signal: AbortSignal
  }): Promise<UserPromptHookResult> {
    const hookInput: HookExecutionInput = {
      hook_event_name: 'UserPromptSubmit',
      session_id: args.sessionId,
      cwd: args.workDir,
      prompt: args.prompt,
      ...(args.attachments !== undefined ? { attachments: args.attachments } : {}),
    }
    const outputs = await this.runHooks({
      eventName: 'UserPromptSubmit',
      matcherName: 'UserPromptSubmit',
      matcherInput: { prompt: args.prompt },
      sessionId: args.sessionId,
      workDir: args.workDir,
      signal: args.signal,
      input: hookInput,
    })
    return foldLifecycleHookOutputs(outputs, 'UserPromptSubmit')
  }

  async runPreToolUse(args: {
    toolName: string
    input: unknown
    context: ToolExecutionContext
  }): Promise<PreToolHookResult> {
    const hookInput = buildHookInput('PreToolUse', args)
    const outputs = await this.runHooks({
      eventName: 'PreToolUse',
      matcherName: args.toolName,
      matcherInput: args.input,
      sessionId: args.context.sessionId,
      workDir: args.context.workDir,
      signal: args.context.signal,
      input: hookInput,
    })
    return foldPreToolHookOutputs(outputs)
  }

  async runPostToolUse(args: {
    toolName: string
    input: unknown
    result: ToolExecutionResult
    context: ToolExecutionContext
  }): Promise<PostToolHookResult> {
    const hookInput = buildHookInput('PostToolUse', {
      ...args,
      toolResponse: args.result.content,
      toolError: args.result.isError === true,
    })
    const outputs = await this.runHooks({
      eventName: 'PostToolUse',
      matcherName: args.toolName,
      matcherInput: args.input,
      sessionId: args.context.sessionId,
      workDir: args.context.workDir,
      signal: args.context.signal,
      input: hookInput,
    })
    return foldPostToolHookOutputs(outputs, args.result, args.toolName)
  }

  async runPostToolUseFailure(args: {
    toolName: string
    input: unknown
    result: ToolExecutionResult
    context: ToolExecutionContext
  }): Promise<PostToolHookResult> {
    const hookInput = buildHookInput('PostToolUseFailure', {
      ...args,
      toolResponse: args.result.content,
      toolError: true,
    })
    const outputs = await this.runHooks({
      eventName: 'PostToolUseFailure',
      matcherName: args.toolName,
      matcherInput: args.input,
      sessionId: args.context.sessionId,
      workDir: args.context.workDir,
      signal: args.context.signal,
      input: hookInput,
    })
    return foldPostToolHookOutputs(outputs, args.result, args.toolName)
  }

  async runSubagentStop(args: {
    sessionId: string
    workDir: string
    agentName: string
    status?: string
    result?: unknown
    signal: AbortSignal
  }): Promise<LifecycleHookResult> {
    const hookInput: HookExecutionInput = {
      hook_event_name: 'SubagentStop',
      session_id: args.sessionId,
      cwd: args.workDir,
      agent_name: args.agentName,
      status: args.status,
      result: args.result,
    }
    const outputs = await this.runHooks({
      eventName: 'SubagentStop',
      matcherName: args.agentName,
      matcherInput: {
        agent_name: args.agentName,
        status: args.status,
      },
      sessionId: args.sessionId,
      workDir: args.workDir,
      signal: args.signal,
      input: hookInput,
    })
    return foldLifecycleHookOutputs(outputs, 'SubagentStop')
  }

  async runPreCompact(args: {
    sessionId: string
    workDir: string
    trigger?: string
    context?: unknown
    customInstructions?: string
    signal: AbortSignal
  }): Promise<LifecycleHookResult> {
    const hookInput: HookExecutionInput = {
      hook_event_name: 'PreCompact',
      session_id: args.sessionId,
      cwd: args.workDir,
      trigger: args.trigger,
      context: args.context,
      custom_instructions: args.customInstructions,
    }
    const outputs = await this.runHooks({
      eventName: 'PreCompact',
      matcherName: 'PreCompact',
      matcherInput: {
        trigger: args.trigger,
      },
      sessionId: args.sessionId,
      workDir: args.workDir,
      signal: args.signal,
      input: hookInput,
    })
    return foldLifecycleHookOutputs(outputs, 'PreCompact')
  }

  async runStop(args: {
    sessionId: string
    workDir: string
    reason?: string
    transcript?: unknown
    signal: AbortSignal
  }): Promise<LifecycleHookResult> {
    const hookInput: HookExecutionInput = {
      hook_event_name: 'Stop',
      session_id: args.sessionId,
      cwd: args.workDir,
      reason: args.reason,
      ...(args.transcript !== undefined ? { transcript: args.transcript } : {}),
    }
    const outputs = await this.runHooks({
      eventName: 'Stop',
      matcherName: 'Stop',
      matcherInput: { reason: args.reason },
      sessionId: args.sessionId,
      workDir: args.workDir,
      signal: args.signal,
      input: hookInput,
    })
    return foldLifecycleHookOutputs(outputs, 'Stop')
  }

  async runNotification(args: {
    sessionId: string
    workDir: string
    message?: string
    data?: unknown
    signal: AbortSignal
  }): Promise<LifecycleHookResult> {
    const hookInput: HookExecutionInput = {
      hook_event_name: 'Notification',
      session_id: args.sessionId,
      cwd: args.workDir,
      message: args.message,
      data: args.data,
    }
    const outputs = await this.runHooks({
      eventName: 'Notification',
      matcherName: 'Notification',
      matcherInput: {
        message: args.message,
        data: args.data,
      },
      sessionId: args.sessionId,
      workDir: args.workDir,
      signal: args.signal,
      input: hookInput,
    })
    return foldLifecycleHookOutputs(outputs, 'Notification')
  }

  private async runHooks(args: {
    eventName: HookEventName
    matcherName: string
    matcherInput: unknown
    sessionId: string
    workDir: string
    signal: AbortSignal
    input: HookExecutionInput
  }): Promise<HookCommandOutput[]> {
    const settings = await this.loadHooks(args.workDir)
    const matchers = settings[args.eventName] ?? []
    const outputs: HookCommandOutput[] = []

    for (const matcher of matchers) {
      if (!matchesHookMatcher(matcher.matcher, args.matcherName, args.matcherInput)) continue
      for (const hook of matcher.hooks ?? []) {
        if (!isCommandHook(hook)) continue
        if (!matchesHookMatcher(hook.if, args.matcherName, args.matcherInput)) continue

        const stdin = JSON.stringify(args.input, null, 2)
        const command = applyArguments(hook.command!, stdin)
        const runInput: HookCommandRunInput = {
          command,
          cwd: args.workDir,
          stdin,
          env: {
            YCODE_HOOK_EVENT_NAME: args.eventName,
            YCODE_SESSION_ID: args.sessionId,
            YCODE_TOOL_NAME: args.input.tool_name ?? args.matcherName,
            YCODE_TOOL_INPUT: JSON.stringify(args.input.tool_input ?? args.matcherInput ?? {}),
            YCODE_HOOK_INPUT: stdin,
          },
          timeoutMs: Math.max(1, Math.floor(hook.timeout ?? DEFAULT_HOOK_TIMEOUT_MS / 1000)) * 1000,
          signal: args.signal,
        }

        if (hook.async === true) {
          void this.runCommand(runInput).catch((err) => {
            console.warn('[Hooks] async hook failed:', err instanceof Error ? err.message : String(err))
          })
          continue
        }

        const result = await this.runCommand(runInput)
        outputs.push({ hook, ...result })
      }
    }

    return outputs
  }

  private async runCommand(input: HookCommandRunInput): Promise<HookCommandRunResult> {
    if (this.options.commandRunner) return this.options.commandRunner(input)
    return runShellCommand(input)
  }

  private async loadHooks(workDir: string): Promise<HookSettings> {
    const hooks = typeof this.options.builtInHooks === 'function'
      ? await this.options.builtInHooks(workDir)
      : this.options.builtInHooks
    return normalizeHookSettings(hooks ?? {})
  }
}

function normalizeHookSettings(settings: HookSettings): HookSettings {
  const merged: HookSettings = {}
  for (const eventName of Object.keys(settings) as HookEventName[]) {
    const matchers = Array.isArray(settings[eventName]) ? settings[eventName]! : []
    if (matchers.length > 0) {
      merged[eventName] = matchers
    }
  }
  return merged
}

function buildHookInput(
  eventName: HookEventName,
  args: {
    toolName: string
    input: unknown
    context: ToolExecutionContext
    toolResponse?: unknown
    toolError?: boolean
  },
): HookExecutionInput {
  return {
    hook_event_name: eventName,
    session_id: args.context.sessionId,
    cwd: args.context.workDir,
    tool_name: args.toolName,
    tool_input: args.input,
    ...(args.toolResponse !== undefined ? { tool_response: args.toolResponse } : {}),
    ...(args.toolError !== undefined ? { tool_error: args.toolError } : {}),
  }
}

function isCommandHook(hook: HookCommand): boolean {
  return (!hook.type || hook.type === 'command') &&
    typeof hook.command === 'string' &&
    hook.command.trim().length > 0
}

function matchesHookMatcher(
  matcher: string | undefined,
  toolName: string,
  input: unknown,
): boolean {
  if (!matcher || !matcher.trim()) return true
  const trimmed = matcher.trim()
  if (trimmed === '*') return true

  const permissionStyle = /^([^(]+)\((.*)\)$/.exec(trimmed)
  if (permissionStyle) {
    const requestedTool = permissionStyle[1]!.trim()
    const pattern = permissionStyle[2]!.trim()
    if (!matchesToolName(requestedTool, toolName)) return false
    if (!pattern || pattern === '*') return true
    const command = stringFromRecord(input, 'command') || JSON.stringify(input ?? {})
    return picomatch.isMatch(command, pattern, { nocase: true })
  }

  return matchesToolName(trimmed, toolName)
}

function matchesToolName(matcher: string, toolName: string): boolean {
  const aliases = new Set([toolName, ...toolAliases(toolName)].map((value) => value.toLowerCase()))
  const normalized = matcher.toLowerCase()
  if (aliases.has(normalized)) return true
  return picomatch.isMatch(toolName, matcher, { nocase: true }) ||
    [...aliases].some((alias) => picomatch.isMatch(alias, normalized, { nocase: true }))
}

function toolAliases(toolName: string): string[] {
  switch (toolName) {
    case 'run_command':
      return ['Bash', 'Shell']
    case 'read_file':
      return ['Read']
    case 'write_file':
      return ['Write']
    case 'edit_file':
    case 'apply_patch':
      return ['Edit', 'Write']
    case 'web_search':
    case 'web_fetch':
      return ['WebSearch', 'WebFetch']
    default:
      return []
  }
}

function foldPreToolHookOutputs(outputs: Array<{
  stdout: string
  stderr: string
  exitCode: number
  timedOut?: boolean
}>): PreToolHookResult {
  const result: PreToolHookResult = {}
  const contexts: string[] = []

  for (const output of outputs) {
    const json = parseHookJson(output.stdout)
    const specific = objectFromUnknown(json?.hookSpecificOutput)

    if (output.timedOut) {
      return { blocked: 'PreToolUse hook timed out.' }
    }
    if (output.exitCode === 2) {
      return { blocked: output.stderr.trim() || output.stdout.trim() || 'PreToolUse hook blocked the tool.' }
    }
    if (json?.continue === false) {
      return { blocked: stringFromUnknown(json.stopReason) || 'PreToolUse hook stopped execution.' }
    }
    if (json?.decision === 'block') {
      return { blocked: stringFromUnknown(json.reason) || 'PreToolUse hook blocked the tool.' }
    }
    if (specific?.hookEventName === 'PreToolUse') {
      const decision = stringFromUnknown(specific.permissionDecision)
      if (decision === 'deny' || decision === 'block') {
        return {
          blocked: stringFromUnknown(specific.permissionDecisionReason) ||
            'PreToolUse hook denied the tool.',
        }
      }
      const updatedInput = objectFromUnknown(specific.updatedInput)
      if (updatedInput) result.updatedInput = updatedInput
      const additionalContext = stringFromUnknown(specific.additionalContext)
      if (additionalContext) contexts.push(additionalContext)
    }
  }

  if (contexts.length > 0) result.additionalContext = contexts.join('\n\n')
  return result
}

function foldPostToolHookOutputs(
  outputs: Array<{ stdout: string; stderr: string; exitCode: number }>,
  original: ToolExecutionResult,
  toolName: string,
): PostToolHookResult {
  const contexts: string[] = []
  let updatedResult: ToolExecutionResult | undefined

  for (const output of outputs) {
    if (output.exitCode !== 0) continue
    const json = parseHookJson(output.stdout)
    const specific = objectFromUnknown(json?.hookSpecificOutput)
    const additionalContext = stringFromUnknown(specific?.additionalContext)
    if (additionalContext) contexts.push(additionalContext)

    if (
      toolName.startsWith('mcp__') &&
      specific?.hookEventName === 'PostToolUse' &&
      specific.updatedMCPToolOutput !== undefined
    ) {
      updatedResult = {
        ...original,
        content: stringifyHookValue(specific.updatedMCPToolOutput),
      }
    }
  }

  return {
    ...(contexts.length > 0 ? { additionalContext: contexts.join('\n\n') } : {}),
    ...(updatedResult ? { updatedResult } : {}),
  }
}

function foldLifecycleHookOutputs(
  outputs: Array<{
    stdout: string
    stderr: string
    exitCode: number
    timedOut?: boolean
  }>,
  eventName:
    | 'SessionStart'
    | 'SessionEnd'
    | 'UserPromptSubmit'
    | 'SubagentStop'
    | 'PreCompact'
    | 'Stop'
    | 'Notification',
): LifecycleHookResult {
  const contexts: string[] = []

  for (const output of outputs) {
    const json = parseHookJson(output.stdout)
    const specific = objectFromUnknown(json?.hookSpecificOutput)

    if (output.timedOut) {
      return { blocked: `${eventName} hook timed out.` }
    }
    if (output.exitCode === 2) {
      return {
        blocked: output.stderr.trim() ||
          output.stdout.trim() ||
          `${eventName} hook requested a stop.`,
      }
    }
    if (json?.continue === false) {
      return {
        blocked: stringFromUnknown(json.stopReason) ||
          `${eventName} hook stopped execution.`,
      }
    }
    if (json?.decision === 'block') {
      return {
        blocked: stringFromUnknown(json.reason) ||
          `${eventName} hook blocked execution.`,
      }
    }

    const additionalContext =
      stringFromUnknown(specific?.additionalContext) ||
      stringFromUnknown(json?.additionalContext)
    if (additionalContext) contexts.push(additionalContext)
  }

  return contexts.length > 0
    ? { additionalContext: contexts.join('\n\n') }
    : {}
}

function appendHookContext(
  result: ToolExecutionResult,
  additionalContext: string | undefined,
): ToolExecutionResult {
  if (!additionalContext) return result
  const contextText = `\n\nHook additional context:\n${additionalContext}`
  return {
    ...result,
    content: typeof result.content === 'string'
      ? `${result.content}${contextText}`
      : [...result.content, { type: 'text', text: contextText }],
    metadata: {
      ...result.metadata,
      summary: result.metadata?.summary ?? 'Hook context added',
    },
  }
}

export function applyPostHookResult(
  result: ToolExecutionResult,
  hookResult: PostToolHookResult,
): ToolExecutionResult {
  return appendHookContext(hookResult.updatedResult ?? result, hookResult.additionalContext)
}

function parseHookJson(stdout: string): Record<string, unknown> | null {
  const trimmed = stdout.trim()
  if (!trimmed.startsWith('{')) return null
  try {
    const parsed = JSON.parse(trimmed)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

function stringifyHookValue(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
}

function objectFromUnknown(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function stringFromUnknown(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function stringFromRecord(value: unknown, key: string): string {
  const obj = objectFromUnknown(value)
  const entry = obj?.[key]
  return typeof entry === 'string' ? entry : ''
}

function applyArguments(command: string, inputJson: string): string {
  return command
    .replace(/\$ARGUMENTS/g, inputJson)
    .replace(/\$\{ARGUMENTS\}/g, inputJson)
}

async function runShellCommand(input: HookCommandRunInput): Promise<HookCommandRunResult> {
  const shellArgs = process.platform === 'win32'
    ? ['powershell.exe', '-NoProfile', '-Command', input.command]
    : ['/bin/sh', '-lc', input.command]
  const proc = Bun.spawn(shellArgs, {
    cwd: input.cwd,
    stdout: 'pipe',
    stderr: 'pipe',
    stdin: 'pipe',
    env: { ...getProcessEnv(), ...input.env },
    signal: input.signal,
  })

  await proc.stdin.write(input.stdin)
  proc.stdin.end()

  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    proc.kill()
  }, input.timeoutMs)

  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    return {
      stdout,
      stderr,
      exitCode: typeof exitCode === 'number' ? exitCode : -1,
      timedOut,
    }
  } finally {
    clearTimeout(timeout)
  }
}

function getProcessEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') env[key] = value
  }
  return env
}

export const hookRuntime = new HookRuntime()
