import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { createHash } from 'node:crypto'
import { ApiError } from '../middleware/errorHandler.js'
import { sessionService } from './sessionService.js'
import type { FileCheckpoint, FileCheckpointEntry, MessageEntry } from '../storage/sessionTypes.js'

type RewindTarget = {
  targetUserMessageId: string
  userMessageIndex: number
  userMessageCount: number
  messagesRemoved: number
  removedMessageIds: string[]
}

type RewindCodePreview = {
  available: boolean
  reason?: string
  filesChanged: string[]
  insertions: number
  deletions: number
}

export type RewindTargetSelector = {
  targetUserMessageId?: string
  userMessageIndex?: number
  expectedContent?: string
}

export type SessionRewindPreview = {
  target: {
    targetUserMessageId: string
    userMessageIndex: number
    userMessageCount: number
  }
  conversation: {
    messagesRemoved: number
  }
  code: RewindCodePreview
}

export type SessionRewindExecuteResult = SessionRewindPreview & {
  conversation: SessionRewindPreview['conversation'] & {
    removedMessageIds: string[]
  }
}

export async function recordFileCheckpointForTool(args: {
  sessionId: string
  messageId: string | null | undefined
  workDir: string
  toolUseId?: string
  toolName: string
  input: Record<string, unknown>
}): Promise<void> {
  if (!args.messageId) return
  const paths = getToolTargetPaths(args.toolName, args.input)
  if (paths.length === 0) return

  const existingCheckpoints = await sessionService
    .getSessionFileCheckpoints(args.sessionId)
    .catch(() => [])
  const alreadyTracked = new Set(
    existingCheckpoints
      .filter((checkpoint) => checkpoint.messageId === args.messageId)
      .flatMap((checkpoint) => checkpoint.files.map((file) => file.path)),
  )

  const files: FileCheckpointEntry[] = []
  for (const rawPath of paths) {
    const resolved = await resolveInsideWorkDir(args.workDir, rawPath)
    if (!resolved) continue
    if (alreadyTracked.has(resolved.relative)) continue
    alreadyTracked.add(resolved.relative)

    const snapshot = await snapshotFile({
      sessionId: args.sessionId,
      absolutePath: resolved.absolute,
      relativePath: resolved.relative,
    })
    files.push(snapshot)
  }

  if (files.length === 0) return

  await sessionService.appendFileCheckpoint(args.sessionId, {
    messageId: args.messageId,
    toolUseId: args.toolUseId,
    workDir: path.resolve(args.workDir),
    files,
    timestamp: new Date().toISOString(),
  })
}

export async function previewSessionRewind(
  sessionId: string,
  selector: RewindTargetSelector,
): Promise<SessionRewindPreview> {
  const target = await resolveRewindTarget(sessionId, selector)
  const checkpoints = await sessionService.getSessionFileCheckpoints(sessionId)
  const code = await buildCodePreview(sessionId, target.removedMessageIds, checkpoints)

  return {
    target: {
      targetUserMessageId: target.targetUserMessageId,
      userMessageIndex: target.userMessageIndex,
      userMessageCount: target.userMessageCount,
    },
    conversation: {
      messagesRemoved: target.messagesRemoved,
    },
    code,
  }
}

export async function executeSessionRewind(
  sessionId: string,
  selector: RewindTargetSelector,
): Promise<SessionRewindExecuteResult> {
  const target = await resolveRewindTarget(sessionId, selector)
  const checkpoints = await sessionService.getSessionFileCheckpoints(sessionId)
  const code = await buildCodePreview(sessionId, target.removedMessageIds, checkpoints)
  const restorePoints = collectRestorePoints(target.removedMessageIds, checkpoints)

  for (const restorePoint of restorePoints) {
    await restoreCheckpointFile(sessionId, restorePoint)
  }

  const trimResult = await sessionService.trimSessionMessagesFrom(
    sessionId,
    target.targetUserMessageId,
  )

  return {
    target: {
      targetUserMessageId: target.targetUserMessageId,
      userMessageIndex: target.userMessageIndex,
      userMessageCount: target.userMessageCount,
    },
    conversation: {
      messagesRemoved: trimResult.removedCount,
      removedMessageIds: trimResult.removedMessageIds,
    },
    code,
  }
}

