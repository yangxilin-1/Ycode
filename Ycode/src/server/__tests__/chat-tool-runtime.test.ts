import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { handleDocumentsApi } from '../api/documents.js'
import { ChatToolRuntime } from '../runtime/ChatToolRuntime.js'

const testDataDir = path.join(process.cwd(), '.ycode-test-data')
const testAppRootDir = path.join(process.cwd(), '.ycode-test-app-root')

beforeEach(async () => {
  process.env.YCODE_DATA_DIR = testDataDir
  process.env.YCODE_APP_ROOT = testAppRootDir
  await fs.rm(testDataDir, { recursive: true, force: true }).catch(() => undefined)
  await fs.rm(testAppRootDir, { recursive: true, force: true }).catch(() => undefined)
})

afterEach(async () => {
  await fs.rm(testDataDir, { recursive: true, force: true }).catch(() => undefined)
  await fs.rm(testAppRootDir, { recursive: true, force: true }).catch(() => undefined)
  delete process.env.YCODE_DATA_DIR
  delete process.env.YCODE_APP_ROOT
})

describe('ChatToolRuntime', () => {
  test('registers conversation tools without project filesystem access by default', () => {
    const runtime = new ChatToolRuntime()
    const definitions = runtime.getDefinitions()
    const names = definitions.map((tool) => tool.name).sort()

    expect(names).toEqual(expect.arrayContaining([
      'calculate',
      'get_current_time',
      'get_weather',
      'web_fetch',
      'web_search',
      'write_document',
    ]))
    expect(names).not.toContain('request_access')
    expect(names).not.toContain('screenshot')
    expect(names).not.toContain('type')
    expect(names).not.toContain('read_file')
    expect(names).not.toContain('write_file')
    expect(names).not.toContain('apply_patch')
    expect(names).not.toContain('run_command')
    expect(runtime.getRisk('get_weather')).toBe('external')
    expect(runtime.getRisk('web_search')).toBe('external')
    expect(runtime.getRisk('calculate')).toBe('read')
    expect(runtime.getRisk('write_document')).toBe('read')
    expect(runtime.getRisk('request_access')).toBe('read')
  })

  test('exposes Computer Use tools only when explicitly requested', () => {
    const runtime = new ChatToolRuntime()
    const names = runtime.getDefinitions({ includeComputerUse: true }).map((tool) => tool.name)

    expect(names).toEqual(expect.arrayContaining([
      'request_access',
      'screenshot',
      'type',
    ]))
  })

  test('evaluates arithmetic without shell access', async () => {
    const runtime = new ChatToolRuntime()
    const result = await runtime.execute(
      'calculate',
      { expression: '(2 + 3) ^ 2 + 4 / 2' },
      {
        sessionId: 'chat-session',
        signal: new AbortController().signal,
      },
    )

    expect(result.isError).toBeUndefined()
    expect(result.content).toBe('(2 + 3) ^ 2 + 4 / 2 = 27')
    expect(result.metadata).toMatchObject({
      summary: '27',
    })
    expect(result.metadata?.durationMs).toBeGreaterThanOrEqual(0)
  })

  test('reports invalid arithmetic as a tool error', async () => {
    const runtime = new ChatToolRuntime()
    const result = await runtime.execute(
      'calculate',
      { expression: '2 + process.exit()' },
      {
        sessionId: 'chat-session',
        signal: new AbortController().signal,
      },
    )

    expect(result.isError).toBe(true)
    expect(result.content).toContain('Unsupported character')
  })

  test('generates styled Word documents without Computer Use', async () => {
    const runtime = new ChatToolRuntime()
    const result = await runtime.execute(
      'write_document',
      {
        title: '夏天作文',
        document_type: 'essay',
        content: [
          '夏天的清晨，阳光穿过薄雾，整个世界被染上温暖的金黄色。',
          '',
          '夏天的雨，来得急，去得快。雨后空气格外清新。',
        ].join('\n'),
      },
      {
        sessionId: 'chat-session',
        signal: new AbortController().signal,
      },
    )

    expect(result.isError).toBeUndefined()
    expect(result.content).toContain('已生成 Word 文档')
    expect(result.metadata?.document?.fileName).toBe('夏天作文.docx')
    expect(result.metadata?.document?.mediaType).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    expect(result.metadata?.document?.filePath).toContain(path.join(testAppRootDir, 'Ycode Documents'))
    expect(result.metadata?.document?.filePath).toContain('夏天作文.docx')
    expect(result.metadata?.document?.previewUrl).toContain('/preview')
    expect(result.metadata?.document?.bytes).toBeGreaterThan(1000)
    expect(result.metadata?.outputFile).toBe(result.metadata?.document?.filePath)

    const document = result.metadata?.document
    expect(document).toBeTruthy()
    if (!document) return

    const previewResponse = await handleDocumentsApi(
      new Request(`http://127.0.0.1:3456${document.previewUrl}`),
      new URL(`http://127.0.0.1:3456${document.previewUrl}`),
      ['api', 'documents', document.id, 'preview'],
    )
    expect(previewResponse.status).toBe(200)
    const previewBody = await previewResponse.json()
    expect(previewBody.document.id).toBe(document.id)

    const directPreviewResponse = await handleDocumentsApi(
      new Request(`http://127.0.0.1:3456/api/documents/${document.id}`),
      new URL(`http://127.0.0.1:3456/api/documents/${document.id}`),
      ['api', 'documents', document.id],
    )
    expect(directPreviewResponse.status).toBe(200)

    const savedPath = path.join(testDataDir, 'saved-documents', document.fileName)
    const saveResponse = await handleDocumentsApi(
      new Request(`http://127.0.0.1:3456/api/documents/${document.id}/save`, {
        method: 'POST',
        body: JSON.stringify({ path: savedPath }),
      }),
      new URL(`http://127.0.0.1:3456/api/documents/${document.id}/save`),
      ['api', 'documents', document.id, 'save'],
    )
    expect(saveResponse.status).toBe(200)
    expect(await fs.stat(savedPath).then((stat) => stat.size)).toBeGreaterThan(1000)

    const currentDocumentsDir = path.dirname(document.filePath)
    const legacyDocumentsDir = path.join(testDataDir, 'documents')
    await fs.mkdir(legacyDocumentsDir, { recursive: true })
    const metadata = JSON.parse(await fs.readFile(path.join(currentDocumentsDir, `${document.id}.json`), 'utf-8'))
    const preview = JSON.parse(await fs.readFile(path.join(currentDocumentsDir, `${document.id}.preview.json`), 'utf-8'))
    metadata.filePath = path.join(legacyDocumentsDir, `${document.id}.docx`)
    preview.document.filePath = metadata.filePath
    await fs.copyFile(document.filePath, metadata.filePath)
    await fs.writeFile(path.join(legacyDocumentsDir, `${document.id}.json`), JSON.stringify(metadata, null, 2), 'utf-8')
    await fs.writeFile(path.join(legacyDocumentsDir, `${document.id}.preview.json`), JSON.stringify(preview, null, 2), 'utf-8')
    await fs.rm(currentDocumentsDir, { recursive: true, force: true })

    const legacyPreviewResponse = await handleDocumentsApi(
      new Request(`http://127.0.0.1:3456${document.previewUrl}`),
      new URL(`http://127.0.0.1:3456${document.previewUrl}`),
      ['api', 'documents', document.id, 'preview'],
    )
    expect(legacyPreviewResponse.status).toBe(200)
  })
})
