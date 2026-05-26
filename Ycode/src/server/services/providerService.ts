/**
 * Provider Service — preset-based provider configuration
 *
 * Storage: Ycode data dir providers.json (lightweight index)
 * Active provider env vars written to Ycode data dir settings.json
 * (isolated from external app settings).
 */

import * as fs from 'fs/promises'
import * as path from 'path'
import { getAppDataDir } from '../utils/paths.js'
import { ApiError } from '../middleware/errorHandler.js'
import { officialClaudeSettingsService } from './officialClaudeSettingsService.js'
import { anthropicToOpenaiChat } from '../proxy/transform/anthropicToOpenaiChat.js'
import { anthropicToOpenaiResponses } from '../proxy/transform/anthropicToOpenaiResponses.js'
import { openaiChatStreamToAnthropic } from '../proxy/streaming/openaiChatStreamToAnthropic.js'
import { openaiResponsesStreamToAnthropic } from '../proxy/streaming/openaiResponsesStreamToAnthropic.js'
import type { AnthropicRequest } from '../proxy/transform/types.js'
import type {
  SavedProvider,
  ProvidersIndex,
  CreateProviderInput,
  UpdateProviderInput,
  TestProviderInput,
  ProviderTestResult,
  ProviderTestStepResult,
  ApiFormat,
} from '../types/provider.js'

const MANAGED_ENV_KEYS = [
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
] as const

const DEFAULT_INDEX: ProvidersIndex = { activeId: null, providers: [] }
const LOCAL_LLAMA_PRESET_ID = 'local-llama'
const LOCAL_LLAMA_MODEL_FETCH_TIMEOUT_MS = 1500
const DEFAULT_SETTINGS_MODEL = 'claude-sonnet-4-6'

export class ProviderService {
  private static serverPort = 3456

  static setServerPort(port: number): void {
    ProviderService.serverPort = port
  }

  static getServerPort(): number {
    return ProviderService.serverPort
  }
  private getYcodeDir(): string {
    return getAppDataDir()
  }

  private getIndexPath(): string {
    return path.join(this.getYcodeDir(), 'providers.json')
  }

  private getSettingsPath(): string {
    return path.join(this.getYcodeDir(), 'settings.json')
  }

