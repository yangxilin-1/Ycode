import { spawn } from 'node:child_process'
import * as fs from 'node:fs/promises'
import * as fsSync from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const runtimeDir = path.dirname(fileURLToPath(import.meta.url))
const localRoot = path.resolve(runtimeDir, '..')

const DEFAULT_MODEL_ALIAS = 'gemma-4-26B-A4B-it-UD-IQ3_S'
const DEFAULT_CONFIG_FILE = 'llama.cpp.env'
const DEFAULT_HOST = '127.0.0.1'
const DEFAULT_PORT = 8012

const DEFAULT_CONFIG = `# Ycode local llama.cpp runtime config.
# This file intentionally lives outside the Ycode source folder.

LLAMA_CPP_SOURCE_DIR=llama.cpp
LLAMA_CPP_BINARY_PATH=
LLAMA_CPP_AUTO_START=true
LLAMA_CPP_STARTUP_TIMEOUT_SECONDS=240
LLAMA_CPP_HOST=127.0.0.1
LLAMA_CPP_PORT=8012
LLAMA_CPP_MODEL_PATH=../../mode-b/models/gemma-4-26B-A4B/gemma-4-26B-A4B-it-UD-IQ3_S.gguf
LLAMA_CPP_MMPROJ_PATH=../../mode-b/models/gemma-4-26B-A4B/mmproj-F16.gguf
LLAMA_CPP_MODEL_ALIAS=gemma-4-26B-A4B-it-UD-IQ3_S
LLAMA_CPP_CTX_SIZE=16384
LLAMA_CPP_N_PREDICT=2048
LLAMA_CPP_N_GPU_LAYERS=99
LLAMA_CPP_PARALLEL=1
LLAMA_CPP_N_CPU_MOE_LAYERS=0
LLAMA_CPP_THREADS_HTTP=8
LLAMA_CPP_FLASH_ATTN=auto
LLAMA_CPP_REASONING=off
LLAMA_CPP_REASONING_FORMAT=none
LLAMA_CPP_REASONING_BUDGET=-1
LLAMA_CPP_EXTRA_ARGS=["--metrics","--slots","--no-webui","-ctk","q8_0","-ctv","q8_0","--jinja"]
LLAMA_CPP_LOG_PATH=logs/llama-server.log
`

export class LocalLlamaService {
  static startPromise = null

  static async getPublicConfig() {
    const config = await this.loadConfig()
    return {
      available: Boolean(
        config.binaryPath &&
        config.modelPath &&
        fsSync.existsSync(config.binaryPath) &&
        fsSync.existsSync(config.modelPath)
      ),
      autoStart: config.autoStart,
      baseUrl: this.baseUrl(config),
      modelAlias: config.modelAlias,
      apiFormat: 'openai_chat',
      configPath: config.configPath,
      running: await this.isRunning(config),
    }
  }

  static async startConfigured(options = {}) {
    const config = await this.loadConfig()
    if (!options.force && !config.autoStart) return
    if (await this.isRunning(config)) return
    if (this.startPromise) return this.startPromise

    await this.startProcess(config)
    this.startPromise = this.waitForReady(config)
      .catch((err) => {
        console.warn('[LocalLlama] llama.cpp did not become ready:', err)
      })
      .finally(() => {
        this.startPromise = null
      })
    return this.startPromise
  }

  static async startProcess(config) {
    if (!config.binaryPath || !fsSync.existsSync(config.binaryPath)) {
      throw new Error(`llama-server not found: ${config.binaryPath}`)
    }
    if (!config.modelPath || !fsSync.existsSync(config.modelPath)) {
      throw new Error(`model file not found: ${config.modelPath}`)
    }

    await fs.mkdir(path.dirname(config.logPath), { recursive: true })
    const logFd = fsSync.openSync(config.logPath, 'a')

    const args = this.buildArgs(config)
    const child = spawn(config.binaryPath, args, {
      cwd: path.dirname(config.binaryPath),
      detached: true,
      stdio: ['ignore', logFd, logFd],
      windowsHide: true,
    })
    child.unref()

    console.log(`[LocalLlama] starting llama.cpp at ${this.baseUrl(config)} with model ${config.modelAlias}`)
  }

  static buildArgs(config) {
    const args = [
      '-m', config.modelPath,
      '--host', config.host,
      '--port', String(config.port),
      '--alias', config.modelAlias,
    ]

    if (config.mmprojPath) args.push('--mmproj', config.mmprojPath)
    if (config.ctxSize) args.push('-c', config.ctxSize)
    if (config.nPredict) args.push('-n', config.nPredict)
    if (config.nGpuLayers) args.push('-ngl', config.nGpuLayers)
    if (config.parallel) args.push('--parallel', config.parallel)
    if (config.nCpuMoeLayers && config.nCpuMoeLayers !== '0') args.push('--n-cpu-moe', config.nCpuMoeLayers)
    if (config.threadsHttp) args.push('--threads-http', config.threadsHttp)
    if (config.flashAttn) args.push('--flash-attn', config.flashAttn)
    if (config.reasoning) args.push('--reasoning', config.reasoning)
    if (config.reasoningFormat) args.push('--reasoning-format', config.reasoningFormat)
    if (config.reasoningBudget) args.push('--reasoning-budget', config.reasoningBudget)

    args.push(...config.extraArgs)
    return args
  }

  static async waitForReady(config) {
    const deadline = Date.now() + config.startupTimeoutSeconds * 1000
    while (Date.now() < deadline) {
      if (await this.isRunning(config)) return
      await new Promise((resolve) => setTimeout(resolve, 1500))
    }
    throw new Error(`startup timed out after ${config.startupTimeoutSeconds}s`)
  }

