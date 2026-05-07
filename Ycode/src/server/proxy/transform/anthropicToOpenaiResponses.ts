/**
 * Request transformation: Anthropic Messages → OpenAI Responses API
 * Derived from cc-switch (https://github.com/farion1231/cc-switch)
 * Original work by Jason Young, MIT License
 */

import type {
  AnthropicRequest,
  AnthropicContentBlock,
  AnthropicMessage,
  OpenAIResponsesRequest,
  OpenAIResponsesInputItem,
  OpenAIResponsesTool,
  OpenAIResponsesContentPart,
} from './types.js'

/**
 * Convert Anthropic Messages request to OpenAI Responses API request.
 */
export function anthropicToOpenaiResponses(body: AnthropicRequest): OpenAIResponsesRequest {
  const input: OpenAIResponsesInputItem[] = []

  // Convert messages to input items
  for (const msg of body.messages) {
    convertMessageToInputItems(msg, input)
  }

  const result: OpenAIResponsesRequest = {
    model: body.model,
    input,
    stream: body.stream,
  }

  // system → instructions
  if (body.system) {
    if (typeof body.system === 'string') {
      result.instructions = body.system
    } else if (Array.isArray(body.system)) {
      result.instructions = body.system.map((b) => b.text).join('\n')
    }
  }

  // max_tokens — omit to let upstream provider use its own default/max.
  // Ycode can send very large values that exceed many providers' limits.

  // temperature & top_p
  if (body.temperature !== undefined) result.temperature = body.temperature
  if (body.top_p !== undefined) result.top_p = body.top_p

  // tools
  if (body.tools && body.tools.length > 0) {
    result.tools = body.tools
      .filter((t) => t.name !== 'BatchTool')
      .map((t): OpenAIResponsesTool => ({
        type: 'function',
        name: t.name,
        description: t.description,
        parameters: t.input_schema,
      }))
  }

  // tool_choice
  if (body.tool_choice !== undefined) {
    result.tool_choice = convertToolChoice(body.tool_choice)
  }

  // thinking → reasoning
  if (body.thinking) {
    const budget = body.thinking.budget_tokens
    if (budget !== undefined) {
      if (budget <= 1024) result.reasoning = { effort: 'low' }
      else if (budget <= 8192) result.reasoning = { effort: 'medium' }
      else result.reasoning = { effort: 'high' }
    } else if (body.thinking.type === 'enabled') {
      result.reasoning = { effort: 'high' }
    }
  }

  // stop_sequences not supported in Responses API, dropped

  return result
}

function convertMessageToInputItems(msg: AnthropicMessage, output: OpenAIResponsesInputItem[]): void {
  const content = msg.content

  // Simple string content
  if (typeof content === 'string') {
    output.push({ type: 'message', role: msg.role, content: textContentParts(msg.role, content), status: 'completed' })
    return
  }

  if (!Array.isArray(content) || content.length === 0) {
    output.push({ type: 'message', role: msg.role, content: textContentParts(msg.role, ''), status: 'completed' })
    return
  }

  // Collect text/image parts and handle tool blocks separately
  const contentParts: OpenAIResponsesContentPart[] = []

  for (const block of content) {
    if (block.type === 'text') {
      contentParts.push({ type: textPartType(msg.role), text: block.text })
    } else if (block.type === 'image') {
      contentParts.push({
        type: 'input_image',
        image_url: `data:${block.source.media_type};base64,${block.source.data}`,
      })
    } else if (block.type === 'tool_use') {
      // Flush any accumulated content first
      if (contentParts.length > 0) {
        output.push({ type: 'message', role: msg.role, content: [...contentParts], status: 'completed' })
        contentParts.length = 0
      }
      // Lift to function_call item
      output.push({
        type: 'function_call',
        call_id: block.id,
        name: block.name,
        arguments: typeof block.input === 'string' ? block.input : JSON.stringify(block.input),
        status: 'completed',
      })
    } else if (block.type === 'tool_result') {
      // Lift to function_call_output item
      const result = convertToolResultContent(block.content)
      output.push({
        type: 'function_call_output',
        call_id: block.tool_use_id,
        output: result.text || (result.images.length > 0 ? '[tool returned image content]' : ''),
        status: 'completed',
      })
      if (result.images.length > 0) {
        output.push({
          type: 'message',
          role: 'user',
          content: [
            { type: 'input_text', text: `Image output from tool ${block.tool_use_id}:` },
            ...result.images,
          ],
          status: 'completed',
        })
      }
    }
    // Skip thinking blocks
  }

  // Flush remaining content
  if (contentParts.length > 0) {
    output.push({ type: 'message', role: msg.role, content: [...contentParts], status: 'completed' })
  }
}

function textPartType(role: AnthropicMessage['role']): 'input_text' | 'output_text' {
  return role === 'assistant' ? 'output_text' : 'input_text'
}

function textContentParts(
  role: AnthropicMessage['role'],
  text: string,
): OpenAIResponsesContentPart[] {
  return [{ type: textPartType(role), text }]
}

function convertToolResultContent(content: unknown): { text: string; images: OpenAIResponsesContentPart[] } {
  if (typeof content === 'string') return { text: content, images: [] }
  if (!Array.isArray(content)) return { text: '', images: [] }

  const text: string[] = []
  const images: OpenAIResponsesContentPart[] = []
  for (const block of content as AnthropicContentBlock[]) {
    if (block.type === 'text') {
      text.push(block.text)
    } else if (block.type === 'image') {
      images.push({
        type: 'input_image',
        image_url: `data:${block.source.media_type};base64,${block.source.data}`,
      })
    }
  }
  return { text: text.join('\n'), images }
}

function convertToolChoice(choice: unknown): unknown {
  if (typeof choice === 'string') return choice
  if (typeof choice === 'object' && choice !== null) {
    const c = choice as Record<string, unknown>
    if (c.type === 'auto') return 'auto'
    if (c.type === 'any') return 'required'
    if (c.type === 'none') return 'none'
    if (c.type === 'tool' && typeof c.name === 'string') {
      return { type: 'function', name: c.name }
    }
  }
  return 'auto'
}
