import * as fs from 'node:fs/promises'
import * as fsSync from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import YAML from 'yaml'
import { ApiError } from '../middleware/errorHandler.js'
import { getDesktopConfigDir } from '../utils/paths.js'

export type SkillSource = 'user' | 'project' | 'bundled'

export type SkillMeta = {
  name: string
  displayName?: string
  description: string
  source: SkillSource
  userInvocable: boolean
  version?: string
  contentLength: number
  hasDirectory: boolean
}

export type FileTreeNode = {
  name: string
  path: string
  type: 'file' | 'directory'
  children?: FileTreeNode[]
}

export type SkillFile = {
  path: string
  content: string
  language: string
  frontmatter?: Record<string, unknown>
  body?: string
  isEntry?: boolean
}

export type SkillDetail = {
  meta: SkillMeta
  tree: FileTreeNode[]
  files: SkillFile[]
  skillRoot: string
}

export type SkillPrompt = {
  meta: SkillMeta
  skillRoot: string
  content: string
  frontmatter: Record<string, unknown>
  body: string
}

const MAX_FILES = 50
const MAX_FILE_SIZE = 100 * 1024
const MAX_SKILL_PROMPT_CHARS = 40_000
const SKIP_ENTRIES = new Set(['node_modules', '.git', '__pycache__', '.DS_Store'])
const PROJECT_CONFIG_DIRS = ['.ycode']

const LANG_MAP: Record<string, string> = {
  md: 'markdown',
  ts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  json: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  sh: 'bash',
  bash: 'bash',
  py: 'python',
  toml: 'toml',
  css: 'css',
  html: 'html',
  txt: 'text',
  xml: 'xml',
  sql: 'sql',
  rs: 'rust',
  go: 'go',
}

export class SkillService {
  async listSkills(cwd = process.cwd()): Promise<SkillMeta[]> {
    const [userSkills, projectSkills, bundledSkills] = await Promise.all([
      collectSkillsFromRoots([getUserSkillsDir()], 'user'),
      collectSkillsFromRoots(getProjectSkillsDirs(cwd), 'project'),
      collectSkillsFromRoots(getBundledSkillRoots(), 'bundled'),
    ])

    return [...userSkills, ...projectSkills, ...bundledSkills]
      .sort((a, b) =>
        a.name === b.name
          ? sourceRank(a.source) - sourceRank(b.source)
          : a.name.localeCompare(b.name),
      )
  }

  async getSkillDetail(
    source: SkillSource,
    name: string,
    cwd = process.cwd(),
  ): Promise<SkillDetail> {
    validateSkillName(name)
    const skillDir = await resolveSkillDir(source, name, cwd)
    if (!skillDir) {
      throw ApiError.notFound(`Skill not found: ${name}`)
    }

    const meta = await loadSkillMeta(skillDir, name, source)
    if (!meta) {
      throw ApiError.notFound(`Skill missing SKILL.md: ${name}`)
    }

    const { tree, files } = await buildFileTree(skillDir)
    return { meta, tree, files, skillRoot: skillDir }
  }

  async resolveSkillPrompt(
    rawSkillName: string,
    cwd = process.cwd(),
  ): Promise<SkillPrompt | null> {
    const { source, name } = parseSkillReference(rawSkillName)
    validateSkillName(name)

    const sources: SkillSource[] = source
      ? [source]
      : ['project', 'user', 'bundled']

    for (const candidateSource of sources) {
      const skillDir = await resolveSkillDir(candidateSource, name, cwd)
      if (!skillDir) continue
      const raw = await fs.readFile(path.join(skillDir, 'SKILL.md'), 'utf-8').catch(() => null)
      if (raw === null) continue
      const parsed = normalizeFrontmatter(raw, path.join(skillDir, 'SKILL.md'))
      const meta = await loadSkillMeta(skillDir, name, candidateSource)
      if (!meta) continue

      const content = buildSkillPromptContent({
        skillRoot: skillDir,
        raw,
        body: parsed.body,
        frontmatter: parsed.frontmatter,
      })

      return {
        meta,
        skillRoot: skillDir,
        content,
        frontmatter: parsed.frontmatter,
        body: parsed.body,
      }
    }

    return null
  }
}