  private async readIndex(): Promise<ProvidersIndex> {
    try {
      const raw = await fs.readFile(this.getIndexPath(), 'utf-8')
      return JSON.parse(raw) as ProvidersIndex
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return { ...DEFAULT_INDEX, providers: [] }
      }
      throw ApiError.internal(`Failed to read providers index: ${err}`)
    }
  }

  private async writeIndex(index: ProvidersIndex): Promise<void> {
    const filePath = this.getIndexPath()
    const dir = path.dirname(filePath)
    await fs.mkdir(dir, { recursive: true })

    const tmpFile = `${filePath}.tmp.${Date.now()}`
    try {
      await fs.writeFile(tmpFile, JSON.stringify(index, null, 2) + '\n', 'utf-8')
      await fs.rename(tmpFile, filePath)
    } catch (err) {
      await fs.unlink(tmpFile).catch(() => {})
      throw ApiError.internal(`Failed to write providers index: ${err}`)
    }
  }

  private async readSettings(): Promise<Record<string, unknown>> {
    try {
      const raw = await fs.readFile(this.getSettingsPath(), 'utf-8')
      return JSON.parse(raw) as Record<string, unknown>
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {}
      throw ApiError.internal(`Failed to read settings.json: ${err}`)
    }
  }

  private async writeSettings(settings: Record<string, unknown>): Promise<void> {
    const filePath = this.getSettingsPath()
    const dir = path.dirname(filePath)
    await fs.mkdir(dir, { recursive: true })

    const tmpFile = `${filePath}.tmp.${Date.now()}`
    try {
      await fs.writeFile(tmpFile, JSON.stringify(settings, null, 2) + '\n', 'utf-8')
      await fs.rename(tmpFile, filePath)
    } catch (err) {
      await fs.unlink(tmpFile).catch(() => {})
      throw ApiError.internal(`Failed to write settings.json: ${err}`)
    }
  }

  // --- CRUD ---

  async listProviders(): Promise<{ providers: SavedProvider[]; activeId: string | null }> {
    const index = await this.syncActiveLocalLlamaProvider(await this.readIndex())
    return { providers: index.providers, activeId: index.activeId }
  }

  async getProvider(id: string): Promise<SavedProvider> {
    const index = await this.syncActiveLocalLlamaProvider(await this.readIndex())
    const provider = index.providers.find((p) => p.id === id)
    if (!provider) throw ApiError.notFound(`Provider not found: ${id}`)
    return provider
  }

  async addProvider(input: CreateProviderInput): Promise<SavedProvider> {
    const index = await this.readIndex()

    const provider: SavedProvider = {
      id: crypto.randomUUID(),
      presetId: input.presetId,
      name: input.name,
      apiKey: input.apiKey,
      baseUrl: input.baseUrl,
      apiFormat: input.apiFormat ?? 'anthropic',
      models: input.models,
      ...(input.notes !== undefined && { notes: input.notes }),
    }

    index.providers.push(provider)
    await this.writeIndex(index)
    return provider
  }

  async updateProvider(id: string, input: UpdateProviderInput): Promise<SavedProvider> {
    const index = await this.readIndex()
    const idx = index.providers.findIndex((p) => p.id === id)
    if (idx === -1) throw ApiError.notFound(`Provider not found: ${id}`)

    const existing = index.providers[idx]
    const updated: SavedProvider = {
      ...existing,
      ...(input.name !== undefined && { name: input.name }),
      ...(input.apiKey !== undefined && { apiKey: input.apiKey }),
      ...(input.baseUrl !== undefined && { baseUrl: input.baseUrl }),
      ...(input.apiFormat !== undefined && { apiFormat: input.apiFormat }),
      ...(input.models !== undefined && { models: input.models }),
      ...(input.notes !== undefined && { notes: input.notes }),
    }

    index.providers[idx] = updated
    await this.writeIndex(index)

    if (index.activeId === id) {
      await this.syncToSettings(updated)
    }

    return updated
  }

  async deleteProvider(id: string): Promise<void> {
    const index = await this.readIndex()
    const idx = index.providers.findIndex((p) => p.id === id)
    if (idx === -1) throw ApiError.notFound(`Provider not found: ${id}`)

    if (index.activeId === id) {
      throw ApiError.conflict('Cannot delete the active provider. Switch to another provider first.')
    }

    index.providers.splice(idx, 1)
    await this.writeIndex(index)
  }

  // --- Activation ---

  async activateProvider(id: string): Promise<void> {
    const index = await this.readIndex()
    const provider = index.providers.find((p) => p.id === id)
    if (!provider) throw ApiError.notFound(`Provider not found: ${id}`)

    index.activeId = id
    await this.writeIndex(index)
    const syncedIndex = await this.syncActiveLocalLlamaProvider(index)
    const activeProvider = syncedIndex.providers.find((p) => p.id === id) ?? provider

    if (activeProvider.presetId === 'official') {
      await this.clearProviderFromSettings()
    } else {
      await this.syncToSettings(activeProvider)
    }
  }

  async activateOfficial(): Promise<void> {
    const index = await this.readIndex()
    index.activeId = null
    await this.writeIndex(index)
    await this.clearProviderFromSettings()
  }

  // --- Settings sync ---

  private async syncToSettings(provider: SavedProvider): Promise<void> {
    const settings = await this.readSettings()
    const existingEnv = (settings.env as Record<string, string>) || {}
    const models = normalizeModelMapping(provider.models)
    const selectedModel = typeof settings.model === 'string' ? settings.model.trim() : ''
    const providerModels = new Set(Object.values(models).filter(Boolean))

    const needsProxy = provider.apiFormat != null && provider.apiFormat !== 'anthropic'
    const baseUrl = needsProxy
      ? `http://127.0.0.1:${ProviderService.serverPort}/proxy`
      : provider.baseUrl

    settings.env = {
      ...existingEnv,
      ANTHROPIC_BASE_URL: baseUrl,
      ANTHROPIC_AUTH_TOKEN: needsProxy ? 'proxy-managed' : provider.apiKey,
      ANTHROPIC_MODEL: models.main,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: models.haiku,
      ANTHROPIC_DEFAULT_SONNET_MODEL: models.sonnet,
      ANTHROPIC_DEFAULT_OPUS_MODEL: models.opus,
    }
    if (!selectedModel || selectedModel === DEFAULT_SETTINGS_MODEL || !providerModels.has(selectedModel)) {
      settings.model = models.main
      delete settings.modelContext
    }

    await this.writeSettings(settings)
  }

  private async syncActiveLocalLlamaProvider(index: ProvidersIndex): Promise<ProvidersIndex> {
    if (!index.activeId) return index

    const providerIndex = index.providers.findIndex((provider) => provider.id === index.activeId)
    if (providerIndex < 0) return index

    const provider = index.providers[providerIndex]
    if (!isLocalLlamaProvider(provider)) return index

    const latest = await this.resolveLatestLocalLlamaProvider(provider)
    if (!latest?.modelAlias) return index

    const models = modelMappingFor(latest.modelAlias)
    const updated: SavedProvider = {
      ...provider,
      baseUrl: latest.baseUrl || provider.baseUrl,
      apiFormat: 'openai_chat',
      models,
    }

    if (!hasProviderChanged(provider, updated)) return index

    const nextIndex: ProvidersIndex = {
      ...index,
      providers: [...index.providers],
    }
    nextIndex.providers[providerIndex] = updated

    await this.writeIndex(nextIndex)
    await this.syncToSettings(updated)
    return nextIndex
  }

  private async resolveLatestLocalLlamaProvider(
    provider: SavedProvider,
  ): Promise<{ baseUrl: string; modelAlias: string } | null> {
    const baseUrl = provider.baseUrl
    const runningModel = await fetchRunningLlamaModel(baseUrl)
    if (!runningModel) return null

    return { baseUrl, modelAlias: runningModel }
  }

  private async clearProviderFromSettings(): Promise<void> {
    const settings = await this.readSettings()
    const env = (settings.env as Record<string, string>) || {}

    for (const key of MANAGED_ENV_KEYS) {
      delete env[key]
    }

    settings.env = env
    if (Object.keys(env).length === 0) {
      delete settings.env
    }

    await this.writeSettings(settings)
  }

  // --- Auth status ---

  /**
   * Check whether any usable auth exists:
   *  1. A Ycode provider is active → has auth
   *  2. Ycode desktop settings.json has ANTHROPIC_AUTH_TOKEN or ANTHROPIC_API_KEY → has auth
   *  3. Official Claude settings has ANTHROPIC_AUTH_TOKEN or ANTHROPIC_API_KEY → has auth
   *  4. process.env already has ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN → has auth
   *  5. None of the above → needs setup
   */
  async checkAuthStatus(): Promise<{
    hasAuth: boolean
    source: 'ycode-provider' | 'desktop-settings' | 'official-settings' | 'env' | 'none'
    activeProvider?: string
  }> {
    // 1. Check Ycode active provider
    const index = await this.readIndex()
    if (index.activeId) {
      const provider = index.providers.find(p => p.id === index.activeId)
      if (provider?.apiKey) {
        return { hasAuth: true, source: 'ycode-provider', activeProvider: provider.name }
      }
    }

    // 2. Check Ycode desktop settings.json
    try {
      const settings = await this.readSettings()
      const env = settings.env as Record<string, string> | undefined
      if (env?.ANTHROPIC_AUTH_TOKEN || env?.ANTHROPIC_API_KEY) {
        return { hasAuth: true, source: 'desktop-settings' }
      }
    } catch {
      // Missing or invalid desktop settings; fall through to process.env.
    }

    // 3. Check official Claude settings for compatibility.
    try {
      const settings = await officialClaudeSettingsService.getUserSettings()
      const env = settings.env as Record<string, string> | undefined
      if (env?.ANTHROPIC_AUTH_TOKEN || env?.ANTHROPIC_API_KEY) {
        return { hasAuth: true, source: 'official-settings' }
      }
    } catch {
      // Compatibility fallback only; ignore failures and continue.
    }

    // 4. Check process.env (covers .env file + inherited env)
    if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) {
      return { hasAuth: true, source: 'env' }
    }

    return { hasAuth: false, source: 'none' }
  }

  // --- Proxy support ---

  async getActiveProviderForProxy(): Promise<{
    baseUrl: string
    apiKey: string
    apiFormat: ApiFormat
    baseUrlMode?: 'base' | 'endpoint'
  } | null> {
    const { providers, activeId } = await this.listProviders()
    if (!activeId) return null
    const provider = providers.find((p) => p.id === activeId)
    if (!provider) return null
    return {
      baseUrl: provider.baseUrl,
      apiKey: provider.apiKey,
      apiFormat: provider.apiFormat ?? 'anthropic',
      baseUrlMode: provider.presetId === 'custom' ? 'endpoint' : 'base',
    }
  }

  // --- Test ---

  async testProvider(
    id: string,
    overrides?: { baseUrl?: string; modelId?: string; apiFormat?: ApiFormat; baseUrlMode?: 'base' | 'endpoint' },
  ): Promise<ProviderTestResult> {
    const provider = await this.getProvider(id)
    const baseUrl = overrides?.baseUrl || provider.baseUrl
    const modelId = overrides?.modelId || provider.models.main
    const apiFormat = overrides?.apiFormat ?? provider.apiFormat ?? 'anthropic'
    const baseUrlMode = overrides?.baseUrlMode ?? (provider.presetId === 'custom' ? 'endpoint' : 'base')

    if (!baseUrl || !provider.apiKey) {
      return { connectivity: { success: false, latencyMs: 0, error: 'Missing baseUrl or apiKey' } }
    }
    return this.testProviderConfig({
      baseUrl,
      apiKey: provider.apiKey,
      modelId,
      apiFormat,
      baseUrlMode,
    })
  }

  async testProviderConfig(input: TestProviderInput): Promise<ProviderTestResult> {
    const format: ApiFormat = input.apiFormat ?? 'anthropic'
    const base = input.baseUrl.replace(/\/+$/, '')
    const baseUrlMode = input.baseUrlMode ?? 'endpoint'

    // ── Step 1: Basic connectivity ───────────────────────────
    // Directly call the upstream API to verify URL, key, and model.
    const step1 = await this.testConnectivity(base, input.apiKey, input.modelId, format, baseUrlMode)

    // If connectivity failed, no point running step 2
    if (!step1.success) {
      return { connectivity: step1 }
    }

    // For native Anthropic format, no proxy pipeline to test
    if (format === 'anthropic') {
      return { connectivity: step1 }
    }

    // ── Step 2: Full proxy pipeline ──────────────────────────
    // Anthropic request → transform → upstream → transform back → validate
    const step2 = await this.testProxyPipeline(base, input.apiKey, input.modelId, format, baseUrlMode)

    return { connectivity: step1, proxy: step2 }
  }

  /** Step 1: Direct upstream call to verify connectivity, auth, and model. */
  private async testConnectivity(
    base: string,
    apiKey: string,
    modelId: string,
    format: ApiFormat,
    baseUrlMode: 'base' | 'endpoint' = 'base',
  ): Promise<ProviderTestStepResult> {
    const start = Date.now()
    try {
      const { url, headers, body } = buildDirectTestRequest(base, apiKey, modelId, format, baseUrlMode)
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      })

      const latencyMs = Date.now() - start
      const resBody = await response.json().catch(() => null) as Record<string, unknown> | null

      if (!response.ok) {
        let error = `HTTP ${response.status}`
        if (resBody?.error && typeof resBody.error === 'object') {
          error = ((resBody.error as Record<string, unknown>).message as string) || error
        }
        return { success: false, latencyMs, error, modelUsed: modelId, httpStatus: response.status, requestUrl: redactUrl(url) }
      }

      // Validate response structure
      const valid = validateResponseBody(resBody, format)
      if (!valid.ok) {
        return { success: false, latencyMs, error: valid.error, modelUsed: modelId, httpStatus: response.status, requestUrl: redactUrl(url) }
      }

      return { success: true, latencyMs, modelUsed: valid.model || modelId, httpStatus: response.status, requestUrl: redactUrl(url) }
    } catch (err: unknown) {
      const latencyMs = Date.now() - start
      if (err instanceof DOMException && err.name === 'TimeoutError') {
        return { success: false, latencyMs, error: 'Request timed out (30s)', modelUsed: modelId }
      }
      return { success: false, latencyMs, error: err instanceof Error ? err.message : String(err), modelUsed: modelId }
    }
  }

  /** Step 2: Full proxy pipeline — Anthropic → transform → upstream → transform back → validate. */
  private async testProxyPipeline(
    base: string,
    apiKey: string,
    modelId: string,
    format: 'openai_chat' | 'openai_responses',
    baseUrlMode: 'base' | 'endpoint' = 'base',
  ): Promise<ProviderTestStepResult> {
    const start = Date.now()
    try {
      // Build an Anthropic Messages API request in the shape expected by the provider.
      const anthropicReq: AnthropicRequest = {
        model: modelId,
        max_tokens: 64,
        stream: true,
        system: 'You are a provider connectivity test assistant. Answer directly.',
        messages: [{ role: 'user', content: 'Say "ok" and nothing else.' }],
        tools: [{
          name: 'test_echo',
          description: 'A no-op test tool used only to verify function tool schema compatibility. Do not call it.',
          input_schema: {
            type: 'object',
            properties: {
              text: { type: 'string' },
            },
            additionalProperties: false,
          },
        }],
        tool_choice: { type: 'auto' },
      }

      // Transform to OpenAI format
      let upstreamUrl: string
      let transformedBody: unknown
      let transformStream: (stream: ReadableStream<Uint8Array>, model: string) => ReadableStream<Uint8Array>
      if (format === 'openai_chat') {
        transformedBody = anthropicToOpenaiChat(anthropicReq)
        upstreamUrl = resolveProviderRequestUrl(base, '/v1/chat/completions', baseUrlMode)
        transformStream = openaiChatStreamToAnthropic
      } else {
        transformedBody = anthropicToOpenaiResponses(anthropicReq)
        upstreamUrl = resolveProviderRequestUrl(base, '/v1/responses', baseUrlMode)
        transformStream = openaiResponsesStreamToAnthropic
      }

      // Call upstream with transformed request
      const response = await fetch(upstreamUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(transformedBody),
        signal: AbortSignal.timeout(30000),
      })

      if (!response.ok) {
        const latencyMs = Date.now() - start
        const errText = await response.text().catch(() => '')
        return { success: false, latencyMs, modelUsed: modelId, httpStatus: response.status,
          error: `Upstream HTTP ${response.status}: ${errText.slice(0, 200)}`,
          requestUrl: redactUrl(upstreamUrl) }
      }

      const latencyMs = Date.now() - start

      if (!response.body) {
        return { success: false, latencyMs, modelUsed: modelId,
          error: 'Upstream returned no stream body' }
      }

      const streamValid = await validateTransformedStream(
        transformStream(response.body, modelId),
        AbortSignal.timeout(30000),
      )
      if (!streamValid.ok) {
        return { success: false, latencyMs, modelUsed: modelId, httpStatus: response.status,
          error: streamValid.error,
          requestUrl: redactUrl(upstreamUrl) }
      }

      return { success: true, latencyMs, modelUsed: modelId, httpStatus: response.status, requestUrl: redactUrl(upstreamUrl) }
    } catch (err: unknown) {
      const latencyMs = Date.now() - start
      if (err instanceof DOMException && err.name === 'TimeoutError') {
        return { success: false, latencyMs, error: 'Proxy pipeline timed out (30s)', modelUsed: modelId }
      }
      return { success: false, latencyMs, error: err instanceof Error ? err.message : String(err), modelUsed: modelId }
    }
  }
}

