import { api, getBaseUrl } from './client'
import type { DocumentArtifactMetadata, DocumentArtifactPreview } from '../types/chat'

export type CreateDocumentPayload = {
  title: string
  content: string
  documentType?: string
  sourceFormat?: 'html' | 'markdown' | 'plain'
}

export type DocumentActionResponse = {
  ok: boolean
  path: string
  error?: string
}

export const documentsApi = {
  create(payload: CreateDocumentPayload) {
    return api.post<{ document: DocumentArtifactMetadata }>(
      '/api/documents',
      payload,
      { timeout: 30_000 },
    )
  },

  fileUrl(document: DocumentArtifactMetadata) {
    return `${getBaseUrl()}${documentRoute(document, 'file')}`
  },

  preview(document: DocumentArtifactMetadata) {
    return api.get<DocumentArtifactPreview>(
      documentRoute(document, 'preview'),
      { timeout: 10_000 },
    )
  },

  open(document: DocumentArtifactMetadata) {
    return api.post<DocumentActionResponse>(
      documentRoute(document, 'open'),
      {},
      { timeout: 8_000 },
    )
  },

  reveal(document: DocumentArtifactMetadata) {
    return api.post<DocumentActionResponse>(
      documentRoute(document, 'reveal'),
      {},
      { timeout: 8_000 },
    )
  },

  save(document: DocumentArtifactMetadata, path: string) {
    return api.post<DocumentActionResponse>(
      documentRoute(document, 'save'),
      { path },
      { timeout: 30_000 },
    )
  },
}

function documentRoute(document: DocumentArtifactMetadata, action: 'file' | 'preview' | 'open' | 'reveal' | 'save'): string {
  return `/api/documents/${encodeURIComponent(document.id)}/${action}`
}