function getUserSkillsDir(): string {
  return path.join(getDesktopConfigDir(), 'skills')
}

function getProjectSkillsDirs(cwd: string): string[] {
  const dirs: string[] = []
  let current = path.resolve(cwd)
  const home = path.resolve(os.homedir())

  while (true) {
    for (const configDir of PROJECT_CONFIG_DIRS) {
      dirs.push(path.join(current, configDir, 'skills'))
    }

    if (samePath(current, home)) break
    if (fsSync.existsSync(path.join(current, '.git'))) break

    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }

  return dirs
}

function getBundledSkillRoots(): string[] {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url))
  return uniquePaths([
    path.resolve(process.cwd(), 'src', 'skills', 'bundled'),
    path.resolve(process.cwd(), '..', 'src', 'skills', 'bundled'),
    path.resolve(moduleDir, '..', '..', 'skills', 'bundled'),
  ])
}

async function collectSkillsFromRoots(
  skillRoots: string[],
  source: SkillSource,
): Promise<SkillMeta[]> {
  const skills: SkillMeta[] = []
  const seenNames = new Set<string>()

  for (const root of skillRoots) {
    let entries: import('node:fs').Dirent[]
    try {
      entries = await fs.readdir(root, { withFileTypes: true })
    } catch {
      continue
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || seenNames.has(entry.name)) {
        continue
      }

      const meta = await loadSkillMeta(path.join(root, entry.name), entry.name, source)
      if (!meta) continue

      seenNames.add(entry.name)
      skills.push(meta)
    }
  }

  return skills
}

async function resolveSkillDir(
  source: SkillSource,
  name: string,
  cwd: string,
): Promise<string | null> {
  const roots =
    source === 'user'
      ? [getUserSkillsDir()]
      : source === 'project'
        ? getProjectSkillsDirs(cwd)
        : getBundledSkillRoots()

  for (const root of roots) {
    const skillDir = path.join(root, name)
    const stat = await fs.stat(skillDir).catch(() => null)
    if (stat?.isDirectory()) return skillDir
  }

  return null
}

async function loadSkillMeta(
  skillDir: string,
  skillName: string,
  source: SkillSource,
): Promise<SkillMeta | null> {
  const skillFile = path.join(skillDir, 'SKILL.md')
  const raw = await fs.readFile(skillFile, 'utf-8').catch(() => null)
  if (raw === null) return null

  const { frontmatter, body } = normalizeFrontmatter(raw, skillFile)
  const description =
    stringFromUnknown(frontmatter.description) ||
    body
      .split('\n')
      .find((line) => line.trim().length > 0)
      ?.trim() ||
    'No description'

  return {
    name: skillName,
    displayName: stringFromUnknown(frontmatter.name) || undefined,
    description,
    source,
    userInvocable: frontmatter['user-invocable'] !== false && frontmatter['user-invocable'] !== 'false',
    version: frontmatter.version != null ? String(frontmatter.version) : undefined,
    contentLength: raw.length,
    hasDirectory: true,
  }
}