// ─── Helpers ───────────────────────────────────────────────

function buildDirectTestRequest(
  base: string,
  apiKey: string,
  modelId: string,
  format: ApiFormat,
  baseUrlMode: 'base' | 'endpoint' = 'base',
): { url: string; headers: Record<string, string>; body: Record<string, unknown> } {
  const prompt = 'Say "ok" and nothing else.'

  if (format === 'openai_chat') {
    return {
      url: resolveProviderRequestUrl(base, '/v1/chat/completions', baseUrlMode),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: { model: modelId, max_tokens: 16, messages: [{ role: 'user', content: prompt }] },
    }
  }
  if (format === 'openai_responses') {
    return {
      url: resolveProviderRequestUrl(base, '/v1/responses', baseUrlMode),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: {
        model: modelId,
        max_output_tokens: 16,
        input: [{
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: prompt }],
          status: 'completed',
        }],
      },
    }
  }
  // anthropic
  return {
    url: resolveProviderRequestUrl(base, '/v1/messages', baseUrlMode),
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: { model: modelId, max_tokens: 16, messages: [{ role: 'user', content: prompt }] },
  }
}

function normalizeModelMapping(models: SavedProvider['models']): SavedProvider['models'] {
  const main = models.main.trim()
  return {
    main,
    haiku: models.haiku.trim() || main,
    sonnet: models.sonnet.trim() || main,
    opus: models.opus.trim() || main,
  }
}

