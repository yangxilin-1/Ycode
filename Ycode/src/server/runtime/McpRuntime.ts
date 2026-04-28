import * as fs from 'node:fs/promises'
import * as fsSync from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import type { ToolRisk } from './PermissionService.js'
import type {
  ChatContentBlock,
} from './types.js'
import type {
  ToolDefinition,
  ToolExecutionContext,
  ToolExecutionResult,
} from './ToolRuntime.js'
import { SettingsService } from '../services/settingsService.js'

export type McpServerConfig = {
  type?: string
  command?: string
  args?: unknown
  env?: unknown
  cwd?: unknown
  disabled?: unknown
  enabled?: unknown
}

type ConnectedServer = {
  name: string
  config: McpServerConfig
  client: McpClientLike
  cleanup: () => Promise<void>
  tools: McpToolEntry[]
}

export type McpClientLike = {
  callTool(params: {
    name: string
    arguments?: Record<string, unknown>
  }): Promise<{
    content?: unknown
    isError?: boolean
  }>
}

export type McpToolLike = {
  name: string
  description?: string
  inputSchema?: unknown
  annotations?: {
    readOnlyHint?: boolean
    destructiveHint?: boolean
    openWorldHint?: boolean
  }
}

export type McpRuntimeOptions = {
  connector?: (args: {
    serverName: string
    config: McpServerConfig
    workDir: string
  }) => Promise<{
    client: McpClientLike
    tools: McpToolLike[]
    cleanup?: () => Promise<void>
  }>
}

type McpToolEntry = {
  serverName: string
  toolName: string
  exposedName: string
  definition: ToolDefinition
}

type McpRuntimeState = {
  signature: string
  workDir: string
  servers: ConnectedServer[]
  toolMap: Map<string, McpToolEntry>
}

const MCP_TOOL_PREFIX = 'mcp__'
const MCP_CONNECT_TIMEOUT_MS = 12_000

export class McpRuntime {
  private state: McpRuntimeState | null = null
  private preparePromise: Promise<void> | null = null

  constructor(private options: McpRuntimeOptions = {}) {}

  async prepare(workDir: string): Promise<void> {
    const configs = await this.loadServerConfigs(workDir)
    const signature = stableJson(configs)
    if (this.state?.signature === signature && samePath(this.state.workDir, workDir)) return

    if (this.preparePromise) await this.preparePromise.catch(() => undefined)
    this.preparePromise = this.reconnect(workDir, configs, signature)
    try {
      await this.preparePromise
    } finally {
      if (this.preparePromise) this.preparePromise = null
    }
  }

  getDefinitions(): ToolDefinition[] {
    return [...(this.state?.toolMap.values() ?? [])].map((entry) => entry.definition)
  }

  hasTool(toolName: string): boolean {
    return this.state?.toolMap.has(toolName) ?? false
  }

  getRisk(toolName: string): ToolRisk | null {
    return this.state?.toolMap.get(toolName)?.definition.risk ?? null
  }

