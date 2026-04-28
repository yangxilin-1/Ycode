/**
 * Desktop MCP REST API
 *
 * GET    /api/mcp?projectRoot=...
 * POST   /api/mcp
 * PUT    /api/mcp/:name/enabled
 * DELETE /api/mcp/:name?scope=user|project|local&projectRoot=...
 */

import { SettingsService } from '../services/settingsService.js'
import { ApiError, errorResponse } from '../middleware/errorHandler.js'

type McpScope = 'user' | 'project' | 'local'
type McpServerConfig = Record<string, unknown> & {
  type?: string
  command?: string
  args?: unknown
  env?: unknown
  cwd?: unknown
  url?: unknown
  headers?: unknown
  headersHelper?: unknown
  disabled?: unknown
  enabled?: unknown
}

const WRITABLE_SCOPES: McpScope[] = ['user', 'project', 'local']
const settingsService = new SettingsService()

export async function handleMcpApi(
  req: Request,
  url: URL,
  segments: string[],
): Promise<Response> {
  try {
    const name = segments[2] ? decodeURIComponent(segments[2]) : undefined
    const action = segments[3]

    if (!name) {
      if (req.method === 'GET') return await listMcpServers(url)
      if (req.method === 'POST') return await createMcpServer(req)
      throw methodNotAllowed(req.method)
    }

    if (action === 'enabled') {
      if (req.method !== 'PUT') throw methodNotAllowed(req.method)
      return await setMcpEnabled(req, name)
    }

    if (req.method === 'DELETE') {
      return await deleteMcpServer(name, url)
    }

    throw ApiError.notFound(`Unknown MCP endpoint: ${segments.slice(2).join('/')}`)
  } catch (error) {
    return errorResponse(error)
  }
}

async function listMcpServers(url: URL): Promise<Response> {
  const projectRoot = projectRootFromUnknown(url.searchParams.get('projectRoot'))
  const sources = await readScopedSettings(projectRoot)
  const servers = sources
    .flatMap(({ scope, settings }) => Object.entries(extractMcpServers(settings))
      .map(([name, config]) => toMcpServerItem(name, scope, config)))
    .sort((a, b) =>
      a.scope === b.scope
        ? a.name.localeCompare(b.name)
        : scopeRank(a.scope) - scopeRank(b.scope),
    )

  return Response.json({ servers, errors: [] })
}

async function createMcpServer(req: Request): Promise<Response> {
  const body = await parseJsonBody(req)
  const name = stringField(body, 'name')
  const scope = parseWritableScope(body.scope ?? 'user')
  const projectRoot = projectRootFromUnknown(body.projectRoot)
  const config = buildMcpConfig(body)
  const servers = await getScopeMcpServers(scope, projectRoot)

  servers[name] = config
  await updateScopeMcpServers(scope, servers, projectRoot)
  return Response.json({ ok: true })
}

async function setMcpEnabled(req: Request, name: string): Promise<Response> {
  const body = await parseJsonBody(req)
  if (typeof body.enabled !== 'boolean') {
    throw ApiError.badRequest('Missing or invalid "enabled" in request body')
  }

  const projectRoot = projectRootFromUnknown(body.projectRoot)
  const scope = body.scope === undefined
    ? await findScopeForServer(name, projectRoot)
    : parseWritableScope(body.scope)
  if (!scope) throw ApiError.notFound(`MCP server not found: ${name}`)

  const servers = await getScopeMcpServers(scope, projectRoot)
  const current = servers[name]
  if (!current) throw ApiError.notFound(`MCP server not found in ${scope}: ${name}`)

  const next: McpServerConfig = {
    ...current,
    enabled: body.enabled,
  }
  if (body.enabled) {
    delete next.disabled
  } else {
    next.disabled = true
  }
  servers[name] = next
  await updateScopeMcpServers(scope, servers, projectRoot)

  return Response.json({ ok: true, name, scope, enabled: body.enabled })
}

async function deleteMcpServer(name: string, url: URL): Promise<Response> {
  const scope = parseWritableScope(url.searchParams.get('scope') ?? 'user')
  const projectRoot = projectRootFromUnknown(url.searchParams.get('projectRoot'))
  const servers = await getScopeMcpServers(scope, projectRoot)

  delete servers[name]
  await updateScopeMcpServers(scope, servers, projectRoot)
  return Response.json({ ok: true })
}

async function readScopedSettings(projectRoot?: string): Promise<Array<{
  scope: McpScope
  settings: Record<string, unknown>
}>> {
  const sources: Array<{ scope: McpScope; settings: Record<string, unknown> }> = [{
    scope: 'user',
    settings: await settingsService.getUserSettings(),
  }]

  if (projectRoot) {
    const [project, local] = await Promise.all([
      settingsService.getProjectSettings(projectRoot).catch(() => ({})),
      settingsService.getLocalSettings(projectRoot).catch(() => ({})),
    ])
    sources.push(
      { scope: 'project', settings: project },
      { scope: 'local', settings: local },
    )
  }

  return sources
}

async function getScopeMcpServers(
  scope: McpScope,
  projectRoot?: string,
): Promise<Record<string, McpServerConfig>> {
  const settings = await getScopeSettings(scope, projectRoot)
  return { ...extractMcpServers(settings) }
}

async function getScopeSettings(
  scope: McpScope,
  projectRoot?: string,
): Promise<Record<string, unknown>> {
  switch (scope) {
    case 'user':
      return settingsService.getUserSettings()
    case 'project':
      requireProjectRoot(projectRoot, scope)
      return settingsService.getProjectSettings(projectRoot)
    case 'local':
      requireProjectRoot(projectRoot, scope)
      return settingsService.getLocalSettings(projectRoot)
  }
}

