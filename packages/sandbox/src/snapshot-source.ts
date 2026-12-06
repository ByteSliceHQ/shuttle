import { fetchRepoTarball, resolveRefSha } from '@shuttle/git/github/client'
import type { RepoRef } from '@shuttle/git/repo-ref'
import type { StoreReader } from '@shuttle/git/store/port'

import type { SandboxEnv } from './env'
import { storeOf } from './stores'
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

/** Why a commit could not be read. */
export function noCommit(repo: RepoRef, sha: string): Error {
  return new Error(`${repo.label} has no commit ${sha}`)
}

/** Symbolic links are not read as files. */
const SYMLINK = '120000'

/** Every text file of a store repository at `sha`, or at its default branch's head. */
export async function storeSnapshot(
  reader: StoreReader,
  request: RepoSnapshotRequest,
): Promise<RepoSnapshot> {
  const { repo, sha } = request
  const baseSha = sha ?? (await reader.head(`refs/heads/${repo.defaultBranch}`))

  if (baseSha === null) {
    throw new Error(`${repo.label} has no branch ${repo.defaultBranch}`)
  }

  const tree = await reader.tree(baseSha)

  if (tree === null) {
    throw noCommit(repo, baseSha)
  }

  const files: { path: string; text: string }[] = []
  let skipped = 0
  let total = 0

  for (const entry of tree) {
    const bytes = entry.mode === SYMLINK ? null : await reader.file(baseSha, entry.path)

    if (
      bytes === null ||
      bytes.byteLength > MAX_FILE_BYTES ||
      isBinary(bytes) ||
      total + bytes.byteLength > MAX_REPO_BYTES
    ) {
      skipped += 1
      continue
    }

    total += bytes.byteLength
    files.push({ path: entry.path, text: new TextDecoder().decode(bytes) })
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
 * store: the store's files at `sha` (or the default branch) through the store's reader. demo: the seeded README. A `sha` that cannot be read fails with
 * "<label> has no commit <sha>".
 */
export function defaultSnapshotSource(env: SandboxEnv): RepoSnapshotSource {
  return {
    async snapshot(request) {
      switch (request.repo.origin.kind) {
        case 'github':
          return githubSnapshot(env, request)

        case 'store': {
          const store = storeOf(env)

          if (store === null) {
            throw new Error(`${request.repo.label} is kept in a git store, and none is configured`)
          }

          const reader = await store.reader({ runId: request.runId, repo: request.repo })

          return storeSnapshot(reader, request)
        }

        case 'demo':
          return DEMO_SNAPSHOT
      }
    },
  }
}
