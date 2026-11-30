import { z } from 'zod'

import { RepoRefZ } from '@shuttle/api'
import { githubFullName, githubOrigin, readRepoRef } from '@shuttle/core/repo-ref'
import { ensureWorkspaceQuietly } from '@shuttle/engine/bootstrap'
import { workspaceRunId } from '@shuttle/engine/config'
import { loomsStub } from '@shuttle/engine/looms-stub'
import { connectGithub, disconnectGithub, unlinkRepo } from '@shuttle/engine/workspace/module'
import type { GithubAccount } from '@shuttle/git/github/client'

import { syncRepoPolicy } from '../api/workspace'
import type { ShuttleEnv } from '../env'
import { connectInstallation, disconnectInstallation } from '../tenancy/installations'

/**
 * Connecting a GitHub App installation to an organization, and taking it away again.
 *
 * A connection is kept twice. The table in `tenancy/installations` is what lets a request use
 * an installation; the organization's workspace run is what its people see, and where the
 * repository search reads which installations to ask. The two are only ever changed together,
 * here.
 */

export interface UnlinkedRepo {
  readonly folderId: string
  readonly fullName: string
}

/** Connects the installation. Call it only once GitHub has said the person can access it. */
export async function connectAccount(
  env: ShuttleEnv,
  db: D1Database,
  orgId: string,
  installation: { readonly id: number; readonly account: GithubAccount },
): Promise<void> {
  await connectInstallation(db, installation.id, orgId)
  await ensureWorkspaceQuietly(env, orgId)

  await loomsStub(env.LOOMS_RUN, workspaceRunId(env, orgId)).signal([
    connectGithub({ installationId: installation.id, account: installation.account }),
  ])
}

/** The repositories each folder links, read strictly: a tree that cannot be read is an error. */
const FoldersProjection = z.object({
  value: z
    .object({
      folders: z
        .record(
          z.string(),
          z.object({
            // A `RepoRef`, or the record a link of an earlier release kept.
            repos: z.array(
              z.union([
                RepoRefZ,
                z.object({
                  installationId: z.number(),
                  owner: z.string(),
                  name: z.string(),
                  fullName: z.string(),
                  defaultBranch: z.string(),
                  private: z.boolean(),
                }),
              ]),
            ),
          }),
        )
        .optional(),
    })
    .nullish(),
})

/**
 * Disconnects the installation from the organization, and unlinks its repositories from the
 * organization's folders, which could no longer be reached. Returns what was unlinked.
 *
 * The App stays installed on GitHub and other organizations keep their connection. Sessions
 * already running hold the repositories they started with, and are left alone.
 *
 * The workspace is changed before the table, and the table row goes last, so a failure part of
 * the way leaves the installation connected and the whole thing can be done again. Reading the
 * folders must succeed: guessing "none" would disconnect the account and leave its
 * repositories linked for good. A repository linked in the instant between the read and the
 * end is the one thing this misses; it stays linked until someone unlinks it.
 */
export async function disconnectAccount(
  env: ShuttleEnv,
  db: D1Database,
  orgId: string,
  installationId: number,
): Promise<UnlinkedRepo[]> {
  await ensureWorkspaceQuietly(env, orgId)

  const runId = workspaceRunId(env, orgId)
  const stub = loomsStub(env.LOOMS_RUN, runId)

  const response = await stub.fetch(
    new Request(`https://shuttle.internal/runs/${runId}/projections/workspaceTree`),
  )

  if (!response.ok) {
    throw new Error(`could not read the workspace's folders (${response.status})`)
  }

  const folders = FoldersProjection.parse(await response.json()).value?.folders ?? {}

  const linked = Object.entries(folders).flatMap(([folderId, folder]) =>
    folder.repos.flatMap((persisted) => {
      const repo = readRepoRef(persisted)

      return repo !== null && githubOrigin(repo)?.installationId === installationId
        ? [{ folderId, repoId: repo.id, fullName: githubFullName(repo) ?? repo.label }]
        : []
    }),
  )

  const unlinked: UnlinkedRepo[] = linked.map(({ folderId, fullName }) => ({ folderId, fullName }))

  await stub.signal([
    ...linked.map(({ folderId, repoId }) => unlinkRepo({ folderId, repoId })),
    disconnectGithub({ installationId }),
  ])

  await disconnectInstallation(db, installationId, orgId)

  // With no folder left, the pull request inbox stops following each repository. The account
  // is already disconnected, so a failure here is logged and not reported as one.
  for (const fullName of new Set(unlinked.map((repo) => repo.fullName))) {
    try {
      await syncRepoPolicy(env, orgId, fullName, installationId)
    } catch (error) {
      console.error('github disconnect: could not update the pull request inbox', fullName, error)
    }
  }

  return unlinked
}