function resolveProviderRequestUrl(
  baseUrl: string,
  defaultPath: string,
  baseUrlMode: 'base' | 'endpoint' = 'base',
): string {
  if (baseUrlMode === 'endpoint') return baseUrl
  return appendPathIfMissing(baseUrl, defaultPath)
}

function appendPathIfMissing(baseUrl: string, defaultPath: string): string {
  const normalizedPath = defaultPath.replace(/^\/+/, '')
  return baseUrl.replace(/\/+$/, '').endsWith(`/${normalizedPath}`)
    ? baseUrl
    : `${baseUrl}${defaultPath}`
}

function redactUrl(value: string): string {
  try {
    const url = new URL(value)
    for (const key of [...url.searchParams.keys()]) {
      if (/key|token|secret|auth|password/i.test(key)) {
        url.searchParams.set(key, '***')
      }
    }
    return url.toString()
  } catch {
    return value.replace(/(key|token|secret|auth|password)=([^&\s]+)/gi, '$1=***')
  }
}

async function validateTransformedStream(
  stream: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let sawMessageStart = false
  let sawContentOrStop = false

  const abort = new Promise<{ ok: false; error: string }>((resolve) => {
    if (signal.aborted) {
      resolve({ ok: false, error: 'Proxy stream validation timed out' })
      return
    }
    signal.addEventListener(
      'abort',
      () => resolve({ ok: false, error: 'Proxy stream validation timed out' }),
      { once: true },
    )
  })

  const read = (async (): Promise<{ ok: true } | { ok: false; error: string }> => {
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break

        buffer += decoder.decode(value, { stream: true })
        const frames = buffer.split(/\r?\n\r?\n/)
        buffer = frames.pop() ?? ''

        for (const frame of frames) {
          const event = parseSseEventName(frame)
          if (event === 'message_start') sawMessageStart = true
          if (
            event === 'content_block_start' ||
            event === 'content_block_delta' ||
            event === 'message_stop'
          ) {
            sawContentOrStop = true
          }
        }
      }

      const tailEvent = parseSseEventName(buffer)
      if (tailEvent === 'message_start') sawMessageStart = true
      if (
        tailEvent === 'content_block_start' ||
        tailEvent === 'content_block_delta' ||
        tailEvent === 'message_stop'
      ) {
        sawContentOrStop = true
      }

      if (!sawMessageStart) return { ok: false, error: 'Proxy stream transform did not emit message_start' }
      if (!sawContentOrStop) return { ok: false, error: 'Proxy stream transform emitted no content or stop event' }
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    } finally {
      reader.releaseLock()
    }
  })()

  return Promise.race([read, abort])
}

