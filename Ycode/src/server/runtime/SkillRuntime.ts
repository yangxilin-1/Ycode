import {
  skillService,
  type SkillMeta,
  type SkillService,
} from '../services/skillService.js'
import type {
  ToolDefinition,
  ToolExecutionContext,
  ToolExecutionResult,
} from './ToolRuntime.js'

export type SkillRunInput = {
  skill?: string
  name?: string
  args?: string
}

const MAX_SKILL_LISTING_CHARS = 8_000
const MAX_SKILLS_IN_HINT = 80

export class SkillRuntime {
  constructor(private skills: SkillService = skillService) {}

  getDefinition(): ToolDefinition {
    return {
      name: 'Skill',
      description: [
        'Load and apply an installed Ycode Desktop skill.',
        'Use this before responding when a listed skill matches the user task.',
        'The tool returns the skill instructions and base directory so you can continue the task with the right workflow.',
      ].join(' '),
      risk: 'read',
      input_schema: {
        type: 'object',
        required: ['skill'],
        properties: {
          skill: {
            type: 'string',
            description: 'Skill name. You may prefix with project:, user:, or bundled: to force a source.',
          },
          args: {
            type: 'string',
            description: 'Optional user arguments for the skill. These replace $ARGUMENTS and ${ARGUMENTS} in the skill text.',
          },
        },
      },
    }
  }

  async getSystemHint(workDir: string): Promise<string> {
    const skills = (await this.skills.listSkills(workDir))
      .filter((skill) => skill.userInvocable)
      .slice(0, MAX_SKILLS_IN_HINT)
    if (skills.length === 0) return ''

    const lines: string[] = []
    let used = 0
    for (const skill of skills) {
      const line = formatSkillListingLine(skill)
      if (used + line.length > MAX_SKILL_LISTING_CHARS) break
      used += line.length
      lines.push(line)
    }

    if (lines.length === 0) return ''

    return [
      '## Ycode Desktop Skills',
      '',
      'When the user asks for a task that matches a skill below, call the Skill tool before giving the final answer.',
      'After the Skill tool returns instructions, follow those instructions in the same conversation and use other tools as needed.',
      'Do not mention that a skill exists without calling the Skill tool when it is clearly relevant.',
      '',
      'Available skills:',
      ...lines,
    ].join('\n')
  }

  async run(
    input: SkillRunInput | unknown,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult> {
    const request = toSkillRunInput(input)
    const skillName = request.skill.trim()
    if (!skillName) {
      return { content: 'Skill name is required.', isError: true }
    }

    const resolved = await this.skills.resolveSkillPrompt(skillName, context.workDir)
    if (!resolved) {
      const available = await this.availableSkillNames(context.workDir)
      return {
        content: `Skill "${skillName}" not found. Available skills: ${available.join(', ') || '(none)'}`,
        isError: true,
        metadata: { summary: 'Skill not found' },
      }
    }

    const content = applySkillArguments(resolved.content, {
      args: request.args,
      sessionId: context.sessionId,
      skillRoot: resolved.skillRoot,
    })

    return {
      content: [
        `Skill ${resolved.meta.name} loaded.`,
        `Source: ${resolved.meta.source}`,
        '',
        content,
      ].join('\n'),
      metadata: {
        summary: `${resolved.meta.name} skill`,
        filePath: resolved.skillRoot,
      },
    }
  }

  private async availableSkillNames(workDir: string): Promise<string[]> {
    return (await this.skills.listSkills(workDir))
      .map((skill) => skill.name)
      .sort((a, b) => a.localeCompare(b))
  }
}

function formatSkillListingLine(skill: SkillMeta): string {
  const displayName = skill.displayName && skill.displayName !== skill.name
    ? ` (${skill.displayName})`
    : ''
  return `- ${skill.name}${displayName} [${skill.source}]: ${truncateDescription(skill.description)}`
}

function truncateDescription(value: string): string {
  const normalized = value.replace(/\s+/g, ' ').trim()
  if (normalized.length <= 240) return normalized
  return `${normalized.slice(0, 240)}...`
}

function toSkillRunInput(input: SkillRunInput | unknown): Required<Pick<SkillRunInput, 'skill'>> & Pick<SkillRunInput, 'args'> {
  const obj = input && typeof input === 'object'
    ? input as Record<string, unknown>
    : {}
  return {
    skill: typeof obj.skill === 'string'
      ? obj.skill
      : typeof obj.name === 'string'
        ? obj.name
        : '',
    args: typeof obj.args === 'string' ? obj.args : undefined,
  }
}

function applySkillArguments(
  content: string,
  values: {
    args?: string
    sessionId: string
    skillRoot: string
  },
): string {
  const args = values.args ?? ''
  const positional = splitArgs(args)
  let output = content
    .replace(/\$ARGUMENTS/g, args)
    .replace(/\$\{ARGUMENTS\}/g, args)
    .replace(/\$\{CLAUDE_SESSION_ID\}/g, values.sessionId)
    .replace(/\$\{YCODE_SESSION_ID\}/g, values.sessionId)
    .replace(/\$\{CLAUDE_SKILL_DIR\}/g, values.skillRoot)
    .replace(/\$\{YCODE_SKILL_DIR\}/g, values.skillRoot)

  for (let index = 0; index < positional.length; index++) {
    const value = positional[index] ?? ''
    output = output
      .replace(new RegExp(`\\$ARG${index + 1}\\b`, 'g'), value)
      .replace(new RegExp(`\\$\\{ARG${index + 1}\\}`, 'g'), value)
  }

  return output
}

function splitArgs(args: string): string[] {
  const values: string[] = []
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g
  for (const match of args.matchAll(pattern)) {
    values.push(match[1] ?? match[2] ?? match[3] ?? '')
  }
  return values
}
