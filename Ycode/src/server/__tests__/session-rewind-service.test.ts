import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { sessionService } from '../services/sessionService.js'
import {
  executeSessionRewind,
  previewSessionRewind,
  recordFileCheckpointForTool,
} from '../services/sessionRewindService.js'

let tmpDir: string
let workDir: string
let originalYcodeDataDir: string | undefined

describe('sessionRewindService', () => {
  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ycode-session-rewind-'))
    workDir = path.join(tmpDir, 'workspace')
    await fs.mkdir(workDir, { recursive: true })
    originalYcodeDataDir = process.env.YCODE_DATA_DIR
    process.env.YCODE_DATA_DIR = path.join(tmpDir, 'data')
  })

  afterEach(async () => {
    if (originalYcodeDataDir === undefined) delete process.env.YCODE_DATA_DIR
    else process.env.YCODE_DATA_DIR = originalYcodeDataDir
    await fs.rm(tmpDir, { recursive: true, force: true })
  })

  it('previews and executes rewind from a user message with file checkpoints', async () => {
    const targetFile = path.join(workDir, 'src', 'app.ts')
    await fs.mkdir(path.dirname(targetFile), { recursive: true })
    await fs.writeFile(targetFile, 'const value = 1\n', 'utf-8')

    const { sessionId } = await sessionService.createSession(workDir)
    const keepUserId = await sessionService.appendUserMessage(sessionId, 'keep this turn')
    await sessionService.appendAssistantMessage(sessionId, 'kept response', {
      parentUuid: keepUserId,
    })

    const rewindUserId = await sessionService.appendUserMessage(sessionId, 'change the file')
    expect(rewindUserId).toBeTruthy()

    await recordFileCheckpointForTool({
      sessionId,
      messageId: rewindUserId,
      workDir,
      toolUseId: 'tool-write-1',
      toolName: 'write_file',
      input: {
        file_path: 'src/app.ts',
        content: 'const value = 2\nconst extra = true\n',
      },
    })
    await fs.writeFile(targetFile, 'const value = 2\nconst extra = true\n', 'utf-8')
    await sessionService.appendAssistantMessage(sessionId, 'changed file', {
      parentUuid: rewindUserId,
    })

    const nextUserId = await sessionService.appendUserMessage(sessionId, 'follow-up')
    await sessionService.appendAssistantMessage(sessionId, 'later response', {
      parentUuid: nextUserId,
    })

    const preview = await previewSessionRewind(sessionId, {
      targetUserMessageId: rewindUserId!,
      expectedContent: 'change the file',
    })

    expect(preview.conversation.messagesRemoved).toBe(4)
    expect(preview.code.available).toBe(true)
    expect(preview.code.filesChanged).toEqual(['src/app.ts'])
    expect(preview.code.insertions).toBe(1)
    expect(preview.code.deletions).toBe(2)

    const executed = await executeSessionRewind(sessionId, {
      targetUserMessageId: rewindUserId!,
      expectedContent: 'change the file',
    })

    expect(executed.conversation.messagesRemoved).toBe(4)
    expect(executed.conversation.removedMessageIds).toContain(rewindUserId)
    await expect(fs.readFile(targetFile, 'utf-8')).resolves.toBe('const value = 1\n')

    const remainingMessages = await sessionService.getSessionMessages(sessionId)
    expect(remainingMessages.map((message) => message.id)).toEqual([
      keepUserId,
      expect.any(String),
    ])
    expect(remainingMessages.map((message) => message.type)).toEqual(['user', 'assistant'])
  })

  it('deletes files that were created after the rewind target', async () => {
    const createdFile = path.join(workDir, 'new-file.txt')
    const { sessionId } = await sessionService.createSession(workDir)
    const userId = await sessionService.appendUserMessage(sessionId, 'create file')

    await recordFileCheckpointForTool({
      sessionId,
      messageId: userId,
      workDir,
      toolUseId: 'tool-write-2',
      toolName: 'write_file',
      input: {
        file_path: 'new-file.txt',
        content: 'new content\n',
      },
    })
    await fs.writeFile(createdFile, 'new content\n', 'utf-8')
    await sessionService.appendAssistantMessage(sessionId, 'created file', {
      parentUuid: userId,
    })

    const preview = await previewSessionRewind(sessionId, {
      targetUserMessageId: userId!,
      expectedContent: 'create file',
    })
    expect(preview.code.filesChanged).toEqual(['new-file.txt'])

    await executeSessionRewind(sessionId, {
      targetUserMessageId: userId!,
      expectedContent: 'create file',
    })

    await expect(fs.access(createdFile)).rejects.toThrow()
  })

  it('rejects rewind when the expected prompt no longer matches', async () => {
    const { sessionId } = await sessionService.createSession(workDir)
    const userId = await sessionService.appendUserMessage(sessionId, 'actual prompt')

    await expect(
      previewSessionRewind(sessionId, {
        targetUserMessageId: userId!,
        expectedContent: 'stale prompt',
      }),
    ).rejects.toThrow('does not match')
  })
})
