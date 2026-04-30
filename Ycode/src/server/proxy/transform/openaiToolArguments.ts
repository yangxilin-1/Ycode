export function stringifyOpenaiToolArguments(value: unknown): string {
  if (typeof value === 'string') return value
  if (value == null) return ''

  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

export function parseOpenaiToolArguments(value: unknown): Record<string, unknown> {
  const raw = stringifyOpenaiToolArguments(value).trim()
  if (!raw) return {}

  const parsed = parseJsonObject(raw)
  if (parsed) return parsed

  return { raw }
}

function parseJsonObject(value: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(value) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    if (typeof parsed === 'string' && parsed !== value) {
      return parseJsonObject(parsed)
    }
  } catch {
    return null
  }

  return null
}
