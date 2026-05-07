import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { getDocumentArtifactCandidateDirs, getDocumentArtifactsDir } from '../utils/paths.js'

export type DocumentArtifactInput = {
  title: string
  content: string
  documentType?: string
  sourceFormat?: 'html' | 'markdown' | 'plain'
}

export type DocumentArtifact = {
  id: string
  title: string
  documentType: string
  fileName: string
  filePath: string
  mediaType: string
  contentUrl: string
  previewUrl: string
  openUrl: string
  revealUrl: string
  bytes: number
  charCount: number
  previewText: string
  createdAt: string
}

export type DocumentPreviewBlock =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'quote'; text: string }
  | { kind: 'list_item'; ordered: boolean; index: number; text: string }
  | { kind: 'table'; rows: string[][]; headerRows: number }

export type DocumentArtifactPreview = {
  document: DocumentArtifact
  blocks: DocumentPreviewBlock[]
  plainText: string
}

type DocumentBlock =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'quote'; text: string }
  | { kind: 'list_item'; ordered: boolean; index: number; text: string }
  | { kind: 'table'; rows: string[][]; headerRows: number }

type ZipEntry = {
  name: string
  data: Buffer
  crc: number
  modTime: number
  modDate: number
  localHeaderOffset: number
}

const DOCX_MEDIA_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const MAX_DOCUMENT_CHARS = 250_000

export class DocumentArtifactService {
  async create(input: DocumentArtifactInput): Promise<DocumentArtifact> {
    const title = normalizeWhitespace(input.title) || 'document'
    const content = String(input.content || '').trim()
    if (!content) {
      throw new Error('content is required')
    }
    if (content.length > MAX_DOCUMENT_CHARS) {
      throw new Error(`content is too large; maximum is ${MAX_DOCUMENT_CHARS} characters`)
    }

    const documentType = normalizeWhitespace(input.documentType || 'other') || 'other'
    const blocks = contentToBlocks(content, input.sourceFormat)
    const docx = buildDocx({
      title,
      documentType,
      blocks,
      plainText: blocksToPlainText(blocks),
    })

    const id = crypto.randomUUID()
    const dir = await this.ensureDocumentsDir()
    const createdAt = new Date().toISOString()
    const fileName = `${slugifyFileName(title)}.docx`
    const filePath = await resolveAvailableDocumentPath(dir, fileName)
    const metadataPath = path.join(dir, `${id}.json`)
    const previewPath = path.join(dir, `${id}.preview.json`)
    await fs.writeFile(filePath, docx)

    const plainText = blocksToPlainText(blocks)
    const metadata: DocumentArtifact = {
      id,
      title,
      documentType,
      fileName,
      filePath,
      mediaType: DOCX_MEDIA_TYPE,
      contentUrl: `/api/documents/${id}/file`,
      previewUrl: `/api/documents/${id}/preview`,
      openUrl: `/api/documents/${id}/open`,
      revealUrl: `/api/documents/${id}/reveal`,
      bytes: docx.length,
      charCount: plainText.length,
      previewText: compactPreview(plainText),
      createdAt,
    }
    await fs.writeFile(metadataPath, JSON.stringify(metadata, null, 2), 'utf-8')
    await fs.writeFile(
      previewPath,
      JSON.stringify({
        document: metadata,
        blocks,
        plainText,
      } satisfies DocumentArtifactPreview, null, 2),
      'utf-8',
    )
    return metadata
  }

  async get(id: string): Promise<DocumentArtifact | null> {
    if (!isValidArtifactId(id)) return null
    for (const dir of getDocumentArtifactCandidateDirs()) {
      const metadataPath = path.join(dir, `${id}.json`)
      try {
        const raw = await fs.readFile(metadataPath, 'utf-8')
        const parsed = JSON.parse(raw) as DocumentArtifact
        if (!parsed.filePath || path.extname(parsed.filePath).toLowerCase() !== '.docx') {
          continue
        }
        return await this.normalizeStoredDocument(parsed)
      } catch {
        continue
      }
    }
    return null
  }

