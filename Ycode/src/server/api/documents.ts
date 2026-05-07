import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { ApiError, errorResponse } from '../middleware/errorHandler.js'
import {
  documentArtifactService,
  type DocumentArtifactInput,
} from '../services/documentArtifactService.js'

export async function handleDocumentsApi(
  req: Request,
  _url: URL,
  segments: string[],
): Promise<Response> {
  try {
    const documentId = segments[2]
    const action = segments[3]

    if (!documentId) {
      if (req.method !== 'POST') {
        return Response.json(
          { error: 'METHOD_NOT_ALLOWED', message: `Method ${req.method} not allowed` },
          { status: 405 },
        )
      }
      return await createDocument(req)
    }

    if (!action && req.method === 'GET') {
      return await previewDocument(documentId)
    }

    if (action === 'file' && req.method === 'GET') {
      return await downloadDocument(documentId)
    }

    if (action === 'preview' && req.method === 'GET') {
      return await previewDocument(documentId)
    }

    if (action === 'open' && req.method === 'POST') {
      return await openDocument(documentId)
    }

    if (action === 'save' && req.method === 'POST') {
      return await saveDocument(req, documentId)
    }

    if (action === 'reveal' && req.method === 'POST') {
      return await revealDocument(documentId)
    }

    return Response.json(
      { error: 'NOT_FOUND', message: 'Unknown document route' },
      { status: 404 },
    )
  } catch (error) {
    return errorResponse(error)
  }
}

async function createDocument(req: Request): Promise<Response> {
  let body: DocumentArtifactInput
  try {
    body = (await req.json()) as DocumentArtifactInput
  } catch {
    throw ApiError.badRequest('Invalid JSON body')
  }

  if (!body.title || typeof body.title !== 'string') {
    throw ApiError.badRequest('title is required')
  }
  if (!body.content || typeof body.content !== 'string') {
    throw ApiError.badRequest('content is required')
  }

  const sourceFormat = body.sourceFormat === 'html' || body.sourceFormat === 'markdown' || body.sourceFormat === 'plain'
    ? body.sourceFormat
    : undefined
  const document = await documentArtifactService.create({
    title: body.title,
    content: body.content,
    documentType: typeof body.documentType === 'string' ? body.documentType : undefined,
    sourceFormat,
  })
  return Response.json({ document }, { status: 201 })
}

async function previewDocument(documentId: string): Promise<Response> {
  const preview = await documentArtifactService.preview(documentId)
  if (!preview) {
    throw ApiError.notFound(`Document not found: ${documentId}`)
  }
  return Response.json(preview)
}

async function downloadDocument(documentId: string): Promise<Response> {
  const document = await requireDocument(documentId)
  const stat = await fs.stat(document.filePath).catch(() => null)
  if (!stat?.isFile()) {
    throw ApiError.notFound('Document file not found')
  }

  return new Response(Bun.file(document.filePath), {
    headers: {
      'Content-Type': document.mediaType,
      'Content-Length': String(stat.size),
      'Content-Disposition': contentDispositionAttachment(document.fileName),
      'Cache-Control': 'private, no-store',
    },
  })
}

async function openDocument(documentId: string): Promise<Response> {
  const document = await requireDocument(documentId)
  await fs.stat(document.filePath)
  const opened = openPath(document.filePath, false)
  if (!opened.ok) {
    return Response.json(
      { ok: false, path: document.filePath, error: opened.error || 'Unable to open document' },
      { status: 500 },
    )
  }
  return Response.json({ ok: true, path: document.filePath })
}

async function saveDocument(req: Request, documentId: string): Promise<Response> {
  const document = await requireDocument(documentId)
  await fs.stat(document.filePath)
  const body = await req.json().catch(() => ({})) as { path?: unknown }
  const targetPath = typeof body.path === 'string' ? body.path.trim() : ''
  if (!targetPath) {
    throw ApiError.badRequest('path is required')
  }
  if (path.basename(targetPath).includes('\0')) {
    throw ApiError.badRequest('invalid path')
  }

  const parent = path.dirname(targetPath)
  await fs.mkdir(parent, { recursive: true })
  await fs.copyFile(document.filePath, targetPath)
  return Response.json({ ok: true, path: targetPath })
}

async function revealDocument(documentId: string): Promise<Response> {
  const document = await requireDocument(documentId)
  await fs.stat(document.filePath)
  const opened = openPath(document.filePath, true)
  if (!opened.ok) {
    return Response.json(
      { ok: false, path: document.filePath, error: opened.error || 'Unable to reveal document' },
      { status: 500 },
    )
  }
  return Response.json({ ok: true, path: document.filePath })
}

async function requireDocument(documentId: string) {
  const document = await documentArtifactService.get(documentId)
  if (!document) {
    throw ApiError.notFound(`Document not found: ${documentId}`)
  }
  return document
}

function openPath(target: string, reveal: boolean): { ok: boolean; error?: string } {
  try {
    if (process.platform === 'win32' && reveal) {
      const resolved = path.resolve(target)
      Bun.spawn([
        'cmd.exe',
        '/d',
        '/s',
        '/c',
        `explorer.exe /select,"${resolved}"`,
      ], {
        stdout: 'ignore',
        stderr: 'ignore',
      })
      return { ok: true }
    }

    const command = process.platform === 'win32'
      ? 'explorer.exe'
      : process.platform === 'darwin'
        ? 'open'
        : 'xdg-open'
    const args = process.platform === 'win32'
      ? reveal
        ? [`/select,"${path.resolve(target)}"`]
        : [target]
      : process.platform === 'darwin'
        ? reveal
          ? ['-R', target]
          : [target]
        : [reveal ? path.dirname(target) : target]

    Bun.spawn([command, ...args], {
      stdout: 'ignore',
      stderr: 'ignore',
    })
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

function contentDispositionAttachment(fileName: string): string {
  const fallback = fileName.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_') || 'document.docx'
  const encoded = encodeURIComponent(fileName).replace(/['()]/g, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  )
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`
}
