import { orgOfRun } from '@shuttle/api'
import {
  codeStorageAccessOf,
  storeBasicAuth,
  storeGitUrl,
  storeToken,
} from '@shuttle/git/codestorage/access'
import { scratchRemote } from '@shuttle/git/codestorage/scratch'
import { getRepoToken } from '@shuttle/git/github/client'
import { githubFullName, isDemoRepo, type RepoRef } from '@shuttle/git/repo-ref'

import type { SandboxEnv } from './env'

/** Where a sandbox clones a repository from, and the credential for that one request. */
export interface RepoAccess {
  /** The clone URL. It holds no credential, so it is safe to store as the remote. */
  readonly url: string
  /** Sent as `Authorization: Basic …` on each git command. Never written to disk. */
  readonly basicAuth: string
}

/** Thrown when a session's work has nowhere to be kept. */
export class NoSessionStoreError extends Error {
  constructor() {
    super('this repository has nowhere to keep session work')
    this.name = 'NoSessionStoreError'
  }
}

function githubUrl(repo: RepoRef): string | null {
  const fullName = githubFullName(repo)

  return fullName === null ? null : `https://github.com/${fullName}.git`
}

/** A read token for `repo`'s store, or null when it has none or Code Storage is not reachable. */
async function storeRead(env: SandboxEnv, runId: string, repo: RepoRef) {
  const access = codeStorageAccessOf(env)

  return access === null || repo.store === null
    ? null
    : storeToken(access, { runId, repo, purpose: 'read' })
}

/**
 * Every URL a sandbox may have cloned `repo` from. A checkout whose origin is one of these is the
 * same repository, wherever it was read from at the time: GitHub, or the repository's store
 * (where releases before `RepoRef` read a GitHub repository's mirror from).
 */
export async function repoUrls(env: SandboxEnv, runId: string, repo: RepoRef): Promise<string[]> {
  const github = githubUrl(repo)
  const store = await storeRead(env, runId, repo).catch(() => null)

  return [...(github === null ? [] : [github]), ...(store === null ? [] : [storeGitUrl(store)])]
}

/**
 * How a sandbox reaches a repository: from where it lives. A GitHub repository is read from GitHub
 * on a token the host's `GitAccess` gives for reading that repository; a repository kept only in
 * Code Storage is read from its store on a read token from `CODE_STORAGE`. No repository is ever
 * created here.
 */
export async function repoAccess(
  env: SandboxEnv,
  runId: string,
  repo: RepoRef,
): Promise<RepoAccess> {
  switch (repo.origin.kind) {
    case 'github': {
      const token = await getRepoToken(env, { runId, repo }, 'read')

      return { url: githubUrl(repo) ?? '', basicAuth: btoa(`x-access-token:${token}`) }
    }

    case 'store': {
      const answer = await storeRead(env, runId, repo)

      if (answer === null) {
        throw new Error(`${repo.label} is kept in Code Storage, which is not configured`)
      }

      return { url: storeGitUrl(answer), basicAuth: storeBasicAuth(answer.token) }
    }

    case 'demo':
      throw new Error('the demo repository is seeded in the sandbox, not cloned')
  }
}

/**
 * Where a session's work in progress is kept between sandboxes, on a token that may push only
 * that session's branches: the repository's store, on a `session` token from `CODE_STORAGE`. The
 * demo repository's work goes to a scratch repository of the session's own, where Shuttle's own
 * Code Storage key is configured. Null when the work has nowhere to go.
 */
export async function sessionRemote(
  env: SandboxEnv,
  runId: string,
  repo: RepoRef,
): Promise<RepoAccess | null> {
  if (isDemoRepo(repo)) {
    return scratchRemote(env, orgOfRun(runId), runId)
  }

  const access = codeStorageAccessOf(env)

  if (access === null || repo.store === null) {
    return null
  }

  const answer = await storeToken(access, { runId, repo, purpose: 'session' })

  return { url: storeGitUrl(answer, 'ephemeral'), basicAuth: storeBasicAuth(answer.token) }
}