  async preview(id: string): Promise<DocumentArtifactPreview | null> {
    if (!isValidArtifactId(id)) return null
    for (const dir of getDocumentArtifactCandidateDirs()) {
      const previewPath = path.join(dir, `${id}.preview.json`)
      try {
        const raw = await fs.readFile(previewPath, 'utf-8')
        const parsed = JSON.parse(raw) as DocumentArtifactPreview
        if (!parsed.document || path.extname(parsed.document.filePath).toLowerCase() !== '.docx') {
          continue
        }
        const document = await this.normalizeStoredDocument(parsed.document)
        return { ...parsed, document }
      } catch {
        continue
      }
    }

    const document = await this.get(id)
    if (!document) return null
    return {
      document,
      blocks: [{ kind: 'paragraph', text: document.previewText }],
      plainText: document.previewText,
    }
  }

  private async ensureDocumentsDir(): Promise<string> {
    const dir = getDocumentArtifactsDir()
    await fs.mkdir(dir, { recursive: true })
    return dir
  }

  private async normalizeStoredDocument(document: DocumentArtifact): Promise<DocumentArtifact> {
    const currentDir = await this.ensureDocumentsDir()
    const targetFileName = sanitizeStoredFileName(document.fileName || `${document.id}.docx`)
    const currentPath = path.resolve(document.filePath)
    const preferredPath = path.resolve(path.join(currentDir, targetFileName))

    if (currentPath === preferredPath) {
      return document
    }

    const sourcePath = await resolveExistingDocumentPath(document)
    if (!sourcePath) return document
    const sourceResolved = path.resolve(sourcePath)
    const targetPath = sourceResolved === preferredPath
      ? preferredPath
      : await resolveAvailableDocumentPath(currentDir, targetFileName)

    if (sourceResolved !== path.resolve(targetPath)) {
      await fs.copyFile(sourcePath, targetPath)
    }

    const next: DocumentArtifact = {
      ...document,
      filePath: targetPath,
      fileName: path.basename(targetPath),
    }
    const metadataPath = path.join(currentDir, `${document.id}.json`)
    await fs.writeFile(metadataPath, JSON.stringify(next, null, 2), 'utf-8').catch(() => undefined)
    await this.rewritePreviewDocument(next).catch(() => undefined)
    return next
  }

  private async rewritePreviewDocument(document: DocumentArtifact): Promise<void> {
    const currentDir = await this.ensureDocumentsDir()
    const previewPath = path.join(currentDir, `${document.id}.preview.json`)
    let preview: DocumentArtifactPreview | null = null

    for (const dir of getDocumentArtifactCandidateDirs()) {
      const candidate = path.join(dir, `${document.id}.preview.json`)
      try {
        preview = JSON.parse(await fs.readFile(candidate, 'utf-8')) as DocumentArtifactPreview
        break
      } catch {
        continue
      }
    }

    if (!preview) return
    await fs.writeFile(
      previewPath,
      JSON.stringify({ ...preview, document }, null, 2),
      'utf-8',
    )
  }
}

export const documentArtifactService = new DocumentArtifactService()

function buildDocx(args: {
  title: string
  documentType: string
  blocks: DocumentBlock[]
  plainText: string
}): Buffer {
  const now = new Date().toISOString()
  const documentXml = buildDocumentXml(args)
  const files: Record<string, string> = {
    '[Content_Types].xml': buildContentTypesXml(),
    '_rels/.rels': buildRootRelsXml(),
    'docProps/core.xml': buildCorePropsXml(args.title, now),
    'docProps/app.xml': buildAppPropsXml(),
    'word/document.xml': documentXml,
    'word/styles.xml': buildStylesXml(),
    'word/settings.xml': buildSettingsXml(),
    'word/fontTable.xml': buildFontTableXml(),
    'word/webSettings.xml': buildWebSettingsXml(),
  }
  return createZip(files)
}