async function buildFileTree(
  dirPath: string,
): Promise<{ tree: FileTreeNode[]; files: SkillFile[] }> {
  const tree: FileTreeNode[] = []
  const files: SkillFile[] = []
  let fileCount = 0

  async function walk(currentPath: string, nodes: FileTreeNode[]): Promise<void> {
    if (fileCount >= MAX_FILES) return

    const entries = await fs.readdir(currentPath, { withFileTypes: true }).catch(() => [])
    entries.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
      return a.name.localeCompare(b.name)
    })

    for (const entry of entries) {
      if (fileCount >= MAX_FILES) break
      if (SKIP_ENTRIES.has(entry.name) || entry.name.startsWith('.')) continue

      const fullPath = path.join(currentPath, entry.name)
      const relPath = path.relative(dirPath, fullPath)

      if (entry.isDirectory()) {
        const node: FileTreeNode = {
          name: entry.name,
          path: relPath,
          type: 'directory',
          children: [],
        }
        nodes.push(node)
        await walk(fullPath, node.children!)
        if (node.children!.length === 0) delete node.children
        continue
      }

      if (!entry.isFile()) continue
      nodes.push({ name: entry.name, path: relPath, type: 'file' })

      const stat = await fs.stat(fullPath).catch(() => null)
      if (!stat || stat.size > MAX_FILE_SIZE) continue

      const content = await fs.readFile(fullPath, 'utf-8').catch(() => null)
      if (content === null) continue

      const language = detectLanguage(entry.name)
      const isEntry = relPath === 'SKILL.md'
      if (isEntry && language === 'markdown') {
        const { frontmatter, body } = normalizeFrontmatter(content, fullPath)
        files.push({
          path: relPath,
          content: body,
          body,
          frontmatter,
          language,
          isEntry: true,
        })
      } else {
        files.push({
          path: relPath,
          content,
          language,
          isEntry: false,
        })
      }
      fileCount++
    }
  }

  await walk(dirPath, tree)
  return { tree, files }
}

function normalizeFrontmatter(content: string, sourcePath?: string): {
  frontmatter: Record<string, unknown>
  body: string
} {
  const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const match = normalized.match(/^---\s*\n([\s\S]*?)---\s*\n?/)
  if (!match) return { frontmatter: {}, body: normalized }

  try {
    const parsed = YAML.parse(match[1] || '') as unknown
    return {
      frontmatter: parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? parsed as Record<string, unknown>
        : {},
      body: normalized.slice(match[0].length),
    }
  } catch (error) {
    console.warn(
      `[DesktopSkills] failed to parse frontmatter${sourcePath ? ` in ${sourcePath}` : ''}:`,
      error,
    )
    return { frontmatter: {}, body: normalized.slice(match[0].length) }
  }
}

function buildSkillPromptContent(args: {
  skillRoot: string
  raw: string
  body: string
  frontmatter: Record<string, unknown>
}): string {
  const frontmatterText = Object.keys(args.frontmatter).length > 0
    ? YAML.stringify(args.frontmatter).trim()
    : ''
  const body = args.body
    .replace(/\$\{CLAUDE_SKILL_DIR\}/g, args.skillRoot)
    .replace(/\$\{YCODE_SKILL_DIR\}/g, args.skillRoot)
    .trim()
  const content = [
    `Base directory for this skill: ${args.skillRoot}`,
    frontmatterText
      ? ['Skill frontmatter:', frontmatterText].join('\n')
      : '',
    'Skill instructions:',
    body || args.raw.trim(),
  ].filter(Boolean).join('\n\n')

  if (content.length <= MAX_SKILL_PROMPT_CHARS) return content
  return `${content.slice(0, MAX_SKILL_PROMPT_CHARS)}\n\n[skill content truncated]`
}

function parseSkillReference(rawSkillName: string): {
  source?: SkillSource
  name: string
} {
  const trimmed = rawSkillName.trim().replace(/^\/+/, '')
  const match = /^(project|user|bundled):(.+)$/i.exec(trimmed)
  if (!match) return { name: trimmed }
  return {
    source: match[1]!.toLowerCase() as SkillSource,
    name: match[2]!.trim(),
  }
}

function validateSkillName(name: string): void {
  if (!name || typeof name !== 'string') {
    throw ApiError.badRequest('Skill name is required')
  }
  if (name.includes('..') || name.includes('/') || name.includes('\\')) {
    throw ApiError.badRequest('Invalid skill name')
  }
}

function detectLanguage(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase() || ''
  return LANG_MAP[ext] || 'text'
}

function samePath(left: string, right: string): boolean {
  return path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase()
}

function uniquePaths(values: string[]): string[] {
  const seen = new Set<string>()
  const output: string[] = []
  for (const value of values) {
    const key = path.normalize(value).toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    output.push(value)
  }
  return output
}

function sourceRank(source: SkillSource): number {
  switch (source) {
    case 'project':
      return 0
    case 'user':
      return 1
    case 'bundled':
      return 2
  }
}

function stringFromUnknown(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export const skillService = new SkillService()
