import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as fs from 'fs/promises'
import * as os from 'os'
import * as path from 'path'
import { handleAgentsApi } from '../api/agents.js'

let tmpDir: string
let originalYcodeConfigDir: string | undefined
let originalClaudeConfigDir: string | undefined

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agents-test-'))
  originalYcodeConfigDir = process.env.YCODE_CONFIG_DIR
  originalClaudeConfigDir = process.env.CLAUDE_CONFIG_DIR
  process.env.YCODE_CONFIG_DIR = tmpDir
  delete process.env.CLAUDE_CONFIG_DIR
})

afterEach(async () => {
  if (originalYcodeConfigDir === undefined) {
    delete process.env.YCODE_CONFIG_DIR
  } else {
    process.env.YCODE_CONFIG_DIR = originalYcodeConfigDir
  }

  if (originalClaudeConfigDir === undefined) {
    delete process.env.CLAUDE_CONFIG_DIR
  } else {
    process.env.CLAUDE_CONFIG_DIR = originalClaudeConfigDir
  }

  await fs.rm(tmpDir, { recursive: true, force: true })
})

describe('Agents API', () => {
  test('includes Ycode Desktop built-in agents by default', async () => {
    const response = await request('GET', '/api/agents')
    const body = await response.json() as AgentListBody

    expect(response.status).toBe(200)
    expect(body.activeAgents.map((agent) => agent.agentType).sort()).toEqual([
      'general-purpose',
      'statusline-setup',
      'ycode-guide',
    ])
    expect(body.activeAgents.every((agent) => agent.source === 'built-in')).toBe(true)
    expect(body.allAgents).toHaveLength(3)
  })

  test('lets user agents override built-in agents with the same name', async () => {
    const created = await request('POST', '/api/agents', {
      name: 'general-purpose',
      description: 'Custom desktop general agent',
      tools: ['Read'],
    })
    expect(created.status).toBe(201)

    const response = await request('GET', '/api/agents')
    const body = await response.json() as AgentListBody
    const activeGeneralPurpose = body.activeAgents.find((agent) => agent.agentType === 'general-purpose')
    const builtInGeneralPurpose = body.allAgents.find(
      (agent) => agent.agentType === 'general-purpose' && agent.source === 'built-in',
    )

    expect(activeGeneralPurpose?.source).toBe('userSettings')
    expect(activeGeneralPurpose?.description).toBe('Custom desktop general agent')
    expect(builtInGeneralPurpose?.isActive).toBe(false)
    expect(builtInGeneralPurpose?.overriddenBy).toBe('userSettings')

    const detail = await request('GET', '/api/agents/general-purpose')
    const detailBody = await detail.json() as { agent: { description?: string } }
    expect(detailBody.agent.description).toBe('Custom desktop general agent')
  })

  test('persists Ycode Desktop advanced agent frontmatter fields', async () => {
    const created = await request('POST', '/api/agents', {
      name: 'advanced-helper',
      description: 'Advanced desktop helper',
      tools: ['Read', 'Bash'],
      disallowedTools: ['Bash'],
      skills: ['docs-writer'],
      permissionMode: 'acceptEdits',
      background: true,
      initialPrompt: 'Start by reading project context.',
      requiredMcpServers: ['github'],
      omitClaudeMd: true,
      effort: 'high',
    })
    expect(created.status).toBe(201)

    const detail = await request('GET', '/api/agents/advanced-helper')
    const detailBody = await detail.json() as { agent: AgentBody }
    expect(detailBody.agent).toMatchObject({
      name: 'advanced-helper',
      description: 'Advanced desktop helper',
      tools: ['Read', 'Bash'],
      disallowedTools: ['Bash'],
      skills: ['docs-writer'],
      permissionMode: 'acceptEdits',
      background: true,
      initialPrompt: 'Start by reading project context.',
      requiredMcpServers: ['github'],
      omitClaudeMd: true,
      effort: 'high',
    })
  })

  test('loads Markdown frontmatter agents with CRLF and numeric string fields', async () => {
    const projectDir = path.join(tmpDir, 'project-md')
    const projectAgentsDir = path.join(projectDir, '.ycode', 'agents')
    await fs.mkdir(projectAgentsDir, { recursive: true })
    await fs.writeFile(
      path.join(projectAgentsDir, 'md-helper.md'),
      [
        '---',
        'description: Markdown helper',
        'tools: Read, Bash',
        'disallowedTools: Bash',
        'maxTurns: "3"',
        '---',
        'Use markdown body as the system prompt.',
        '',
      ].join('\r\n'),
      'utf-8',
    )

    const detail = await request(
      'GET',
      `/api/agents/md-helper?cwd=${encodeURIComponent(projectDir)}`,
    )
    const detailBody = await detail.json() as { agent: AgentBody }

    expect(detail.status).toBe(200)
    expect(detailBody.agent).toMatchObject({
      name: 'md-helper',
      description: 'Markdown helper',
      tools: ['Read', 'Bash'],
      disallowedTools: ['Bash'],
      maxTurns: 3,
      systemPrompt: 'Use markdown body as the system prompt.',
    })
  })

  test('lets project agents override user and built-in agents for the selected cwd', async () => {
    const projectDir = path.join(tmpDir, 'project')
    const projectAgentsDir = path.join(projectDir, '.ycode', 'agents')
    await fs.mkdir(projectAgentsDir, { recursive: true })
    await fs.writeFile(
      path.join(projectAgentsDir, 'general-purpose.yaml'),
      [
        'name: general-purpose',
        'description: Project desktop general agent',
        'tools:',
        '  - read_file',
        '',
      ].join('\n'),
      'utf-8',
    )

    const created = await request('POST', '/api/agents', {
      name: 'general-purpose',
      description: 'User desktop general agent',
      tools: ['read_file'],
    })
    expect(created.status).toBe(201)

    const response = await request(
      'GET',
      `/api/agents?cwd=${encodeURIComponent(projectDir)}`,
    )
    const body = await response.json() as AgentListBody
    const activeGeneralPurpose = body.activeAgents.find((agent) => agent.agentType === 'general-purpose')
    const userGeneralPurpose = body.allAgents.find(
      (agent) => agent.agentType === 'general-purpose' && agent.source === 'userSettings',
    )
    const builtInGeneralPurpose = body.allAgents.find(
      (agent) => agent.agentType === 'general-purpose' && agent.source === 'built-in',
    )

    expect(activeGeneralPurpose?.source).toBe('projectSettings')
    expect(activeGeneralPurpose?.description).toBe('Project desktop general agent')
    expect(userGeneralPurpose?.isActive).toBe(false)
    expect(userGeneralPurpose?.overriddenBy).toBe('projectSettings')
    expect(builtInGeneralPurpose?.isActive).toBe(false)
    expect(builtInGeneralPurpose?.overriddenBy).toBe('projectSettings')

    const detail = await request(
      'GET',
      `/api/agents/general-purpose?cwd=${encodeURIComponent(projectDir)}`,
    )
    const detailBody = await detail.json() as { agent: { description?: string } }
    expect(detailBody.agent.description).toBe('Project desktop general agent')
  })
})

async function request(
  method: string,
  pathName: string,
  body?: Record<string, unknown>,
): Promise<Response> {
  const url = new URL(pathName, 'http://localhost')
  return handleAgentsApi(
    new Request(url, {
      method,
      ...(body
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}),
    }),
    url,
    url.pathname.split('/').filter(Boolean),
  )
}

type AgentListBody = {
  activeAgents: AgentBody[]
  allAgents: AgentBody[]
}

type AgentBody = {
  name?: string
  agentType: string
  description?: string
  tools?: string[]
  disallowedTools?: string[]
  skills?: string[]
  permissionMode?: string
  background?: boolean
  initialPrompt?: string
  requiredMcpServers?: string[]
  omitClaudeMd?: boolean
  effort?: string | number
  maxTurns?: number
  systemPrompt?: string
  source: string
  isActive: boolean
  overriddenBy?: string
}