function buildDocumentXml(args: {
  title: string
  documentType: string
  blocks: DocumentBlock[]
  plainText: string
}): string {
  const body: string[] = []
  body.push(paragraphXml(args.title, 'DocTitle', { align: 'center' }))

  const typeLabel = documentTypeLabel(args.documentType)
  if (typeLabel) {
    body.push(paragraphXml(typeLabel, 'DocSubtitle', { align: 'center' }))
  }

  const hasHeadings = args.blocks.some((block) => block.kind === 'heading')
  args.blocks.forEach((block) => {
    switch (block.kind) {
      case 'heading':
        body.push(paragraphXml(block.text, `Heading${Math.min(Math.max(block.level, 1), 3)}`))
        break
      case 'quote':
        body.push(paragraphXml(block.text, 'DocQuote'))
        break
      case 'list_item':
        body.push(paragraphXml(`${block.ordered ? `${block.index}. ` : '• '}${block.text}`, 'DocList'))
        break
      case 'table':
        body.push(tableXml(block.rows, block.headerRows))
        break
      case 'paragraph':
      default:
        body.push(paragraphXml(block.text, hasHeadings ? 'DocBody' : 'EssayBody'))
        break
    }
  })

  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<w:document xmlns:wpc="http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:wp14="http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:w10="urn:schemas-microsoft-com:office:word" xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup" xmlns:wpi="http://schemas.microsoft.com/office/word/2010/wordprocessingInk" xmlns:wne="http://schemas.microsoft.com/office/word/2006/wordml" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" mc:Ignorable="w14 wp14">',
    '<w:body>',
    ...body,
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1296" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/><w:cols w:space="720"/><w:docGrid w:linePitch="360"/></w:sectPr>',
    '</w:body>',
    '</w:document>',
  ].join('')
}

function paragraphXml(
  text: string,
  styleId: string,
  options: { align?: 'left' | 'center' | 'right' } = {},
): string {
  const alignment = options.align ? `<w:jc w:val="${options.align}"/>` : ''
  return [
    '<w:p>',
    `<w:pPr><w:pStyle w:val="${escapeXmlAttr(styleId)}"/>${alignment}</w:pPr>`,
    textRunsXml(text),
    '</w:p>',
  ].join('')
}

function textRunsXml(text: string): string {
  const lines = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
  const parts: string[] = ['<w:r>']
  lines.forEach((line, index) => {
    if (index > 0) parts.push('<w:br/>')
    parts.push(`<w:t xml:space="preserve">${escapeXml(line)}</w:t>`)
  })
  parts.push('</w:r>')
  return parts.join('')
}

function tableXml(rows: string[][], headerRows: number): string {
  if (rows.length === 0) return ''
  const maxCols = Math.max(...rows.map((row) => row.length), 1)
  const colWidth = Math.floor(9000 / maxCols)
  const grid = Array.from({ length: maxCols }, () => `<w:gridCol w:w="${colWidth}"/>`).join('')
  const body = rows.map((row, rowIndex) => {
    const isHeader = rowIndex < headerRows
    const cells = Array.from({ length: maxCols }, (_, colIndex) => row[colIndex] ?? '').map((cell) => [
      '<w:tc>',
      `<w:tcPr><w:tcW w:w="${colWidth}" w:type="dxa"/><w:vAlign w:val="center"/>${isHeader ? '<w:shd w:val="clear" w:color="auto" w:fill="EAF5F7"/>' : ''}</w:tcPr>`,
      paragraphXml(cell, isHeader ? 'DocTableHeader' : 'DocTableText'),
      '</w:tc>',
    ].join('')).join('')
    return `<w:tr>${cells}</w:tr>`
  }).join('')

  return [
    '<w:tbl>',
    '<w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/><w:tblLook w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>',
    `<w:tblGrid>${grid}</w:tblGrid>`,
    body,
    '</w:tbl>',
    paragraphXml('', 'DocBody'),
  ].join('')
}