async function resolveRewindTarget(
  sessionId: string,
  selector: RewindTargetSelector,
): Promise<RewindTarget> {
  const activeMessages = await sessionService.getSessionMessages(sessionId)
  const userMessages = activeMessages.filter((message) => message.type === 'user')

  if (userMessages.length === 0) {
    throw ApiError.badRequest('This session has no user messages to rewind.')
  }

  let targetUserMessage: MessageEntry | null = null
  let userMessageIndex = -1

  if (selector.targetUserMessageId) {
    const activeMessage = activeMessages.find(
      (message) => message.id === selector.targetUserMessageId,
    )
    if (activeMessage) {
      if (activeMessage.type !== 'user') {
        throw ApiError.badRequest('The selected rewind target is not a user message.')
      }
      targetUserMessage = activeMessage
      userMessageIndex = userMessages.findIndex(
        (message) => message.id === activeMessage.id,
      )
    }
  }

  if (!targetUserMessage && Number.isInteger(selector.userMessageIndex)) {
    userMessageIndex = selector.userMessageIndex!
    if (userMessageIndex >= 0 && userMessageIndex < userMessages.length) {
      targetUserMessage = userMessages[userMessageIndex]!
    }
  }

  if (
    !targetUserMessage ||
    userMessageIndex < 0 ||
    userMessageIndex >= userMessages.length
  ) {
    throw ApiError.badRequest(
      `Invalid rewind target. Expected targetUserMessageId or userMessageIndex 0-${userMessages.length - 1}.`,
    )
  }

  assertExpectedPromptMatches(targetUserMessage, selector.expectedContent)

  const activeMessageIndex = activeMessages.findIndex(
    (message) => message.id === targetUserMessage.id,
  )
  if (activeMessageIndex < 0) {
    throw ApiError.badRequest('The selected user message is not in the active chain.')
  }

  return {
    targetUserMessageId: targetUserMessage.id,
    userMessageIndex,
    userMessageCount: userMessages.length,
    messagesRemoved: activeMessages.length - activeMessageIndex,
    removedMessageIds: activeMessages.slice(activeMessageIndex).map((message) => message.id),
  }
}

function assertExpectedPromptMatches(
  targetMessage: MessageEntry,
  expectedContent: string | undefined,
): void {
  if (expectedContent === undefined) return

  const actual = normalizePromptText(extractUserPromptText(targetMessage.content))
  const expected = normalizePromptText(expectedContent)
  if (actual !== expected) {
    throw ApiError.badRequest(
      'The resolved rewind target does not match the selected prompt. Refresh the session and try again.',
    )
  }
}

function normalizePromptText(text: string): string {
  return text.replace(/\r\n/g, '\n').trim()
}

function extractUserPromptText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''

  return content
    .flatMap((block) => {
      if (!block || typeof block !== 'object') return []
      const record = block as Record<string, unknown>
      return record.type === 'text' && typeof record.text === 'string'
        ? [record.text]
        : []
    })
    .join('\n')
}

async function buildCodePreview(
  sessionId: string,
  removedMessageIds: string[],
  checkpoints: FileCheckpoint[],
): Promise<RewindCodePreview> {
  const restorePoints = collectRestorePoints(removedMessageIds, checkpoints)
  if (restorePoints.length === 0) {
    return {
      available: false,
      reason: 'No file checkpoints were recorded for this rewind range.',
      filesChanged: [],
      insertions: 0,
      deletions: 0,
    }
  }

  const filesChanged: string[] = []
  let insertions = 0
  let deletions = 0

  for (const restorePoint of restorePoints) {
    const absolutePath = path.resolve(restorePoint.workDir, restorePoint.file.path)
    const backupPath = restorePoint.file.backupFileName
      ? path.join(sessionService.getFileCheckpointsDir(sessionId), restorePoint.file.backupFileName)
      : null
    const currentContent = await readFileOrNull(absolutePath)
    const backupContent = backupPath ? await readFileOrNull(backupPath) : null
    const changed = backupPath
      ? currentContent !== backupContent
      : currentContent !== null

    if (!changed) continue
    filesChanged.push(restorePoint.file.path)

    const stats = countRestoreDiff(currentContent ?? '', backupContent ?? '')
    insertions += stats.restoreBackupLines
    deletions += stats.removeCurrentLines
  }

  return {
    available: true,
    filesChanged,
    insertions,
    deletions,
  }
}

