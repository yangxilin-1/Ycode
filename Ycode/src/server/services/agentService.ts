/**
 * AgentService — Agent 定义的增删改查
 *
 * Agent 定义迁移到 Ycode Desktop：
 * - 用户级：Ycode 桌面配置目录 / agents
 * - 项目级：<project>/.ycode/agents
 * 文件格式：YAML/YML，或带 YAML frontmatter 的 Markdown。
 * 也支持 .md 文件（YAML frontmatter 格式）。
 */

import * as fs from 'fs/promises'
import * as path from 'path'
import YAML from 'yaml'
import { ApiError } from '../middleware/errorHandler.js'
import { getDesktopConfigDir } from '../utils/paths.js'

export type AgentDefinition = {
  name: string
  description?: string
  model?: string
  tools?: string[]
  disallowedTools?: string[]
  systemPrompt?: string
  color?: string
  maxTurns?: number
  skills?: string[]
  mcpServers?: unknown[]
  effort?: string | number
  permissionMode?: string
  background?: boolean
  initialPrompt?: string
  memory?: string
  isolation?: string
  requiredMcpServers?: string[]
  omitClaudeMd?: boolean
}

export type AgentSource = 'userSettings' | 'projectSettings'

export type StoredAgentDefinition = AgentDefinition & {
  source: AgentSource
  baseDir: string
}

export class AgentService {
  /** Agent 定义目录 */
  private getAgentsDir(): string {
    const configDir = getDesktopConfigDir()
    return path.join(configDir, 'agents')
  }

  private getProjectAgentsDir(projectRoot: string): string {
    return path.join(projectRoot, '.ycode', 'agents')
  }

  // ---------------------------------------------------------------------------
  // 公开方法
  // ---------------------------------------------------------------------------

  /** 列出所有 Agent 定义 */
  async listAgents(): Promise<AgentDefinition[]> {
    return (await this.listAgentsFromDir(this.getAgentsDir())).map(stripStorageFields)
  }

  async listStoredAgents(projectRoot?: string): Promise<StoredAgentDefinition[]> {
    const userAgents = await this.listAgentsFromDir(this.getAgentsDir(), 'userSettings') as StoredAgentDefinition[]
    const projectAgents = projectRoot
      ? await this.listAgentsFromDir(this.getProjectAgentsDir(projectRoot), 'projectSettings') as StoredAgentDefinition[]
      : []

    return [...userAgents, ...projectAgents]
  }

  async listProjectAgents(projectRoot: string): Promise<AgentDefinition[]> {
    return (await this.listAgentsFromDir(this.getProjectAgentsDir(projectRoot))).map(stripStorageFields)
  }

  private async listAgentsFromDir(
    dir: string,
    source?: AgentSource,
  ): Promise<Array<AgentDefinition | StoredAgentDefinition>> {
    try {
      await fs.access(dir)
    } catch {
      return []
    }

    const entries = await fs.readdir(dir, { withFileTypes: true })
    const agents: Array<AgentDefinition | StoredAgentDefinition> = []

    for (const entry of entries) {
      if (!entry.isFile()) continue
      const ext = path.extname(entry.name)
      if (ext !== '.yaml' && ext !== '.yml' && ext !== '.md') continue

      try {
        const agent = await this.loadAgentFile(path.join(dir, entry.name))
        if (agent) {
          agents.push(source ? { ...agent, source, baseDir: dir } : agent)
        }
      } catch {
        // 跳过无法解析的文件
      }
    }

    return agents
  }

  /** 获取单个 Agent */
  async getAgent(name: string, projectRoot?: string): Promise<AgentDefinition | null> {
    const filePath = projectRoot
      ? await this.findAgentFile(name, this.getProjectAgentsDir(projectRoot))
        ?? await this.findAgentFile(name)
      : await this.findAgentFile(name)
    if (!filePath) return null
    return this.loadAgentFile(filePath)
  }

  /** 创建 Agent */
  async createAgent(agent: AgentDefinition): Promise<void> {
    if (!agent.name) {
      throw ApiError.badRequest('Agent name is required')
    }

    const existing = await this.findAgentFile(agent.name)
    if (existing) {
      throw ApiError.conflict(`Agent already exists: ${agent.name}`)
    }

    const dir = this.getAgentsDir()
    await fs.mkdir(dir, { recursive: true })

    const filePath = path.join(dir, `${this.sanitizeName(agent.name)}.yaml`)
    await this.writeAgentFile(filePath, agent)
  }