function contentToBlocks(content: string, sourceFormat?: DocumentArtifactInput['sourceFormat']): DocumentBlock[] {
  const trimmed = content.trim()
  if (!trimmed) return []
  if (sourceFormat === 'html' || (sourceFormat !== 'markdown' && looksLikeHtml(trimmed))) {
    const blocks = htmlToBlocks(trimmed)
    if (blocks.length > 0) return blocks
  }
  return markdownToBlocks(trimmed)
}

function htmlToBlocks(html: string): DocumentBlock[] {
  const blocks: DocumentBlock[] = []
  const source = html.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const tagPattern = /<(h[1-6]|p|blockquote|ul|ol|table)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = tagPattern.exec(source)) !== null) {
    pushLooseTextBlocks(blocks, source.slice(lastIndex, match.index))
    const tag = match[1]!.toLowerCase()
    const inner = match[2] || ''
    if (tag.startsWith('h')) {
      const text = normalizeWhitespace(htmlToText(inner))
      if (text) blocks.push({ kind: 'heading', level: Number(tag.slice(1)), text })
    } else if (tag === 'p') {
      const text = normalizeParagraphText(htmlToText(inner))
      if (text) blocks.push({ kind: 'paragraph', text })
    } else if (tag === 'blockquote') {
      const text = normalizeParagraphText(htmlToText(inner))
      if (text) blocks.push({ kind: 'quote', text })
    } else if (tag === 'ul' || tag === 'ol') {
      const ordered = tag === 'ol'
      for (const [index, text] of parseListItems(inner).entries()) {
        blocks.push({ kind: 'list_item', ordered, index: index + 1, text })
      }
    } else if (tag === 'table') {
      const table = parseHtmlTable(inner)
      if (table.rows.length > 0) blocks.push(table)
    }
    lastIndex = tagPattern.lastIndex
  }

  pushLooseTextBlocks(blocks, source.slice(lastIndex))
  return blocks
}

function pushLooseTextBlocks(blocks: DocumentBlock[], value: string): void {
  const text = normalizeParagraphText(htmlToText(value))
  if (!text || looksLikeHtmlOnlyShell(value)) return
  for (const part of splitParagraphs(text)) {
    blocks.push({ kind: 'paragraph', text: part })
  }
}

function parseListItems(inner: string): string[] {
  const items: string[] = []
  const itemPattern = /<li(?:\s[^>]*)?>([\s\S]*?)<\/li>/gi
  let match: RegExpExecArray | null
  while ((match = itemPattern.exec(inner)) !== null) {
    const text = normalizeParagraphText(htmlToText(match[1] || ''))
    if (text) items.push(text)
  }
  return items
}