function parseSseEventName(frame: string): string {
  for (const rawLine of frame.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.startsWith('event:')) return line.slice('event:'.length).trim()
  }
  return ''
}

function isLocalLlamaProvider(provider: SavedProvider): boolean {
  return provider.presetId === LOCAL_LLAMA_PRESET_ID
}

function modelMappingFor(modelAlias: string): SavedProvider['models'] {
  return {
    main: modelAlias,
    haiku: modelAlias,
    sonnet: modelAlias,
    opus: modelAlias,
  }
}

function hasProviderChanged(current: SavedProvider, next: SavedProvider): boolean {
  return (
    current.baseUrl !== next.baseUrl ||
    current.apiFormat !== next.apiFormat ||
    current.models.main !== next.models.main ||
    current.models.haiku !== next.models.haiku ||
    current.models.sonnet !== next.models.sonnet ||
    current.models.opus !== next.models.opus
  )
}

async function fetchRunningLlamaModel(baseUrl: string): Promise<string | undefined> {
  try {
    const response = await fetch(`${trimTrailingSlash(baseUrl)}/v1/models`, {
      signal: AbortSignal.timeout(LOCAL_LLAMA_MODEL_FETCH_TIMEOUT_MS),
    })
    if (!response.ok) return undefined

    const body = await response.json() as Record<string, unknown>
    const data = Array.isArray(body.data) ? body.data : []
    const firstDataModel = data[0]
    if (firstDataModel && typeof firstDataModel === 'object') {
      const id = (firstDataModel as Record<string, unknown>).id
      if (typeof id === 'string' && id.trim()) return id.trim()
    }

    const models = Array.isArray(body.models) ? body.models : []
    const firstModel = models[0]
    if (firstModel && typeof firstModel === 'object') {
      const value =
        (firstModel as Record<string, unknown>).model ||
        (firstModel as Record<string, unknown>).name ||
        (firstModel as Record<string, unknown>).id
      if (typeof value === 'string' && value.trim()) return value.trim()
    }
  } catch {
    // The env alias remains the source of truth when the server is not reachable.
  }
  return undefined
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '')
}

function validateResponseBody(
  body: Record<string, unknown> | null,
  format: ApiFormat,
): { ok: true; model?: string } | { ok: false; error: string } {
  if (!body) return { ok: false, error: 'Empty response — not a valid API endpoint' }
  if (body.error && typeof body.error === 'object') {
    return { ok: false, error: ((body.error as Record<string, unknown>).message as string) || 'Error in response body' }
  }

  if (format === 'openai_chat') {
    if (!Array.isArray(body.choices) || body.choices.length === 0) {
      return { ok: false, error: 'Response missing choices — not a valid Chat Completions endpoint' }
    }
    return { ok: true, model: (body.model as string) || undefined }
  }
  if (format === 'openai_responses') {
    if (!Array.isArray(body.output)) {
      return { ok: false, error: 'Response missing output — not a valid Responses API endpoint' }
    }
    return { ok: true, model: (body.model as string) || undefined }
  }
  // anthropic
  if (body.type !== 'message' || !Array.isArray(body.content)) {
    return { ok: false, error: 'Not a valid Anthropic Messages endpoint' }
  }
  return { ok: true, model: (body.model as string) || undefined }
}

