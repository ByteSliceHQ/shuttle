import { githubFullName, githubOrigin, type RepoRef } from '@shuttle/core/repo-ref'
import { ensureWorkspaceQuietly } from '@shuttle/engine/bootstrap'
import { workspaceRunId } from '@shuttle/engine/config'
import { loomsStub } from '@shuttle/engine/looms-stub'
import { connectGithub, disconnectGithub, unlinkRepo } from '@shuttle/engine/workspace/module'
import { listInstallationRepos } from '@shuttle/git/github/app'
import type { GithubAccount } from '@shuttle/git/github/client'
import type { EventInput } from '@swirls/looms/core'

import { syncRepoPolicy } from '../api/workspace'
import type { ShuttleEnv } from '../env'
import { connectInstallation, disconnectInstallation } from '../tenancy/installations'
import { deleteMirrors, readFolderLinks, unlinkedMirrors } from './repo-links'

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
 * organization's folders, which could no longer be reached. The organization's Code Storage
 * mirror of each goes too (`repo-links.ts`). Returns what was unlinked.
 *
 * The App stays installed on GitHub and other organizations keep their connection. Sessions
 * already running hold the repositories they started with, and are left alone, but the work they
 * saved on a deleted mirror is gone.
 *
 * The mirrors are deleted first, then the workspace is changed, and the table row goes last, so a
 * failure part of the way leaves the installation connected and the whole thing can be done
 * again. Reading the folders must succeed: guessing "none" would disconnect the account and leave
 * its repositories linked for good. A repository linked in the instant between the read and the
 * end is the one thing this misses; it stays linked until someone unlinks it.
 */
export async function disconnectAccount(
  env: ShuttleEnv,
  db: D1Database,
  orgId: string,
  installationId: number,
): Promise<UnlinkedRepo[]> {
  await ensureWorkspaceQuietly(env, orgId)

  const unlinked = await unlinkRepos(
    env,
    orgId,
    (repo) => githubOrigin(repo)?.installationId === installationId,
    [disconnectGithub({ installationId })],
  )

  await disconnectInstallation(db, installationId, orgId)
  await followUnlinked(env, orgId, installationId, unlinked)

  return unlinked
}

/** How many repositories `listInstallationRepos` reads at most; at that many its answer may be cut short. */
const LISTED_REPOS_MAX = 1000

/**
 * Those of `fullNames` the App can no longer access on the installation, as GitHub says now.
 *
 * A delivery is not trusted for this by itself: one that arrives late, out of order, or is sent
 * again after the repository was added back would otherwise unlink a repository the organization
 * can still reach and delete the work its sessions saved, which cannot be undone. GitHub not
 * answering is an error, so the delivery fails and can be sent again. Only an installation with
 * more repositories than are listed is taken at the delivery's word.
 */
export async function noLongerAccessible(
  env: ShuttleEnv,
  installationId: number,
  fullNames: readonly string[],
): Promise<string[]> {
  const listed = await listInstallationRepos(env, installationId)

  if (listed.length >= LISTED_REPOS_MAX) {
    return [...fullNames]
  }

  const accessible = new Set(listed.map((repo) => githubFullName(repo)?.toLowerCase() ?? ''))

  return fullNames.filter((fullName) => !accessible.has(fullName.toLowerCase()))
}

/**
 * Unlinks the repositories named in `fullNames` (each `owner/name`) from the organization's
 * folders, and deletes its mirror of each: GitHub says the App may no longer access them, so they
 * could no longer be reached. The account stays connected. Returns what was unlinked.
 *
 * The mirror of a named repository that no folder links is deleted all the same, so a delivery
 * sent again after a failure finishes what the first one started.
 */
export async function removeRepos(
  env: ShuttleEnv,
  orgId: string,
  installationId: number,
  fullNames: readonly string[],
): Promise<UnlinkedRepo[]> {
  await ensureWorkspaceQuietly(env, orgId)

  const removed = new Set(fullNames.map((fullName) => fullName.toLowerCase()))

  const unlinked = await unlinkRepos(
    env,
    orgId,
    (repo) => removed.has(githubFullName(repo)?.toLowerCase() ?? ''),
    [],
    fullNames,
  )

  await followUnlinked(env, orgId, installationId, unlinked)

  return unlinked
}

/**
 * Takes every link to a repository `gone` picks out of the organization's folders, with `also`
 * signalled in the same step. The mirrors that leaves with no link, and those of `named`, are
 * deleted first: if one cannot be, this throws with every link still in place.
 */
async function unlinkRepos(
  env: ShuttleEnv,
  orgId: string,
  gone: (repo: RepoRef) => boolean,
  also: readonly EventInput[],
  named: readonly string[] = [],
): Promise<UnlinkedRepo[]> {
  const links = await readFolderLinks(env, orgId)
  const linked = links.filter(({ repo }) => githubOrigin(repo) !== null && gone(repo))
  const kept = links.filter((link) => !linked.includes(link)).map(({ repo }) => repo)

  const unlinked: UnlinkedRepo[] = linked.map(({ folderId, repo }) => ({
    folderId,
    fullName: githubFullName(repo) ?? repo.label,
  }))

  await deleteMirrors(
    env,
    unlinkedMirrors(orgId, [...named, ...unlinked.map((repo) => repo.fullName)], kept),
  )

  const signals = [
    ...linked.map(({ folderId, repo }) => unlinkRepo({ folderId, repoId: repo.id })),
    ...also,
  ]

  if (signals.length > 0) {
    await loomsStub(env.LOOMS_RUN, workspaceRunId(env, orgId)).signal(signals)
  }

  return unlinked
}

/**
 * With no folder left, the pull request inbox stops following each repository. The links are
 * already gone, so a failure here is logged and not reported as one.
 */
async function followUnlinked(
  env: ShuttleEnv,
  orgId: string,
  installationId: number,
  unlinked: readonly UnlinkedRepo[],
): Promise<void> {
  for (const fullName of new Set(unlinked.map((repo) => repo.fullName))) {
    try {
      await syncRepoPolicy(env, orgId, fullName, installationId)
    } catch (error) {
      console.error('github: could not update the pull request inbox', fullName, error)
    }
  }
}