function parseHtmlTable(inner: string): Extract<DocumentBlock, { kind: 'table' }> {
  const rows: string[][] = []
  let headerRows = 0
  const rowPattern = /<tr(?:\s[^>]*)?>([\s\S]*?)<\/tr>/gi
  let rowMatch: RegExpExecArray | null
  while ((rowMatch = rowPattern.exec(inner)) !== null) {
    const rowHtml = rowMatch[1] || ''
    const cells: string[] = []
    let hasHeaderCell = false
    const cellPattern = /<(t[hd])(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi
    let cellMatch: RegExpExecArray | null
    while ((cellMatch = cellPattern.exec(rowHtml)) !== null) {
      if (cellMatch[1]?.toLowerCase() === 'th') hasHeaderCell = true
      cells.push(normalizeWhitespace(htmlToText(cellMatch[2] || '')))
    }
    if (cells.length > 0) {
      if (hasHeaderCell && rows.length === headerRows) headerRows += 1
      rows.push(cells)
    }
  }
  return { kind: 'table', rows, headerRows }
}

function markdownToBlocks(markdown: string): DocumentBlock[] {
  const lines = markdown.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
  const blocks: DocumentBlock[] = []
  let index = 0
  let orderedCounters = new Map<number, number>()

  while (index < lines.length) {
    const raw = lines[index] ?? ''
    const line = raw.trim()
    if (!line) {
      orderedCounters = new Map()
      index++
      continue
    }

    const heading = /^(#{1,6})\s+(.+)$/.exec(line)
    if (heading) {
      blocks.push({ kind: 'heading', level: heading[1]!.length, text: stripMarkdownInline(heading[2]!) })
      index++
      continue
    }

    const table = tryParseMarkdownTable(lines, index)
    if (table) {
      blocks.push(table.block)
      index = table.nextIndex
      continue
    }

    const list = /^(\s*)([-*+]|\d+[.)])\s+(.+)$/.exec(raw)
    if (list) {
      const depth = list[1]!.length
      const ordered = /^\d/.test(list[2]!)
      const current = ordered ? (orderedCounters.get(depth) ?? 0) + 1 : 0
      if (ordered) orderedCounters.set(depth, current)
      blocks.push({
        kind: 'list_item',
        ordered,
        index: current || 1,
        text: stripMarkdownInline(list[3]!),
      })
      index++
      continue
    }

    const quote = /^>\s*(.+)$/.exec(line)
    if (quote) {
      const quoteLines = [stripMarkdownInline(quote[1]!)]
      index++
      while (index < lines.length) {
        const next = /^>\s*(.+)$/.exec((lines[index] ?? '').trim())
        if (!next) break
        quoteLines.push(stripMarkdownInline(next[1]!))
        index++
      }
      blocks.push({ kind: 'quote', text: quoteLines.join('\n') })
      continue
    }

    const paragraphLines = [line]
    index++
    while (index < lines.length) {
      const next = lines[index] ?? ''
      const trimmed = next.trim()
      if (!trimmed) break
      if (/^(#{1,6})\s+/.test(trimmed)) break
      if (/^(\s*)([-*+]|\d+[.)])\s+/.test(next)) break
      if (/^>\s+/.test(trimmed)) break
      if (tryParseMarkdownTable(lines, index)) break
      paragraphLines.push(trimmed)
      index++
    }
    blocks.push({ kind: 'paragraph', text: stripMarkdownInline(paragraphLines.join(' ')) })
  }

  return blocks.length > 0 ? blocks : [{ kind: 'paragraph', text: stripMarkdownInline(markdown) }]
}

function tryParseMarkdownTable(
  lines: string[],
  startIndex: number,
): { block: Extract<DocumentBlock, { kind: 'table' }>; nextIndex: number } | null {
  const header = lines[startIndex]?.trim() ?? ''
  const separator = lines[startIndex + 1]?.trim() ?? ''
  if (!header.includes('|') || !/^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/.test(separator)) {
    return null
  }

  const rows: string[][] = [splitMarkdownTableRow(header)]
  let index = startIndex + 2
  while (index < lines.length) {
    const row = lines[index]?.trim() ?? ''
    if (!row || !row.includes('|')) break
    rows.push(splitMarkdownTableRow(row))
    index++
  }
  return { block: { kind: 'table', rows, headerRows: 1 }, nextIndex: index }
}

function splitMarkdownTableRow(row: string): string[] {
  return row
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => stripMarkdownInline(cell.trim()))
}

function blocksToPlainText(blocks: DocumentBlock[]): string {
  return blocks.map((block) => {
    if (block.kind === 'table') return block.rows.map((row) => row.join('\t')).join('\n')
    if (block.kind === 'list_item') return `${block.ordered ? `${block.index}. ` : '• '}${block.text}`
    return block.text
  }).join('\n\n').trim()
}

function buildContentTypesXml(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>',
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>',
    '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
    '<Override PartName="/word/fontTable.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml"/>',
    '<Override PartName="/word/webSettings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.webSettings+xml"/>',
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>',
    '</Types>',
  ].join('')
}

function buildRootRelsXml(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>',
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>',
    '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>',
    '</Relationships>',
  ].join('')
}

