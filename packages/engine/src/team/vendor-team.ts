import { orgOfRun } from '@shuttle/api'

import { resolveTeam, workspaceRunId } from '../config'
import type { EngineEnv } from '../env'
import { loomsStub } from '../looms-stub'
import { readSponsor } from '../session/sponsor'
import { DEFAULT_TEAM } from '../team'
import { harnessOffered } from '../vendor/harnesses'

/**
 * The session's team, limited to vendor agents that are actually connected. Without storage
 * (unit tests and definition listings) a session has only Shuttle's own workers.
 */
export async function sessionTeam(
  env: EngineEnv,
  runId: string,
  storage: DurableObjectStorage | undefined,
) {
  if (!storage) {
    return DEFAULT_TEAM
  }

  const team = await resolveTeam(env, storage, runId)

  if (!team.codex && !team.claudeCode && !team.cursor && !team.antigravity) {
    return team
  }

  // Vendor agents run on the sign-in of the person the session is working for, and only those the
  // host offers are ever handed work.
  const ownerId = await readSponsor(storage)

  const connected = new Set(
    ownerId !== null && ownerId !== ''
      ? (
          await loomsStub(env.LOOMS_RUN, workspaceRunId(env, orgOfRun(runId))).listCredentials(
            ownerId,
          )
        ).map((entry) => entry.harness)
      : [],
  )

  return {
    ...team,
    codex: team.codex && connected.has('codex') && harnessOffered(env, 'codex'),
    claudeCode:
      team.claudeCode && connected.has('claude-code') && harnessOffered(env, 'claude-code'),
    cursor: team.cursor && connected.has('cursor') && harnessOffered(env, 'cursor'),
    antigravity:
      team.antigravity && connected.has('antigravity') && harnessOffered(env, 'antigravity'),
  }
}
