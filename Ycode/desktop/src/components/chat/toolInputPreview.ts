const FILE_PATH_KEYS = ['file_path', 'filePath', 'filepath', 'path']
const WRITE_CONTENT_KEYS = ['content', 'text', 'new_content', 'newContent']
const OLD_STRING_KEYS = ['old_string', 'oldString', 'old']
const NEW_STRING_KEYS = ['new_string', 'newString', 'new']
const PATCH_KEYS = ['patch', 'diff']

export function normalizePreviewToolInput(toolName: string, input: unknown): Record<string, unknown> {
  const obj = { ...asObject(input) }
  const normalizedName = normalizePreviewToolName(toolName)

  if (normalizedName === 'read_file' || normalizedName === 'write_file' || normalizedName === 'edit_file') {
    const filePath = getFirstStringField(obj, FILE_PATH_KEYS)
    if (filePath) obj.file_path = filePath
  }

  if (normalizedName === 'write_file') {
    const content = getFirstRawStringField(obj, WRITE_CONTENT_KEYS)
    if (content !== undefined) obj.content = content
  }

  if (normalizedName === 'edit_file') {
    const oldString = getFirstRawStringField(obj, OLD_STRING_KEYS)
    const newString = getFirstRawStringField(obj, NEW_STRING_KEYS)
    if (oldString !== undefined) obj.old_string = oldString
    if (newString !== undefined) obj.new_string = newString
  }

  if (normalizedName === 'apply_patch') {
    const patch = getFirstRawStringField(obj, PATCH_KEYS)
    if (patch !== undefined) obj.patch = patch
  }

  return obj
}

export function normalizePreviewToolName(toolName: string): string {
  switch (toolName) {
    case 'Write':
      return 'write_file'
    case 'Edit':
      return 'edit_file'
    case 'Read':
      return 'read_file'
    default:
      return toolName
  }
}

export function getPreviewFilePath(input: Record<string, unknown>): string {
  return getFirstStringField(input, FILE_PATH_KEYS)
}

export function getWriteFileContent(input: Record<string, unknown>): string | undefined {
  return getFirstRawStringField(input, WRITE_CONTENT_KEYS)
}

export function getEditOldString(input: Record<string, unknown>): string | undefined {
  return getFirstRawStringField(input, OLD_STRING_KEYS)
}

export function getEditNewString(input: Record<string, unknown>): string | undefined {
  return getFirstRawStringField(input, NEW_STRING_KEYS)
}

export function getPatchInput(input: Record<string, unknown>): string | undefined {
  return getFirstRawStringField(input, PATCH_KEYS)
}

export function parseStreamingPreviewInput(toolName: string, value: string): Record<string, unknown> {
  const parsed = parseJsonObject(value)
  if (parsed) return normalizePreviewToolInput(toolName, parsed)

  const partial: Record<string, unknown> = {}
  for (const key of [...FILE_PATH_KEYS, ...WRITE_CONTENT_KEYS, ...OLD_STRING_KEYS, ...NEW_STRING_KEYS, ...PATCH_KEYS]) {
    const field = extractPartialJsonStringField(value, key)
    if (field !== undefined) partial[key] = field
  }
  return normalizePreviewToolInput(toolName, partial)
}

export function inferCodeLanguage(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase()
  const langMap: Record<string, string> = {
    astro: 'astro',
    bash: 'bash',
    c: 'c',
    cpp: 'cpp',
    cs: 'csharp',
    css: 'css',
    go: 'go',
    html: 'html',
    java: 'java',
    js: 'javascript',
    jsx: 'jsx',
    json: 'json',
    md: 'markdown',
    php: 'php',
    py: 'python',
    rb: 'ruby',
    rs: 'rust',
    scss: 'scss',
    sh: 'bash',
    sql: 'sql',
    svelte: 'svelte',
    ts: 'typescript',
    tsx: 'tsx',
    vue: 'vue',
    xml: 'xml',
    yaml: 'yaml',
    yml: 'yaml',
    zsh: 'bash',
  }
  return langMap[ext ?? ''] || 'text'
}

function asObject(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' ? input as Record<string, unknown> : {}
}

function getFirstStringField(obj: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = extractNestedString(obj[key])
    if (value !== undefined && value.trim()) return value.trim()
  }
  return ''
}

function getFirstRawStringField(obj: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = extractNestedString(obj[key])
    if (value !== undefined) return value
  }
  return undefined
}

function extractNestedString(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  for (const key of ['file_path', 'filePath', 'filepath', 'path', 'value', 'name', 'content', 'text']) {
    if (typeof record[key] === 'string') return record[key] as string
  }
  return undefined
}

function parseJsonObject(value: string): Record<string, unknown> | null {
  if (!value.trim()) return null
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

function extractPartialJsonStringField(source: string, key: string): string | undefined {
  const pattern = new RegExp(`"${escapeRegExp(key)}"\\s*:\\s*"`, 'g')
  const match = pattern.exec(source)
  if (!match) return undefined
  return readJsonStringValue(source, match.index + match[0].length)
}

function readJsonStringValue(source: string, start: number): string {
  let value = ''
  for (let index = start; index < source.length; index += 1) {
    const char = source[index]
    if (char === '"') return value
    if (char !== '\\') {
      value += char
      continue
    }

    index += 1
    if (index >= source.length) return value
    const escaped = source[index]
    switch (escaped) {
      case '"':
      case '\\':
      case '/':
        value += escaped
        break
      case 'b':
        value += '\b'
        break
      case 'f':
        value += '\f'
        break
      case 'n':
        value += '\n'
        break
      case 'r':
        value += '\r'
        break
      case 't':
        value += '\t'
        break
      case 'u': {
        const hex = source.slice(index + 1, index + 5)
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) return value
        value += String.fromCharCode(Number.parseInt(hex, 16))
        index += 4
        break
      }
      default:
        value += escaped
    }
  }
  return value
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
