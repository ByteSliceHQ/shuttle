import { basicAuthHeaders } from '@shuttle/git/git-auth'
import { getRepoToken } from '@shuttle/git/github/client'
import { githubFullName, isDemoRepo, type RepoRef } from '@shuttle/git/repo-ref'
import type { StoreAccess } from '@shuttle/git/store/port'

import type { SandboxEnv } from './env'
import { scratchOf, storeOf } from './stores'

/** Where a sandbox clones a repository from, and the credential for that one request. */
export interface RepoAccess {
  /** The clone URL. It holds no credential, so it is safe to store as the remote. */
  readonly url: string
  /**
   * Sent with each git request to the URL's origin, through the command's environment
   * (`gitAuthEnv`). Never on a command line, in a URL or written to disk.
   */
  readonly headers: Readonly<Record<string, string>>
}

/** Where a session's work is kept between sandboxes: a remote, and the refs it goes under there. */
export interface SessionRemote extends RepoAccess {
  /** The prefix the session's refs are pushed under on `url`, ending in `/`. */
  readonly refs: string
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

/** The store that keeps `repo`, or null when it has none or the deployment has no store. */
function storeFor(env: SandboxEnv, repo: RepoRef): StoreAccess | null {
  return repo.store === null ? null : storeOf(env)
}

/**
 * Every URL a sandbox may have cloned `repo` from. A checkout whose origin is one of these is the
 * same repository, wherever it was read from at the time: GitHub, or the repository's store
 * (where releases before `RepoRef` read a GitHub repository's mirror from).
 */
export async function repoUrls(env: SandboxEnv, runId: string, repo: RepoRef): Promise<string[]> {
  const github = githubUrl(repo)
  const store = storeFor(env, repo)

  const stored =
    store === null ? null : await store.remote({ runId, repo, purpose: 'read' }).catch(() => null)

  return [...(github === null ? [] : [github]), ...(stored === null ? [] : [stored.url])]
}

/**
 * How a sandbox reaches a repository: from where it lives. A GitHub repository is read from GitHub
 * on a token the host's `GitAccess` gives for reading that repository; a repository kept only in
 * its store is read from the store's `read` remote. No repository is ever created here.
 */
export async function repoAccess(
  env: SandboxEnv,
  runId: string,
  repo: RepoRef,
): Promise<RepoAccess> {
  switch (repo.origin.kind) {
    case 'github': {
      const token = await getRepoToken(env, { runId, repo }, 'read')

      return { url: githubUrl(repo) ?? '', headers: basicAuthHeaders('x-access-token', token) }
    }

    case 'store': {
      const store = storeFor(env, repo)

      if (store === null) {
        throw new Error(`${repo.label} is kept in a git store, and none is configured`)
      }

      const remote = await store.remote({ runId, repo, purpose: 'read' })

      return { url: remote.url, headers: remote.headers }
    }

    case 'demo':
      throw new Error('the demo repository is seeded in the sandbox, not cloned')
  }
}

/**
 * Where a session's work in progress is kept between sandboxes, on a remote that may push only
 * that session's refs: the repository's store, on its `session` remote. The demo repository's
 * work goes to a scratch repository of the session's own, made here when it is first needed.
 * Null when the work has nowhere to go.
 */
export async function sessionRemote(
  env: SandboxEnv,
  runId: string,
  repo: RepoRef,
): Promise<SessionRemote | null> {
  if (isDemoRepo(repo)) {
    const scratches = scratchOf(env)
    const scratch = scratches?.of(runId) ?? null

    if (scratches === null || scratch === null) {
      return null
    }

    await scratches.ensure(runId)

    const remote = await scratch.store.remote({ runId, repo: scratch.repo, purpose: 'session' })

    return { url: remote.url, headers: remote.headers, refs: scratch.store.sessionRefs(runId).push }
  }

  const store = storeFor(env, repo)

  if (store === null) {
    return null
  }

  const remote = await store.remote({ runId, repo, purpose: 'session' })

  return { url: remote.url, headers: remote.headers, refs: store.sessionRefs(runId).push }
}