function collectRestorePoints(
  removedMessageIds: string[],
  checkpoints: FileCheckpoint[],
): Array<{ workDir: string; file: FileCheckpointEntry }> {
  const removed = new Set(removedMessageIds)
  const byPath = new Map<string, { workDir: string; file: FileCheckpointEntry }>()

  for (const checkpoint of checkpoints) {
    if (!removed.has(checkpoint.messageId)) continue
    for (const file of checkpoint.files) {
      const key = `${path.resolve(checkpoint.workDir)}\0${file.path}`
      if (!byPath.has(key)) {
        byPath.set(key, {
          workDir: path.resolve(checkpoint.workDir),
          file,
        })
      }
    }
  }

  return [...byPath.values()]
}

async function restoreCheckpointFile(
  sessionId: string,
  restorePoint: { workDir: string; file: FileCheckpointEntry },
): Promise<void> {
  const absolutePath = path.resolve(restorePoint.workDir, restorePoint.file.path)
  if (!(await isRestorePathInsideWorkDir(restorePoint.workDir, absolutePath))) {
    throw ApiError.badRequest(`Checkpoint path is outside the workspace: ${restorePoint.file.path}`)
  }

  if (!restorePoint.file.backupFileName) {
    await removeDestinationFileLike(absolutePath)
    return
  }

  const backupPath = path.join(
    sessionService.getFileCheckpointsDir(sessionId),
    restorePoint.file.backupFileName,
  )
  await removeDestinationFileLike(absolutePath)
  await fs.mkdir(path.dirname(absolutePath), { recursive: true })
  await fs.copyFile(backupPath, absolutePath)
  if (typeof restorePoint.file.mode === 'number') {
    await fs.chmod(absolutePath, restorePoint.file.mode).catch(() => undefined)
  }
}

async function isRestorePathInsideWorkDir(
  workDir: string,
  absolutePath: string,
): Promise<boolean> {
  const root = await fs.realpath(workDir).catch(() => path.resolve(workDir))
  const boundary = await resolveRestoreBoundary(absolutePath)
  if (!boundary) return false
  const relative = path.relative(root, boundary)
  return !relative.startsWith('..') && !path.isAbsolute(relative)
}

async function resolveRestoreBoundary(absolutePath: string): Promise<string | null> {
  const stat = await fs.lstat(absolutePath).catch(() => null)
  if (stat?.isSymbolicLink()) {
    return fs.realpath(path.dirname(absolutePath)).catch(() => null)
  }
  return resolveCheckpointBoundary(absolutePath)
}

async function removeDestinationFileLike(absolutePath: string): Promise<void> {
  const stat = await fs.lstat(absolutePath).catch((error) => {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return null
    throw error
  })
  if (!stat) return
  if (!stat.isFile() && !stat.isSymbolicLink()) {
    throw ApiError.badRequest(`Checkpoint destination is not a file: ${absolutePath}`)
  }
  await fs.unlink(absolutePath)
}

async function snapshotFile(args: {
  sessionId: string
  absolutePath: string
  relativePath: string
}): Promise<FileCheckpointEntry> {
  const fileStat = await fs.stat(args.absolutePath).catch(() => null)
  if (!fileStat?.isFile()) {
    return {
      path: args.relativePath,
      existed: false,
      backupFileName: null,
    }
  }

  const content = await fs.readFile(args.absolutePath)
  const hash = createHash('sha256').update(content).digest('hex').slice(0, 24)
  const backupFileName = `${Date.now()}-${hash}.bak`
  const backupPath = path.join(sessionService.getFileCheckpointsDir(args.sessionId), backupFileName)
  await fs.mkdir(path.dirname(backupPath), { recursive: true })
  await fs.writeFile(backupPath, content)

  return {
    path: args.relativePath,
    existed: true,
    backupFileName,
    mode: fileStat.mode,
    size: fileStat.size,
  }
}

