import { z } from 'zod'

import type { VendorHarnessId } from './harness'
import { harnessOffered } from './vendor/harnesses'

/**
 * Who Shuttle's conductor may hand work to in a session: its own workers and any connected
 * vendor agents. This is what makes a session hybrid.
 */
export const PRESETS = [
  'none',
  'codex-builds-claude-reviews',
  'claude-builds-codex-reviews',
  'claude-plans-codex-implements',
] as const

export type PresetId = (typeof PRESETS)[number]

export interface Team {
  /** Shuttle's own workers, on OpenRouter. */
  readonly workers: boolean
  readonly codex: boolean
  readonly claudeCode: boolean
  readonly cursor: boolean
  readonly antigravity: boolean
  /** Standing roles for the agents, or `none` to let the conductor decide. */
  readonly preset: PresetId
}

export const DEFAULT_TEAM: Team = {
  workers: true,
  codex: false,
  claudeCode: false,
  cursor: false,
  antigravity: false,
  preset: 'none',
}
export const TEAM_STORAGE_KEY = 'shuttle:team'

/** How a task is framed for the agent that receives it. */
export type DelegateMode = 'build' | 'review' | 'plan'

/** A team as a caller may state it: any part may be missing, and a preset is only a name. */
export interface TeamInput {
  readonly workers?: boolean
  readonly codex?: boolean
  readonly claudeCode?: boolean
  readonly cursor?: boolean
  readonly antigravity?: boolean
  readonly preset?: string
}

/**
 * Reads a team leniently: a part that is missing or not a boolean counts as off, except `workers`,
 * which counts as on. A team always has someone to do the work, and a preset only stands when
 * both agents it names are on the team.
 */
const TeamSchema = z
  .object({
    workers: z.boolean().catch(true),
    codex: z.boolean().catch(false),
    claudeCode: z.boolean().catch(false),
    cursor: z.boolean().catch(false),
    antigravity: z.boolean().catch(false),
    preset: z.enum(PRESETS).catch('none'),
  })
  .transform(({ workers, codex, claudeCode, cursor, antigravity, preset }): Team => ({
    workers: workers || (!codex && !claudeCode && !cursor && !antigravity),
    codex,
    claudeCode,
    cursor,
    antigravity,
    preset: codex && claudeCode ? preset : 'none',
  }))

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

export interface PresetRoles {
  readonly readOnlyMember?: 'codex' | 'claude-code'
  readonly codex?: string
  readonly claudeCode?: string
}

/** What a preset asks of each agent. The conductor reads these on its delegate tools. */
export function presetRoles(preset: PresetId): PresetRoles {
  switch (preset) {
    case 'codex-builds-claude-reviews': {
      return {
        readOnlyMember: 'claude-code',
        codex:
          'Role this session: Codex builds. Give it the implementation work. Claude Code reviews are unavailable. Tell the user and ask before assigning another reviewer.',
      }
    }

    case 'claude-builds-codex-reviews': {
      return {
        readOnlyMember: 'codex',
        claudeCode:
          'Role this session: Claude Code builds. Give it the implementation work. Codex reviews are unavailable. Tell the user and ask before assigning another reviewer.',
      }
    }

    case 'claude-plans-codex-implements': {
      return {
        readOnlyMember: 'claude-code',
        codex:
          'Role this session: Codex implements. Claude Code planning is unavailable. Explain this and ask the user before implementing without that plan.',
      }
    }

    case 'none': {
      return {}
    }
  }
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
