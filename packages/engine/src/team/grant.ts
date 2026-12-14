import { Predicate } from 'effect'

import type { AgentPolicy } from '@shuttle/api'
import type { ToolLike } from '@swirls/looms/agent'

/** Whether a tool only looks, or can change something: files, the sandbox, what people see. */
export type ToolAccess = 'read' | 'write'

/**
 * A tool as a team holds it. A tool with no `access` is taken to write, so one a host adds
 * without saying is withheld wherever only reading is allowed.
 */
export interface TeamTool {
  readonly tool: ToolLike
  readonly access?: ToolAccess
}

/** A tool an agent is declared with: one of Shuttle's, or a host's own tool as it is. */
export type TeamToolEntry = TeamTool | ToolLike

export function teamTool(entry: TeamToolEntry): TeamTool {
  return 'kind' in entry ? { tool: entry } : entry
}

export function accessOf(entry: TeamToolEntry): ToolAccess {
  return teamTool(entry).access ?? 'write'
}

/** The tools themselves, as a Looms agent takes them. */
export function toolsOf(entries: readonly TeamToolEntry[]): ToolLike[] {
  return entries.map((entry) => teamTool(entry).tool)
}

/**
 * What an agent keeps under the session's permissions: everything when it may build, and only
 * what reads when the session, or the task it was handed, is a plan or a review.
 */
export function narrowToMode(
  entries: readonly TeamToolEntry[],
  mode: AgentPolicy['mode'],
): TeamTool[] {
  const held = entries.map(teamTool)

  return mode === 'build' ? held : held.filter((entry) => accessOf(entry) === 'read')
}

/**
 * What a helper may hold of the tools asked for it, each named or given as a tool: only those its
 * recruiter holds, and each as the recruiter holds it, so a helper never has a tool, or an
 * access, its recruiter lacks.
 */
export function narrowToRecruiter(
  requested: readonly (TeamToolEntry | string)[],
  recruiter: readonly TeamToolEntry[],
): TeamTool[] {
  const held = new Map(recruiter.map((entry) => [teamTool(entry).tool.name, teamTool(entry)]))
  const granted = new Map<string, TeamTool>()

  for (const entry of requested) {
    const name = Predicate.isString(entry) ? entry : teamTool(entry).tool.name
    const own = held.get(name)

    if (own !== undefined) {
      granted.set(name, own)
    }
  }

  return [...granted.values()]
}
