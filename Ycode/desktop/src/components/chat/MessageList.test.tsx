import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MessageList, buildRenderModel } from './MessageList'
import { useChatStore } from '../../stores/chatStore'
import { useTabStore } from '../../stores/tabStore'
import type { UIMessage } from '../../types/chat'
import type { PerSessionState } from '../../stores/chatStore'

const ACTIVE_TAB = 'active-tab'

function makeSessionState(overrides: Partial<PerSessionState> = {}): PerSessionState {
  return {
    messages: [],
    chatState: 'idle',
    connectionState: 'connected',
    streamingText: '',
    streamingToolInput: '',
    activeToolUseId: null,
    activeToolName: null,
    activeThinkingId: null,
    pendingPermission: null,
    pendingComputerUsePermission: null,
    tokenUsage: { input_tokens: 0, output_tokens: 0 },
    elapsedSeconds: 0,
    statusVerb: '',
    slashCommands: [],
    agentTaskNotifications: {},
    elapsedTimer: null,
    ...overrides,
  }
}

describe('MessageList nested tool calls', () => {
  beforeEach(() => {
    useTabStore.setState({ activeTabId: ACTIVE_TAB, tabs: [{ sessionId: ACTIVE_TAB, title: 'Test', type: 'session' as const, status: 'idle' }] })
    useChatStore.setState({ sessions: { [ACTIVE_TAB]: makeSessionState() } })
  })

  it('renders sub-agent tool calls inline beneath the parent agent tool call', () => {
    useChatStore.setState({
      sessions: {
        [ACTIVE_TAB]: makeSessionState({
          messages: [
            {
              id: 'tool-agent',
              type: 'tool_use',
              toolName: 'Agent',
              toolUseId: 'agent-1',
              input: { description: 'Inspect src/components' },
              timestamp: 1,
            },
            {
              id: 'tool-read',
              type: 'tool_use',
              toolName: 'Read',
              toolUseId: 'read-1',
              input: { file_path: '/tmp/example.ts' },
              timestamp: 2,
              parentToolUseId: 'agent-1',
            },
            {
              id: 'result-read',
              type: 'tool_result',
              toolUseId: 'read-1',
              content: 'const answer = 42',
              isError: false,
              timestamp: 3,
              parentToolUseId: 'agent-1',
            },
          ],
        }),
      },
    })

    const { container } = render(<MessageList />)

    expect(screen.getAllByText('Running').length).toBeGreaterThan(0)
    expect(screen.getByText(/Read .*example\.ts.*done/i)).toBeTruthy()
    expect(container.textContent).toContain('Agent')
  })

  it('keeps root tool runs split when nested child tool calls appear between them', () => {
    const messages: UIMessage[] = [
      {
        id: 'tool-agent',
        type: 'tool_use',
        toolName: 'Agent',
        toolUseId: 'agent-1',
        input: { description: 'Inspect src/components' },
        timestamp: 1,
      },
      {
        id: 'tool-read',
        type: 'tool_use',
        toolName: 'Read',
        toolUseId: 'read-1',
        input: { file_path: '/tmp/example.ts' },
        timestamp: 2,
        parentToolUseId: 'agent-1',
      },
      {
        id: 'result-read',
        type: 'tool_result',
        toolUseId: 'read-1',
        content: 'const answer = 42',
        isError: false,
        timestamp: 3,
        parentToolUseId: 'agent-1',
      },
      {
        id: 'tool-write',
        type: 'tool_use',
        toolName: 'Write',
        toolUseId: 'write-1',
        input: { file_path: '/tmp/out.ts', content: 'export const value = 1' },
        timestamp: 4,
      },
    ]

    const { renderItems } = buildRenderModel(messages)
    const toolGroups = renderItems.filter((item) => item.kind === 'tool_group')

    expect(toolGroups).toHaveLength(2)
    expect(toolGroups.map((item) => item.toolCalls[0]?.toolUseId)).toEqual(['agent-1', 'write-1'])
  })

  it('keeps later nested tool calls after an interleaved user message', () => {
    const messages: UIMessage[] = [
      {
        id: 'tool-agent',
        type: 'tool_use',
        toolName: 'Agent',
        toolUseId: 'agent-1',
        input: { description: 'Inspect src/components' },
        timestamp: 1,
      },
      {
        id: 'tool-read',
        type: 'tool_use',
        toolName: 'Read',
        toolUseId: 'read-1',
        input: { file_path: '/tmp/example.ts' },
        timestamp: 2,
        parentToolUseId: 'agent-1',
      },
      {
        id: 'user-follow-up',
        type: 'user_text',
        content: '顺便把刚才的问题也处理掉',
        timestamp: 3,
      },
      {
        id: 'tool-write',
        type: 'tool_use',
        toolName: 'Write',
        toolUseId: 'write-1',
        input: { file_path: '/tmp/out.ts', content: 'export const value = 1' },
        timestamp: 4,
        parentToolUseId: 'agent-1',
      },
    ]

    const { renderItems, childToolCallsByParent } = buildRenderModel(messages)
    const renderedKinds = renderItems.map((item) =>
      item.kind === 'tool_group'
        ? `tool:${item.toolCalls[0]?.toolUseId}`
        : `message:${item.message.id}`,
    )

    expect(renderedKinds).toEqual([
      'tool:agent-1',
      'message:user-follow-up',
      'tool:write-1',
    ])
    expect(
      (childToolCallsByParent.get('agent-1') ?? []).map((toolCall) => toolCall.toolUseId),
    ).toEqual(['read-1'])
  })

  it('shows failed agent status and compact unavailable summary for Explore launch errors', () => {
    useChatStore.setState({
      sessions: {
        [ACTIVE_TAB]: makeSessionState({
          messages: [
            {
              id: 'tool-agent',
              type: 'tool_use',
              toolName: 'Agent',
              toolUseId: 'agent-1',
              input: { description: '探索整体架构', subagent_type: 'Explore' },
              timestamp: 1,
            },
            {
              id: 'result-agent',
              type: 'tool_result',
              toolUseId: 'agent-1',
              content: `Agent type 'Explore' not found. Available agents: general-purpose`,
              isError: true,
              timestamp: 2,
            },
          ],
        }),
      },
    })

    render(<MessageList />)

    expect(screen.getByText('Failed')).toBeTruthy()
    expect(screen.getByText('Explore agent unavailable in this session')).toBeTruthy()
  })

  it('shows completed agent output when no nested tool activity is available', () => {
    const longResult = '探索完成。让我将结果整合写入计划文件。第二段补充内容用于验证 dialog 展示的是完整结果而不是截断摘要。'

    useChatStore.setState({
      sessions: {
        [ACTIVE_TAB]: makeSessionState({
          messages: [
            {
              id: 'tool-agent',
              type: 'tool_use',
              toolName: 'Agent',
              toolUseId: 'agent-1',
              input: { description: '探索整体架构' },
              timestamp: 1,
            },
            {
              id: 'result-agent',
              type: 'tool_result',
              toolUseId: 'agent-1',
              content: {
                status: 'completed',
                content: [{ type: 'text', text: longResult }],
              },
              isError: false,
              timestamp: 2,
            },
          ],
        }),
      },
    })

    render(<MessageList />)

    expect(screen.getByText('Done')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'View result' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'View result' }))

    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/第二段补充内容用于验证 dialog 展示的是完整结果而不是截断摘要。/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Close dialog' })).toBeTruthy()
  })

  it('keeps async launched agents in running state until a terminal notification arrives', () => {
    useChatStore.setState({
      sessions: {
        [ACTIVE_TAB]: makeSessionState({
          messages: [
            {
              id: 'tool-agent',
              type: 'tool_use',
              toolName: 'Agent',
              toolUseId: 'agent-1',
              input: { description: '修复临时文件泄漏' },
              timestamp: 1,
            },
            {
              id: 'result-agent',
              type: 'tool_result',
              toolUseId: 'agent-1',
              content:
                "Async agent launched successfully.\nagentId: a29934b04b20ed564 (internal ID - do not mention to user. Use SendMessage with to: 'a29934b04b20ed564' to continue this agent.)\nThe agent is working in the background. You will be notified automatically when it completes.",
              isError: false,
              timestamp: 2,
            },
          ],
        }),
      },
    })

    render(<MessageList />)

    expect(screen.getAllByText('Running').length).toBeGreaterThan(0)
    expect(screen.queryByText('Done')).toBeNull()
    expect(screen.queryByRole('button', { name: 'View result' })).toBeNull()
  })

  it('renders copy controls for user messages and scopes assistant copy to a single reply', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, {
      clipboard: {
        writeText,
      },
    })

    useChatStore.setState({
      sessions: {
        [ACTIVE_TAB]: makeSessionState({
          messages: [
            {
              id: 'user-1',
              type: 'user_text',
              content: '请帮我探索整体架构',
              timestamp: 1,
            },
            {
              id: 'assistant-1',
              type: 'assistant_text',
              content: '先看 runtime 和服务端入口。',
              timestamp: 2,
            },
            {
              id: 'assistant-2',
              type: 'assistant_text',
              content: '再看 desktop 前后端边界。',
              timestamp: 3,
            },
          ],
        }),
      },
    })

    render(<MessageList />)

    expect(screen.getByRole('button', { name: 'Copy prompt' })).toBeTruthy()

    fireEvent.click(screen.getAllByRole('button', { name: 'Copy reply' })[1]!)

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('再看 desktop 前后端边界。')
    })
    expect(writeText).not.toHaveBeenCalledWith(
      '先看 runtime 和服务端入口。\n再看 desktop 前后端边界。'
    )
  })

  it('hides raw think tags from assistant text and compact process notes', () => {
    useChatStore.setState({
      sessions: {
        [ACTIVE_TAB]: makeSessionState({
          messages: [
            {
              id: 'assistant-prelude',
              type: 'assistant_text',
              content: '<think>\n\n</think>\n\nCreating files.',
              timestamp: 1,
            },
            {
              id: 'tool-write',
              type: 'tool_use',
              toolName: 'Write',
              toolUseId: 'write-1',
              input: { file_path: 'index.html', content: '<main></main>' },
              timestamp: 2,
            },
            {
              id: 'result-write',
              type: 'tool_result',
              toolUseId: 'write-1',
              content: 'ok',
              isError: false,
              timestamp: 3,
            },
            {
              id: 'assistant-final',
              type: 'assistant_text',
              content: '<think>hidden reasoning</think>\nDone.',
              timestamp: 4,
            },
          ],
        }),
      },
    })

    render(<MessageList />)

    expect(screen.queryByText(/<think>/i)).toBeNull()
    expect(screen.queryByText(/<\/think>/i)).toBeNull()
    expect(screen.queryByText(/hidden reasoning/i)).toBeNull()
    expect(screen.getByText('Done.')).toBeTruthy()

    fireEvent.click(screen.getByText('Activity'))

    expect(screen.getByText('Creating files.')).toBeTruthy()
    expect(screen.queryByText(/<think>/i)).toBeNull()
  })

  it('hides unfinished streaming think blocks until visible text arrives', () => {
    useChatStore.setState({
      sessions: {
        [ACTIVE_TAB]: makeSessionState({
          chatState: 'streaming',
          streamingText: '<think>still reasoning',
        }),
      },
    })

    const { rerender } = render(<MessageList />)

    expect(screen.queryByText(/still reasoning/i)).toBeNull()
    expect(screen.queryByText(/<think>/i)).toBeNull()

    useChatStore.setState({
      sessions: {
        [ACTIVE_TAB]: makeSessionState({
          chatState: 'streaming',
          streamingText: '<think>still reasoning</think>\nVisible answer.',
        }),
      },
    })
    rerender(<MessageList />)

    expect(screen.getByText('Visible answer.')).toBeTruthy()
    expect(screen.queryByText(/still reasoning/i)).toBeNull()
  })

  it('does not render TodoWrite internals in the transcript', () => {
    useChatStore.setState({
      sessions: {
        [ACTIVE_TAB]: makeSessionState({
          messages: [
            {
              id: 'tool-todo',
              type: 'tool_use',
              toolName: 'TodoWrite',
              toolUseId: 'todo-1',
              input: {
                todos: [
                  { content: 'Create files', status: 'in_progress' },
                  { content: 'Verify output', status: 'pending' },
                ],
              },
              timestamp: 1,
            },
            {
              id: 'result-todo',
              type: 'tool_result',
              toolUseId: 'todo-1',
              content: 'Updated 2 todos.',
              isError: false,
              timestamp: 2,
            },
            {
              id: 'assistant-final',
              type: 'assistant_text',
              content: 'Continuing with the implementation.',
              timestamp: 3,
            },
          ],
        }),
      },
    })

    render(<MessageList />)

    expect(screen.queryByText('TodoWrite')).toBeNull()
    expect(screen.queryByText('Updated 2 todos.')).toBeNull()
    expect(screen.getByText('Continuing with the implementation.')).toBeTruthy()
  })

  it('folds short tool prelude text into one completed process group', () => {
    useChatStore.setState({
      sessions: {
        [ACTIVE_TAB]: makeSessionState({
          messages: [
            {
              id: 'assistant-prelude-1',
              type: 'assistant_text',
              content: '继续创建笔记页面组件：',
              timestamp: 1,
            },
            {
              id: 'tool-write-1',
              type: 'tool_use',
              toolName: 'Write',
              toolUseId: 'write-1',
              input: { file_path: '/tmp/Notes.vue', content: '<template>Notes</template>' },
              timestamp: 2,
            },
            {
              id: 'result-write-1',
              type: 'tool_result',
              toolUseId: 'write-1',
              content: 'ok',
              isError: false,
              timestamp: 3,
            },
            {
              id: 'assistant-prelude-2',
              type: 'assistant_text',
              content: '现在创建 HTML 入口文件：',
              timestamp: 4,
            },
            {
              id: 'tool-write-2',
              type: 'tool_use',
              toolName: 'Write',
              toolUseId: 'write-2',
              input: { file_path: '/tmp/index.html', content: '<div id="app"></div>' },
              timestamp: 5,
            },
            {
              id: 'result-write-2',
              type: 'tool_result',
              toolUseId: 'write-2',
              content: 'ok',
              isError: false,
              timestamp: 6,
            },
            {
              id: 'assistant-final',
              type: 'assistant_text',
              content: '完成了。',
              timestamp: 7,
            },
          ],
        }),
      },
    })

    render(<MessageList />)

    expect(screen.getAllByText('Activity')).toHaveLength(1)
    expect(screen.queryByText('继续创建笔记页面组件：')).toBeNull()

    fireEvent.click(screen.getByText('Activity'))

    expect(screen.getByText('继续创建笔记页面组件：')).toBeTruthy()
    expect(screen.getByText('现在创建 HTML 入口文件：')).toBeTruthy()
    expect(screen.getByText('完成了。')).toBeTruthy()
  })

  it('keeps multi-step process text folded while leaving the final answer visible', () => {
    useChatStore.setState({
      sessions: {
        [ACTIVE_TAB]: makeSessionState({
          messages: [
            {
              id: 'assistant-step-1',
              type: 'assistant_text',
              content: '我先检查页面结构和样式入口，确定需要改哪些文件。',
              timestamp: 1,
            },
            {
              id: 'tool-read',
              type: 'tool_use',
              toolName: 'Read',
              toolUseId: 'read-1',
              input: { file_path: '/tmp/App.vue' },
              timestamp: 2,
            },
            {
              id: 'result-read',
              type: 'tool_result',
              toolUseId: 'read-1',
              content: '<template>App</template>',
              isError: false,
              timestamp: 3,
            },
            {
              id: 'assistant-step-2',
              type: 'assistant_text',
              content: '接着更新珠宝作品集的视觉样式。',
              timestamp: 4,
            },
            {
              id: 'tool-write',
              type: 'tool_use',
              toolName: 'Write',
              toolUseId: 'write-1',
              input: { file_path: '/tmp/App.vue', content: '<template>Jewelry</template>' },
              timestamp: 5,
            },
            {
              id: 'result-write',
              type: 'tool_result',
              toolUseId: 'write-1',
              content: 'ok',
              isError: false,
              timestamp: 6,
            },
            {
              id: 'assistant-final',
              type: 'assistant_text',
              content: '✅ 珠宝设计作品集已优化完成！',
              timestamp: 7,
            },
          ],
        }),
      },
    })

    render(<MessageList />)

    expect(screen.getAllByText('Activity')).toHaveLength(1)
    expect(screen.getByText('✅ 珠宝设计作品集已优化完成！')).toBeTruthy()
    expect(screen.queryByText('我先检查页面结构和样式入口，确定需要改哪些文件。')).toBeNull()

    fireEvent.click(screen.getByText('Activity'))

    expect(screen.getByText('我先检查页面结构和样式入口，确定需要改哪些文件。')).toBeTruthy()
    expect(screen.getByText('接着更新珠宝作品集的视觉样式。')).toBeTruthy()
  })

  it('shows a changed files summary after the assistant answer completes', () => {
    const forwardPatch = [
      '--- a/src/App.tsx',
      '+++ b/src/App.tsx',
      '@@ -1,4 +1,4 @@',
      ' import React from "react"',
      '-export const label = "old"',
      '+export const label = "new"',
      ' export function App() {',
      '   return label',
      ' }',
      '',
    ].join('\n')

    useChatStore.setState({
      sessions: {
        [ACTIVE_TAB]: makeSessionState({
          messages: [
            {
              id: 'assistant-prelude',
              type: 'assistant_text',
              content: 'Updating the app label.',
              timestamp: 1,
            },
            {
              id: 'tool-edit',
              type: 'tool_use',
              toolName: 'edit_file',
              toolUseId: 'edit-1',
              input: {
                file_path: 'src/App.tsx',
                old_string: 'export const label = "old"',
                new_string: 'export const label = "new"',
              },
              timestamp: 2,
            },
            {
              id: 'result-edit',
              type: 'tool_result',
              toolUseId: 'edit-1',
              content: 'Updated src/App.tsx (1 replacement).',
              isError: false,
              timestamp: 3,
              metadata: {
                filePath: 'src/App.tsx',
                files: ['src/App.tsx'],
                additions: 1,
                deletions: 1,
                patch: {
                  forwardPatch,
                  reversePatch: forwardPatch,
                  files: [{
                    path: 'src/App.tsx',
                    operation: 'modify',
                    additions: 1,
                    deletions: 1,
                    beforeSha256: 'before',
                    afterSha256: 'after',
                  }],
                },
              },
            },
            {
              id: 'assistant-final',
              type: 'assistant_text',
              content: 'Done.',
              timestamp: 4,
            },
          ],
        }),
      },
    })

    render(<MessageList />)

    expect(screen.getByText('1 files changed')).toBeTruthy()
    expect(screen.getByText('src/App.tsx')).toBeTruthy()

    fireEvent.click(screen.getByText('Review'))

    expect(screen.getByText('export const label = "old"')).toBeTruthy()
    expect(screen.getByText('export const label = "new"')).toBeTruthy()
  })

  it('can review and undo legacy write results without patch metadata', () => {
    useChatStore.setState({
      sessions: {
        [ACTIVE_TAB]: makeSessionState({
          messages: [
            {
              id: 'tool-write',
              type: 'tool_use',
              toolName: 'Write',
              toolUseId: 'write-legacy',
              input: {
                file_path: 'src/views/Notes.vue',
                content: '<template>\n  <main>Notes</main>\n</template>\n',
              },
              timestamp: 1,
            },
            {
              id: 'result-write',
              type: 'tool_result',
              toolUseId: 'write-legacy',
              content: 'Wrote 42 bytes to src/views/Notes.vue.',
              isError: false,
              timestamp: 2,
              metadata: {
                filePath: 'src/views/Notes.vue',
                files: ['src/views/Notes.vue'],
                additions: 3,
                deletions: 0,
              },
            },
            {
              id: 'assistant-final',
              type: 'assistant_text',
              content: 'Done.',
              timestamp: 3,
            },
          ],
        }),
      },
    })

    render(<MessageList />)

    expect(screen.getByText('1 files changed')).toBeTruthy()
    expect(screen.getByText('Undo')).toBeTruthy()

    fireEvent.click(screen.getByText('src/views/Notes.vue'))

    expect(screen.getByText('<template>')).toBeTruthy()
    expect(screen.getByText('  <main>Notes</main>')).toBeTruthy()
  })

  it('shows raw startup details under translated runtime startup errors', () => {
    useChatStore.setState({
      sessions: {
        [ACTIVE_TAB]: makeSessionState({
          messages: [
            {
              id: 'error-1',
              type: 'error',
              code: 'CLI_START_FAILED',
              message:
                'Desktop runtime exited during startup (code 1): Windows requires git-bash (https://git-scm.com/downloads/win).',
              timestamp: 1,
            },
          ],
        }),
      },
    })

    render(<MessageList />)

    expect(screen.getByText('Failed to start desktop runtime.')).toBeTruthy()
    expect(
      screen.getByText(
        'Desktop runtime exited during startup (code 1): Windows requires git-bash (https://git-scm.com/downloads/win).',
      ),
    ).toBeTruthy()
  })

  it('shows a visible thinking indicator immediately after the user sends a message', () => {
    useChatStore.setState({
      sessions: {
        [ACTIVE_TAB]: makeSessionState({
          chatState: 'thinking',
          messages: [
            {
              id: 'user-1',
              type: 'user_text',
              content: '解释这段代码',
              timestamp: 1,
            },
          ],
        }),
      },
    })

    render(<MessageList />)

    expect(screen.getByRole('status')).toHaveTextContent('Thinking')
  })

  it('turns invalid model provider errors into a clean user-facing message', () => {
    useChatStore.setState({
      sessions: {
        [ACTIVE_TAB]: makeSessionState({
          messages: [
            {
              id: 'error-invalid-model',
              type: 'error',
              code: 'PROVIDER_REQUEST_FAILED',
              message:
                'Provider request failed (502): {"error":{"type":"<nil>","message":"上游 API 调用失败: 流式 API 请求失败: 400 Bad Request {\\"message\\":\\"Invalid model. Please select a different model to continue.\\",\\"reason\\":\\"INVALID_MODEL_ID\\"}"}}',
              timestamp: 1,
            },
          ],
        }),
      },
    })

    render(<MessageList />)

    expect(screen.getByText('The selected model is not available. Choose a supported model in Settings and try again.')).toBeTruthy()
    expect(screen.queryByText(/Provider request failed/)).toBeNull()
    expect(screen.queryByText(/INVALID_MODEL_ID/)).toBeNull()
  })
})
