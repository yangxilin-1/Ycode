import * as fs from 'node:fs/promises'
import * as fsSync from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { getDesktopConfigDir } from '../utils/paths.js'

export type ProjectInstructionFile = {
  filePath: string
  label: string
  content: string
}

type InstructionCandidate = {
  filePath: string
  label?: string
}

const INSTRUCTION_FILES = [
  path.join('.ycode', 'YCODE.md'),
  path.join('.ycode', 'YCODE.local.md'),
  'YCODE.md',
  'AGENTS.md',
]
const MAX_FILE_CHARS = 24_000
const MAX_TOTAL_CHARS = 64_000

export class ProjectContextService {
  async listInstructionFiles(cwd = process.cwd()): Promise<ProjectInstructionFile[]> {
    const candidates = getInstructionFileCandidates(cwd)
    const files: ProjectInstructionFile[] = []
    const seen = new Set<string>()
    let totalChars = 0

    for (const candidate of candidates) {
      const filePath = candidate.filePath
      const key = path.normalize(filePath).toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)

      const raw = await fs.readFile(filePath, 'utf-8').catch(() => null)
      if (!raw?.trim()) continue

      const remaining = MAX_TOTAL_CHARS - totalChars
      if (remaining <= 0) break
      const content = truncateInstruction(raw.trim(), Math.min(MAX_FILE_CHARS, remaining))
      totalChars += content.length
      files.push({
        filePath,
        label: candidate.label ?? (path.relative(cwd, filePath) || path.basename(filePath)),
        content,
      })
    }

    return files
  }

  async getSystemHint(cwd = process.cwd()): Promise<string> {
    const files = await this.listInstructionFiles(cwd)
    if (files.length === 0) return ''

    return [
      '## Desktop Memory and Project Instructions',
      '',
      'Follow these desktop memory and project instructions when they apply. More specific files later in this section may refine earlier ones.',
      '',
      ...files.map((file) => [
        `### ${file.label}`,
        file.content,
      ].join('\n')),
    ].join('\n\n')
  }
}

function getInstructionFileCandidates(cwd: string): InstructionCandidate[] {
  const dirs = getProjectDirs(cwd)
  const orderedDirs = [...dirs].reverse()
  const candidates: InstructionCandidate[] = [{
    filePath: path.join(getDesktopConfigDir(), 'memory', 'YCODE.md'),
    label: 'User Memory',
  }]

  for (const dir of orderedDirs) {
    for (const filename of INSTRUCTION_FILES) {
      candidates.push({ filePath: path.join(dir, filename) })
    }
  }

  return candidates
}

function getProjectDirs(cwd: string): string[] {
  const dirs: string[] = []
  let current = path.resolve(cwd)
  const home = path.resolve(os.homedir())

  while (true) {
    dirs.push(current)

    if (samePath(current, home)) break
    if (fsSync.existsSync(path.join(current, '.git'))) break

    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }

  return dirs
}

function truncateInstruction(content: string, maxChars: number): string {
  if (content.length <= maxChars) return content
  return `${content.slice(0, maxChars)}\n\n[project instruction truncated]`
}

function samePath(left: string, right: string): boolean {
  return path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase()
}

export const projectContextService = new ProjectContextService()
