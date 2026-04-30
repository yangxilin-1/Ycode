import { describe, expect, test } from 'bun:test'
import {
  compactMessagesForTokenBudget,
  estimateMessagesTokens,
  prepareRequestForContext,
} from '../runtime/contextCompaction.js'
import type {
  ChatModelMessage,
  ChatModelRequest,
  RuntimeProviderSnapshot,
} from '../runtime/types.js'

describe('context compaction', () => {
  test('clears old tool results before dropping whole messages', () => {
    const messages: ChatModelMessage[] = [
      { role: 'user', content: 'start' },
      assistantToolUse('tool-1'),
      toolResult('tool-1', 'x'.repeat(8_000)),
      assistantToolUse('tool-2'),
      toolResult('tool-2', 'y'.repeat(8_000)),
      assistantToolUse('tool-3'),
      toolResult('tool-3', 'z'.repeat(8_000)),
      { role: 'user', content: 'finish' },
    ]

    const result = compactMessagesForTokenBudget(messages, 6_000)

    expect(result.changed).toBe(true)
    expect(result.stats.toolResultsCleared).toBeGreaterThan(0)
    expect(estimateMessagesTokens(result.messages)).toBeLessThan(estimateMessagesTokens(messages))
    expect(JSON.stringify(result.messages)).toContain('[Old tool result content cleared]')
  })

  test('repairs dangling tool results after middle history is omitted', () => {
    const messages: ChatModelMessage[] = [
      { role: 'user', content: 'start' },
      assistantToolUse('tool-1'),
      toolResult('tool-1', 'x'.repeat(12_000)),
      { role: 'assistant', content: 'middle'.repeat(4_000) },
      toolResult('tool-orphan', 'latest result'),
    ]

    const result = compactMessagesForTokenBudget(messages, 1_000)
    const last = result.messages.at(-1)

    expect(result.changed).toBe(true)
    expect(Array.isArray(last?.content)).toBe(true)
    expect(JSON.stringify(last)).toContain('Tool result converted to text')
  })

  test('prepares any provider request and clamps local output tokens to configured limit', () => {
    const request: ChatModelRequest = {
      model: 'gemma',
      max_tokens: 32_000,
      stream: true,
      messages: [{ role: 'user', content: 'x'.repeat(40_000) }],
    }
    const localSnapshot: RuntimeProviderSnapshot = {
      providerId: 'local-llama',
      providerName: '本地模型',
      apiFormat: 'openai_chat',
      baseUrl: 'http://127.0.0.1:8012',
      model: 'gemma',
      auth: { type: 'api-key', value: '' },
      createdAt: new Date().toISOString(),
    }
    const remoteSnapshot: RuntimeProviderSnapshot = {
      ...localSnapshot,
      providerId: 'remote',
      providerName: 'Remote',
      baseUrl: 'https://api.example.invalid',
    }

    const local = withLocalMaxOutputTokens('8192', () =>
      prepareRequestForContext(request, localSnapshot, { targetInputTokens: 1_000 })
    )
    const remote = prepareRequestForContext(request, remoteSnapshot, { targetInputTokens: 1_000 })

    expect(local).not.toBe(request)
    expect(local.max_tokens).toBe(8_192)
    expect(remote).not.toBe(request)
    expect(remote.max_tokens).toBe(32_000)
    expect(estimateMessagesTokens(remote.messages)).toBeLessThan(estimateMessagesTokens(request.messages))
  })

  test('clamps very large local output requests to configured local output limit', () => {
    const request: ChatModelRequest = {
      model: 'gemma',
      max_tokens: 200_000,
      stream: true,
      messages: [{ role: 'user', content: 'short prompt' }],
    }
    const snapshot: RuntimeProviderSnapshot = {
      providerId: 'local-llama',
      providerName: '本地模型',
      apiFormat: 'openai_chat',
      baseUrl: 'http://127.0.0.1:8012',
      model: 'gemma',
      auth: { type: 'api-key', value: '' },
      createdAt: new Date().toISOString(),
    }

    const prepared = withLocalMaxOutputTokens('8192', () =>
      prepareRequestForContext(request, snapshot, { targetInputTokens: 1_000 })
    )

    expect(prepared.max_tokens).toBe(8_192)
    expect(prepared.messages).toBe(request.messages)
  })

  test('returns the original remote request when it is below the context target', () => {
    const request: ChatModelRequest = {
      model: 'gpt-5',
      max_tokens: 32_000,
      stream: true,
      messages: [{ role: 'user', content: 'short prompt' }],
    }
    const snapshot: RuntimeProviderSnapshot = {
      providerId: 'openai',
      providerName: 'OpenAI',
      apiFormat: 'openai_chat',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-5',
      auth: { type: 'api-key', value: 'test-key' },
      createdAt: new Date().toISOString(),
    }

    const prepared = prepareRequestForContext(request, snapshot)

    expect(prepared).toBe(request)
  })

  test('truncates a single oversized latest message when history trimming is not enough', () => {
    const messages: ChatModelMessage[] = [
      { role: 'user', content: 'start' },
      { role: 'user', content: 'x'.repeat(80_000) },
    ]

    const result = compactMessagesForTokenBudget(messages, 1_000)

    expect(result.changed).toBe(true)
    expect(estimateMessagesTokens(result.messages)).toBeLessThan(estimateMessagesTokens(messages))
    expect(JSON.stringify(result.messages)).toContain('Content truncated for model context')
  })
})

function assistantToolUse(id: string): ChatModelMessage {
  return {
    role: 'assistant',
    content: [{ type: 'tool_use', id, name: 'read_file', input: { file_path: `${id}.txt` } }],
  }
}

function toolResult(id: string, content: string): ChatModelMessage {
  return {
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: id, content }],
  }
}

function withLocalMaxOutputTokens<T>(value: string, run: () => T): T {
  const previous = process.env.YCODE_LOCAL_MAX_OUTPUT_TOKENS
  process.env.YCODE_LOCAL_MAX_OUTPUT_TOKENS = value
  try {
    return run()
  } finally {
    if (previous === undefined) {
      delete process.env.YCODE_LOCAL_MAX_OUTPUT_TOKENS
    } else {
      process.env.YCODE_LOCAL_MAX_OUTPUT_TOKENS = previous
    }
  }
}
