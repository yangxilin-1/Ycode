/**
 * Skills REST API
 *
 * GET /api/skills              - List installed skills
 * GET /api/skills/detail       - Full skill data
 *       ?source=user|project|bundled&name=xxx
 */

import { ApiError, errorResponse } from '../middleware/errorHandler.js'
import {
  skillService,
  type SkillSource,
} from '../services/skillService.js'

export async function handleSkillsApi(
  req: Request,
  url: URL,
  segments: string[],
): Promise<Response> {
  try {
    if (req.method !== 'GET') {
      throw new ApiError(405, `Method ${req.method} not allowed`, 'METHOD_NOT_ALLOWED')
    }

    const sub = segments[2]
    switch (sub) {
      case undefined:
        return await listSkills(url)
      case 'detail':
        return await getSkillDetail(url)
      default:
        throw ApiError.notFound(`Unknown skills endpoint: ${sub}`)
    }
  } catch (error) {
    return errorResponse(error)
  }
}

async function listSkills(url: URL): Promise<Response> {
  const cwd = getRequestedCwd(url)
  const skills = await skillService.listSkills(cwd)
  return Response.json({ skills })
}

async function getSkillDetail(url: URL): Promise<Response> {
  const source = url.searchParams.get('source')
  const name = url.searchParams.get('name')

  if (!source || !name) {
    throw ApiError.badRequest('Missing required query parameters: source, name')
  }
  if (!isSkillSource(source)) {
    throw ApiError.badRequest(`Unsupported source: ${source}`)
  }

  const cwd = getRequestedCwd(url)
  const detail = await skillService.getSkillDetail(source, name, cwd)
  return Response.json({ detail })
}

function getRequestedCwd(url: URL): string {
  return url.searchParams.get('cwd') || process.cwd()
}

function isSkillSource(value: string): value is SkillSource {
  return value === 'user' || value === 'project' || value === 'bundled'
}
