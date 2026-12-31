import { ORPCError } from '@orpc/server'
import { z } from 'zod'

import { RepoRefZ, WorkspaceFolder } from '@shuttle/api'
import { githubFullName, readRepoRef, type RepoRef } from '@shuttle/core/repo-ref'
import { workspaceRunId } from '@shuttle/engine/config'
import { loomsStub } from '@shuttle/engine/looms-stub'
import type { AutoReviewMode } from '@shuttle/engine/pulls/scope'
import {
  codeStorageClient,
  codeStorageConfigured,
  codeStorageRepoName,
  deleteCodeStorageRepo,
} from '@shuttle/git/codestorage/client'

import type { ShuttleEnv } from '../env'

/**
 * The repositories an organization's folders link, and the Code Storage mirrors that go when the
 * last link to a repository does.
 *
 * Shuttle's app keeps one mirror of a linked GitHub repository per organization
 * (`codeStorageRepoName`): a copy of the code, and the work its sessions saved on branches GitHub
 * never sees. Linking makes it. It is deleted when no folder of the organization links the
 * repository any more, whatever took the last link away: a person unlinking it, the GitHub
 * account being disconnected, the App being uninstalled, or the repository being taken out of
 * what the App may access. So an organization keeps no copy of code it can no longer reach.
 *
 * Deleting is immediate and takes the sessions' saved work with it. A session whose sandbox is
 * still there keeps the checkout it has, but can no longer save its work or move to another
 * sandbox. Nothing waits for sessions to end: a copy that outlived the access would be the thing
 * this is here to prevent.
 */

/** One repository as one folder links it. */
export interface FolderLink {
  readonly folderId: string
  readonly repo: RepoRef
}

/** A folder, as far as its repositories go. */
export interface LinkedFolder {
  readonly repos: readonly RepoRef[]
  readonly autoReview?: AutoReviewMode
}

/** The repositories each folder links, read strictly: a tree that cannot be read is an error. */
const FoldersProjection = z.object({
  value: z
    .object({
      folders: z
        .record(
          z.string(),
          WorkspaceFolder.pick({ autoReview: true }).extend({
            // A `RepoRef`, or the record a link of an earlier release kept.
            repos: z
              .array(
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
              )
              .default([]),
          }),
        )
        .optional(),
    })
    .nullish(),
})

/**
 * The organization's folders, by id, with the repositories each links. Reading must succeed:
 * answering "none" for a tree that could not be read would have a caller start a session with no
 * repositories, stop reviewing a repository's pull requests, take a link away and leave its mirror
 * behind, or delete the mirror of a repository that is still linked.
 */
export async function readFolders(
  env: ShuttleEnv,
  orgId: string,
): Promise<Readonly<Record<string, LinkedFolder>>> {
  const runId = workspaceRunId(env, orgId)

  const response = await loomsStub(env.LOOMS_RUN, runId).fetch(
    new Request(`https://shuttle.internal/runs/${runId}/projections/workspaceTree`),
  )

  if (!response.ok) {
    throw new ORPCError('SERVICE_UNAVAILABLE', {
      message: `could not read the workspace's folders (${response.status}). Try again.`,
    })
  }

  const folders = FoldersProjection.parse(await response.json()).value?.folders ?? {}

  return Object.fromEntries(
    Object.entries(folders).map(([folderId, folder]) => [
      folderId,
      { ...folder, repos: folder.repos.flatMap((repo) => readRepoRef(repo) ?? []) },
    ]),
  )
}

/** Every repository the organization's folders link. */
export async function readFolderLinks(env: ShuttleEnv, orgId: string): Promise<FolderLink[]> {
  return Object.entries(await readFolders(env, orgId)).flatMap(([folderId, { repos }]) =>
    repos.map((repo) => ({ folderId, repo })),
  )
}

/**
 * The mirrors of `fullNames` (each `owner/name`) that no repository in `kept` uses: the ones to
 * delete once the links being taken away are gone. `kept` is every link that stays.
 *
 * Mirrors are compared by name, which is how a link written before `RepoRef`, with no store
 * recorded, and one linked under another spelling of the same name are still counted.
 */
export function unlinkedMirrors(
  orgId: string,
  fullNames: readonly string[],
  kept: readonly RepoRef[],
): string[] {
  const inUse = new Set(
    kept.flatMap((repo) => {
      const fullName = githubFullName(repo)

      return fullName === null ? [] : [codeStorageRepoName(orgId, fullName)]
    }),
  )

  return [
    ...new Set(
      fullNames
        .filter((fullName) => /^[^/]+\/[^/]+$/.test(fullName))
        .map((fullName) => codeStorageRepoName(orgId, fullName)),
    ),
  ].filter((repoName) => !inUse.has(repoName))
}

/** The repository a mirror is of, as `owner/name` in the lower case a mirror's name keeps. */
function mirroredName(repoName: string): string {
  const [owner = '', name = ''] = repoName.slice(repoName.indexOf('/') + 1).split('--')

  return name === '' ? repoName : `${owner}/${name}`
}

/**
 * Deletes each mirror in `repoNames`. Every one is tried; if any could not be deleted this throws
 * (a 502 from a route), so the caller stops before taking the link away and the whole thing can be
 * done again. A mirror that is already gone is not a failure. Without Code Storage there are no
 * mirrors, and nothing is done.
 */
export async function deleteMirrors(env: ShuttleEnv, repoNames: readonly string[]): Promise<void> {
  if (repoNames.length === 0 || !codeStorageConfigured(env)) {
    return
  }

  const client = codeStorageClient(env)

  const settled = await Promise.allSettled(
    repoNames.map((repoName) => deleteCodeStorageRepo(client, repoName)),
  )

  const failed: string[] = []

  for (const [index, result] of settled.entries()) {
    if (result.status === 'rejected') {
      const repoName = repoNames[index] ?? ''
      const cause: unknown = result.reason

      failed.push(repoName)
      console.error(`[code-storage] could not delete the mirror ${repoName}`, cause)
    }
  }

  // Said in words a person can act on: an unlink or a disconnect in the app shows them this.
  if (failed.length > 0) {
    throw new ORPCError('BAD_GATEWAY', {
      message: `Code Storage could not delete its copy of ${failed.map(mirroredName).join(', ')}, so nothing was changed. Try again.`,
    })
  }
}

/**
 * Deletes the mirror of each of `fullNames` that no folder links, as the folders stand now. For a
 * mirror made for a link that was then not written: nothing else would ever name it again.
 */
export async function deleteMirrorsWithoutLinks(
  env: ShuttleEnv,
  orgId: string,
  fullNames: readonly string[],
): Promise<void> {
  const links = await readFolderLinks(env, orgId)

  await deleteMirrors(
    env,
    unlinkedMirrors(
      orgId,
      fullNames,
      links.map(({ repo }) => repo),
    ),
  )
}
