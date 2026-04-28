import * as os from 'node:os'
import * as path from 'node:path'

export function getYcodeConfigDir(): string {
  return (
    process.env.YCODE_CONFIG_DIR ||
    process.env.YCODE_DATA_DIR ||
    path.join(os.homedir(), '.ycode')
  )
}

export function getAdaptersConfigPath(): string {
  return path.join(getYcodeConfigDir(), 'adapters.json')
}

export function getAdapterSessionsPath(): string {
  return path.join(getYcodeConfigDir(), 'adapter-sessions.json')
}

export function getAdapterDownloadsDir(): string {
  return path.join(getYcodeConfigDir(), 'im-downloads')
}
