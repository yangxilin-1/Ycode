import type { SessionMode } from '../services/sessionService.js'
import { skillService } from '../services/skillService.js'

export type DesktopSlashCommand = {
  name: string
  description: string
  aliases?: string[]
  modes: SessionMode[]
  prompt: string
}

const COMMANDS: DesktopSlashCommand[] = [
  {
    name: 'explain',
    description: 'Turn this into an explanation request',
    aliases: ['解释'],
    modes: ['chat', 'code'],
    prompt: 'Explain this clearly and practically.',
  },
  {
    name: 'summarize',
    description: 'Ask for a concise summary',
    aliases: ['总结', '摘要'],
    modes: ['chat', 'code'],
    prompt: 'Summarize the important points, decisions, and next steps.',
  },
  {
    name: 'review',
    description: 'Review the current project or supplied code',
    aliases: ['审查', '评审'],
    modes: ['code'],
    prompt: 'Review the project for bugs, risky behavior, missing tests, and professional desktop-app quality issues. Start with concrete findings.',
  },
  {
    name: 'fix',
    description: 'Ask the agent to diagnose and fix a problem',
    aliases: ['修复'],
    modes: ['code'],
    prompt: 'Diagnose the issue and make the smallest safe fix. Explain what changed and how it was verified.',
  },
  {
    name: 'test',
    description: 'Ask for relevant tests or verification',
    aliases: ['测试', '验证'],
    modes: ['code'],
    prompt: 'Find the relevant test strategy, run or suggest focused verification, and fix failures that are directly related.',
  },
  {
    name: 'read',
    description: 'Ask the agent to inspect files',
    aliases: ['读取', '查看'],
    modes: ['code'],
    prompt: 'Inspect the relevant files first, then answer with file references and a concise conclusion.',
  },
  {
    name: 'search',
    description: 'Ask the agent to search the project',
    aliases: ['搜索', '查找'],
    modes: ['code'],
    prompt: 'Search the project for the relevant implementation points before answering.',
  },
  {
    name: 'commit-message',
    description: 'Draft a commit message from the current change',
    aliases: ['提交信息'],
    modes: ['code'],
    prompt: 'Draft a professional commit message for the current change. Include a short subject and useful body bullets.',
  },
]

export function getDesktopSlashCommands(mode: SessionMode): Array<{
  name: string
  description: string
  aliases?: string[]
}> {
  return COMMANDS
    .filter((command) => command.modes.includes(mode))
    .map(({ name, description, aliases }) => ({ name, description, aliases }))
}

export function expandDesktopSlashCommand(
  raw: string,
  mode: SessionMode,
): string {
  const parsed = parseSlashCommand(raw)
  if (!parsed) return raw

  const command = findCommand(parsed.name, mode)
  if (!command) return raw

  return parsed.rest ? `${command.prompt}\n\nUser detail:\n${parsed.rest}` : command.prompt
}

export async function expandDesktopSlashCommandForRuntime(
  raw: string,
  mode: SessionMode,
  cwd?: string,
): Promise<string> {
  const expanded = expandDesktopSlashCommand(raw, mode)
  if (expanded !== raw || mode !== 'code') return expanded

  const parsed = parseSlashCommand(raw)
  if (!parsed || !cwd) return raw

  const resolved = await skillService.resolveSkillPrompt(parsed.name, cwd).catch(() => null)
  if (!resolved?.meta.userInvocable) return raw

  return [
    `First action: call the Skill tool with skill "${parsed.name}"${parsed.rest ? ` and args "${parsed.rest}"` : ''}.`,
    'After the Skill tool returns, follow its instructions and complete the user request.',
    parsed.rest ? `\nUser detail:\n${parsed.rest}` : '',
  ].filter(Boolean).join('\n')
}

function parseSlashCommand(raw: string): { name: string; rest: string } | null {
  const trimmed = raw.trim()
  const match = trimmed.match(/^\/([^/\s]+)(?:\s+([\s\S]*))?$/u)
  if (!match) return null

  return {
    name: match[1] ?? '',
    rest: match[2]?.trim() ?? '',
  }
}

function findCommand(name: string, mode: SessionMode): DesktopSlashCommand | null {
  const normalized = name.trim().toLowerCase()
  return COMMANDS.find((entry) =>
    entry.modes.includes(mode) &&
    (
      entry.name.toLowerCase() === normalized ||
      (entry.aliases ?? []).some((alias) => alias.toLowerCase() === normalized)
    ),
  ) ?? null
}