  /** 更新 Agent */
  async updateAgent(
    name: string,
    updates: Partial<AgentDefinition>,
  ): Promise<void> {
    const filePath = await this.findAgentFile(name)
    if (!filePath) {
      throw ApiError.notFound(`Agent not found: ${name}`)
    }

    const current = await this.loadAgentFile(filePath)
    if (!current) {
      throw ApiError.notFound(`Agent not found: ${name}`)
    }

    const merged: AgentDefinition = { ...current, ...updates, name: current.name }
    await this.writeAgentFile(filePath, merged)
  }

  /** 删除 Agent */
  async deleteAgent(name: string): Promise<void> {
    const filePath = await this.findAgentFile(name)
    if (!filePath) {
      throw ApiError.notFound(`Agent not found: ${name}`)
    }
    await fs.unlink(filePath)
  }

  // ---------------------------------------------------------------------------
  // 内部方法
  // ---------------------------------------------------------------------------

  /** 查找 Agent 文件（支持 .yaml / .yml / .md） */
  private async findAgentFile(name: string, dir = this.getAgentsDir()): Promise<string | null> {
    const safeName = this.sanitizeName(name)
    const candidates = [
      path.join(dir, `${safeName}.yaml`),
      path.join(dir, `${safeName}.yml`),
      path.join(dir, `${safeName}.md`),
    ]

    for (const candidate of candidates) {
      try {
        await fs.access(candidate)
        return candidate
      } catch {
        // 继续尝试下一个
      }
    }

    return null
  }

  /** 从文件加载 Agent 定义 */
  private async loadAgentFile(
    filePath: string,
  ): Promise<AgentDefinition | null> {
    const raw = await fs.readFile(filePath, 'utf-8')
    const ext = path.extname(filePath)

    if (ext === '.md') {
      return this.parseMarkdownFrontmatter(raw, filePath)
    }

    // YAML 文件
    const data = YAML.parse(raw) as Record<string, unknown>
    if (!data || typeof data !== 'object') return null

    return this.toAgentDefinition(data, filePath)
  }

  /** 解析 Markdown frontmatter */
  private parseMarkdownFrontmatter(
    content: string,
    filePath: string,
  ): AgentDefinition | null {
    const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/)
    if (!fmMatch) return null

    const data = YAML.parse(fmMatch[1]) as Record<string, unknown>
    if (!data || typeof data !== 'object') return null

    // systemPrompt 可以来自 frontmatter 之后的 body
    const body = content.slice(fmMatch[0].length).trim()
    if (body && !data.systemPrompt) {
      data.systemPrompt = body
    }