  async execute(
    toolName: string,
    input: unknown,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult> {
    await this.prepare(context.workDir)
    const entry = this.state?.toolMap.get(toolName)
    if (!entry) {
      return {
        content: `MCP tool not found: ${toolName}`,
        isError: true,
        metadata: { summary: 'MCP tool not found' },
      }
    }

    const server = this.state?.servers.find((item) => item.name === entry.serverName)
    if (!server) {
      return {
        content: `MCP server not connected: ${entry.serverName}`,
        isError: true,
        metadata: { summary: 'MCP server unavailable' },
      }
    }

    const result = await server.client.callTool({
      name: entry.toolName,
      arguments: asObject(input),
    })

    return {
      content: formatMcpToolContent(result.content ?? []),
      isError: result.isError === true,
      metadata: {
        summary: `${entry.serverName}/${entry.toolName}`,
        status: result.isError === true ? 'failed' : 'completed',
      },
    }
  }

  async getSystemHint(workDir: string): Promise<string> {
    await this.prepare(workDir)
    const entries = [...(this.state?.toolMap.values() ?? [])]
    if (entries.length === 0) return ''

    return [
      '## MCP Tools',
      '',
      'MCP tools are provided by configured desktop MCP servers. Use them when they are the best fit for the user request.',
      'MCP tool names follow mcp__server__tool.',
      '',
      'Available MCP tools:',
      ...entries.map((entry) => `- ${entry.exposedName}: ${entry.definition.description}`),
    ].join('\n')
  }

  async close(): Promise<void> {
    await this.closeState()
  }

  private async reconnect(
    workDir: string,
    configs: Record<string, McpServerConfig>,
    signature: string,
  ): Promise<void> {
    await this.closeState()
    const servers: ConnectedServer[] = []
    const toolMap = new Map<string, McpToolEntry>()

    for (const [serverName, config] of Object.entries(configs)) {
      if (!isSupportedStdioConfig(config)) continue

      const connected = await this.connectServer(serverName, config, workDir).catch((err) => {
        console.warn(
          `[MCP] failed to connect ${serverName}:`,
          err instanceof Error ? err.message : String(err),
        )
        return null
      })
      if (!connected) continue

      servers.push(connected)
      for (const entry of connected.tools) {
        const uniqueName = uniqueToolName(entry.exposedName, toolMap)
        const finalEntry = uniqueName === entry.exposedName
          ? entry
          : {
              ...entry,
              exposedName: uniqueName,
              definition: { ...entry.definition, name: uniqueName },
            }
        toolMap.set(finalEntry.exposedName, finalEntry)
      }
    }

    this.state = { signature, workDir, servers, toolMap }
  }

  private async connectServer(
    serverName: string,
    config: McpServerConfig,
    workDir: string,
  ): Promise<ConnectedServer> {
    if (this.options.connector) {
      const connected = await this.options.connector({ serverName, config, workDir })
      return {
        name: serverName,
        config,
        client: connected.client,
        cleanup: connected.cleanup ?? (async () => undefined),
        tools: buildToolEntries(serverName, connected.tools),
      }
    }

    const command = config.command!.trim()
    const args = Array.isArray(config.args)
      ? config.args.filter((value): value is string => typeof value === 'string')
      : []
    const env = parseEnv(config.env)
    const cwd = typeof config.cwd === 'string' && config.cwd.trim()
      ? path.resolve(workDir, config.cwd)
      : workDir
    const transport = new StdioClientTransport({
      command,
      args,
      env: env ? { ...getProcessEnv(), ...env } : undefined,
      cwd,
      stderr: 'pipe',
    })
    const client = new Client({ name: 'ycode-desktop', version: '0.1.0' }, {
      capabilities: {},
    })

    await withTimeout(
      client.connect(transport),
      MCP_CONNECT_TIMEOUT_MS,
      `Timed out connecting to MCP server ${serverName}`,
    )
    const listed = await withTimeout(
      client.listTools(),
      MCP_CONNECT_TIMEOUT_MS,
      `Timed out listing MCP tools for ${serverName}`,
    )
    const tools = buildToolEntries(serverName, listed.tools)

    return {
      name: serverName,
      config,
      client,
      cleanup: async () => {
        await client.close().catch(() => undefined)
        await transport.close().catch(() => undefined)
      },
      tools,
    }
  }

  private async closeState(): Promise<void> {
    const previous = this.state
    this.state = null
    if (!previous) return

    await Promise.all(previous.servers.map(async (server) => {
      await server.cleanup().catch(() => undefined)
    }))
  }

  private async loadServerConfigs(workDir: string): Promise<Record<string, McpServerConfig>> {
    const [user, project, local] = await Promise.all([
      new SettingsService().getUserSettings().catch(() => ({})),
      readProjectSettingsFile(workDir, 'settings.json'),
      readProjectSettingsFile(workDir, 'settings.local.json'),
    ])
    const merged = {
      ...extractMcpServers(user),
      ...extractMcpServers(project),
      ...extractMcpServers(local),
    }

    const configs: Record<string, McpServerConfig> = {}
    for (const [name, value] of Object.entries(merged)) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue
      const config = value as McpServerConfig
      if (config.disabled === true || config.enabled === false) continue
      configs[name] = config
    }
    return configs
  }
}

function extractMcpServers(settings: Record<string, unknown>): Record<string, unknown> {
  const servers = settings.mcpServers
  return servers && typeof servers === 'object' && !Array.isArray(servers)
    ? servers as Record<string, unknown>
    : {}
}

