import { Schema } from 'effect'

import { sandboxStub, type EngineEnv } from '../env'
import type { LoomsRunStub } from '../looms-stub'
import { readSandboxBinding, sandboxNameForSession } from './bind-sandbox'
import { prepareSessionSandbox } from './handoff'
import { shuttleModule } from './scope'
import { reportSkills } from './signals'
import { placedSkills, placeSessionSkills, type SkillsPlacement } from './skills'

/** A session's skills as they stand in its sandbox. */
export interface SessionSkills extends Pick<SkillsPlacement, 'skills' | 'skipped'> {
  /** The sandbox they are in. Null for a session that has not bound one yet. */
  readonly sandboxName: string | null
}

/** What asking the host for a session's skills anew came to. */
export interface SkillsRefresh extends SessionSkills, Pick<SkillsPlacement, 'changed' | 'failed'> {}

type SkillsStore = DurableObjectStorage

/** The skills in the sandbox the session's files are in, or will be when it first works. */
export async function readSessionSkills(
  env: EngineEnv,
  storage: SkillsStore,
  runId: string,
): Promise<SessionSkills> {
  const binding = await readSandboxBinding(storage, runId)

  if (binding === null) {
    return { sandboxName: null, skills: [], skipped: [] }
  }

  const sandboxName = await sandboxNameForSession(env, storage, runId, binding.sandboxName)

  return { sandboxName, ...(await placedSkills(storage, runId, sandboxName)) }
}

/**
 * Asks the host which skills the session gets now and makes its sandbox hold those, without
 * waiting for the sandbox to be prepared again. An agent has them from its next turn. A session
 * with no sandbox bound has nothing to refresh: it is given its skills when it binds one.
 */
export async function refreshSessionSkills(
  env: EngineEnv,
  storage: SkillsStore,
  runId: string,
): Promise<SkillsRefresh> {
  const binding = await readSandboxBinding(storage, runId)

  if (binding === null) {
    return { sandboxName: null, skills: [], skipped: [], changed: false, failed: null }
  }

  const sandboxName = await sandboxNameForSession(env, storage, runId, binding.sandboxName)

  const placement = await placeSessionSkills(
    env,
    storage,
    sandboxStub(env, sandboxName),
    sandboxName,
    runId,
    binding,
  )

  return { sandboxName, ...placement }
}

/**
 * Refreshes a session's skills and, when they changed, says so on the session as `actorId`. It
 * answers once that is recorded, not when the session has acted on it.
 */
export async function refreshAndReportSkills(
  session: Pick<LoomsRunStub, 'refreshSkills' | 'signal'>,
  actorId: string,
): Promise<SkillsRefresh> {
  const refreshed = await session.refreshSkills()

  if (refreshed.changed && refreshed.sandboxName !== null) {
    const report = reportSkills({
      sandboxName: refreshed.sandboxName,
      skills: refreshed.skills.map(({ name, description, bundle }) => ({
        name,
        description,
        bundle,
      })),
      skipped: [...refreshed.skipped],
    })

    await session.signal([{ ...report, origin: { type: 'external', actorId } }], {
      wake: 'schedule',
    })
  }

  return refreshed
}

/** The event that says which skills a session's sandbox holds. */
export function skillsPlaced(
  sandboxName: string,
  placement: Pick<SkillsPlacement, 'skills' | 'skipped'>,
) {
  return shuttleModule.input('skills.placed', {
    sandboxName,
    skills: placement.skills.map(({ name, description, bundle }) => ({
      name,
      description,
      bundle,
    })),
    skipped: [...placement.skipped],
  })
}

/**
 * Prepares the session's sandbox, which gives it its skills, and answers with the event that
 * says which it has. Nothing for a session with no sandbox bound, or on a host with no skills
 * port, which has none to give: nothing is prepared for it. Nothing either when the sandbox
 * cannot be reached, which leaves the session without the report and not without its turn: the
 * skills are placed again whenever the sandbox is next prepared.
 */
export async function placeAndReportSkills(
  env: EngineEnv,
  storage: DurableObjectStorage | undefined,
  runId: string,
) {
  const binding = await readSandboxBinding(storage, runId)

  if (binding === null || env.SKILLS === undefined) {
    return []
  }

  try {
    await prepareSessionSandbox(env, storage, runId, binding)

    const sandboxName = await sandboxNameForSession(env, storage, runId, binding.sandboxName)

    return [skillsPlaced(sandboxName, await placedSkills(storage, runId, sandboxName))]
  } catch {
    return []
  }
}

/** Gives the session its skills once its sandbox is bound, and says on the session which it has. */
export function createPlaceSkillsEffect(env: EngineEnv, storage?: DurableObjectStorage) {
  return shuttleModule.effect({
    type: 'shuttle.placeSkills',
    placement: 'local',
    input: Schema.Struct({}),
    execute: (_input, ctx) => placeAndReportSkills(env, storage, ctx.runId),
  })
}
