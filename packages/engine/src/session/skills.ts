import { z } from 'zod'

import { orgOfRun } from '@shuttle/api'
import {
  filesDigest,
  resolveSkills,
  skillsRoot,
  type PlacedSkill,
  type SkillBundle,
} from '@shuttle/sandbox/skills'

import type { EngineEnv, SessionSandboxStub } from '../env'
import type { SandboxBinding } from './bind-sandbox'

/**
 * A session's skills in its sandbox. The host's `skills` port says which bundles a session gets;
 * they are copied into the session's own folder in the sandbox when it is prepared, and what was
 * placed is recorded so every turn can tell its agent which skills there are without asking the
 * sandbox. Placing them is never what fails a session: one that cannot be given its skills works
 * without them.
 */

const PlacedSkillsSchema = z.object({
  digest: z.string(),
  skills: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      bundle: z.string(),
      path: z.string(),
    }),
  ),
  skipped: z.array(z.string()).default([]),
})

/** What a sandbox holds of a session's skills: the skills, and the fingerprint of their files. */
export type PlacedSkills = z.infer<typeof PlacedSkillsSchema>

type SkillsReader = Pick<DurableObjectStorage, 'get'>
type SkillsStorage = Pick<DurableObjectStorage, 'get' | 'put'>

/** Where a run records the skills placed in one of its sandboxes. */
export function placedSkillsKey(sandboxName: string): string {
  return `shuttle:skills:${sandboxName}`
}

/** For a run with no storage of its own, as in a test: what was placed, by run and sandbox. */
const memoryPlaced = new Map<string, PlacedSkills>()

async function readPlaced(
  storage: SkillsReader | undefined,
  runId: string,
  sandboxName: string,
): Promise<PlacedSkills | null> {
  if (storage === undefined) {
    return memoryPlaced.get(`${runId}\n${sandboxName}`) ?? null
  }

  const stored = PlacedSkillsSchema.safeParse(await storage.get(placedSkillsKey(sandboxName)))

  return stored.success ? stored.data : null
}

/** What asking for a session's skills came to. */
export interface SkillsPlacement {
  /** The skills now in the sandbox. */
  readonly skills: readonly PlacedSkill[]
  /** What the host offered that could not be placed, and why: one line each. */
  readonly skipped: readonly string[]
  /** True when the sandbox's skills are not what they were before. */
  readonly changed: boolean
  /** Why the skills could not be asked for or written, when they could not. */
  readonly failed: string | null
}

/** What a session has of skills in `sandboxName`, with what was left out. */
export async function placedSkills(
  storage: SkillsReader | undefined,
  runId: string,
  sandboxName: string,
): Promise<Pick<SkillsPlacement, 'skills' | 'skipped'>> {
  const placed = await readPlaced(storage, runId, sandboxName)

  return { skills: placed?.skills ?? [], skipped: placed?.skipped ?? [] }
}

/** The skills a session has in `sandboxName`. Empty until they have been placed there. */
export async function sessionSkills(
  storage: SkillsReader | undefined,
  runId: string,
  sandboxName: string,
): Promise<readonly PlacedSkill[]> {
  return (await readPlaced(storage, runId, sandboxName))?.skills ?? []
}

/**
 * Asks the host which skills the session gets and makes the sandbox hold exactly those. The
 * files are written only when they differ from what the sandbox was last given, so a prepared
 * sandbox costs one question of the host and nothing more. `lost` says the sandbox has a new disk
 * since, so they are written whatever was placed before. Says what is now in place: with no
 * port, nothing; when the host or the sandbox fails, what was there before, and why it failed.
 */
export async function placeSessionSkills(
  env: Pick<EngineEnv, 'SKILLS'>,
  storage: SkillsStorage | undefined,
  sandbox: Pick<SessionSandboxStub, 'placeFiles'>,
  sandboxName: string,
  runId: string,
  binding: Pick<SandboxBinding, 'environment' | 'session'>,
  lost = false,
): Promise<SkillsPlacement> {
  const port = env.SKILLS

  if (port === undefined) {
    return { skills: [], skipped: [], changed: false, failed: null }
  }

  const before = await readPlaced(storage, runId, sandboxName)
  const unchanged = { skills: before?.skills ?? [], skipped: before?.skipped ?? [], changed: false }

  try {
    const bundles: readonly SkillBundle[] = await port.bundles({
      runId,
      orgId: orgOfRun(runId),
      scope: binding.environment?.scope ?? null,
      metadata: binding.session?.hostMetadata ?? {},
    })

    const resolved = resolveSkills(runId, bundles)
    const digest = await filesDigest(resolved.files)

    if (before?.digest === digest && !lost) {
      return { ...unchanged, failed: null }
    }

    // Also when there are none any more: the directory is replaced with an empty one.
    if (resolved.files.length > 0 || before !== null) {
      await sandbox.placeFiles(skillsRoot(runId), [...resolved.files])
    }

    const placed: PlacedSkills = {
      digest,
      skills: [...resolved.skills],
      skipped: [...resolved.skipped],
    }

    if (storage === undefined) {
      memoryPlaced.set(`${runId}\n${sandboxName}`, placed)
    } else {
      await storage.put(placedSkillsKey(sandboxName), placed)
    }

    return { skills: placed.skills, skipped: placed.skipped, changed: true, failed: null }
  } catch (cause) {
    // Asked again the next time the sandbox is prepared.
    return { ...unchanged, failed: cause instanceof Error ? cause.message : String(cause) }
  }
}