async function readProjectSettingsFile(
  workDir: string,
  fileName: 'settings.json' | 'settings.local.json',
): Promise<Record<string, unknown>> {
  for (const dir of getProjectDirs(workDir)) {
    const filePath = path.join(dir, '.ycode', fileName)
    const raw = await fs.readFile(filePath, 'utf-8').catch(() => null)
    if (!raw) continue
    try {
      return JSON.parse(raw) as Record<string, unknown>
    } catch {
      return {}
    }
  }
  return {}
}

function getProjectDirs(cwd: string): string[] {
  const dirs: string[] = []
  let current = path.resolve(cwd)
  const home = path.resolve(os.homedir())

  while (true) {
    dirs.push(current)
    if (samePath(current, home)) break
    if (fsSync.existsSync(path.join(current, '.git'))) break

    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }

  return dirs
}

function isSupportedStdioConfig(config: McpServerConfig): boolean {
  const type = typeof config.type === 'string' ? config.type : 'stdio'
  return type === 'stdio' && typeof config.command === 'string' && config.command.trim().length > 0
}

function parseEnv(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const env: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'string') env[key] = entry
  }
  return Object.keys(env).length > 0 ? env : undefined
}

function getProcessEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') env[key] = value
  }
  return env
}

function buildMcpToolName(serverName: string, toolName: string): string {
  return `${MCP_TOOL_PREFIX}${sanitizeToolName(serverName)}__${sanitizeToolName(toolName)}`
}

function sanitizeToolName(value: string): string {
  const normalized = value.trim().replace(/[^a-zA-Z0-9_-]+/g, '_')
  return normalized.replace(/^_+|_+$/g, '') || 'tool'
}

function uniqueToolName(name: string, toolMap: Map<string, McpToolEntry>): string {
  if (!toolMap.has(name)) return name
  for (let index = 2; index < 1000; index++) {
    const candidate = `${name}_${index}`
    if (!toolMap.has(candidate)) return candidate
  }
  return `${name}_${Date.now()}`
}

function normalizeInputSchema(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return { type: 'object', properties: {} }
  }
  return schema as Record<string, unknown>
}

function buildToolEntries(serverName: string, tools: McpToolLike[]): McpToolEntry[] {
  return tools.map((tool) => {
    const exposedName = buildMcpToolName(serverName, tool.name)
    return {
      serverName,
      toolName: tool.name,
      exposedName,
      definition: {
        name: exposedName,
        description: tool.description || `${tool.name} from MCP server ${serverName}`,
        input_schema: normalizeInputSchema(tool.inputSchema),
        risk: riskFromMcpTool(tool),
      },
    }
  })
}

function riskFromMcpTool(tool: {
  annotations?: {
    readOnlyHint?: boolean
    destructiveHint?: boolean
    openWorldHint?: boolean
  }
}): ToolRisk {
  if (tool.annotations?.readOnlyHint === true) return 'read'
  if (tool.annotations?.destructiveHint === true) return 'write'
  if (tool.annotations?.openWorldHint === true) return 'external'
  return 'external'
}

function formatMcpToolContent(content: unknown): string | ChatContentBlock[] {
  if (!Array.isArray(content)) return JSON.stringify(content, null, 2)
  const blocks: ChatContentBlock[] = []
  for (const item of content) {
    if (!item || typeof item !== 'object') {
      blocks.push({ type: 'text', text: String(item) })
      continue
    }
    const block = item as Record<string, unknown>
    if (block.type === 'text' && typeof block.text === 'string') {
      blocks.push({ type: 'text', text: block.text })
      continue
    }
    if (block.type === 'image' && typeof block.data === 'string') {
      blocks.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: typeof block.mimeType === 'string' ? block.mimeType : 'image/png',
          data: block.data,
        },
      })
      continue
    }
    blocks.push({ type: 'text', text: JSON.stringify(block, null, 2) })
  }

  if (blocks.length === 0) return ''
  if (blocks.every((block) => block.type === 'text')) {
    return blocks.map((block) => block.type === 'text' ? block.text : '').join('\n')
  }
  return blocks
}

function asObject(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' && !Array.isArray(input)
    ? input as Record<string, unknown>
    : {}
}

function stableJson(value: unknown): string {
  return JSON.stringify(sortJson(value))
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJson)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => [key, sortJson(entry)]),
  )
}

function samePath(left: string, right: string): boolean {
  return path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase()
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error(message)), timeoutMs)
      }),
    ])
  } finally {
    if (timeout) clearTimeout(timeout)
  }
}

export const mcpRuntime = new McpRuntime()
