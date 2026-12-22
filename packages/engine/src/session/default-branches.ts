import { isDemoRepo } from '@shuttle/core/repo-ref'
import { gitAuthEnv } from '@shuttle/git/git-auth'
import { repoAccess } from '@shuttle/sandbox/repo-access'
import { orElse } from '@shuttle/sandbox/text'
import { worktreeRepoPath } from '@shuttle/sandbox/workspace'
import { refreshBranchScript } from '@shuttle/sandbox/workspace-summary'

import type { EngineEnv } from '../env'
import { readSandboxBinding } from './bind-sandbox'
import { prepareSessionSandbox } from './handoff'

/** Longest one repository's default branch is waited for. */
const REFRESH_TIMEOUT_MS = 60_000

/** What a refresh came to, for each repository linked to the session. */
export interface DefaultBranchesRefresh {
  /** The repositories whose `origin/<branch>` is now the origin's own, and the commit it is at. */
  readonly refreshed: readonly {
    readonly repo: string
    readonly branch: string
    readonly sha: string
  }[]
  /** The ones that could not be fetched, which keep what they had, and why. */
  readonly failed: readonly {
    readonly repo: string
    readonly branch: string
    readonly reason: string
  }[]
}

/**
 * Fetches each linked repository's default branch into the session's sandbox, as
 * `origin/<branch>`. The session's agents hold no credential for the origin, so this is how what
 * landed there since the session started reaches them; merging it is left to them, since they
 * may be in the middle of something. The credential goes to each fetch alone.
 */
export async function refreshDefaultBranches(
  env: EngineEnv,
  storage: DurableObjectStorage,
  runId: string,
): Promise<DefaultBranchesRefresh> {
  const binding = await readSandboxBinding(storage, runId)
  const repos = (binding?.repos ?? []).filter((repo) => !isDemoRepo(repo))

  if (binding === null || repos.length === 0) {
    return { refreshed: [], failed: [] }
  }

  const sandbox = await prepareSessionSandbox(env, storage, runId, binding)

  const outcomes = await Promise.all(
    repos.map(async (repo) => {
      const named = { repo: repo.id, branch: repo.defaultBranch }

      try {
        const result = await sandbox.exec(refreshBranchScript(repo.defaultBranch), {
          cwd: worktreeRepoPath(runId, repo.dir),
          timeoutMs: REFRESH_TIMEOUT_MS,
          env: gitAuthEnv([await repoAccess(env, runId, repo)]),
        })

        const sha = result.stdout.trim()

        return result.exitCode === 0 && sha !== ''
          ? { ...named, sha }
          : { ...named, reason: orElse(result.stderr.trim(), `git exited with ${result.exitCode}`) }
      } catch (cause) {
        return { ...named, reason: cause instanceof Error ? cause.message : String(cause) }
      }
    }),
  )

  return {
    refreshed: outcomes.flatMap((outcome) => ('sha' in outcome ? [outcome] : [])),
    failed: outcomes.flatMap((outcome) => ('reason' in outcome ? [outcome] : [])),
  }
}
