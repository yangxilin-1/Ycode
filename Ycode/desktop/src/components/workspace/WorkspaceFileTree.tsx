import { useEffect, useState } from 'react'
import {
  Atom,
  BookOpen,
  Box,
  Braces,
  ChevronDown,
  ChevronRight,
  CodeXml,
  Database,
  File,
  FileArchive,
  FileCode2,
  FileCog,
  FileImage,
  FileKey,
  FileText,
  Folder,
  FolderOpen,
  GitBranch,
  Hash,
  Image,
  Package,
  Palette,
  Settings,
  Terminal,
  type LucideIcon,
} from 'lucide-react'
import { workspaceApi, type WorkspaceEntry } from '../../api/workspace'

type Props = {
  sessionId: string
  selectedPath?: string | null
  onSelectFile?: (path: string) => void
}

type EntryState = {
  entries: WorkspaceEntry[]
  loading: boolean
  loaded: boolean
  error: string | null
  truncated?: boolean
  truncatedCount?: number
}

const EMPTY_STATE: EntryState = { entries: [], loading: false, loaded: false, error: null }

export function WorkspaceFileTree({ sessionId, selectedPath, onSelectFile }: Props) {
  const [rootState, setRootState] = useState<EntryState>({ ...EMPTY_STATE, loading: true })

  useEffect(() => {
    let cancelled = false
    setRootState({ ...EMPTY_STATE, loading: true })
    workspaceApi.tree(sessionId)
      .then((result) => {
        if (!cancelled) {
          setRootState({
            entries: result.entries,
            loading: false,
            loaded: true,
            error: null,
            truncated: result.truncated,
            truncatedCount: result.truncatedCount,
          })
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setRootState({
            entries: [],
            loading: false,
            loaded: true,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      })
    return () => { cancelled = true }
  }, [sessionId])

  if (rootState.loading) {
    return <TreeHint text="加载文件中..." />
  }

  if (rootState.error) {
    return <TreeHint text="无法读取项目文件" />
  }

  if (rootState.entries.length === 0) {
    return <TreeHint text="项目目录为空" />
  }

  return (
    <div className="space-y-0.5">
      {rootState.entries.map((entry) => (
        <TreeNode
          key={entry.relativePath || entry.name}
          sessionId={sessionId}
          entry={entry}
          depth={0}
          selectedPath={selectedPath}
          onSelectFile={onSelectFile}
        />
      ))}
      {rootState.truncated && (
        <TreeHint
          text={`当前目录较大，已先显示 ${rootState.entries.length} 项${rootState.truncatedCount ? `，还有 ${rootState.truncatedCount} 项未显示` : ''}`}
          compact
        />
      )}
    </div>
  )
}

function TreeNode({
  sessionId,
  entry,
  depth,
  selectedPath,
  onSelectFile,
}: {
  sessionId: string
  entry: WorkspaceEntry
  depth: number
  selectedPath?: string | null
  onSelectFile?: (path: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const [state, setState] = useState<EntryState>(EMPTY_STATE)
  const isSelected = selectedPath === entry.relativePath
  const canExpand = entry.isDirectory

  useEffect(() => {
    if (!expanded || !canExpand || state.loaded || state.loading) return
    let cancelled = false
    setState({ ...EMPTY_STATE, loading: true })
    workspaceApi.tree(sessionId, entry.relativePath)
      .then((result) => {
        if (!cancelled) {
          setState({
            entries: result.entries,
            loading: false,
            loaded: true,
            error: null,
            truncated: result.truncated,
            truncatedCount: result.truncatedCount,
          })
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setState({
            entries: [],
            loading: false,
            loaded: true,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      })
    return () => { cancelled = true }
  }, [canExpand, entry.relativePath, expanded, sessionId])

  return (
    <div>
      <button
        type="button"
        onClick={() => {
          if (entry.isDirectory) {
            setExpanded((value) => !value)
          } else {
            onSelectFile?.(entry.relativePath)
          }
        }}
        className={`group flex h-8 w-full items-center gap-2 rounded-md pr-2 text-left text-[13px] transition-colors ${
          isSelected
            ? 'bg-[var(--color-surface-selected)] text-[var(--color-text-primary)]'
            : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]'
        }`}
        style={{ paddingLeft: `${8 + depth * 18}px` }}
        title={entry.relativePath}
      >
        {entry.isDirectory ? (
          <span className="flex h-4 w-4 shrink-0 items-center justify-center text-[var(--color-text-tertiary)]">
            {expanded ? <ChevronDown size={15} strokeWidth={2} /> : <ChevronRight size={15} strokeWidth={2} />}
          </span>
        ) : (
          <span className="h-4 w-4 shrink-0" />
        )}
        <WorkspaceFileIcon
          name={entry.name}
          path={entry.relativePath}
          isDirectory={entry.isDirectory}
          isOpen={expanded}
          size={18}
        />
        <span className="min-w-0 flex-1 truncate">{entry.name}</span>
      </button>

      {expanded && (
        <div className="mt-0.5">
          {state.loading && <TreeHint text="读取中..." compact depth={depth + 1} />}
          {state.error && <TreeHint text={`无法展开：${state.error}`} compact depth={depth + 1} />}
          {!state.loading && !state.error && state.entries.map((child) => (
            <TreeNode
              key={child.relativePath || child.name}
              sessionId={sessionId}
              entry={child}
              depth={depth + 1}
              selectedPath={selectedPath}
              onSelectFile={onSelectFile}
            />
          ))}
          {!state.loading && !state.error && state.truncated && (
            <TreeHint
              text={`已显示 ${state.entries.length} 项${state.truncatedCount ? `，还有 ${state.truncatedCount} 项未显示` : ''}`}
              compact
              depth={depth + 1}
            />
          )}
        </div>
      )}
    </div>
  )
}

function TreeHint({ text, compact = false, depth = 0 }: { text: string; compact?: boolean; depth?: number }) {
  return (
    <div
      className={`text-[12px] text-[var(--color-text-tertiary)] ${compact ? 'py-1' : 'px-2 py-6'}`}
      style={{ paddingLeft: compact ? `${28 + depth * 18}px` : undefined }}
    >
      {text}
    </div>
  )
}

type WorkspaceFileIconProps = {
  name?: string
  path?: string
  isDirectory?: boolean
  isOpen?: boolean
  size?: number
}

type IconDefinition = {
  icon?: LucideIcon
  color: string
  badge?: string
}

export function WorkspaceFileIcon({
  name,
  path,
  isDirectory = false,
  isOpen = false,
  size = 18,
}: WorkspaceFileIconProps) {
  const fileName = name || path?.split(/[\\/]/).pop() || ''
  const definition = getWorkspaceFileIcon(fileName, isDirectory, isOpen)
  const boxStyle = { width: size, height: size }

  if (definition.badge) {
    return (
      <span
        className="inline-flex shrink-0 select-none items-center justify-center rounded-[4px] border font-[var(--font-mono)] font-semibold leading-none"
        style={{
          ...boxStyle,
          borderColor: `${definition.color}44`,
          backgroundColor: `${definition.color}18`,
          color: definition.color,
          fontSize: Math.max(8, Math.round(size * 0.48)),
        }}
        aria-hidden="true"
      >
        {definition.badge}
      </span>
    )
  }

  const Icon = definition.icon ?? File
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center"
      style={{ ...boxStyle, color: definition.color }}
      aria-hidden="true"
    >
      <Icon size={size} strokeWidth={2} />
    </span>
  )
}

function getWorkspaceFileIcon(fileName: string, isDirectory: boolean, isOpen: boolean): IconDefinition {
  const normalized = fileName.toLowerCase()

  if (isDirectory) {
    const folder = getFolderIcon(normalized)
    if (folder) return folder
    return { icon: isOpen ? FolderOpen : Folder, color: '#D6A23D' }
  }

  if (isPackageFile(normalized)) return { icon: Package, color: '#D8695F' }
  if (isConfigFile(normalized)) return { icon: Settings, color: '#9AA3B2' }
  if (normalized.startsWith('.env')) return { icon: FileKey, color: '#D6A23D' }
  if (normalized === '.gitignore' || normalized === '.gitattributes') return { icon: GitBranch, color: '#E96A4A' }

  const ext = normalized.split('.').pop() || ''
  switch (ext) {
    case 'tsx':
    case 'jsx':
      return { icon: Atom, color: '#58C4DC' }
    case 'ts':
    case 'mts':
    case 'cts':
      return { badge: 'TS', color: '#3B82F6' }
    case 'js':
    case 'mjs':
    case 'cjs':
      return { badge: 'JS', color: '#C69026' }
    case 'html':
    case 'htm':
    case 'xml':
      return { icon: CodeXml, color: '#F97316' }
    case 'css':
    case 'scss':
    case 'sass':
    case 'less':
      return { icon: Hash, color: '#38A5FF' }
    case 'json':
    case 'jsonc':
      return { icon: Braces, color: '#D6A23D' }
    case 'md':
    case 'mdx':
      return { icon: BookOpen, color: '#7892B8' }
    case 'png':
    case 'jpg':
    case 'jpeg':
    case 'gif':
    case 'webp':
    case 'svg':
    case 'ico':
      return { icon: FileImage, color: '#4FB07A' }
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'ps1':
    case 'bat':
    case 'cmd':
      return { icon: Terminal, color: '#7FC96A' }
    case 'sql':
    case 'db':
    case 'sqlite':
      return { icon: Database, color: '#5AA7E8' }
    case 'zip':
    case 'gz':
    case 'tar':
    case 'rar':
    case '7z':
      return { icon: FileArchive, color: '#A988D6' }
    case 'yaml':
    case 'yml':
      return { badge: 'Y', color: '#D97757' }
    case 'toml':
    case 'ini':
      return { icon: FileCog, color: '#9AA3B2' }
    case 'lock':
      return { icon: FileKey, color: '#D6A23D' }
    case 'txt':
    case 'log':
      return { icon: FileText, color: '#8A95A8' }
    default:
      return { icon: FileCode2, color: '#8A95A8' }
  }
}

function getFolderIcon(name: string): IconDefinition | null {
  if (name === 'node_modules') return { icon: Box, color: '#8A95A8' }
  if (['src', 'source'].includes(name)) return { icon: FolderOpen, color: '#5B9BFF' }
  if (['components', 'widgets', 'ui'].includes(name)) return { icon: Atom, color: '#58C4DC' }
  if (['pages', 'routes', 'app', 'views'].includes(name)) return { icon: FolderOpen, color: '#B783FF' }
  if (['api', 'server', 'services'].includes(name)) return { icon: Database, color: '#58C28B' }
  if (['styles', 'theme', 'css'].includes(name)) return { icon: Palette, color: '#F472B6' }
  if (['public', 'assets', 'images', 'img'].includes(name)) return { icon: Image, color: '#4FB07A' }
  if (['scripts', 'bin'].includes(name)) return { icon: Terminal, color: '#7FC96A' }
  if (['config', 'configs', '.config'].includes(name)) return { icon: Settings, color: '#9AA3B2' }
  if (['docs', 'doc'].includes(name)) return { icon: BookOpen, color: '#7892B8' }
  return null
}

function isPackageFile(name: string): boolean {
  return [
    'package.json',
    'package-lock.json',
    'pnpm-lock.yaml',
    'bun.lock',
    'bun.lockb',
    'yarn.lock',
    'cargo.toml',
    'go.mod',
    'requirements.txt',
  ].includes(name)
}

function isConfigFile(name: string): boolean {
  return [
    'tsconfig.json',
    'vite.config.ts',
    'vitest.config.ts',
    'tailwind.config.ts',
    'postcss.config.js',
    'eslint.config.js',
    'prettier.config.js',
    '.prettierrc',
    '.eslintrc',
    '.editorconfig',
  ].includes(name)
}
