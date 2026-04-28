import { afterEach, describe, expect, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { AgentRuntime } from '../runtime/AgentRuntime.js'
import {
  cancelBackgroundAgentTask,
  subscribeBackgroundAgentNotifications,
  subscribeBackgroundAgentProgress,
} from '../runtime/backgroundAgentEvents.js'
import type { ChatModelRequest, RuntimeProviderSnapshot } from '../runtime/types.js'
import type {
  ToolDefinition,
  ToolExecutionContext,
  ToolExecutionResult,
} from '../runtime/ToolRuntime.js'

const snapshot: RuntimeProviderSnapshot = {
  providerId: 'test-provider',
  providerName: 'Test Provider',
  apiFormat: 'anthropic',
  baseUrl: 'https://example.invalid',
  model: 'test-model',
  auth: { type: 'api-key', value: 'sk-test' },
  createdAt: new Date().toISOString(),
}

const originalYcodeDataDir = process.env.YCODE_DATA_DIR

afterEach(() => {
  if (originalYcodeDataDir === undefined) delete process.env.YCODE_DATA_DIR
  else process.env.YCODE_DATA_DIR = originalYcodeDataDir
})

describe('AgentRuntime', () => {
  test('runs a desktop-native subagent with isolated provider turns and allowed tools', async () => {
    const requests: ChatModelRequest[] = []
    const executedTools: Array<{ name: string; input: unknown; context: ToolExecutionContext }> = []
    const providerAdapter = {
      async resolveSnapshot() {
        return snapshot
      },
      async *stream(request: ChatModelRequest) {
        requests.push(request)
        if (requests.length === 1) {
          yield {
            event: 'content_block_start',
            data: {
              index: 0,
              content_block: {
                type: 'tool_use',
                id: 'toolu_agent_read_1',
                name: 'read_file',
                input: {},
              },
            },
          }
          yield {
            event: 'content_block_delta',
            data: {
              index: 0,
              delta: {
                type: 'input_json_delta',
                partial_json: '{"file_path":"README.md"}',
              },
            },
          }
          yield { event: 'content_block_stop', data: { index: 0 } }
          yield { event: 'message_stop', data: {} }
          return
        }

        yield {
          event: 'content_block_start',
          data: { index: 0, content_block: { type: 'text', text: '' } },
        }
        yield {
          event: 'content_block_delta',
          data: {
            index: 0,
            delta: {
              type: 'text_delta',
              text: 'README confirms the desktop subagent runtime.',
            },
          },
        }
        yield { event: 'content_block_stop', data: { index: 0 } }
        yield { event: 'message_stop', data: {} }
      },
    }
    const readFileTool: ToolDefinition = {
      name: 'read_file',
      description: 'Read a project file.',
      risk: 'read',
      input_schema: { type: 'object' },
    }
    const recursiveAgentTool: ToolDefinition = {
      name: 'agent',
      description: 'Recursive agent should not be exposed.',
      risk: 'write',
      input_schema: { type: 'object' },
    }
    const writeTool: ToolDefinition = {
      name: 'apply_patch',
      description: 'Patch files.',
      risk: 'write',
      input_schema: { type: 'object' },
    }
    const toolHost = {
      getDefinitions() {
        return [readFileTool, recursiveAgentTool, writeTool]
      },
      async execute(
        name: string,
        input: unknown,
        context: ToolExecutionContext,
      ): Promise<ToolExecutionResult> {
        executedTools.push({ name, input, context })
        return {
          content: 'README.md says native desktop agents are enabled.',
          metadata: { summary: 'file read' },
        }
      },
    }
    const agentService = {
      async getAgent() {
        return null
      },
      async listStoredAgents() {
        return []
      },
    }

    const runtime = new AgentRuntime({
      providerAdapter: providerAdapter as any,
      agentService: agentService as any,
      toolHost,
    })
    const result = await runtime.run({
      prompt: 'Inspect the README.',
    }, {
      sessionId: 'session-1',
      workDir: 'D:/project',
      signal: new AbortController().signal,
    })

    expect(result.isError).toBeUndefined()
    expect(result.content).toContain('Agent general-purpose completed.')
    expect(result.content).toContain('README confirms the desktop subagent runtime.')
    expect(result.metadata).toMatchObject({
      summary: 'general-purpose completed',
      matches: 1,
    })
    expect(requests).toHaveLength(2)
    expect(requests[0].system).toContain('independent subagent')
    expect(requests[0].tools?.map((tool) => tool.name)).toEqual(['read_file', 'apply_patch'])
    expect(requests[1].messages.at(-1)).toMatchObject({
      role: 'user',
      content: [
        expect.objectContaining({
          type: 'tool_result',
          tool_use_id: 'toolu_agent_read_1',
        }),
      ],
    })
    expect(executedTools).toHaveLength(1)
    expect(executedTools[0]).toMatchObject({
      name: 'read_file',
      input: { file_path: 'README.md' },
      context: {
        sessionId: 'session-1:agent',
        workDir: 'D:/project',
      },
    })
  })

  test('runs SubagentStop hooks when a subagent completes', async () => {
    const requests: ChatModelRequest[] = []
    const runtime = new AgentRuntime({
      providerAdapter: {
        async resolveSnapshot() {
          return snapshot
        },
        async *stream(request: ChatModelRequest) {
          requests.push(request)
          yield {
            event: 'content_block_start',
            data: { index: 0, content_block: { type: 'text', text: '' } },
          }
          yield {
            event: 'content_block_delta',
            data: {
              index: 0,
              delta: { type: 'text_delta', text: 'Subagent finished cleanly.' },
            },
          }
          yield { event: 'content_block_stop', data: { index: 0 } }
          yield { event: 'message_stop', data: {} }
        },
      } as any,
      agentService: {
        async getAgent() {
          return null
        },
        async listStoredAgents() {
          return []
        },
      } as any,
      hookRuntime: {
        async runSubagentStop(args: {
          sessionId: string
          workDir: string
          agentName: string
          status?: string
          result?: unknown
        }) {
          expect(args).toMatchObject({
            sessionId: 'session-subagent-stop',
            workDir: 'D:/project',
            agentName: 'general-purpose',
            status: 'completed',
          })
          expect(args.result).toMatchObject({
            isError: false,
            metadata: { summary: 'general-purpose completed' },
          })
          return { additionalContext: 'Subagent result was audited.' }
        },
      } as any,
      toolHost: {
        getDefinitions() {
          return []
        },
        async execute() {
          return { content: 'unused' }
        },
      },
    })

    const result = await runtime.run({
      prompt: 'Do focused work.',
    }, {
      sessionId: 'session-subagent-stop',
      workDir: 'D:/project',
      signal: new AbortController().signal,
    })

    expect(requests).toHaveLength(1)
    expect(result.isError).toBeUndefined()
    expect(result.content).toContain('Agent general-purpose completed.')
    expect(result.content).toContain('SubagentStop hook additional context:')
    expect(result.content).toContain('Subagent result was audited.')
  })

  test('reports available agents when the requested subagent does not exist', async () => {
    const runtime = new AgentRuntime({
      providerAdapter: {
        async resolveSnapshot() {
          throw new Error('should not resolve provider for missing agents')
        },
        async *stream() {
          throw new Error('should not stream for missing agents')
        },
      } as any,
      agentService: {
        async getAgent() {
          return null
        },
        async listStoredAgents() {
          return [{ name: 'custom-helper' }]
        },
      } as any,
      toolHost: {
        getDefinitions() {
          return []
        },
        async execute() {
          return { content: 'unused' }
        },
      },
    })

    const result = await runtime.run({
      prompt: 'Do work.',
      subagent_type: 'does-not-exist',
    }, {
      sessionId: 'session-1',
      workDir: 'D:/project',
      signal: new AbortController().signal,
    })

    expect(result.isError).toBe(true)
    expect(result.content).toContain('Agent type "does-not-exist" not found.')
    expect(result.content).toContain('custom-helper')
    expect(result.content).toContain('general-purpose')
  })

  test('honors agent disallowedTools after allowlist resolution', async () => {
    const requests: ChatModelRequest[] = []
    const providerAdapter = {
      async resolveSnapshot() {
        return snapshot
      },
      async *stream(request: ChatModelRequest) {
        requests.push(request)
        yield {
          event: 'content_block_start',
          data: { index: 0, content_block: { type: 'text', text: '' } },
        }
        yield {
          event: 'content_block_delta',
          data: {
            index: 0,
            delta: { type: 'text_delta', text: 'Done with limited tools.' },
          },
        }
        yield { event: 'content_block_stop', data: { index: 0 } }
        yield { event: 'message_stop', data: {} }
      },
    }
    const runtime = new AgentRuntime({
      providerAdapter: providerAdapter as any,
      agentService: {
        async getAgent() {
          return {
            name: 'limited-agent',
            description: 'Limited desktop agent',
            tools: ['*'],
            disallowedTools: ['Bash', 'apply_patch'],
          }
        },
        async listStoredAgents() {
          return []
        },
      } as any,
      toolHost: {
        getDefinitions() {
          return [
            { name: 'read_file', description: 'Read files.', risk: 'read', input_schema: { type: 'object' } },
            { name: 'apply_patch', description: 'Patch files.', risk: 'write', input_schema: { type: 'object' } },
            { name: 'run_command', description: 'Run commands.', risk: 'execute', input_schema: { type: 'object' } },
            { name: 'agent', description: 'Recursive agent.', risk: 'write', input_schema: { type: 'object' } },
          ]
        },
        async execute() {
          return { content: 'unused' }
        },
      },
    })

    await runtime.run({
      prompt: 'Do limited work.',
      subagent_type: 'limited-agent',
    }, {
      sessionId: 'session-1',
      workDir: 'D:/project',
      signal: new AbortController().signal,
    })

    expect(requests[0].tools?.map((tool) => tool.name)).toEqual(['read_file'])
  })

  test('injects configured agent memory and project skills into the subagent prompt', async () => {
    const projectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ycode-agent-skill-'))
    const skillDir = path.join(projectDir, '.ycode', 'skills', 'reviewer')
    await fs.mkdir(skillDir, { recursive: true })
    await fs.writeFile(
      path.join(projectDir, 'YCODE.md'),
      'Project instruction: preserve desktop-native behavior.',
      'utf-8',
    )
    await fs.writeFile(
      path.join(skillDir, 'SKILL.md'),
      [
        '---',
        'name: reviewer',
        'description: Review code with local standards',
        '---',
        'Focus on API stability and regression risk.',
        '',
      ].join('\n'),
      'utf-8',
    )

    const requests: ChatModelRequest[] = []
    const runtime = new AgentRuntime({
      providerAdapter: {
        async resolveSnapshot() {
          return snapshot
        },
        async *stream(request: ChatModelRequest) {
          requests.push(request)
          yield {
            event: 'content_block_start',
            data: { index: 0, content_block: { type: 'text', text: '' } },
          }
          yield {
            event: 'content_block_delta',
            data: {
              index: 0,
              delta: { type: 'text_delta', text: 'Review complete.' },
            },
          }
          yield { event: 'content_block_stop', data: { index: 0 } }
          yield { event: 'message_stop', data: {} }
        },
      } as any,
      agentService: {
        async getAgent() {
          return {
            name: 'review-agent',
            description: 'Review helper',
            skills: ['reviewer'],
            memory: 'Remember private review checklist.',
          }
        },
        async listStoredAgents() {
          return []
        },
      } as any,
      toolHost: {
        getDefinitions() {
          return []
        },
        async execute() {
          return { content: 'unused' }
        },
      },
    })

    const result = await runtime.run({
      prompt: 'Review this project.',
      subagent_type: 'review-agent',
    }, {
      sessionId: 'session-skill',
      workDir: projectDir,
      signal: new AbortController().signal,
    })

    expect(result.isError).toBeUndefined()
    expect(requests[0].system).toContain('Agent memory:')
    expect(requests[0].system).toContain('Remember private review checklist.')
    expect(requests[0].system).toContain('Project Instructions')
    expect(requests[0].system).toContain('preserve desktop-native behavior')
    expect(requests[0].system).toContain('Selected agent skills:')
    expect(requests[0].system).toContain('### reviewer (project)')
    expect(requests[0].system).toContain('Skill frontmatter:')
    expect(requests[0].system).toContain('Focus on API stability and regression risk.')

    await fs.rm(projectDir, { recursive: true, force: true })
  })

  test('launches background agents and emits a completion notification with output file', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ycode-bg-agent-'))
    process.env.YCODE_DATA_DIR = tmpDir

    const notifications: Array<{ status: string }> = []
    const notificationPromise = new Promise<{
      sessionId: string
      taskId: string
      toolUseId: string
      status: string
      agentType: string
      summary?: string
      outputFile?: string
    }>((resolve) => {
      const unsubscribe = subscribeBackgroundAgentNotifications((notification) => {
        notifications.push(notification)
        if (notification.status === 'completed') {
          unsubscribe()
          resolve(notification)
        }
      })
    })

    const runtime = new AgentRuntime({
      providerAdapter: {
        async resolveSnapshot() {
          return snapshot
        },
        async *stream() {
          yield {
            event: 'content_block_start',
            data: { index: 0, content_block: { type: 'text', text: '' } },
          }
          yield {
            event: 'content_block_delta',
            data: {
              index: 0,
              delta: {
                type: 'text_delta',
                text: 'Background investigation complete.',
              },
            },
          }
          yield { event: 'content_block_stop', data: { index: 0 } }
          yield { event: 'message_stop', data: {} }
        },
      } as any,
      agentService: {
        async getAgent() {
          return null
        },
        async listStoredAgents() {
          return []
        },
      } as any,
      toolHost: {
        getDefinitions() {
          return []
        },
        async execute() {
          return { content: 'unused' }
        },
      },
    })

    const result = await runtime.run({
      prompt: 'Do background work.',
      run_in_background: true,
      description: 'Background investigation',
    }, {
      sessionId: 'session-bg',
      workDir: 'D:/project',
      signal: new AbortController().signal,
      toolUseId: 'toolu_agent_bg_1',
    })

    expect(result.content).toContain('Async agent launched successfully.')
    expect(result.metadata).toMatchObject({
      summary: 'general-purpose running in background',
      status: 'async_launched',
    })

    const notification = await notificationPromise
    expect(notifications.some((entry) => entry.status === 'running')).toBe(true)
    expect(notification).toMatchObject({
      sessionId: 'session-bg',
      toolUseId: 'toolu_agent_bg_1',
      status: 'completed',
      agentType: 'general-purpose',
    })
    expect(notification.outputFile).toBeTruthy()
    await expect(fs.readFile(notification.outputFile!, 'utf-8')).resolves.toContain(
      'Background investigation complete.',
    )

    await fs.rm(tmpDir, { recursive: true, force: true })
  })

  test('streams background agent child tool progress with the parent agent tool id', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ycode-bg-agent-progress-'))
    process.env.YCODE_DATA_DIR = tmpDir

    const progressEvents: Array<{
      type: string
      toolUseId: string
      parentToolUseId?: string
      toolName?: string
      input?: unknown
    }> = []
    const completedPromise = new Promise<void>((resolve) => {
      const unsubscribe = subscribeBackgroundAgentNotifications((notification) => {
        if (notification.status === 'completed') {
          unsubscribe()
          resolve()
        }
      })
    })
    const unsubscribeProgress = subscribeBackgroundAgentProgress((progress) => {
      progressEvents.push(progress.event)
    })

    const requests: ChatModelRequest[] = []
    const runtime = new AgentRuntime({
      providerAdapter: {
        async resolveSnapshot() {
          return snapshot
        },
        async *stream(request: ChatModelRequest) {
          requests.push(request)
          if (requests.length === 1) {
            yield {
              event: 'content_block_start',
              data: {
                index: 0,
                content_block: {
                  type: 'tool_use',
                  id: 'toolu_agent_read_bg',
                  name: 'read_file',
                  input: {},
                },
              },
            }
            yield {
              event: 'content_block_delta',
              data: {
                index: 0,
                delta: {
                  type: 'input_json_delta',
                  partial_json: '{"file_path":"README.md"}',
                },
              },
            }
            yield { event: 'content_block_stop', data: { index: 0 } }
            yield { event: 'message_stop', data: {} }
            return
          }

          yield {
            event: 'content_block_start',
            data: { index: 0, content_block: { type: 'text', text: '' } },
          }
          yield {
            event: 'content_block_delta',
            data: {
              index: 0,
              delta: { type: 'text_delta', text: 'Background read complete.' },
            },
          }
          yield { event: 'content_block_stop', data: { index: 0 } }
          yield { event: 'message_stop', data: {} }
        },
      } as any,
      agentService: {
        async getAgent() {
          return null
        },
        async listStoredAgents() {
          return []
        },
      } as any,
      toolHost: {
        getDefinitions() {
          return [{
            name: 'read_file',
            description: 'Read a project file.',
            risk: 'read',
            input_schema: { type: 'object' },
          }]
        },
        async execute() {
          return {
            content: 'README contents',
            metadata: { summary: 'file read', filePath: 'README.md' },
          }
        },
      },
    })

    await runtime.run({
      prompt: 'Read the README in the background.',
      run_in_background: true,
    }, {
      sessionId: 'session-bg-progress',
      workDir: 'D:/project',
      signal: new AbortController().signal,
      toolUseId: 'toolu_agent_bg_progress',
    })

    await completedPromise
    unsubscribeProgress()

    expect(progressEvents).toContainEqual({
      type: 'tool_use_complete',
      toolName: 'read_file',
      toolUseId: 'toolu_agent_read_bg',
      input: { file_path: 'README.md' },
      parentToolUseId: 'toolu_agent_bg_progress',
    })
    expect(progressEvents).toContainEqual(
      expect.objectContaining({
        type: 'tool_result',
        toolUseId: 'toolu_agent_read_bg',
        parentToolUseId: 'toolu_agent_bg_progress',
        metadata: expect.objectContaining({
          filePath: 'README.md',
        }),
      }),
    )

    await fs.rm(tmpDir, { recursive: true, force: true })
  })

  test('can cancel a running background agent', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ycode-bg-agent-stop-'))
    process.env.YCODE_DATA_DIR = tmpDir
    let taskId = ''

    const stoppedPromise = new Promise<{
      status: string
      summary?: string
      outputFile?: string
    }>((resolve) => {
      const unsubscribe = subscribeBackgroundAgentNotifications((notification) => {
        if (notification.status === 'running') {
          taskId = notification.taskId
          cancelBackgroundAgentTask({
            sessionId: notification.sessionId,
            taskId: notification.taskId,
          })
        }
        if (notification.status === 'stopped') {
          unsubscribe()
          resolve(notification)
        }
      })
    })

    const runtime = new AgentRuntime({
      providerAdapter: {
        async resolveSnapshot() {
          return snapshot
        },
        async *stream(_request: ChatModelRequest, _snapshot: RuntimeProviderSnapshot, signal: AbortSignal) {
          if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
          await new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'))
            }, { once: true })
          })
        },
      } as any,
      agentService: {
        async getAgent() {
          return null
        },
        async listStoredAgents() {
          return []
        },
      } as any,
      toolHost: {
        getDefinitions() {
          return []
        },
        async execute() {
          return { content: 'unused' }
        },
      },
    })

    await runtime.run({
      prompt: 'Keep running until cancelled.',
      run_in_background: true,
      description: 'Cancelable work',
    }, {
      sessionId: 'session-stop',
      workDir: 'D:/project',
      signal: new AbortController().signal,
      toolUseId: 'toolu_agent_stop_1',
    })

    const stopped = await stoppedPromise
    expect(taskId.startsWith('agent_')).toBe(true)
    expect(stopped).toMatchObject({
      status: 'stopped',
      summary: 'Agent general-purpose was stopped.',
    })
    expect(stopped.outputFile).toBeTruthy()
    await expect(fs.readFile(stopped.outputFile!, 'utf-8')).resolves.toContain(
      'Agent general-purpose stopped.',
    )

    await fs.rm(tmpDir, { recursive: true, force: true })
  })
})
