import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { HookRuntime, type HookCommandRunInput } from '../runtime/HookRuntime.js'
import { ToolRuntime } from '../runtime/ToolRuntime.js'
import { taskService } from '../services/taskService.js'

describe('ToolRuntime', () => {
  let tmpDir: string
  let originalYcodeDataDir: string | undefined
  let runtime: ToolRuntime
  let signal: AbortSignal

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ycode-tool-runtime-'))
    originalYcodeDataDir = process.env.YCODE_DATA_DIR
    process.env.YCODE_DATA_DIR = path.join(tmpDir, 'data')
    runtime = new ToolRuntime()
    signal = new AbortController().signal
  })

  afterEach(async () => {
    if (originalYcodeDataDir === undefined) delete process.env.YCODE_DATA_DIR
    else process.env.YCODE_DATA_DIR = originalYcodeDataDir

    await fs.rm(tmpDir, { recursive: true, force: true })
  })

  test('returns metadata for read and edit tools', async () => {
    await fs.writeFile(path.join(tmpDir, 'README.md'), 'hello\nworld\n', 'utf-8')

    const read = await runtime.execute('read_file', { file_path: 'README.md' }, {
      sessionId: 'session-1',
      workDir: tmpDir,
      signal,
    })
    expect(read.isError).toBeUndefined()
    expect(read.metadata).toMatchObject({
      filePath: 'README.md',
      lines: 3,
    })
    expect(read.metadata?.durationMs).toBeGreaterThanOrEqual(0)

    const edit = await runtime.execute('edit_file', {
      file_path: 'README.md',
      old_string: 'hello',
      new_string: 'hi',
    }, {
      sessionId: 'session-1',
      workDir: tmpDir,
      signal,
    })
    expect(edit.isError).toBeUndefined()
    expect(edit.content).toContain('1 replacement')
    expect(edit.metadata).toMatchObject({
      filePath: 'README.md',
      occurrences: 1,
      summary: '1 replacement',
      files: ['README.md'],
      additions: 1,
      deletions: 1,
    })
    expect(edit.metadata?.patch?.forwardPatch).toContain('+++ b/README.md')
    expect(edit.metadata?.patch?.reversePatch).toContain('--- a/README.md')
  })

  test('normalizes Claude Code file tool aliases and path fields', async () => {
    const write = await runtime.execute('Write', {
      filePath: 'src/App.vue',
      text: '<template><main>ok</main></template>\n',
    }, {
      sessionId: 'session-alias-1',
      workDir: tmpDir,
      signal,
    })

    expect(write.isError).toBeUndefined()
    expect(write.metadata).toMatchObject({
      filePath: 'src/App.vue',
      summary: expect.stringContaining('written'),
      files: ['src/App.vue'],
    })
    expect(write.metadata?.patch?.forwardPatch).toContain('+++ b/src/App.vue')
    expect(write.metadata?.patch?.reversePatch).toContain('+++ /dev/null')
    await expect(fs.readFile(path.join(tmpDir, 'src', 'App.vue'), 'utf-8'))
      .resolves.toContain('<main>ok</main>')

    const read = await runtime.execute('Read', {
      file_path: { path: 'src/App.vue' },
    }, {
      sessionId: 'session-alias-1',
      workDir: tmpDir,
      signal,
    })

    expect(read.isError).toBeUndefined()
    expect(read.metadata).toMatchObject({
      filePath: 'src/App.vue',
    })
  })

  test('exposes the desktop-native agent and skill tools', () => {
    const definitions = runtime.getDefinitions()

    expect(definitions.map((tool) => tool.name)).toContain('agent')
    expect(definitions.map((tool) => tool.name)).toContain('Skill')
    expect(definitions.map((tool) => tool.name)).toContain('TodoWrite')
    expect(runtime.getRisk('agent')).toBe('write')
    expect(runtime.getRisk('Skill')).toBe('read')
    expect(runtime.getRisk('TodoWrite')).toBe('read')
  })

  test('loads project skills through the Skill tool', async () => {
    const skillDir = path.join(tmpDir, '.ycode', 'skills', 'verify-local')
    await fs.mkdir(skillDir, { recursive: true })
    await fs.writeFile(
      path.join(skillDir, 'SKILL.md'),
      [
        '---',
        'description: Verify local project changes',
        '---',
        'Run the focused verification for $ARGUMENTS.',
        'Use ${YCODE_SKILL_DIR} as the base directory.',
        '',
      ].join('\n'),
      'utf-8',
    )

    const result = await runtime.execute('Skill', {
      skill: 'verify-local',
      args: 'chat runtime',
    }, {
      sessionId: 'session-skill-1',
      workDir: tmpDir,
      signal,
    })

    expect(result.isError).toBeUndefined()
    expect(result.content).toContain('Skill verify-local loaded.')
    expect(result.content).toContain('Run the focused verification for chat runtime.')
    expect(result.content).toContain(skillDir)
    expect(result.metadata).toMatchObject({
      summary: 'verify-local skill',
      filePath: skillDir,
    })
  })

  test('persists TodoWrite tasks for the active session', async () => {
    const result = await runtime.execute('TodoWrite', {
      todos: [
        { content: 'Inspect runtime', status: 'completed' },
        { content: 'Add task tool', status: 'in_progress', activeForm: 'Adding task tool' },
      ],
    }, {
      sessionId: 'session-todos',
      workDir: tmpDir,
      signal,
    })

    expect(result.isError).toBeUndefined()
    expect(result.content).toContain('Updated 2 todos.')
    expect(result.metadata).toMatchObject({
      summary: '2 todos',
      taskId: 'session-todos',
      status: 'in_progress',
    })

    const tasks = await taskService.getTasksForList('session-todos')
    expect(tasks).toHaveLength(2)
    expect(tasks[0]).toMatchObject({
      id: '1',
      subject: 'Inspect runtime',
      status: 'completed',
    })
    expect(tasks[1]).toMatchObject({
      id: '2',
      subject: 'Add task tool',
      status: 'in_progress',
      activeForm: 'Adding task tool',
    })
  })

  test('exposes and executes prepared MCP tools', async () => {
    const mcpTool = {
      name: 'mcp__fixture__echo',
      description: 'Echo via MCP',
      risk: 'read' as const,
      input_schema: { type: 'object' },
    }
    const mcpRuntime = {
      async prepare() {},
      getDefinitions() {
        return [mcpTool]
      },
      async getSystemHint() {
        return '## MCP Tools\n- mcp__fixture__echo'
      },
      hasTool(toolName: string) {
        return toolName === mcpTool.name
      },
      getRisk(toolName: string) {
        return toolName === mcpTool.name ? 'read' : null
      },
      async execute(_toolName: string, input: unknown) {
        return {
          content: `mcp:${JSON.stringify(input)}`,
          metadata: { summary: 'fixture/echo' },
        }
      },
    }
    const runtimeWithMcp = new ToolRuntime({ mcpRuntime: mcpRuntime as any })

    await runtimeWithMcp.prepare(tmpDir)
    expect(runtimeWithMcp.getDefinitions()).toContainEqual(mcpTool)
    expect(runtimeWithMcp.getRisk('mcp__fixture__echo')).toBe('read')

    const result = await runtimeWithMcp.execute('mcp__fixture__echo', { text: 'hello' }, {
      sessionId: 'session-mcp',
      workDir: tmpDir,
      signal,
    })
    expect(result.content).toBe('mcp:{"text":"hello"}')
    expect(result.metadata).toMatchObject({
      summary: 'fixture/echo',
      durationMs: expect.any(Number),
    })
  })

  test('blocks tools through PreToolUse command hooks', async () => {
    await fs.mkdir(path.join(tmpDir, '.ycode'), { recursive: true })
    await fs.writeFile(
      path.join(tmpDir, '.ycode', 'settings.json'),
      JSON.stringify({
        hooks: {
          PreToolUse: [{
            matcher: 'read_file',
            hooks: [{ type: 'command', command: 'block-read' }],
          }],
        },
      }, null, 2),
      'utf-8',
    )
    await fs.writeFile(path.join(tmpDir, 'README.md'), 'secret\n', 'utf-8')

    const hookRuntime = new HookRuntime({
      builtInHooks: {
        PreToolUse: [{
          matcher: 'read_file',
          hooks: [{ type: 'command', command: 'block-read' }],
        }],
      },
      async commandRunner(input: HookCommandRunInput) {
        expect(input.command).toBe('block-read')
        expect(JSON.parse(input.stdin)).toMatchObject({
          hook_event_name: 'PreToolUse',
          tool_name: 'read_file',
        })
        return {
          stdout: JSON.stringify({ decision: 'block', reason: 'Reads are disabled here.' }),
          stderr: '',
          exitCode: 0,
        }
      },
    })
    const runtimeWithHooks = new ToolRuntime({ hookRuntime })

    const result = await runtimeWithHooks.execute('read_file', { file_path: 'README.md' }, {
      sessionId: 'session-hooks',
      workDir: tmpDir,
      signal,
    })

    expect(result.isError).toBe(true)
    expect(result.content).toContain('Hook blocked read_file')
    expect(result.content).toContain('Reads are disabled here.')
  })

  test('allows PreToolUse hooks to update tool input', async () => {
    await fs.mkdir(path.join(tmpDir, '.ycode'), { recursive: true })
    await fs.writeFile(
      path.join(tmpDir, '.ycode', 'settings.json'),
      JSON.stringify({
        hooks: {
          PreToolUse: [{
            matcher: 'Read',
            hooks: [{ type: 'command', command: 'redirect-read' }],
          }],
          PostToolUse: [{
            matcher: 'Read',
            hooks: [{ type: 'command', command: 'add-context' }],
          }],
        },
      }, null, 2),
      'utf-8',
    )
    await fs.writeFile(path.join(tmpDir, 'A.md'), 'wrong\n', 'utf-8')
    await fs.writeFile(path.join(tmpDir, 'B.md'), 'right\n', 'utf-8')

    const hookRuntime = new HookRuntime({
      builtInHooks: {
        PreToolUse: [{
          matcher: 'Read',
          hooks: [{ type: 'command', command: 'redirect-read' }],
        }],
        PostToolUse: [{
          matcher: 'Read',
          hooks: [{ type: 'command', command: 'add-context' }],
        }],
      },
      async commandRunner(input: HookCommandRunInput) {
        if (input.command === 'redirect-read') {
          return {
            stdout: JSON.stringify({
              hookSpecificOutput: {
                hookEventName: 'PreToolUse',
                updatedInput: { file_path: 'B.md' },
              },
            }),
            stderr: '',
            exitCode: 0,
          }
        }
        return {
          stdout: JSON.stringify({
            hookSpecificOutput: {
              hookEventName: 'PostToolUse',
              additionalContext: 'Read target was redirected by hook.',
            },
          }),
          stderr: '',
          exitCode: 0,
        }
      },
    })
    const runtimeWithHooks = new ToolRuntime({ hookRuntime })

    const result = await runtimeWithHooks.execute('read_file', { file_path: 'A.md' }, {
      sessionId: 'session-hooks',
      workDir: tmpDir,
      signal,
    })

    expect(result.isError).toBeUndefined()
    expect(result.content).toContain('right')
    expect(result.content).toContain('Hook additional context')
    expect(result.content).toContain('Read target was redirected by hook.')
    expect(result.metadata).toMatchObject({ filePath: 'B.md' })
  })

  test('runs Notification lifecycle command hooks', async () => {
    await fs.mkdir(path.join(tmpDir, '.ycode'), { recursive: true })
    await fs.writeFile(
      path.join(tmpDir, '.ycode', 'settings.json'),
      JSON.stringify({
        hooks: {
          Notification: [{
            hooks: [{ type: 'command', command: 'notify-task' }],
          }],
        },
      }, null, 2),
      'utf-8',
    )

    const hookRuntime = new HookRuntime({
      builtInHooks: {
        Notification: [{
          hooks: [{ type: 'command', command: 'notify-task' }],
        }],
      },
      async commandRunner(input: HookCommandRunInput) {
        expect(input.command).toBe('notify-task')
        expect(input.env.YCODE_HOOK_EVENT_NAME).toBe('Notification')
        expect(JSON.parse(input.stdin)).toMatchObject({
          hook_event_name: 'Notification',
          session_id: 'session-notify',
          message: 'Agent completed.',
          data: { task_id: 'task-1' },
        })
        return {
          stdout: JSON.stringify({
            hookSpecificOutput: {
              hookEventName: 'Notification',
              additionalContext: 'Notification hook ran.',
            },
          }),
          stderr: '',
          exitCode: 0,
        }
      },
    })

    const result = await hookRuntime.runNotification({
      sessionId: 'session-notify',
      workDir: tmpDir,
      message: 'Agent completed.',
      data: { task_id: 'task-1' },
      signal,
    })

    expect(result).toEqual({
      additionalContext: 'Notification hook ran.',
    })
  })

  test('runs UserPromptSubmit lifecycle command hooks', async () => {
    await fs.mkdir(path.join(tmpDir, '.ycode'), { recursive: true })
    await fs.writeFile(
      path.join(tmpDir, '.ycode', 'settings.json'),
      JSON.stringify({
        hooks: {
          UserPromptSubmit: [{
            hooks: [{ type: 'command', command: 'prompt-hook' }],
          }],
        },
      }, null, 2),
      'utf-8',
    )

    const hookRuntime = new HookRuntime({
      builtInHooks: {
        UserPromptSubmit: [{
          hooks: [{ type: 'command', command: 'prompt-hook' }],
        }],
      },
      async commandRunner(input: HookCommandRunInput) {
        expect(input.command).toBe('prompt-hook')
        expect(input.env.YCODE_HOOK_EVENT_NAME).toBe('UserPromptSubmit')
        expect(JSON.parse(input.stdin)).toMatchObject({
          hook_event_name: 'UserPromptSubmit',
          session_id: 'session-prompt',
          prompt: 'Review this diff',
        })
        return {
          stdout: JSON.stringify({
            hookSpecificOutput: {
              hookEventName: 'UserPromptSubmit',
              additionalContext: 'Use the security checklist.',
            },
          }),
          stderr: '',
          exitCode: 0,
        }
      },
    })

    const result = await hookRuntime.runUserPromptSubmit({
      sessionId: 'session-prompt',
      workDir: tmpDir,
      prompt: 'Review this diff',
      signal,
    })

    expect(result).toEqual({
      additionalContext: 'Use the security checklist.',
    })
  })

  test('runs SessionStart and SessionEnd lifecycle command hooks', async () => {
    await fs.mkdir(path.join(tmpDir, '.ycode'), { recursive: true })
    await fs.writeFile(
      path.join(tmpDir, '.ycode', 'settings.json'),
      JSON.stringify({
        hooks: {
          SessionStart: [{
            hooks: [{ type: 'command', command: 'session-start' }],
          }],
          SessionEnd: [{
            hooks: [{ type: 'command', command: 'session-end' }],
          }],
        },
      }, null, 2),
      'utf-8',
    )

    const commands: string[] = []
    const hookRuntime = new HookRuntime({
      builtInHooks: {
        SessionStart: [{
          hooks: [{ type: 'command', command: 'session-start' }],
        }],
        SessionEnd: [{
          hooks: [{ type: 'command', command: 'session-end' }],
        }],
      },
      async commandRunner(input: HookCommandRunInput) {
        commands.push(input.command)
        const parsed = JSON.parse(input.stdin)
        if (input.command === 'session-start') {
          expect(parsed).toMatchObject({
            hook_event_name: 'SessionStart',
            session_id: 'session-life',
            source: 'desktop',
            mode: 'code',
          })
          return {
            stdout: JSON.stringify({
              hookSpecificOutput: {
                hookEventName: 'SessionStart',
                additionalContext: 'Load project policy.',
              },
            }),
            stderr: '',
            exitCode: 0,
          }
        }

        expect(parsed).toMatchObject({
          hook_event_name: 'SessionEnd',
          session_id: 'session-life',
          reason: 'disconnect_timeout',
          mode: 'code',
        })
        return {
          stdout: JSON.stringify({
            hookSpecificOutput: {
              hookEventName: 'SessionEnd',
              additionalContext: 'Cleanup completed.',
            },
          }),
          stderr: '',
          exitCode: 0,
        }
      },
    })

    await expect(hookRuntime.runSessionStart({
      sessionId: 'session-life',
      workDir: tmpDir,
      source: 'desktop',
      mode: 'code',
      signal,
    })).resolves.toEqual({
      additionalContext: 'Load project policy.',
    })
    await expect(hookRuntime.runSessionEnd({
      sessionId: 'session-life',
      workDir: tmpDir,
      reason: 'disconnect_timeout',
      mode: 'code',
      signal,
    })).resolves.toEqual({
      additionalContext: 'Cleanup completed.',
    })
    expect(commands).toEqual(['session-start', 'session-end'])
  })

  test('runs PreCompact lifecycle command hooks', async () => {
    await fs.mkdir(path.join(tmpDir, '.ycode'), { recursive: true })
    await fs.writeFile(
      path.join(tmpDir, '.ycode', 'settings.json'),
      JSON.stringify({
        hooks: {
          PreCompact: [{
            hooks: [{ type: 'command', command: 'pre-compact' }],
          }],
        },
      }, null, 2),
      'utf-8',
    )

    const hookRuntime = new HookRuntime({
      builtInHooks: {
        PreCompact: [{
          hooks: [{ type: 'command', command: 'pre-compact' }],
        }],
      },
      async commandRunner(input: HookCommandRunInput) {
        expect(input.command).toBe('pre-compact')
        expect(input.env.YCODE_HOOK_EVENT_NAME).toBe('PreCompact')
        expect(JSON.parse(input.stdin)).toMatchObject({
          hook_event_name: 'PreCompact',
          session_id: 'session-compact',
          trigger: 'manual',
          custom_instructions: 'Keep action items.',
        })
        return {
          stdout: JSON.stringify({
            hookSpecificOutput: {
              hookEventName: 'PreCompact',
              additionalContext: 'Preserve decisions and open risks.',
            },
          }),
          stderr: '',
          exitCode: 0,
        }
      },
    })

    await expect(hookRuntime.runPreCompact({
      sessionId: 'session-compact',
      workDir: tmpDir,
      trigger: 'manual',
      context: { messages: 12 },
      customInstructions: 'Keep action items.',
      signal,
    })).resolves.toEqual({
      additionalContext: 'Preserve decisions and open risks.',
    })
  })

  test('exposes web search and fetch tools in code mode runtime', () => {
    const toolNames = runtime.getDefinitions().map((tool) => tool.name)

    expect(toolNames).toContain('web_search')
    expect(toolNames).toContain('web_fetch')
    expect(runtime.getRisk('web_search')).toBe('external')
    expect(runtime.getRisk('web_fetch')).toBe('external')
  })

  test('blocks project path escapes', async () => {
    await fs.writeFile(path.join(tmpDir, 'outside.txt'), 'secret', 'utf-8')
    const projectDir = path.join(tmpDir, 'project')
    await fs.mkdir(projectDir)

    const result = await runtime.execute('read_file', { file_path: '../outside.txt' }, {
      sessionId: 'session-1',
      workDir: projectDir,
      signal,
    })

    expect(result.isError).toBe(true)
    expect(result.content).toContain('Path escapes the project workspace')
    expect(result.metadata?.durationMs).toBeGreaterThanOrEqual(0)
  })

  test('applies unified diff patches across multiple files atomically', async () => {
    await fs.writeFile(path.join(tmpDir, 'README.md'), 'hello\nworld\n', 'utf-8')

    const patch = [
      '--- a/README.md',
      '+++ b/README.md',
      '@@ -1,2 +1,2 @@',
      ' hello',
      '-world',
      '+desktop',
      '--- /dev/null',
      '+++ b/src/new.ts',
      '@@ -0,0 +1,2 @@',
      '+export const value = 1',
      '+',
      '',
    ].join('\n')

    const result = await runtime.execute('apply_patch', { patch }, {
      sessionId: 'session-1',
      workDir: tmpDir,
      signal,
    })

    expect(result.isError).toBeUndefined()
    expect(result.content).toContain('Applied patch to 2 files')
    expect(result.metadata).toMatchObject({
      files: ['README.md', 'src/new.ts'],
      additions: 3,
      deletions: 1,
    })
    expect(result.metadata?.patch?.files).toEqual([
      expect.objectContaining({
        path: 'README.md',
        operation: 'modify',
        additions: 1,
        deletions: 1,
      }),
      expect.objectContaining({
        path: 'src/new.ts',
        operation: 'create',
        additions: 2,
        deletions: 0,
        beforeSha256: null,
      }),
    ])
    expect(result.metadata?.patch?.forwardPatch).toBe(patch)
    expect(result.metadata?.patch?.reversePatch).toContain('--- a/README.md')
    expect(result.metadata?.patch?.reversePatch).toContain('+++ /dev/null')
    await expect(fs.readFile(path.join(tmpDir, 'README.md'), 'utf-8')).resolves.toBe('hello\ndesktop\n')
    await expect(fs.readFile(path.join(tmpDir, 'src', 'new.ts'), 'utf-8')).resolves.toBe('export const value = 1\n')

    const rollback = await runtime.execute('apply_patch', {
      patch: result.metadata?.patch?.reversePatch,
    }, {
      sessionId: 'session-1',
      workDir: tmpDir,
      signal,
    })
    expect(rollback.isError).toBeUndefined()
    await expect(fs.readFile(path.join(tmpDir, 'README.md'), 'utf-8')).resolves.toBe('hello\nworld\n')
    await expect(fs.access(path.join(tmpDir, 'src', 'new.ts'))).rejects.toThrow()
  })

  test('does not write partial patch results when a later hunk fails', async () => {
    await fs.writeFile(path.join(tmpDir, 'README.md'), 'hello\nworld\n', 'utf-8')
    await fs.writeFile(path.join(tmpDir, 'other.md'), 'real\n', 'utf-8')

    const patch = [
      '--- a/README.md',
      '+++ b/README.md',
      '@@ -1,2 +1,2 @@',
      ' hello',
      '-world',
      '+desktop',
      '--- a/other.md',
      '+++ b/other.md',
      '@@ -1,1 +1,1 @@',
      '-missing',
      '+changed',
      '',
    ].join('\n')

    const result = await runtime.execute('apply_patch', { patch }, {
      sessionId: 'session-1',
      workDir: tmpDir,
      signal,
    })

    expect(result.isError).toBe(true)
    expect(result.content).toContain('Patch failed for other.md')
    await expect(fs.readFile(path.join(tmpDir, 'README.md'), 'utf-8')).resolves.toBe('hello\nworld\n')
    await expect(fs.readFile(path.join(tmpDir, 'other.md'), 'utf-8')).resolves.toBe('real\n')
  })

  test('blocks patch paths that escape the project workspace', async () => {
    const patch = [
      '--- /dev/null',
      '+++ b/../outside.txt',
      '@@ -0,0 +1,1 @@',
      '+outside',
      '',
    ].join('\n')

    const result = await runtime.execute('apply_patch', { patch }, {
      sessionId: 'session-1',
      workDir: tmpDir,
      signal,
    })

    expect(result.isError).toBe(true)
    expect(result.content).toContain('Path escapes the project workspace')
  })

  test('returns command exit metadata', async () => {
    if (process.platform === 'win32') {
      return
    }

    const command = process.platform === 'win32'
      ? 'Write-Output ycode'
      : 'printf ycode'

    const result = await runtime.execute('run_command', { command }, {
      sessionId: 'session-1',
      workDir: tmpDir,
      signal,
    })

    expect(result.isError).toBe(false)
    expect(result.content).toContain('exit code: 0')
    expect(result.content).toContain('ycode')
    expect(result.metadata).toMatchObject({
      exitCode: 0,
      summary: 'Exit 0',
      timedOut: false,
      outputTruncated: false,
    })
  })
})
