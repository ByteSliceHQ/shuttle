import { ensureWorkspaceQuietly } from '@shuttle/engine/bootstrap'
import { workspaceRunId } from '@shuttle/engine/config'
import { loomsStub } from '@shuttle/engine/looms-stub'
import { connectGithub, disconnectGithub, unlinkRepo } from '@shuttle/engine/workspace/module'
import type { GithubAccount } from '@shuttle/git/github/client'

import { readWorkspaceFolders, syncRepoPolicy } from '../api/workspace'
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

/**
 * Disconnects the installation from the organization, and unlinks its repositories from the
 * organization's folders, which could no longer be reached. Returns what was unlinked.
 *
 * The App stays installed on GitHub and other organizations keep their connection. Sessions
 * already running hold the repositories they started with, and are left alone.
 */
export async function disconnectAccount(
  env: ShuttleEnv,
  db: D1Database,
  orgId: string,
  installationId: number,
): Promise<UnlinkedRepo[]> {
  await ensureWorkspaceQuietly(env, orgId)

  const tree = await readWorkspaceFolders(env, orgId)

  const unlinked = Object.entries(tree.folders).flatMap(([folderId, folder]) =>
    folder.repos
      .filter((repo) => repo.installationId === installationId)
      .map((repo) => ({ folderId, fullName: repo.fullName })),
  )

  // The table first: from here on nothing new can be linked from the installation.
  await disconnectInstallation(db, installationId, orgId)

  await loomsStub(env.LOOMS_RUN, workspaceRunId(env, orgId)).signal([
    ...unlinked.map((repo) => unlinkRepo(repo)),
    disconnectGithub({ installationId }),
  ])

  // With no folder left, the pull request inbox stops following each repository.
  for (const fullName of new Set(unlinked.map((repo) => repo.fullName))) {
    await syncRepoPolicy(env, orgId, fullName, installationId)
  }

  return unlinked
}