function buildCorePropsXml(title: string, now: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
    `<dc:title>${escapeXml(title)}</dc:title>`,
    '<dc:creator>Ycode</dc:creator>',
    '<cp:lastModifiedBy>Ycode</cp:lastModifiedBy>',
    `<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created>`,
    `<dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>`,
    '</cp:coreProperties>',
  ].join('')
}

function buildAppPropsXml(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">',
    '<Application>Ycode Desktop</Application>',
    '<DocSecurity>0</DocSecurity>',
    '<ScaleCrop>false</ScaleCrop>',
    '<Company>Ycode</Company>',
    '<LinksUpToDate>false</LinksUpToDate>',
    '<SharedDoc>false</SharedDoc>',
    '<HyperlinksChanged>false</HyperlinksChanged>',
    '<AppVersion>16.0000</AppVersion>',
    '</Properties>',
  ].join('')
}

function buildStylesXml(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<w:styles xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" mc:Ignorable="w14">',
    '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Microsoft YaHei" w:eastAsia="Microsoft YaHei" w:hAnsi="Microsoft YaHei"/><w:sz w:val="23"/><w:color w:val="1F2937"/><w:lang w:val="zh-CN" w:eastAsia="zh-CN"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="360" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>',
    styleXml('Normal', 'Normal', { size: 23, color: '1F2937' }),
    styleXml('DocTitle', 'Document Title', { basedOn: 'Normal', size: 48, color: '235D8A', bold: true, before: 180, after: 80, keepNext: true }),
    styleXml('DocSubtitle', 'Document Subtitle', { basedOn: 'Normal', size: 21, color: '667085', italic: true, after: 360, keepNext: true }),
    styleXml('Heading1', 'heading 1', { basedOn: 'Normal', size: 32, color: '235D8A', bold: true, before: 360, after: 160, keepNext: true, outline: 0 }),
    styleXml('Heading2', 'heading 2', { basedOn: 'Normal', size: 27, color: '205B68', bold: true, before: 300, after: 120, keepNext: true, outline: 1 }),
    styleXml('Heading3', 'heading 3', { basedOn: 'Normal', size: 24, color: '1F2937', bold: true, before: 240, after: 80, keepNext: true, outline: 2 }),
    styleXml('DocBody', 'Document Body', { basedOn: 'Normal', size: 23, color: '1F2937', firstLine: 480, after: 160, line: 372 }),
    styleXml('EssayBody', 'Essay Body', { basedOn: 'Normal', size: 25, color: '1F2937', firstLine: 540, after: 180, line: 390 }),
    styleXml('DocList', 'Document List', { basedOn: 'Normal', size: 23, color: '1F2937', left: 520, hanging: 240, after: 100, line: 340 }),
    styleXml('DocQuote', 'Document Quote', { basedOn: 'Normal', size: 23, color: '205B68', left: 360, right: 360, before: 120, after: 180, line: 360, borderLeft: 'B7D9DE' }),
    styleXml('DocTableText', 'Table Text', { basedOn: 'Normal', size: 21, color: '1F2937', after: 0, line: 300 }),
    styleXml('DocTableHeader', 'Table Header', { basedOn: 'DocTableText', size: 21, color: '205B68', bold: true, after: 0, line: 300 }),
    tableGridStyleXml(),
    '</w:styles>',
  ].join('')
}