async function updateScopeMcpServers(
  scope: McpScope,
  servers: Record<string, McpServerConfig>,
  projectRoot?: string,
): Promise<void> {
  switch (scope) {
    case 'user':
      await settingsService.updateUserSettings({ mcpServers: servers })
      return
    case 'project':
      requireProjectRoot(projectRoot, scope)
      await settingsService.updateProjectSettings({ mcpServers: servers }, projectRoot)
      return
    case 'local':
      requireProjectRoot(projectRoot, scope)
      await settingsService.updateLocalSettings({ mcpServers: servers }, projectRoot)
      return
  }
}

async function findScopeForServer(
  name: string,
  projectRoot?: string,
): Promise<McpScope | null> {
  const sources = await readScopedSettings(projectRoot)
  for (const scope of ['local', 'project', 'user'] as McpScope[]) {
    const source = sources.find((entry) => entry.scope === scope)
    if (source && extractMcpServers(source.settings)[name]) return scope
  }
  return null
}

function extractMcpServers(settings: Record<string, unknown>): Record<string, McpServerConfig> {
  const servers = settings.mcpServers
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return {}

  const result: Record<string, McpServerConfig> = {}
  for (const [name, value] of Object.entries(servers)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    result[name] = value as McpServerConfig
  }
  return result
}

function toMcpServerItem(name: string, scope: McpScope, config: McpServerConfig) {
  return {
    name,
    scope,
    enabled: config.disabled !== true && config.enabled !== false,
    editable: true,
    transport: getTransport(config),
    config: sanitizeMcpConfig(config),
  }
}

function getTransport(config: McpServerConfig): string {
  if (typeof config.type === 'string' && config.type.trim()) return config.type
  if (typeof config.command === 'string') return 'stdio'
  if (typeof config.url === 'string') return 'http'
  return 'sdk'
}

function sanitizeMcpConfig(config: McpServerConfig): Record<string, unknown> {
  const item: Record<string, unknown> = { type: getTransport(config) }

  if (typeof config.command === 'string') {
    item.command = config.command
    item.args = Array.isArray(config.args) ? config.args : []
    const envKeys = objectKeys(config.env)
    if (envKeys.length > 0) item.envKeys = envKeys
  }
  if (typeof config.url === 'string') {
    item.url = config.url
  }
  const headerKeys = objectKeys(config.headers)
  if (headerKeys.length > 0) {
    item.headerKeys = headerKeys
  }
  if (typeof config.headersHelper === 'string') {
    item.headersHelper = config.headersHelper
  }

  return item
}

function buildMcpConfig(body: Record<string, unknown>): McpServerConfig {
  if (body.config && typeof body.config === 'object' && !Array.isArray(body.config)) {
    return body.config as McpServerConfig
  }

  const transport = stringField(body, 'transport')
  if (transport === 'stdio') {
    return {
      type: 'stdio',
      command: stringField(body, 'command'),
      args: stringArrayField(body.args),
      env: stringRecordField(body.env),
    }
  }

  if (transport === 'http' || transport === 'sse' || transport === 'ws') {
    return {
      type: transport,
      url: stringField(body, 'url'),
      headers: stringRecordField(body.headers),
    }
  }

  throw ApiError.badRequest(`Unsupported MCP transport: ${transport}`)
}

function parseWritableScope(value: unknown): McpScope {
  if (typeof value !== 'string' || !WRITABLE_SCOPES.includes(value as McpScope)) {
    throw ApiError.badRequest('Scope must be one of: user, project, local')
  }
  return value as McpScope
}

function projectRootFromUnknown(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function requireProjectRoot(projectRoot: string | undefined, scope: McpScope): asserts projectRoot is string {
  if (!projectRoot) {
    throw ApiError.badRequest(`Project root is required for ${scope} MCP settings`)
  }
}

async function parseJsonBody(req: Request): Promise<Record<string, unknown>> {
  try {
    const value = await req.json()
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Expected object')
    }
    return value as Record<string, unknown>
  } catch {
    throw ApiError.badRequest('Invalid JSON body')
  }
}

function stringField(body: Record<string, unknown>, key: string): string {
  const value = body[key]
  if (typeof value !== 'string' || !value.trim()) {
    throw ApiError.badRequest(`Missing or invalid "${key}" in request body`)
  }
  return value.trim()
}

function stringArrayField(value: unknown): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw ApiError.badRequest('"args" must be an array of strings')
  }
  return value
}

function stringRecordField(value: unknown): Record<string, string> | undefined {
  if (value === undefined || value === null) return undefined
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw ApiError.badRequest('Expected a string record')
  }

  const record: Record<string, string> = {}
  for (const [key, val] of Object.entries(value)) {
    if (typeof val !== 'string') {
      throw ApiError.badRequest(`Expected string value for "${key}"`)
    }
    record[key] = val
  }
  return Object.keys(record).length > 0 ? record : undefined
}

function objectKeys(value: unknown): string[] {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.keys(value)
    : []
}

function scopeRank(scope: McpScope): number {
  switch (scope) {
    case 'user':
      return 0
    case 'project':
      return 1
    case 'local':
      return 2
  }
}

function methodNotAllowed(method: string): ApiError {
  return new ApiError(405, `Method ${method} not allowed`, 'METHOD_NOT_ALLOWED')
}
