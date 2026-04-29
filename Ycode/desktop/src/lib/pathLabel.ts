export function getPathLabel(path?: string | null, fallback = '') {
  if (!path) return fallback
  return path.split(/[\\/]/).filter(Boolean).pop() || fallback || path
}
