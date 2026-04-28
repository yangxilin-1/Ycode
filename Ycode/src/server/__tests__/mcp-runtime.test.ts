import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { McpRuntime } from '../runtime/McpRuntime.js'

describe('McpRuntime', () => {
  let tmpDir: string
  let originalYcodeConfigDir: string | undefined
  let originalClaudeConfigDir: string | undefined

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ycode-mcp-runtime-'))
    originalYcodeConfigDir = process.env.YCODE_CONFIG_DIR
    originalClaudeConfigDir = process.env.CLAUDE_CONFIG_DIR
    process.env.YCODE_CONFIG_DIR = path.join(tmpDir, 'config')
    process.env.CLAUDE_CONFIG_DIR = path.join(tmpDir, 'claude')
  })

  afterEach(async () => {
    if (originalYcodeConfigDir === undefined) delete process.env.YCODE_CONFIG_DIR
    else process.env.YCODE_CONFIG_DIR = originalYcodeConfigDir
    if (originalClaudeConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = originalClaudeConfigDir

    await fs.rm(tmpDir, { recursive: true, force: true })
  })

  test('discovers configured MCP tools from project settings and executes them', async () => {
    const projectDir = path.join(tmpDir, 'project')
    await fs.mkdir(path.join(projectDir, '.ycode'), { recursive: true })

    await fs.writeFile(
      path.join(projectDir, '.ycode', 'settings.json'),
      JSON.stringify({
        mcpServers: {
          fixture: {
            type: 'stdio',
            command: 'fixture-server',
            args: ['--stdio'],
          },
        },
      }, null, 2),
      'utf-8',
    )

    const calls: Array<{ name: string; input: Record<string, unknown> | undefined }> = []
    const runtime = new McpRuntime({
      async connector({ serverName, config, workDir }) {
        expect(serverName).toBe('fixture')
        expect(config.command).toBe('fixture-server')
        expect(workDir).toBe(projectDir)
        return {
          tools: [{
            name: 'echo',
            description: 'Echo a text value',
            inputSchema: {
              type: 'object',
              properties: { text: { type: 'string' } },
              required: ['text'],
            },
            annotations: { readOnlyHint: true },
          }],
          client: {
            async callTool(params) {
              calls.push({ name: params.name, input: params.arguments })
              return {
                content: [{ type: 'text', text: `echo:${params.arguments?.text ?? ''}` }],
              }
            },
          },
        }
      },
    })
    await runtime.prepare(projectDir)

    const definitions = runtime.getDefinitions()
    expect(definitions).toContainEqual(
      expect.objectContaining({
        name: 'mcp__fixture__echo',
        risk: 'read',
      }),
    )

    const result = await runtime.execute('mcp__fixture__echo', { text: 'hello' }, {
      sessionId: 'session-mcp',
      workDir: projectDir,
      signal: new AbortController().signal,
    })

    expect(result.isError).toBe(false)
    expect(result.content).toBe('echo:hello')
    expect(result.metadata).toMatchObject({
      summary: 'fixture/echo',
      status: 'completed',
    })
    expect(calls).toEqual([{ name: 'echo', input: { text: 'hello' } }])

    await runtime.close()
  })
})
