type SanitizeAssistantTextOptions = {
  hideDocumentArtifactHints?: boolean
}

export function sanitizeAssistantText(
  content: string,
  options: SanitizeAssistantTextOptions = {},
): string {
  const withoutThinking = content
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '')
    .replace(/<think\b[^>]*>[\s\S]*$/gi, '')
    .replace(/<\/?think\b[^>]*>/gi, '')
    .replace(/^\s*下载地址\s*[:：]\s*\/api\/documents\/[^\s]+(?:\s*)$/gim, '')

  const withoutDocumentHints = options.hideDocumentArtifactHints
    ? withoutThinking
      .split(/\r?\n/)
      .filter((line) => !isDocumentArtifactHintLine(line))
      .join('\n')
    : withoutThinking

  return withoutDocumentHints
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function isDocumentArtifactHintLine(line: string): boolean {
  const value = normalizeStandaloneLine(line)
  if (!value) return false

  if (isDocumentCardInstruction(value)) return true

  const withoutLabel = value
    .replace(/^(?:已生成(?:好了)?(?:的)?|生成(?:完成)?|文档已生成|Word\s*文档|文档|文件|文件名|文档名|下载(?:地址|链接)?|保存路径)\s*[:：]\s*/i, '')
    .trim()

  return isDocxReferenceOnly(withoutLabel)
}

function normalizeStandaloneLine(line: string): string {
  return line
    .trim()
    .replace(/^>\s*/, '')
    .replace(/^(?:[-*+]|\d+[.)])\s+/, '')
    .replace(/[。.!！；;，,：:]+$/, '')
    .trim()
}

function isDocumentCardInstruction(value: string): boolean {
  return (
    /文档卡片.*(?:点击|预览|下载|打开|查看)/.test(value) ||
    /(?:点击|预览|下载|打开|查看).*(?:下方|下面|文档卡片)/.test(value)
  )
}

function isDocxReferenceOnly(value: string): boolean {
  let target = value.trim()
  if (!target) return false

  const markdownLink = target.match(/^\[([^\]\n]+)\]\(([^)\n]+)\)$/)
  if (markdownLink) {
    const label = markdownLink[1]?.trim() ?? ''
    const href = markdownLink[2]?.trim() ?? ''
    return /\.docx$/i.test(label) || /\/api\/documents\/[^\s)]+/i.test(href)
  }

  const angleWrapped = target.match(/^<([^>\n]+)>$/)
  if (angleWrapped) {
    target = angleWrapped[1]?.trim() ?? ''
  }

  if (/^\/api\/documents\/[^\s]+(?:\/(?:file|preview))?$/i.test(target)) {
    return true
  }

  return /^[^<>|\r\n]{1,180}\.docx$/i.test(target)
}
