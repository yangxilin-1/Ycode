import path from 'path'
import os from 'os'

export function getAppDataDir(): string {
  return (
    process.env.YCODE_DATA_DIR ||
    process.env.YCODE_CONFIG_DIR ||
    path.join(os.homedir(), '.ycode')
  )
}

export function getDesktopInstallDir(): string | null {
  const explicit = process.env.YCODE_APP_ROOT || process.env.YCODE_INSTALL_DIR
  if (explicit?.trim()) return explicit

  if (process.execPath && !process.execPath.includes(`${path.sep}.bun${path.sep}`)) {
    return path.dirname(process.execPath)
  }

  return null
}

export function getDocumentArtifactsDir(): string {
  if (process.env.YCODE_DOCUMENTS_DIR?.trim()) {
    return process.env.YCODE_DOCUMENTS_DIR
  }

  const installDir = getDesktopInstallDir()
  if (installDir) {
    return path.join(installDir, 'Ycode Documents')
  }

  return path.join(getAppDataDir(), 'documents')
}

export function getDocumentArtifactCandidateDirs(): string[] {
  const dirs: string[] = []
  const add = (dir: string | null | undefined) => {
    if (!dir?.trim()) return
    const resolved = path.resolve(dir)
    if (!dirs.some((existing) => path.resolve(existing) === resolved)) {
      dirs.push(dir)
    }
  }

  add(getDocumentArtifactsDir())
  add(path.join(getAppDataDir(), 'documents'))

  const installDir = getDesktopInstallDir()
  if (installDir) {
    add(path.join(installDir, 'Ycode Documents'))
  }

  return dirs
}

export function getDesktopConfigDir(): string {
  return (
    process.env.YCODE_CONFIG_DIR ||
    process.env.YCODE_DATA_DIR ||
    getAppDataDir()
  )
}

export function getOfficialClaudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
}

export function getProjectsDir(): string {
  return path.join(getDesktopConfigDir(), 'projects')
}