    return this.toAgentDefinition(data, filePath)
  }

  /** 将 Record 转为 AgentDefinition */
  private toAgentDefinition(
    data: Record<string, unknown>,
    filePath: string,
  ): AgentDefinition {
    const baseName = path.basename(filePath).replace(/\.(yaml|yml|md)$/, '')
    const prompt = typeof data.systemPrompt === 'string'
      ? data.systemPrompt
      : typeof data.prompt === 'string'
        ? data.prompt
        : undefined
    return {
      name: typeof data.name === 'string' ? data.name : baseName,
      description:
        typeof data.description === 'string' ? data.description : undefined,
      model: typeof data.model === 'string' ? data.model : undefined,
      tools: parseTools(data.tools),
      disallowedTools: parseTools(data.disallowedTools),
      systemPrompt: prompt,
      color: typeof data.color === 'string' ? data.color : undefined,
      maxTurns: parsePositiveInteger(data.maxTurns),
      skills: parseTools(data.skills),
      mcpServers: Array.isArray(data.mcpServers) ? data.mcpServers : undefined,
      effort: parseEffort(data.effort),
      permissionMode: typeof data.permissionMode === 'string' ? data.permissionMode : undefined,
      background: parseBoolean(data.background),
      initialPrompt: typeof data.initialPrompt === 'string' ? data.initialPrompt : undefined,
      memory: typeof data.memory === 'string' ? data.memory : undefined,
      isolation: typeof data.isolation === 'string' ? data.isolation : undefined,
      requiredMcpServers: parseTools(data.requiredMcpServers),
      omitClaudeMd: parseBoolean(data.omitClaudeMd),
    }
  }

  /** 将 Agent 定义写入文件（根据扩展名选择格式） */
  private async writeAgentFile(
    filePath: string,
    agent: AgentDefinition,
  ): Promise<void> {
    const ext = path.extname(filePath)

    // 构建 frontmatter/YAML 数据（不含 systemPrompt，它在 .md 中放 body）
    const data: Record<string, unknown> = { name: agent.name }
    if (agent.description !== undefined) data.description = agent.description
    if (agent.model !== undefined) data.model = agent.model
    if (agent.tools !== undefined) data.tools = agent.tools
    if (agent.disallowedTools !== undefined) data.disallowedTools = agent.disallowedTools
    if (agent.color !== undefined) data.color = agent.color
    if (agent.maxTurns !== undefined) data.maxTurns = agent.maxTurns
    if (agent.skills !== undefined) data.skills = agent.skills
    if (agent.mcpServers !== undefined) data.mcpServers = agent.mcpServers
    if (agent.effort !== undefined) data.effort = agent.effort
    if (agent.permissionMode !== undefined) data.permissionMode = agent.permissionMode
    if (agent.background !== undefined) data.background = agent.background
    if (agent.initialPrompt !== undefined) data.initialPrompt = agent.initialPrompt
    if (agent.memory !== undefined) data.memory = agent.memory
    if (agent.isolation !== undefined) data.isolation = agent.isolation
    if (agent.requiredMcpServers !== undefined) data.requiredMcpServers = agent.requiredMcpServers
    if (agent.omitClaudeMd !== undefined) data.omitClaudeMd = agent.omitClaudeMd

    if (ext === '.md') {
      // Markdown: frontmatter + body (systemPrompt)
      const yamlStr = YAML.stringify(data)
      let content = `---\n${yamlStr}---\n`
      if (agent.systemPrompt) {
        content += `\n${agent.systemPrompt}\n`
      }
      await fs.writeFile(filePath, content, 'utf-8')
      return
    }

    // YAML: all fields including systemPrompt
    if (agent.systemPrompt !== undefined) data.systemPrompt = agent.systemPrompt
    const yamlStr = YAML.stringify(data)
    await fs.writeFile(filePath, yamlStr, 'utf-8')
  }

  /** 安全化文件名 */
  private sanitizeName(name: string): string {
    return name
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
  }
}

function stripStorageFields(agent: AgentDefinition | StoredAgentDefinition): AgentDefinition {
  const {
    name,
    description,
    model,
    tools,
    disallowedTools,
    systemPrompt,
    color,
    maxTurns,
    skills,
    mcpServers,
    effort,
    permissionMode,
    background,
    initialPrompt,
    memory,
    isolation,
    requiredMcpServers,
    omitClaudeMd,
  } = agent
  return {
    name,
    description,
    model,
    tools,
    disallowedTools,
    systemPrompt,
    color,
    maxTurns,
    skills,
    mcpServers,
    effort,
    permissionMode,
    background,
    initialPrompt,
    memory,
    isolation,
    requiredMcpServers,
    omitClaudeMd,
  }
}

function parseTools(value: unknown): string[] | undefined {
  if (Array.isArray(value)) {
    return value
      .filter((tool): tool is string => typeof tool === 'string')
      .map((tool) => tool.trim())
      .filter(Boolean)
  }

  if (typeof value === 'string') {
    return value
      .split(',')
      .map((tool) => tool.trim())
      .filter(Boolean)
  }

  return undefined
}

function parseBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value
  if (typeof value !== 'string') return undefined
  const normalized = value.trim().toLowerCase()
  if (normalized === 'true') return true
  if (normalized === 'false') return false
  return undefined
}

function parseEffort(value: unknown): string | number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) return value.trim()
  return undefined
}

function parsePositiveInteger(value: unknown): number | undefined {
  const parsed = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim()
      ? Number(value.trim())
      : NaN
  if (!Number.isInteger(parsed) || parsed <= 0) return undefined
  return parsed
}