function getToolTargetPaths(toolName: string, input: Record<string, unknown>): string[] {
  if (toolName === 'write_file' || toolName === 'edit_file') {
    return typeof input.file_path === 'string' ? [input.file_path] : []
  }

  if (toolName === 'apply_patch') {
    return typeof input.patch === 'string' ? pathsFromUnifiedPatch(input.patch) : []
  }

  return []
}

function pathsFromUnifiedPatch(patchText: string): string[] {
  const paths: string[] = []
  let oldPath: string | null | undefined

  for (const line of patchText.replace(/\r\n/g, '\n').split('\n')) {
    if (line.startsWith('--- ')) {
      oldPath = normalizePatchPath(line.slice(4).trim())
      continue
    }
    if (!line.startsWith('+++ ')) continue
    const newPath = normalizePatchPath(line.slice(4).trim())
    const targetPath = newPath ?? oldPath
    oldPath = undefined
    if (targetPath) paths.push(targetPath)
  }

  return [...new Set(paths)]
}

function normalizePatchPath(value: string): string | null {
  const pathPart = parsePatchPathHeader(value)
  if (!pathPart || pathPart === '/dev/null') return null
  if (pathPart.startsWith('a/') || pathPart.startsWith('b/')) return pathPart.slice(2)
  return pathPart
}

function parsePatchPathHeader(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ''
  if (!trimmed.startsWith('"')) return trimmed.split(/\s+/)[0] ?? ''

  let escaped = false
  for (let index = 1; index < trimmed.length; index += 1) {
    const char = trimmed[index]
    if (escaped) {
      escaped = false
      continue
    }
    if (char === '\\') {
      escaped = true
      continue
    }
    if (char !== '"') continue
    const quoted = trimmed.slice(0, index + 1)
    try {
      return JSON.parse(quoted) as string
    } catch {
      return quoted.slice(1, -1)
    }
  }

  return trimmed.slice(1)
}

async function resolveInsideWorkDir(
  workDir: string,
  requestedPath: string,
): Promise<{ absolute: string; relative: string } | null> {
  if (!requestedPath.trim()) return null
  const root = await fs.realpath(workDir).catch(() => null)
  if (!root) return null

  const absolute = path.resolve(
    path.isAbsolute(requestedPath) ? requestedPath : path.join(root, requestedPath),
  )
  const targetBoundary = await resolveCheckpointBoundary(absolute)
  if (!targetBoundary) return null

  const boundaryRelative = path.relative(root, targetBoundary)
  if (boundaryRelative.startsWith('..') || path.isAbsolute(boundaryRelative)) return null

  const relative = path.relative(root, absolute)
  if (relative.startsWith('..') || path.isAbsolute(relative)) return null
  return {
    absolute,
    relative: relative.split(path.sep).join('/'),
  }
}

async function resolveCheckpointBoundary(filePath: string): Promise<string | null> {
  const realFilePath = await fs.realpath(filePath).catch(() => null)
  if (realFilePath) return realFilePath

  let current = path.dirname(filePath)
  while (true) {
    const realParent = await fs.realpath(current).catch(() => null)
    if (realParent) return realParent
    const next = path.dirname(current)
    if (next === current) return null
    current = next
  }
}

async function readFileOrNull(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, 'utf-8')
  } catch {
    return null
  }
}

function countRestoreDiff(current: string, backup: string): {
  removeCurrentLines: number
  restoreBackupLines: number
} {
  const currentLines = splitComparableLines(current)
  const backupLines = splitComparableLines(backup)
  let prefix = 0
  while (
    prefix < currentLines.length &&
    prefix < backupLines.length &&
    currentLines[prefix] === backupLines[prefix]
  ) {
    prefix++
  }

  let currentSuffix = currentLines.length - 1
  let backupSuffix = backupLines.length - 1
  while (
    currentSuffix >= prefix &&
    backupSuffix >= prefix &&
    currentLines[currentSuffix] === backupLines[backupSuffix]
  ) {
    currentSuffix--
    backupSuffix--
  }

  return {
    removeCurrentLines: Math.max(0, currentSuffix - prefix + 1),
    restoreBackupLines: Math.max(0, backupSuffix - prefix + 1),
  }
}

function splitComparableLines(value: string): string[] {
  if (!value) return []
  return value.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
}