function styleXml(
  styleId: string,
  name: string,
  options: {
    basedOn?: string
    size: number
    color: string
    bold?: boolean
    italic?: boolean
    before?: number
    after?: number
    line?: number
    firstLine?: number
    left?: number
    right?: number
    hanging?: number
    keepNext?: boolean
    outline?: number
    borderLeft?: string
  },
): string {
  const pPr = [
    options.basedOn ? `<w:basedOn w:val="${escapeXmlAttr(options.basedOn)}"/>` : '',
    options.keepNext ? '<w:keepNext/>' : '',
    options.outline !== undefined ? `<w:outlineLvl w:val="${options.outline}"/>` : '',
    `<w:spacing w:before="${options.before ?? 0}" w:after="${options.after ?? 160}" w:line="${options.line ?? 360}" w:lineRule="auto"/>`,
    options.firstLine || options.left || options.right || options.hanging
      ? `<w:ind${options.firstLine ? ` w:firstLine="${options.firstLine}"` : ''}${options.left ? ` w:left="${options.left}"` : ''}${options.right ? ` w:right="${options.right}"` : ''}${options.hanging ? ` w:hanging="${options.hanging}"` : ''}/>`
      : '',
    options.borderLeft ? `<w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="${options.borderLeft}"/></w:pBdr>` : '',
  ].filter(Boolean).join('')
  const rPr = [
    '<w:rFonts w:ascii="Microsoft YaHei" w:eastAsia="Microsoft YaHei" w:hAnsi="Microsoft YaHei"/>',
    options.bold ? '<w:b/><w:bCs/>' : '',
    options.italic ? '<w:i/><w:iCs/>' : '',
    `<w:color w:val="${options.color}"/>`,
    `<w:sz w:val="${options.size}"/>`,
    `<w:szCs w:val="${options.size}"/>`,
  ].join('')
  return `<w:style w:type="paragraph" w:styleId="${escapeXmlAttr(styleId)}"><w:name w:val="${escapeXmlAttr(name)}"/><w:qFormat/><w:pPr>${pPr}</w:pPr><w:rPr>${rPr}</w:rPr></w:style>`
}

function tableGridStyleXml(): string {
  return [
    '<w:style w:type="table" w:styleId="TableGrid">',
    '<w:name w:val="Table Grid"/><w:uiPriority w:val="59"/><w:rsid w:val="00E65B3F"/>',
    '<w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="120" w:type="dxa"/><w:left w:w="140" w:type="dxa"/><w:bottom w:w="120" w:type="dxa"/><w:right w:w="140" w:type="dxa"/></w:tblCellMar><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="D7DFF1"/><w:left w:val="single" w:sz="4" w:space="0" w:color="D7DFF1"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="D7DFF1"/><w:right w:val="single" w:sz="4" w:space="0" w:color="D7DFF1"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="D7DFF1"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="D7DFF1"/></w:tblBorders></w:tblPr>',
    '</w:style>',
  ].join('')
}

function buildSettingsXml(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">',
    '<w:zoom w:percent="100"/>',
    '<w:defaultTabStop w:val="720"/>',
    '<w:characterSpacingControl w:val="doNotCompress"/>',
    '</w:settings>',
  ].join('')
}

function buildFontTableXml(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<w:fonts xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">',
    '<w:font w:name="Microsoft YaHei"><w:panose1 w:val="020B0503020204020204"/><w:charset w:val="86"/><w:family w:val="swiss"/><w:pitch w:val="variable"/></w:font>',
    '</w:fonts>',
  ].join('')
}

function buildWebSettingsXml(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<w:webSettings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:optimizeForBrowser/></w:webSettings>',
  ].join('')
}

function createZip(files: Record<string, string | Buffer>): Buffer {
  const entries: ZipEntry[] = []
  const localParts: Buffer[] = []
  let offset = 0
  const { modTime, modDate } = dosDateTime(new Date())

  for (const [name, value] of Object.entries(files)) {
    const data = Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf-8')
    const nameBuffer = Buffer.from(name, 'utf-8')
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(modTime, 10)
    local.writeUInt16LE(modDate, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuffer.length, 26)
    local.writeUInt16LE(0, 28)
    localParts.push(local, nameBuffer, data)
    entries.push({ name, data, crc, modTime, modDate, localHeaderOffset: offset })
    offset += local.length + nameBuffer.length + data.length
  }

  const centralParts: Buffer[] = []
  let centralSize = 0
  for (const entry of entries) {
    const nameBuffer = Buffer.from(entry.name, 'utf-8')
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt16LE(entry.modTime, 12)
    central.writeUInt16LE(entry.modDate, 14)
    central.writeUInt32LE(entry.crc, 16)
    central.writeUInt32LE(entry.data.length, 20)
    central.writeUInt32LE(entry.data.length, 24)
    central.writeUInt16LE(nameBuffer.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(entry.localHeaderOffset, 42)
    centralParts.push(central, nameBuffer)
    centralSize += central.length + nameBuffer.length
  }

  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, ...centralParts, end])
}

