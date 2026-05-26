import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { CodeEngine } from '../runtime/CodeEngine.js'
import { ToolRuntime } from '../runtime/ToolRuntime.js'
import { HookRuntime, type HookCommandRunInput } from '../runtime/HookRuntime.js'
import { SessionService } from '../services/sessionService.js'
import type { ChatModelRequest, RuntimeProviderSnapshot } from '../runtime/types.js'

describe('CodeEngine', () => {
  let tmpDir: string
  let originalYcodeDataDir: string | undefined
  let sessionService: SessionService

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ycode-code-engine-'))
    originalYcodeDataDir = process.env.YCODE_DATA_DIR
    process.env.YCODE_DATA_DIR = path.join(tmpDir, 'data')
    sessionService = new SessionService()
  })

  afterEach(async () => {
    if (originalYcodeDataDir === undefined) delete process.env.YCODE_DATA_DIR
    else process.env.YCODE_DATA_DIR = originalYcodeDataDir

    await fs.rm(tmpDir, { recursive: true, force: true })
  })

  test('runs a native read_file tool loop and persists transcript entries', async () => {
    const workDir = path.join(tmpDir, 'project')
    await fs.mkdir(workDir, { recursive: true })
    await fs.writeFile(path.join(workDir, 'README.md'), '# Hello\nNative desktop runtime\n')
    await fs.writeFile(path.join(workDir, 'AGENTS.md'), 'Always verify desktop runtime changes.\n')
    const skillDir = path.join(workDir, '.ycode', 'skills', 'runtime-check')
    await fs.mkdir(skillDir, { recursive: true })
    await fs.writeFile(
      path.join(skillDir, 'SKILL.md'),
      ['---', 'description: Verify runtime behavior', '---', '', '# Runtime check'].join('\n'),
    )
    const { sessionId } = await sessionService.createSession(workDir, 'code')

    const requests: ChatModelRequest[] = []
    const snapshot: RuntimeProviderSnapshot = {
      providerId: 'test-provider',
      providerName: 'Test Provider',
      apiFormat: 'anthropic',
      baseUrl: 'https://example.invalid',
      model: 'test-model',
      auth: { type: 'api-key', value: 'sk-test' },
      createdAt: new Date().toISOString(),
    }

    const providerAdapter = {
      async resolveSnapshot() {
        return snapshot
      },
      async *stream(request: ChatModelRequest) {
        requests.push(request)
        if (requests.length === 1) {
          yield { event: 'message_start', data: { message: { usage: { input_tokens: 10 } } } }
          yield {
            event: 'content_block_start',
            data: {
              index: 0,
              content_block: { type: 'tool_use', id: 'toolu_read_1', name: 'read_file', input: {} },
            },
          }
          yield {
            event: 'content_block_delta',
            data: { index: 0, delta: { type: 'input_json_delta', partial_json: '{"file_path":"README.md"}' } },
          }
          yield { event: 'content_block_stop', data: { index: 0 } }
          yield { event: 'message_delta', data: { usage: { output_tokens: 3 } } }
          yield { event: 'message_stop', data: {} }
          return
        }

        yield { event: 'message_start', data: { message: { usage: { input_tokens: 20 } } } }
        yield { event: 'content_block_start', data: { index: 0, content_block: { type: 'text', text: '' } } }
        yield {
          event: 'content_block_delta',
          data: { index: 0, delta: { type: 'text_delta', text: 'README confirms the native desktop runtime.' } },
        }
        yield { event: 'content_block_stop', data: { index: 0 } }
        yield { event: 'message_delta', data: { usage: { output_tokens: 8 } } }
        yield { event: 'message_stop', data: {} }
      },
    }

    const engine = new CodeEngine({
      providerAdapter: providerAdapter as any,
      sessionStore: sessionService as any,
    })

    const events = []
    for await (const event of engine.sendMessage({
      sessionId,
      content: 'Read the README',
      signal: new AbortController().signal,
      settings: { mode: 'code' },
    })) {
      events.push(event)
    }

    expect(requests).toHaveLength(2)
    expect(requests[0].system).toContain('You are Ycode')
    expect(requests[0].system).toContain('independently developed by Yang Xilin')
    expect(requests[0].system).toContain('Keep the name Yang Xilin in English')
    expect(requests[0].system).toContain('The current underlying model is test-model')
    expect(requests[0].system).toContain('Project Instructions')
    expect(requests[0].system).toContain('Always verify desktop runtime changes.')
    expect(requests[0].system).toContain('Ycode Desktop Agents')
    expect(requests[0].system).toContain('Ycode Desktop Skills')
    expect(requests[0].system).toContain('general-purpose')
    expect(requests[0].messages[0]).toMatchObject({
      role: 'user',
      content: 'Read the README',
    })
    expect(requests[0].tools?.map((tool) => tool.name)).toContain('read_file')
    expect(requests[0].tools?.map((tool) => tool.name)).toContain('apply_patch')
    expect(requests[0].tools?.map((tool) => tool.name)).toContain('Skill')
    expect(requests[0].tools?.map((tool) => tool.name)).toContain('agent')
    expect(requests[0].tools?.map((tool) => tool.name)).toContain('web_search')
    expect(requests[0].tools?.map((tool) => tool.name)).toContain('web_fetch')
    expect(requests[0].tools?.map((tool) => tool.name)).not.toContain('write_document')
    expect(requests[0].tools?.map((tool) => tool.name)).not.toContain('request_access')
    expect(requests[0].tools?.map((tool) => tool.name)).not.toContain('screenshot')
    expect(requests[0].tools?.map((tool) => tool.name)).not.toContain('type')
    expect(requests[1].messages.at(-1)).toMatchObject({
      role: 'user',
      content: [
        expect.objectContaining({
          type: 'tool_result',
          tool_use_id: 'toolu_read_1',
        }),
      ],
    })
    expect(
      ((requests[1].messages.at(-1)?.content as Array<Record<string, unknown>>)[0] as Record<string, unknown>).metadata,
    ).toBeUndefined()

    expect(events).toContainEqual({
      type: 'tool_use_complete',
      toolName: 'read_file',
      toolUseId: 'toolu_read_1',
      input: { file_path: 'README.md' },
    })
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'tool_result',
        toolUseId: 'toolu_read_1',
        isError: false,
        metadata: expect.objectContaining({
          filePath: 'README.md',
          summary: expect.stringContaining('lines read'),
        }),
      }),
    )
    expect(events.at(-1)).toEqual({
      type: 'message_complete',
      usage: { input_tokens: 20, output_tokens: 8 },
    })

    const persisted = await sessionService.getSessionMessages(sessionId)
    expect(persisted.map((message) => message.type)).toEqual([
      'user',
      'tool_use',
      'tool_result',
      'assistant',
    ])
    expect(persisted[2]!.content).toEqual([
      expect.objectContaining({
        type: 'tool_result',
        tool_use_id: 'toolu_read_1',
        metadata: expect.objectContaining({
          filePath: 'README.md',
        }),
      }),
    ])
  })

  test('preserves assistant thinking blocks across code tool turns', async () => {
    const workDir = path.join(tmpDir, 'thinking-project')
    await fs.mkdir(workDir, { recursive: true })
    const { sessionId } = await sessionService.createSession(workDir, 'code')

    const requests: ChatModelRequest[] = []
    const snapshot: RuntimeProviderSnapshot = {
      providerId: 'deepseek',
      providerName: 'DeepSeek',
      apiFormat: 'anthropic',
      baseUrl: 'https://api.deepseek.com/anthropic',
      model: 'DeepSeek-V3.2',
      auth: { type: 'api-key', value: 'sk-test' },
      createdAt: new Date().toISOString(),
    }
    const providerAdapter = {
      async resolveSnapshot() {
        return snapshot
      },
      async *stream(request: ChatModelRequest) {
        requests.push(request)
        if (requests.length === 1) {
          yield {
            event: 'content_block_start',
            data: { index: 0, content_block: { type: 'thinking', thinking: '' } },
          }
          yield {
            event: 'content_block_delta',
            data: { index: 0, delta: { type: 'thinking_delta', thinking: 'Need to read the file.' } },
          }
          yield { event: 'content_block_stop', data: { index: 0 } }
          yield {
            event: 'content_block_start',
            data: {
              index: 1,
              content_block: { type: 'tool_use', id: 'toolu_read_1', name: 'read_file', input: {} },
            },
          }
          yield {
            event: 'content_block_delta',
            data: { index: 1, delta: { type: 'input_json_delta', partial_json: '{"file_path":"README.md"}' } },
          }
          yield { event: 'content_block_stop', data: { index: 1 } }
          yield { event: 'message_stop', data: {} }
          return
        }

        yield { event: 'content_block_start', data: { index: 0, content_block: { type: 'text', text: '' } } }
        yield {
          event: 'content_block_delta',
          data: { index: 0, delta: { type: 'text_delta', text: 'Done.' } },
        }
        yield { event: 'content_block_stop', data: { index: 0 } }
        yield { event: 'message_stop', data: {} }
      },
    }

    const toolRuntime = {
      async prepare() {},
      getDefinitions() {
        return [{
          name: 'read_file',
          description: 'Read file',
          risk: 'read',
          input_schema: {
            type: 'object',
            required: ['file_path'],
            properties: { file_path: { type: 'string' } },
          },
        }]
      },
      getRisk() {
        return 'read'
      },
      async execute() {
        return { content: '# README' }
      },
    }
    const engine = new CodeEngine({
      providerAdapter: providerAdapter as any,
      sessionStore: sessionService as any,
      toolRuntime: toolRuntime as any,
    })

    for await (const _event of engine.sendMessage({
      sessionId,
      content: 'Read README',
      signal: new AbortController().signal,
      settings: { mode: 'code' },
    })) {
      // drain
    }

    expect(requests).toHaveLength(2)
    expect(requests[1]!.messages.at(-2)).toMatchObject({
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'Need to read the file.' },
        {
          type: 'tool_use',
          id: 'toolu_read_1',
          name: 'read_file',
          input: { file_path: 'README.md' },
        },
      ],
    })
  })

  test('normalizes Claude Code Write tool calls before execution', async () => {
    const workDir = path.join(tmpDir, 'write-project')
    await fs.mkdir(workDir, { recursive: true })
    const { sessionId } = await sessionService.createSession(workDir, 'code')

    const requests: ChatModelRequest[] = []
    const snapshot: RuntimeProviderSnapshot = {
      providerId: 'claude-official',
      providerName: 'Claude official',
      apiFormat: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      model: 'claude-opus-4-7',
      auth: { type: 'api-key', value: 'sk-test' },
      createdAt: new Date().toISOString(),
    }
    const providerAdapter = {
      async resolveSnapshot() {
        return snapshot
      },
      async *stream(request: ChatModelRequest) {
        requests.push(request)
        if (requests.length === 1) {
          yield { event: 'message_start', data: { message: { usage: { input_tokens: 10 } } } }
          yield {
            event: 'content_block_start',
            data: {
              index: 0,
              content_block: { type: 'tool_use', id: 'toolu_write_1', name: 'Write', input: {} },
            },
          }
          yield {
            event: 'content_block_delta',
            data: {
              index: 0,
              delta: {
                type: 'input_json_delta',
                partial_json: JSON.stringify({
                  file_path: { path: 'src/App.vue' },
                  content: '<template><main>ok</main></template>\n',
                }),
              },
            },
          }
          yield { event: 'content_block_stop', data: { index: 0 } }
          yield { event: 'message_delta', data: { usage: { output_tokens: 3 } } }
          yield { event: 'message_stop', data: {} }
          return
        }

        yield { event: 'message_start', data: { message: { usage: { input_tokens: 20 } } } }
        yield { event: 'content_block_start', data: { index: 0, content_block: { type: 'text', text: '' } } }
        yield {
          event: 'content_block_delta',
          data: { index: 0, delta: { type: 'text_delta', text: 'Created the Vue file.' } },
        }
        yield { event: 'content_block_stop', data: { index: 0 } }
        yield { event: 'message_delta', data: { usage: { output_tokens: 8 } } }
        yield { event: 'message_stop', data: {} }
      },
    }
    const engine = new CodeEngine({
      providerAdapter: providerAdapter as any,
      sessionStore: sessionService as any,
    })

    const events = []
    for await (const event of engine.sendMessage({
      sessionId,
      content: 'Create a Vue file',
      signal: new AbortController().signal,
      settings: { mode: 'code', permissionMode: 'acceptEdits' },
    })) {
      events.push(event)
    }

    await expect(fs.readFile(path.join(workDir, 'src', 'App.vue'), 'utf-8'))
      .resolves.toContain('<main>ok</main>')
    expect(requests[0].max_tokens).toBe(32000)
    expect(events).toContainEqual({
      type: 'tool_use_complete',
      toolName: 'write_file',
      toolUseId: 'toolu_write_1',
      input: {
        file_path: 'src/App.vue',
        content: '<template><main>ok</main></template>\n',
      },
    })
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'tool_result',
        toolUseId: 'toolu_write_1',
        isError: false,
        metadata: expect.objectContaining({
          filePath: 'src/App.vue',
        }),
      }),
    )
  })

  test('recovers max_tokens turns without running an incomplete file tool', async () => {
    const workDir = path.join(tmpDir, 'empty-write-project')
    await fs.mkdir(workDir, { recursive: true })
    const { sessionId } = await sessionService.createSession(workDir, 'code')

    const requests: ChatModelRequest[] = []
    const snapshot: RuntimeProviderSnapshot = {
      providerId: 'claude-official',
      providerName: 'Claude official',
      apiFormat: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      model: 'claude-opus-4-7',
      auth: { type: 'api-key', value: 'sk-test' },
      createdAt: new Date().toISOString(),
    }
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
              content_block: { type: 'tool_use', id: 'toolu_write_empty', name: 'write_file', input: {} },
            },
          }
          yield { event: 'content_block_stop', data: { index: 0 } }
          yield {
            event: 'message_delta',
            data: {
              delta: { stop_reason: 'max_tokens', stop_sequence: null },
              usage: { output_tokens: 8192 },
            },
          }
          yield { event: 'message_stop', data: {} }
          return
        }

        yield { event: 'content_block_start', data: { index: 0, content_block: { type: 'text', text: '' } } }
        yield {
          event: 'content_block_delta',
          data: { index: 0, delta: { type: 'text_delta', text: 'The write input was incomplete.' } },
        }
        yield { event: 'content_block_stop', data: { index: 0 } }
        yield { event: 'message_stop', data: {} }
      },
    }
    const engine = new CodeEngine({
      providerAdapter: providerAdapter as any,
      sessionStore: sessionService as any,
    })

    const events = []
    for await (const event of engine.sendMessage({
      sessionId,
      content: 'Create a big Vue file',
      signal: new AbortController().signal,
      settings: { mode: 'code' },
    })) {
      events.push(event)
    }

    expect(requests).toHaveLength(2)
    expect(requests[0].max_tokens).toBe(32000)
    expect(requests[1].messages.at(-1)).toMatchObject({
      role: 'user',
      content: expect.stringContaining('Output token limit hit. Resume directly'),
    })
    expect(events).not.toContainEqual(
      expect.objectContaining({
        type: 'tool_result',
        toolUseId: 'toolu_write_empty',
      }),
    )
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'content_delta',
        text: 'The write input was incomplete.',
      }),
    )
    await expect(fs.readdir(workDir)).resolves.toEqual([])
  })

  test('recovers malformed streamed tool JSON without executing it', async () => {
    const workDir = path.join(tmpDir, 'malformed-write-project')
    await fs.mkdir(workDir, { recursive: true })
    const { sessionId } = await sessionService.createSession(workDir, 'code')

    const requests: ChatModelRequest[] = []
    const snapshot: RuntimeProviderSnapshot = {
      providerId: 'claude-official',
      providerName: 'Claude official',
      apiFormat: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      model: 'claude-haiku-4-5',
      auth: { type: 'api-key', value: 'sk-test' },
      createdAt: new Date().toISOString(),
    }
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
              content_block: { type: 'tool_use', id: 'toolu_write_bad_json', name: 'write_file', input: {} },
            },
          }
          yield {
            event: 'content_block_delta',
            data: {
              index: 0,
              delta: {
                type: 'input_json_delta',
                partial_json: '{"file_path":"index.html","content":"<main>unfinished"',
              },
            },
          }
          yield { event: 'content_block_stop', data: { index: 0 } }
          yield {
            event: 'message_delta',
            data: {
              delta: { stop_reason: 'tool_use', stop_sequence: null },
              usage: { output_tokens: 10 },
            },
          }
          yield { event: 'message_stop', data: {} }
          return
        }

        yield { event: 'content_block_start', data: { index: 0, content_block: { type: 'text', text: '' } } }
        yield {
          event: 'content_block_delta',
          data: { index: 0, delta: { type: 'text_delta', text: 'Retried after malformed tool input.' } },
        }
        yield { event: 'content_block_stop', data: { index: 0 } }
        yield { event: 'message_stop', data: {} }
      },
    }
    const engine = new CodeEngine({
      providerAdapter: providerAdapter as any,
      sessionStore: sessionService as any,
    })

    const events = []
    for await (const event of engine.sendMessage({
      sessionId,
      content: 'Create a Vue app',
      signal: new AbortController().signal,
      settings: { mode: 'code', permissionMode: 'acceptEdits' },
    })) {
      events.push(event)
    }

    expect(requests).toHaveLength(2)
    expect(requests[1].messages.at(-1)).toMatchObject({
      role: 'user',
      content: expect.stringContaining('previous tool call arguments were incomplete'),
    })
    expect(events).not.toContainEqual(
      expect.objectContaining({
        type: 'tool_result',
        toolUseId: 'toolu_write_bad_json',
      }),
    )
    await expect(fs.readdir(workDir)).resolves.toEqual([])
  })

  test('expands code slash commands for the model while preserving the user transcript', async () => {
    const workDir = path.join(tmpDir, 'slash-project')
    await fs.mkdir(path.join(workDir, '.ycode', 'skills', 'reviewer'), { recursive: true })
    await fs.writeFile(
      path.join(workDir, '.ycode', 'skills', 'reviewer', 'SKILL.md'),
      ['---', 'description: Review with local standards', '---', '', 'Review carefully.'].join('\n'),
      'utf-8',
    )
    const { sessionId } = await sessionService.createSession(workDir, 'code')

    const requests: ChatModelRequest[] = []
    const snapshot: RuntimeProviderSnapshot = {
      providerId: 'test-provider',
      providerName: 'Test Provider',
      apiFormat: 'anthropic',
      baseUrl: 'https://example.invalid',
      model: 'test-model',
      auth: { type: 'api-key', value: 'sk-test' },
      createdAt: new Date().toISOString(),
    }

    const engine = new CodeEngine({
      providerAdapter: {
        async resolveSnapshot() {
          return snapshot
        },
        async *stream(request: ChatModelRequest) {
          requests.push(request)
          yield { event: 'message_start', data: { message: { usage: { input_tokens: 1 } } } }
          yield { event: 'message_stop', data: {} }
        },
      } as any,
      sessionStore: sessionService as any,
    })

    for await (const _event of engine.sendMessage({
      sessionId,
      content: '/reviewer check auth flow',
      signal: new AbortController().signal,
      settings: { mode: 'code' },
    })) {
      // drain
    }

    const sentContent = requests[0].messages[0]?.content
    expect(requests[0].messages[0]).toMatchObject({
      role: 'user',
      content: expect.stringContaining('call the Skill tool with skill "reviewer"'),
    })
    expect(sentContent).toEqual(expect.stringContaining('check auth flow'))

    const persisted = await sessionService.getSessionMessages(sessionId)
    expect(persisted[0]).toMatchObject({
      type: 'user',
      content: '/reviewer check auth flow',
    })
  })

  test('runs Stop hooks before message_complete in code mode', async () => {
    const workDir = path.join(tmpDir, 'stop-hook-project')
    await fs.mkdir(path.join(workDir, '.ycode'), { recursive: true })
    await fs.writeFile(
      path.join(workDir, '.ycode', 'settings.json'),
      JSON.stringify({
        hooks: {
          Stop: [{
            hooks: [{ type: 'command', command: 'stop-hook' }],
          }],
        },
      }, null, 2),
      'utf-8',
    )
    const { sessionId } = await sessionService.createSession(workDir, 'code')

    const snapshot: RuntimeProviderSnapshot = {
      providerId: 'test-provider',
      providerName: 'Test Provider',
      apiFormat: 'anthropic',
      baseUrl: 'https://example.invalid',
      model: 'test-model',
      auth: { type: 'api-key', value: 'sk-test' },
      createdAt: new Date().toISOString(),
    }
    const hookRuntime = new HookRuntime({
      builtInHooks: {
        Stop: [{
          hooks: [{ type: 'command', command: 'stop-hook' }],
        }],
      },
      async commandRunner(input: HookCommandRunInput) {
        expect(input.command).toBe('stop-hook')
        expect(input.env.YCODE_HOOK_EVENT_NAME).toBe('Stop')
        expect(JSON.parse(input.stdin)).toMatchObject({
          hook_event_name: 'Stop',
          session_id: sessionId,
          reason: 'assistant_turn_completed',
        })
        return {
          stdout: JSON.stringify({
            hookSpecificOutput: {
              hookEventName: 'Stop',
              additionalContext: 'Stop hook ran.',
            },
          }),
          stderr: '',
          exitCode: 0,
        }
      },
    })
    const engine = new CodeEngine({
      providerAdapter: {
        async resolveSnapshot() {
          return snapshot
        },
        async *stream() {
          yield { event: 'message_start', data: { message: { usage: { input_tokens: 2 } } } }
          yield { event: 'content_block_start', data: { index: 0, content_block: { type: 'text', text: '' } } }
          yield { event: 'content_block_delta', data: { index: 0, delta: { type: 'text_delta', text: 'Done.' } } }
          yield { event: 'content_block_stop', data: { index: 0 } }
          yield { event: 'message_delta', data: { usage: { output_tokens: 1 } } }
          yield { event: 'message_stop', data: {} }
        },
      } as any,
      sessionStore: sessionService as any,
      hookRuntime,
    })

    const events = []
    for await (const event of engine.sendMessage({
      sessionId,
      content: 'Finish normally',
      signal: new AbortController().signal,
      settings: { mode: 'code' },
    })) {
      events.push(event)
    }

    expect(events.at(-2)).toEqual({
      type: 'system_notification',
      subtype: 'hook_feedback',
      message: 'Stop hook ran.',
      data: {
        hook_event_name: 'Stop',
        reason: 'assistant_turn_completed',
        blocked: undefined,
        additionalContext: 'Stop hook ran.',
      },
    })
    expect(events.at(-1)).toEqual({
      type: 'message_complete',
      usage: { input_tokens: 2, output_tokens: 1 },
    })
  })

  test('adds UserPromptSubmit hook context to the model without changing transcript', async () => {
    const workDir = path.join(tmpDir, 'prompt-hook-project')
    await fs.mkdir(workDir, { recursive: true })
    const { sessionId } = await sessionService.createSession(workDir, 'code')
    const requests: ChatModelRequest[] = []

    const snapshot: RuntimeProviderSnapshot = {
      providerId: 'test-provider',
      providerName: 'Test Provider',
      apiFormat: 'anthropic',
      baseUrl: 'https://example.invalid',
      model: 'test-model',
      auth: { type: 'api-key', value: 'sk-test' },
      createdAt: new Date().toISOString(),
    }
    const hookRuntime = {
      async runUserPromptSubmit(args: { prompt: string }) {
        expect(args.prompt).toBe('Review the auth changes')
        return { additionalContext: 'Apply the internal auth checklist.' }
      },
      async runStop() {
        return {}
      },
    }
    const engine = new CodeEngine({
      providerAdapter: {
        async resolveSnapshot() {
          return snapshot
        },
        async *stream(request: ChatModelRequest) {
          requests.push(request)
          yield { event: 'message_start', data: { message: { usage: { input_tokens: 1 } } } }
          yield { event: 'message_stop', data: {} }
        },
      } as any,
      sessionStore: sessionService as any,
      hookRuntime: hookRuntime as any,
    })

    for await (const _event of engine.sendMessage({
      sessionId,
      content: 'Review the auth changes',
      signal: new AbortController().signal,
      settings: { mode: 'code' },
    })) {
      // drain
    }

    const modelContent = requests[0]?.messages[0]?.content
    expect(requests[0]?.messages[0]?.role).toBe('user')
    expect(typeof modelContent).toBe('string')
    expect(modelContent).toContain('Review the auth changes')
    expect(modelContent).toContain('UserPromptSubmit hook additional context:')
    expect(modelContent).toContain('Apply the internal auth checklist.')

    const persisted = await sessionService.getSessionMessages(sessionId)
    expect(persisted[0]).toMatchObject({
      type: 'user',
      content: 'Review the auth changes',
    })
  })

  test('adds SessionStart hook context to code model requests once per session', async () => {
    const workDir = path.join(tmpDir, 'session-start-project')
    await fs.mkdir(workDir, { recursive: true })
    const { sessionId } = await sessionService.createSession(workDir, 'code')
    const requests: ChatModelRequest[] = []
    let sessionStartCalls = 0

    const snapshot: RuntimeProviderSnapshot = {
      providerId: 'test-provider',
      providerName: 'Test Provider',
      apiFormat: 'anthropic',
      baseUrl: 'https://example.invalid',
      model: 'test-model',
      auth: { type: 'api-key', value: 'sk-test' },
      createdAt: new Date().toISOString(),
    }
    const hookRuntime = {
      async runSessionStart(args: { mode?: string }) {
        sessionStartCalls++
        expect(args.mode).toBe('code')
        return { additionalContext: 'Prefer strict TypeScript checks.' }
      },
      async runUserPromptSubmit() {
        return {}
      },
      async runStop() {
        return {}
      },
    }
    const toolRuntime = {
      getDefinitions() {
        return []
      },
    }
    const engine = new CodeEngine({
      providerAdapter: {
        async resolveSnapshot() {
          return snapshot
        },
        async *stream(request: ChatModelRequest) {
          requests.push(request)
          yield { event: 'message_start', data: { message: { usage: { input_tokens: 1 } } } }
          yield { event: 'message_stop', data: {} }
        },
      } as any,
      sessionStore: sessionService as any,
      toolRuntime: toolRuntime as any,
      hookRuntime: hookRuntime as any,
    })

    for await (const _event of engine.sendMessage({
      sessionId,
      content: 'First turn',
      signal: new AbortController().signal,
      settings: { mode: 'code' },
    })) {
      // drain
    }
    for await (const _event of engine.sendMessage({
      sessionId,
      content: 'Second turn',
      signal: new AbortController().signal,
      settings: { mode: 'code' },
    })) {
      // drain
    }

    expect(sessionStartCalls).toBe(1)
    expect(requests).toHaveLength(2)
    expect(requests[0]?.system).toContain('SessionStart hook additional context:')
    expect(requests[0]?.system).toContain('Prefer strict TypeScript checks.')
    expect(requests[1]?.system).toContain('Prefer strict TypeScript checks.')
  })

  test('routes explicit @ Computer Use code requests to the desktop control tool', async () => {
    const workDir = path.join(tmpDir, 'project')
    await fs.mkdir(workDir, { recursive: true })
    const { sessionId } = await sessionService.createSession(workDir, 'code')

    let requestSeen: ChatModelRequest | null = null
    const snapshot: RuntimeProviderSnapshot = {
      providerId: 'test-provider',
      providerName: 'Test Provider',
      apiFormat: 'anthropic',
      baseUrl: 'https://example.invalid',
      model: 'test-model',
      auth: { type: 'api-key', value: 'sk-test' },
      createdAt: new Date().toISOString(),
    }

    const providerAdapter = {
      async resolveSnapshot() {
        return snapshot
      },
      async *stream(request: ChatModelRequest) {
        requestSeen = request
        yield { event: 'message_start', data: { message: { usage: { input_tokens: 1 } } } }
        yield { event: 'message_stop', data: {} }
      },
    }

    const toolRuntime = {
      getDefinitions() {
        return [{
          name: 'request_access',
          description: 'Request desktop access',
          risk: 'read',
          input_schema: {
            type: 'object',
            required: ['apps', 'reason'],
            properties: {
              apps: { type: 'array', items: { type: 'string' } },
              reason: { type: 'string' },
            },
          },
        }]
      },
      getRisk() {
        return 'read'
      },
      async execute() {
        return { content: 'ok' }
      },
    }

    const engine = new CodeEngine({
      providerAdapter: providerAdapter as any,
      sessionStore: sessionService as any,
      toolRuntime: toolRuntime as any,
    })

    for await (const _event of engine.sendMessage({
      sessionId,
      content: '@ Computer Use 打开浏览器预览项目',
      signal: new AbortController().signal,
      settings: { mode: 'code' },
    })) {
      // drain
    }

    expect(requestSeen?.system).toContain('The user explicitly selected @Computer Use')
    expect(requestSeen?.system).toContain('complete the requested desktop action')
    expect(requestSeen?.system).toContain('visual action loop')
    expect(requestSeen?.system).toContain('screenshots are the source of truth')
    expect(requestSeen?.system).toContain('Keep the loop fast')
    expect(requestSeen?.tool_choice).toEqual({ type: 'tool', name: 'request_access' })
    expect(requestSeen?.tools?.map((tool) => tool.name)).toEqual(['request_access'])
    expect(requestSeen?.messages[0]).toMatchObject({
      role: 'user',
      content: '@ Computer Use 打开浏览器预览项目',
    })
  })

  test('executes the desktop-native agent tool through the local runtime', async () => {
    const workDir = path.join(tmpDir, 'project')
    await fs.mkdir(workDir, { recursive: true })
    await fs.writeFile(path.join(workDir, 'README.md'), '# Agent progress\n')
    const { sessionId } = await sessionService.createSession(workDir, 'code')

    const requests: ChatModelRequest[] = []
    const snapshot: RuntimeProviderSnapshot = {
      providerId: 'test-provider',
      providerName: 'Test Provider',
      apiFormat: 'anthropic',
      baseUrl: 'https://example.invalid',
      model: 'test-model',
      auth: { type: 'api-key', value: 'sk-test' },
      createdAt: new Date().toISOString(),
    }
    const providerAdapter = {
      async resolveSnapshot() {
        return snapshot
      },
      async *stream(request: ChatModelRequest) {
        requests.push(request)
        if (requests.length === 1) {
          yield { event: 'message_start', data: { message: { usage: { input_tokens: 5 } } } }
          yield {
            event: 'content_block_start',
            data: {
              index: 0,
              content_block: {
                type: 'tool_use',
                id: 'toolu_agent_1',
                name: 'agent',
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
                partial_json: JSON.stringify({
                  prompt: 'Inspect the project at a high level.',
                  subagent_type: 'general-purpose',
                  description: 'Inspect project',
                }),
              },
            },
          }
          yield { event: 'content_block_stop', data: { index: 0 } }
          yield { event: 'message_delta', data: { usage: { output_tokens: 2 } } }
          yield { event: 'message_stop', data: {} }
          return
        }

        if (requests.length === 2) {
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

        if (requests.length === 3) {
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
                text: 'This result came from the independent desktop subagent.',
              },
            },
          }
          yield { event: 'content_block_stop', data: { index: 0 } }
          yield { event: 'message_stop', data: {} }
          return
        }

        yield { event: 'message_start', data: { message: { usage: { input_tokens: 12 } } } }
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
              text: 'The general-purpose subagent completed successfully.',
            },
          },
        }
        yield { event: 'content_block_stop', data: { index: 0 } }
        yield { event: 'message_delta', data: { usage: { output_tokens: 6 } } }
        yield { event: 'message_stop', data: {} }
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
    const toolRuntime = new ToolRuntime({
      providerAdapter: providerAdapter as any,
      agentService: agentService as any,
    })
    const engine = new CodeEngine({
      providerAdapter: providerAdapter as any,
      sessionStore: sessionService as any,
      toolRuntime,
    })

    const events = []
    for await (const event of engine.sendMessage({
      sessionId,
      content: 'Use a general-purpose agent to inspect this project',
      signal: new AbortController().signal,
      settings: { mode: 'code', permissionMode: 'acceptEdits' },
    })) {
      events.push(event)
    }

    expect(requests).toHaveLength(4)
    expect(requests[0].tools?.map((tool) => tool.name)).toContain('agent')
    expect(requests[1].system).toContain('independent subagent')
    expect(requests[1].tools?.map((tool) => tool.name)).not.toContain('agent')
    expect(events).toContainEqual({
      type: 'tool_use_complete',
      toolName: 'agent',
      toolUseId: 'toolu_agent_1',
      input: {
        prompt: 'Inspect the project at a high level.',
        subagent_type: 'general-purpose',
        description: 'Inspect project',
      },
    })
    expect(events).toContainEqual({
      type: 'tool_use_complete',
      toolName: 'read_file',
      toolUseId: 'toolu_agent_read_1',
      parentToolUseId: 'toolu_agent_1',
      input: { file_path: 'README.md' },
    })
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'tool_result',
        toolUseId: 'toolu_agent_read_1',
        parentToolUseId: 'toolu_agent_1',
        isError: false,
        metadata: expect.objectContaining({
          filePath: 'README.md',
        }),
      }),
    )
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'tool_result',
        toolUseId: 'toolu_agent_1',
        isError: false,
        content: expect.stringContaining('Agent general-purpose completed.'),
      }),
    )
    expect(events.at(-1)).toEqual({
      type: 'message_complete',
      usage: { input_tokens: 12, output_tokens: 6 },
    })
  })
})
