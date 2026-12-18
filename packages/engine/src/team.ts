import { z } from 'zod'

import type { VendorHarnessId } from './harness'
import { harnessOffered } from './vendor/harnesses'

/**
 * Which vendor agents a session's lead may hand work to, each on the person's own subscription.
 * A host's team declares the vendor agents as members; this says which of them a session uses.
 */
export interface Team {
  readonly codex: boolean
  readonly claudeCode: boolean
  readonly cursor: boolean
  readonly antigravity: boolean
}

export const DEFAULT_TEAM: Team = {
  codex: false,
  claudeCode: false,
  cursor: false,
  antigravity: false,
}
export const TEAM_STORAGE_KEY = 'shuttle:team'

/** How a task is framed for the agent that receives it. */
export type DelegateMode = 'build' | 'review' | 'plan'

/** A team as a caller may state it: any part may be missing. */
export interface TeamInput {
  readonly codex?: boolean
  readonly claudeCode?: boolean
  readonly cursor?: boolean
  readonly antigravity?: boolean
}

/** Reads a team leniently: a part that is missing or not a boolean counts as off. */
const TeamSchema = z.object({
  codex: z.boolean().catch(false),
  claudeCode: z.boolean().catch(false),
  cursor: z.boolean().catch(false),
  antigravity: z.boolean().catch(false),
})

/** A valid team from a stated one, or null. */
export function parseTeam(value: TeamInput | null): Team | null {
  return TeamSchema.safeParse(value).data ?? null
}

export function onTeam(team: Team, harness: VendorHarnessId): boolean {
  return (
    (harness === 'codex' && team.codex) ||
    (harness === 'claude-code' && team.claudeCode) ||
    (harness === 'cursor' && team.cursor) ||
    (harness === 'antigravity' && team.antigravity)
  )
}

/** Whether every agent on `team` is one the host offers (`harnessOffered`). */
export function teamOffered(env: { readonly HARNESSES?: readonly string[] }, team: Team): boolean {
  const members: readonly (readonly [boolean, VendorHarnessId])[] = [
    [team.codex, 'codex'],
    [team.claudeCode, 'claude-code'],
    [team.cursor, 'cursor'],
    [team.antigravity, 'antigravity'],
  ]

  return members.every(([on, harness]) => !on || harnessOffered(env, harness))
}

type TeamStorage = Pick<DurableObjectStorage, 'get' | 'put'>

/** The team set on this run, or null when none has been chosen for it yet. */
export async function readPinnedTeam(storage: TeamStorage): Promise<Team | null> {
  return TeamSchema.safeParse(await storage.get(TEAM_STORAGE_KEY)).data ?? null
}

export async function writeStoredTeam(
  storage: TeamStorage,
  value: TeamInput | null,
): Promise<Team> {
  const team = parseTeam(value)

  if (team === null) {
    throw new Error('invalid team')
  }

  await storage.put(TEAM_STORAGE_KEY, team)
  return team
}

/** Frames a task for the agent receiving it, according to its mode. */
export function frameTask(text: string, mode: DelegateMode | undefined): string {
  if (mode === 'review') {
    return [
      'Review task. Do not modify any files.',
      'Look at the current uncommitted changes in the worktree (for example with `git status` and `git diff`, or by reading the files named below) and report concrete findings: bugs, regressions, missed requirements and risky choices, each with its file and line. Say plainly if you find nothing wrong.',
      '',
      text,
    ].join('\n')
  }

  if (mode === 'plan') {
    return [
      'Planning task. Do not modify any files.',
      'Read what you need, then reply with a concrete, ordered implementation plan another engineer can follow: the files to change, what to change in each, and how to verify it.',
      '',
      text,
    ].join('\n')
  }

  return text
}