let crcTable: Uint32Array | null = null

function crc32(buffer: Buffer): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256)
    for (let i = 0; i < 256; i++) {
      let c = i
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      }
      crcTable[i] = c >>> 0
    }
  }

  let crc = 0xffffffff
  for (const byte of buffer) {
    crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function dosDateTime(date: Date): { modTime: number; modDate: number } {
  const year = Math.max(date.getFullYear(), 1980)
  return {
    modTime: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    modDate: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  }
}

function htmlToText(html: string): string {
  return decodeHtmlEntities(html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|h[1-6]|li|tr|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
}

function stripMarkdownInline(value: string): string {
  return normalizeParagraphText(value)
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/_([^_]+)_/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
}

function splitParagraphs(value: string): string[] {
  return value
    .split(/\n{2,}/)
    .map((part) => normalizeParagraphText(part))
    .filter(Boolean)
}

function normalizeParagraphText(value: string): string {
  return value
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

function normalizeWhitespace(value: string): string {
  return String(value || '').replace(/\s+/g, ' ').trim()
}

function looksLikeHtml(value: string): boolean {
  return /<\/?(h[1-6]|p|ul|ol|li|table|tr|td|th|blockquote|div|br)(\s|>|\/)/i.test(value)
}

function looksLikeHtmlOnlyShell(value: string): boolean {
  const stripped = value.replace(/<[^>]+>/g, '').trim()
  return !stripped
}

function compactPreview(value: string): string {
  const compact = normalizeWhitespace(value)
  return compact.length > 300 ? `${compact.slice(0, 300)}...` : compact
}

function documentTypeLabel(type: string): string {
  const normalized = type.toLowerCase()
  const labels: Record<string, string> = {
    report: '报告',
    proposal: '方案',
    summary: '总结',
    letter: '信函',
    article: '文章',
    essay: '作文',
    specification: '规格文档',
    minutes: '会议纪要',
  }
  return labels[normalized] || ''
}

function slugifyFileName(value: string): string {
  const normalized = normalizeWhitespace(value)
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  return (normalized || 'document').slice(0, 80)
}

function sanitizeStoredFileName(value: string): string {
  const safe = normalizeWhitespace(value)
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  const withExt = /\.docx$/i.test(safe) ? safe : `${safe || 'document'}.docx`
  return withExt.slice(0, 120)
}

async function resolveExistingDocumentPath(document: DocumentArtifact): Promise<string | null> {
  const candidates = [
    document.filePath,
    ...getDocumentArtifactCandidateDirs().map((dir) => path.join(dir, `${document.id}.docx`)),
    ...getDocumentArtifactCandidateDirs().map((dir) => path.join(dir, `${document.id}-${sanitizeStoredFileName(document.fileName)}`)),
    ...getDocumentArtifactCandidateDirs().map((dir) => path.join(dir, sanitizeStoredFileName(document.fileName))),
  ]
  for (const candidate of candidates) {
    try {
      const stat = await fs.stat(candidate)
      if (stat.isFile()) return candidate
    } catch {
      continue
    }
  }
  return null
}

async function resolveAvailableDocumentPath(dir: string, fileName: string): Promise<string> {
  const safeName = sanitizeStoredFileName(fileName)
  const parsed = path.parse(safeName)
  let candidate = path.join(dir, safeName)
  for (let index = 2; await pathExists(candidate); index++) {
    candidate = path.join(dir, `${parsed.name} (${index})${parsed.ext || '.docx'}`)
  }
  return candidate
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath)
    return true
  } catch {
    return false
  }
}

function isValidArtifactId(id: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
}

function escapeXml(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function escapeXmlAttr(value: string): string {
  return escapeXml(value).replace(/"/g, '&quot;')
}