  static async isRunning(config) {
    try {
      const response = await fetch(`${this.baseUrl(config)}/v1/models`, {
        signal: AbortSignal.timeout(1500),
      })
      return response.ok
    } catch {
      return false
    }
  }

  static async loadConfig() {
    const configDir = this.getConfigDir()
    const configPath = path.join(configDir, DEFAULT_CONFIG_FILE)
    const baseDir = path.resolve(configDir, '..')
    await this.ensureConfigFile(configDir, configPath)

    const raw = parseEnvFile(await fs.readFile(configPath, 'utf-8'))
    const host = raw.LLAMA_CPP_HOST || DEFAULT_HOST
    const port = parseInteger(raw.LLAMA_CPP_PORT, DEFAULT_PORT)
    const sourceDir = resolveConfiguredPath(raw.LLAMA_CPP_SOURCE_DIR || 'llama.cpp', baseDir, configDir)
    const binaryPath = raw.LLAMA_CPP_BINARY_PATH
      ? resolveConfiguredPath(raw.LLAMA_CPP_BINARY_PATH, baseDir, configDir)
      : findLlamaServerBinary(sourceDir)
    const modelPath = resolveConfiguredPath(
      raw.LLAMA_CPP_MODEL_PATH || '../../mode-b/models/gemma-4-26B-A4B/gemma-4-26B-A4B-it-UD-IQ3_S.gguf',
      baseDir,
      configDir,
    )
    const mmprojPath = raw.LLAMA_CPP_MMPROJ_PATH
      ? resolveConfiguredPath(raw.LLAMA_CPP_MMPROJ_PATH, baseDir, configDir)
      : undefined

    return {
      configDir,
      configPath,
      baseDir,
      sourceDir,
      binaryPath,
      autoStart: parseBoolean(raw.LLAMA_CPP_AUTO_START, true),
      startupTimeoutSeconds: parseInteger(raw.LLAMA_CPP_STARTUP_TIMEOUT_SECONDS, 240),
      host,
      port,
      modelPath,
      mmprojPath,
      modelAlias: raw.LLAMA_CPP_MODEL_ALIAS || modelAliasFromPath(modelPath),
      ctxSize: raw.LLAMA_CPP_CTX_SIZE,
      nPredict: raw.LLAMA_CPP_N_PREDICT,
      nGpuLayers: raw.LLAMA_CPP_N_GPU_LAYERS,
      parallel: raw.LLAMA_CPP_PARALLEL,
      nCpuMoeLayers: raw.LLAMA_CPP_N_CPU_MOE_LAYERS,
      threadsHttp: raw.LLAMA_CPP_THREADS_HTTP,
      flashAttn: raw.LLAMA_CPP_FLASH_ATTN,
      reasoning: raw.LLAMA_CPP_REASONING,
      reasoningFormat: raw.LLAMA_CPP_REASONING_FORMAT,
      reasoningBudget: raw.LLAMA_CPP_REASONING_BUDGET,
      extraArgs: parseExtraArgs(raw.LLAMA_CPP_EXTRA_ARGS),
      logPath: resolveConfiguredPath(raw.LLAMA_CPP_LOG_PATH || 'logs/llama-server.log', baseDir, configDir),
    }
  }

  static async ensureConfigFile(configDir, configPath) {
    await fs.mkdir(configDir, { recursive: true })
    try {
      await fs.access(configPath)
    } catch {
      await fs.writeFile(configPath, DEFAULT_CONFIG, 'utf-8')
    }
  }

  static getConfigDir() {
    const configured = process.env.YCODE_LOCAL_CONFIG_DIR || process.env.LOCAL_LLAMA_CONFIG_DIR
    if (configured) return path.resolve(configured)
    return localRoot
  }

  static baseUrl(config) {
    return `http://${config.host}:${config.port}`
  }
}

function parseEnvFile(raw) {
  const env = {}
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const separator = trimmed.indexOf('=')
    if (separator === -1) continue
    const key = trimmed.slice(0, separator).trim()
    let value = trimmed.slice(separator + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    env[key] = value
  }
  return env
}

function parseBoolean(value, fallback) {
  if (value == null || value === '') return fallback
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase())
}

function parseInteger(value, fallback) {
  const parsed = Number.parseInt(value || '', 10)
  return Number.isFinite(parsed) ? parsed : fallback
}

function parseExtraArgs(value) {
  if (!value) return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : []
  } catch {
    return value.split(/\s+/).filter(Boolean)
  }
}

function resolveConfiguredPath(value, baseDir, configDir) {
  if (path.isAbsolute(value)) return path.normalize(value)
  const candidates = [
    path.resolve(configDir, value),
    path.resolve(baseDir, value),
    path.resolve(process.cwd(), value),
  ]
  return candidates.find((candidate) => fsSync.existsSync(candidate)) ?? candidates[0]
}

function findLlamaServerBinary(sourceDir) {
  const executable = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'
  const candidates = [
    path.join(sourceDir, 'build', 'bin', 'Release', executable),
    path.join(sourceDir, 'build', 'bin', executable),
    path.join(sourceDir, 'build', 'bin', 'Debug', executable),
    path.join(sourceDir, executable),
  ]
  return candidates.find((candidate) => fsSync.existsSync(candidate)) ?? candidates[0]
}

function modelAliasFromPath(modelPath) {
  const parsed = path.parse(modelPath)
  return parsed.name || DEFAULT_MODEL_ALIAS
}
