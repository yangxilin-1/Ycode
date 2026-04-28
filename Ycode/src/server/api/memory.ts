/**
 * Desktop Memory REST API
 *
 * GET /api/memory?projectRoot=...
 * PUT /api/memory/file
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { getDesktopConfigDir } from '../utils/paths.js'
import { ApiError, errorResponse } from '../middleware/errorHandler.js'

type MemoryType = 'User' | 'Project' | 'Local'

type MemoryFileItem = {
  path: string
  type: MemoryType
  content: string
  exists: boolean
  editable: boolean
}

type MemoryFileDefinition = {
  path: string
  type: MemoryType
  editable: boolean
}

export async function handleMemoryApi(
  req: Request,
  url: URL,
  segments: string[],
): Promise<Response> {
  try {
    const sub = segments[2]
    if (!sub) {
      if (req.method !== 'GET') throw methodNotAllowed(req.method)
      return Response.json({
        files: await listMemoryFiles(projectRootFromUnknown(url.searchParams.get('projectRoot'))),
      })
    }

    if (sub === 'file') {
      if (req.method !== 'PUT') throw methodNotAllowed(req.method)
      return await updateMemoryFile(req)
    }

    throw ApiError.notFound(`Unknown memory endpoint: ${sub}`)
  } catch (error) {
    return errorResponse(error)
  }
}

async function listMemoryFiles(projectRoot?: string): Promise<MemoryFileItem[]> {
  const definitions = getMemoryFileDefinitions(projectRoot)
  const files = await Promise.all(definitions.map(readMemoryFile))

  return files.sort((a, b) =>
    memoryTypeRank(a.type) === memoryTypeRank(b.type)
      ? a.path.localeCompare(b.path)
      : memoryTypeRank(a.type) - memoryTypeRank(b.type),
  )
}

async function updateMemoryFile(req: Request): Promise<Response> {
  const body = await parseJsonBody(req)
  const path = stringField(body, 'path')
  const projectRoot = projectRootFromUnknown(body.projectRoot)
  const content = typeof body.content === 'string' ? body.content : null
  if (content === null) {
    throw ApiError.badRequest('Missing or invalid "content" in request body')
  }

  const files = await listMemoryFiles(projectRoot)
  const file = files.find((item) => normalizePath(item.path) === normalizePath(path))
  if (!file) {
    throw ApiError.badRequest('Path is not a known desktop memory file')
  }
  if (!file.editable) {
    throw ApiError.badRequest('This memory file is read-only from desktop')
  }

  await mkdir(dirname(file.path), { recursive: true })
  await writeFile(file.path, content, 'utf8')

  return Response.json({
    ok: true,
    file: {
      ...file,
      content,
      exists: true,
    },
  })
}

function getMemoryFileDefinitions(projectRoot?: string): MemoryFileDefinition[] {
  const files: MemoryFileDefinition[] = [{
    type: 'User',
    path: join(getDesktopConfigDir(), 'memory', 'YCODE.md'),
    editable: true,
  }]

  if (projectRoot) {
    files.push(
      {
        type: 'Project',
        path: join(projectRoot, '.ycode', 'YCODE.md'),
        editable: true,
      },
      {
        type: 'Local',
        path: join(projectRoot, '.ycode', 'YCODE.local.md'),
        editable: true,
      },
    )
  }

  return files
}

async function readMemoryFile(file: MemoryFileDefinition): Promise<MemoryFileItem> {
  try {
    return {
      ...file,
      content: await readFile(file.path, 'utf8'),
      exists: true,
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return {
      ...file,
      content: '',
      exists: false,
    }
  }
}

function normalizePath(path: string): string {
  return resolve(path).toLowerCase()
}

function memoryTypeRank(type: MemoryType): number {
  switch (type) {
    case 'User':
      return 0
    case 'Project':
      return 1
    case 'Local':
      return 2
  }
}

function projectRootFromUnknown(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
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
  return value
}

function methodNotAllowed(method: string): ApiError {
  return new ApiError(405, `Method ${method} not allowed`, 'METHOD_NOT_ALLOWED')
}
