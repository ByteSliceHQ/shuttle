import { z } from 'zod'

import { RepoRefZ } from '@shuttle/api'
import { DEFAULT_DEFINITION_VERSION, defineKind } from '@swirls/looms/core'

import { AttachmentInputSchema } from '../agents/attachment-input'

const LessonSchema = z.object({
  id: z.string(),
  text: z.string(),
  scope: z.string().optional(),
})

/**
 * A repository as a launch input carries it: a `RepoRef`, or, in a launch an earlier release
 * persisted, the GitHub record it replaced. The session reads either with `readRepoRef`.
 */
const LaunchRepoSchema = z.union([
  RepoRefZ,
  z.object({
    installationId: z.number(),
    owner: z.string(),
    name: z.string(),
    fullName: z.string(),
    defaultBranch: z.string(),
    private: z.boolean(),
  }),
])

const PullRefSchema = z.object({
  /** The `RepoRef` id of the pull request's repository. Absent in earlier releases. */
  repo: z.string().optional(),
  fullName: z.string(),
  number: z.number(),
  headSha: z.string(),
  baseSha: z.string(),
})

/** Setup commands and environment variable names: names and commands only, never values. */
export const SessionEnvironmentZ = z.object({
  scope: z.string().nullable(),
  setup: z.array(z.object({ repo: z.string(), command: z.string() })),
  env: z.array(z.string()),
})

export const ChangeBranchesZ = z.object({ prefix: z.string() })

export const ShuttleSessionInputSchema = z.object({
  goal: z.string(),
  attachments: z.array(AttachmentInputSchema).optional(),
  repoUrl: z.string().nullable().optional(),
  folderId: z.string().nullable().optional(),
  workspaceRunId: z.string().nullable().optional(),
  /** The person who started the session. */
  ownerId: z.string().nullable().optional(),
  /**
   * The name of the team of agents the session runs on, one the host offers. Absent: the host's
   * default team, or its review team for a session on a pull request.
   */
  team: z.string().nullable().optional(),
  sandboxName: z.string().nullable().optional(),
  repos: z.array(LaunchRepoSchema).optional(),
  /** Per repository id, the commit the session starts from. */
  baseShas: z.record(z.string(), z.string()).optional(),
  /** Setup commands and environment variable names. Absent: none. */
  environment: SessionEnvironmentZ.optional(),
  /** How the branches the session publishes are named. Absent: Shuttle's own naming. */
  changeBranches: ChangeBranchesZ.optional(),
  playbookRunId: z.string().nullable().optional(),
  playbookVersion: z.number().optional(),
  lessons: z.array(LessonSchema).optional(),
  pull: PullRefSchema.optional(),
  /** What the host that started the session attached to it. Carried, never read. */
  hostMetadata: z.record(z.string(), z.string()).optional(),
})

export type ShuttleSessionInput = z.infer<typeof ShuttleSessionInputSchema>

export function defineShuttleSession(def: {
  readonly name: string
  readonly description?: string
  readonly version?: string
}) {
  return defineKind('shuttle-session', {
    name: def.name,
    version: def.version ?? DEFAULT_DEFINITION_VERSION,
    description: def.description,
    input: ShuttleSessionInputSchema,
  })
}

export const codingSession = defineShuttleSession({
  name: 'coding',
  description: 'Root coding session: a team of agents led by one that takes every message',
})

export const reviewSession = defineShuttleSession({
  name: 'review',
  description: 'Pull request review session with reviewer agent',
})
