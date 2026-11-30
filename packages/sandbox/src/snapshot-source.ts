import { storeClient, storeToken, codeStorageAccessOf } from '@shuttle/git/codestorage/access'
import { fetchRepoTarball, resolveRefSha } from '@shuttle/git/github/client'
import type { RepoRef } from '@shuttle/git/repo-ref'

import type { SandboxEnv } from './env'
import { isBinary, MAX_FILE_BYTES, MAX_REPO_BYTES, parseTarCounted, stripTarRoot } from './tar'

/**
 * Where a sandbox with no machine (the memory workspace) reads a repository's files from: a port
 * a host can supply, so a repository that is not on GitHub can be worked in too.
 */
export interface RepoSnapshot {
  readonly baseSha: string
  /** Text files only; `skipped` counts what was not text or over the workspace's limits. */
  readonly files: readonly { readonly path: string; readonly text: string }[]
  readonly skipped: number
}

/** What a snapshot is asked for with. */
export interface RepoSnapshotRequest {
  readonly runId: string
  readonly repo: RepoRef
  /** The commit to read; null reads the head of `repo.defaultBranch`. */
  readonly sha: string | null
}

export interface RepoSnapshotSource {
  /**
   * `sha`: the commit to read; null reads the head of `repo.defaultBranch`. The answer's
   * `baseSha` is the commit read: equal to `sha` when one was given, else the request fails.
   */
  snapshot(request: RepoSnapshotRequest): Promise<RepoSnapshot>
}

/** The part of the Code Storage client a store snapshot reads with. The SDK's `Pierre` satisfies it. */
export interface SnapshotStoreClient {
  readonly repos: {
    readonly branches: {
      get(params: {
        repo_name: string
        name: string
        ephemeral: boolean
      }): PromiseLike<{ branch: { head_sha: string } }>
    }
    readonly files: {
      list(params: {
        repo_name: string
        ref: string
        recursive: boolean
        limit: number
        cursor: string | undefined
      }): PromiseLike<{
        readonly data: readonly { readonly path: string; readonly type: string }[]
        readonly next_cursor: string | undefined
      }>
      get(params: {
        repo_name: string
        ref: string
        ephemeral: boolean
        path: string
      }): PromiseLike<Response>
    }
  }
}

/** Paths a store page lists at once. */
const STORE_PAGE = 1000

/** Why a commit could not be read. */
export function noCommit(repo: RepoRef, sha: string): Error {
  return new Error(`${repo.label} has no commit ${sha}`)
}

/**
 * Every text file of a store repository at `sha`, or at its default branch's head, following the
 * listing's `next_cursor` until it is absent.
 */
export async function storeSnapshot(
  client: SnapshotStoreClient,
  repoName: string,
  request: RepoSnapshotRequest,
): Promise<RepoSnapshot> {
  const { repo, sha } = request

  const baseSha =
    sha ??
    (
      await client.repos.branches.get({
        repo_name: repoName,
        name: repo.defaultBranch,
        ephemeral: false,
      })
    ).branch.head_sha

  const paths: string[] = []
  let cursor: string | undefined

  for (;;) {
    const page = await client.repos.files
      .list({ repo_name: repoName, ref: baseSha, recursive: true, limit: STORE_PAGE, cursor })
      .then(
        (listed) => listed,
        (cause: unknown) => {
          throw sha === null ? cause : noCommit(repo, sha)
        },
      )

    paths.push(...page.data.filter((entry) => entry.type === 'blob').map((entry) => entry.path))

    if (page.next_cursor === undefined || page.next_cursor === '') {
      break
    }

    cursor = page.next_cursor
  }

  const files: { path: string; text: string }[] = []
  let skipped = 0
  let total = 0

  for (const path of paths) {
    const response = await client.repos.files.get({
      repo_name: repoName,
      ref: baseSha,
      ephemeral: false,
      path,
    })

    const bytes = new Uint8Array(await response.arrayBuffer())

    if (
      bytes.byteLength > MAX_FILE_BYTES ||
      isBinary(bytes) ||
      total + bytes.byteLength > MAX_REPO_BYTES
    ) {
      skipped += 1
      continue
    }

    total += bytes.byteLength
    files.push({ path, text: new TextDecoder().decode(bytes) })
  }

  return { baseSha, files, skipped }
}

/** The GitHub repository's text files at `sha`, or at its default branch's head, from its tarball. */
async function githubSnapshot(
  env: SandboxEnv,
  request: RepoSnapshotRequest,
): Promise<RepoSnapshot> {
  const target = { runId: request.runId, repo: request.repo }
  const ref = request.sha ?? request.repo.defaultBranch

  const baseSha = await resolveRefSha(env, target, ref).catch((cause: unknown) => {
    throw request.sha === null ? cause : noCommit(request.repo, request.sha)
  })

  if (request.sha !== null && baseSha !== request.sha) {
    throw noCommit(request.repo, request.sha)
  }

  const archive = await fetchRepoTarball(env, target, baseSha)
  const stream = new Blob([archive]).stream().pipeThrough(new DecompressionStream('gzip'))
  const { entries, skipped } = parseTarCounted(await new Response(stream).arrayBuffer())

  return {
    baseSha,
    files: entries.flatMap((entry) => {
      const path = stripTarRoot(entry.path)

      return path === '' || path.endsWith('/') ? [] : [{ path, text: entry.content }]
    }),
    skipped,
  }
}

/** The seeded demo repository's one file. */
const DEMO_SNAPSHOT: RepoSnapshot = {
  baseSha: 'memory-demo-base',
  files: [{ path: 'README.md', text: '# Shuttle workspace\n' }],
  skipped: 0,
}

/**
 * GitHub: the tarball at `sha` (or the default branch's head) through GIT_ACCESS.repoToken(read).
 * store: the store's files at `sha` (or the default branch) through CODE_STORAGE (read), following
 * `next_cursor` until it is absent. demo: the seeded README. A `sha` that cannot be read fails with
 * "<label> has no commit <sha>".
 */
export function defaultSnapshotSource(env: SandboxEnv): RepoSnapshotSource {
  return {
    async snapshot(request) {
      switch (request.repo.origin.kind) {
        case 'github':
          return githubSnapshot(env, request)

        case 'store': {
          const access = codeStorageAccessOf(env)

          if (access === null) {
            throw new Error(
              `${request.repo.label} is kept in Code Storage, which is not configured`,
            )
          }

          const answer = await storeToken(access, {
            runId: request.runId,
            repo: request.repo,
            purpose: 'read',
          })

          return storeSnapshot(storeClient(answer), answer.repoName, request)
        }

        case 'demo':
          return DEMO_SNAPSHOT
      }
    },
  }
}
