import type { RepoRef } from '@shuttle/core/repo-ref'

import type { ChangesetFile } from '../github/git-data'

/**
 * Where a repository's session work and, for a repository that lives nowhere else, the repository
 * itself are kept: a git store. The host port beside `GitAccess`.
 *
 * Any git host can be one. For a repository and a purpose, the host hands Shuttle a smart-HTTP
 * remote, the headers that authenticate requests to it, when they expire, and the refs that
 * purpose may write. Shuttle reads what it shows without waking a sandbox through `reader`, and
 * writes a published change through `publish`. `RepoRef.store.repoName` is the host's name for
 * the repository; Shuttle never derives one.
 */

/** What a remote is asked for: `read` a snapshot, save `session` work, `publish` a change. */
export type StorePurpose = 'read' | 'session' | 'publish'

export interface StoreRemoteRequest {
  /** The run the remote is for. */
  readonly runId: string
  /** The repository: `repo.store` is not null. */
  readonly repo: RepoRef
  readonly purpose: StorePurpose
  /** For `publish`: the one branch it may write, without `refs/heads/`. */
  readonly branch?: string
}

/** A git remote and how to reach it, for one repository and one purpose. */
export interface StoreRemote {
  /** A smart-HTTP URL. It never holds a credential, so it is safe to keep as a remote. */
  readonly url: string
  /**
   * Sent with every request to the URL's origin, such as `Authorization`. Shuttle passes them to
   * git through the environment of the one command that needs them, never on its command line,
   * in a URL or in a repository's config.
   */
  readonly headers: Readonly<Record<string, string>>
  /** When the headers stop working, in epoch milliseconds. */
  readonly expiresAt: number
  /**
   * The refs this purpose may write, as named on `url`: full ref names, or prefixes ending in
   * `*`. Empty for `read`.
   */
  readonly writableRefs: readonly string[]
}

/** One file in a tree. */
export interface StoreTreeEntry {
  readonly path: string
  /** The git mode, such as `100644`, `100755` or `120000`. */
  readonly mode: string
  readonly size: number | null
}

export interface StoreCommit {
  readonly sha: string
  readonly parents: readonly string[]
  /** When it was committed, in epoch milliseconds. Null when the store does not say. */
  readonly committedAt: number | null
}

/** How a file differs between two commits. */
export interface StoreDiffFile {
  readonly path: string
  readonly status: 'added' | 'modified' | 'deleted'
  /** The file's part of a unified diff, starting at its `diff --git` line. */
  readonly patch: string
}

/**
 * What Shuttle reads from a store without a sandbox of the session: what the Files and Changes
 * tabs show while the sandbox sleeps, a snapshot for a sandbox with no machine, and the checks
 * before a publish. A `ref` is a full ref name (`refs/heads/main`, or a session ref as
 * `StoreAccess.sessionRefs` names it) or a commit.
 */
export interface StoreReader {
  /** The commit `ref` points at. Null when there is no such ref. */
  head(ref: string): Promise<string | null>
  /** Null when the store has no such commit. */
  commit(sha: string): Promise<StoreCommit | null>
  /** Every file of the tree at `ref`, at any depth. Null when there is no such ref. */
  tree(ref: string): Promise<readonly StoreTreeEntry[] | null>
  /** The bytes of the file at `path` in `ref`. Null when there is no such file or ref. */
  file(ref: string, path: string): Promise<Uint8Array | null>
  /** How `head` differs from `base`, limited to `paths` when given. */
  diff(base: string, head: string, paths?: readonly string[]): Promise<readonly StoreDiffFile[]>
}

export interface StorePublishRequest {
  readonly runId: string
  readonly repo: RepoRef
  /** The new commit's parent. */
  readonly baseSha: string
  /** The branch to point at the new commit, without `refs/heads/`. */
  readonly branch: string
  /**
   * Where `branch` is now: null when it must not exist yet. A store that does not move branches
   * (`movesBranches` false) is only ever asked with null or `baseSha`.
   */
  readonly expected: string | null
  readonly files: readonly ChangesetFile[]
  readonly message: string
}

export interface StorePublished {
  readonly sha: string
  readonly treeSha: string
}

export interface StoreAccess {
  /**
   * Whether `publish` may move a branch that already exists to a commit that does not descend from
   * where it is. When false, a layer published again on a new base gets a fresh branch name.
   */
  readonly movesBranches: boolean
  /**
   * Where one session's saved work lives: `push`, as refs are named on the `session` remote, and
   * `read`, as `reader` names the same refs. Each ends in `/`. A host with a hidden namespace for
   * work that is never mirrored names it here.
   */
  sessionRefs(runId: string): { readonly push: string; readonly read: string }
  /** A remote for `repo.store` and one purpose. */
  remote(request: StoreRemoteRequest): Promise<StoreRemote>
  /** Reads `repo.store`, on read access for the run. */
  reader(request: { readonly runId: string; readonly repo: RepoRef }): Promise<StoreReader>
  /**
   * One commit holding `files` on top of `baseSha`, and `branch` pointing at it, moved from
   * `expected` only. No other ref moves.
   */
  publish(request: StorePublishRequest): Promise<StorePublished>
}

/**
 * The store that carries the work of a session with no repository of its own (the seeded demo
 * repository) between sandboxes: one repository per session, made when it is first needed and
 * deleted when the session is archived.
 */
export interface ScratchStores {
  /** The store and the repository, as `store` names it. Null when the session can have none. */
  of(runId: string): { readonly store: StoreAccess; readonly repo: RepoRef } | null
  /** Makes the session's repository when it does not exist. */
  ensure(runId: string): Promise<void>
  /** Deletes the session's repository. Does nothing when it never had one. */
  delete(runId: string): Promise<void>
}

/** Thrown when a repository has no store, or the host gave Shuttle none. */
export class NoStoreError extends Error {
  constructor(label: string) {
    super(`${label} has no git store to keep its work in`)
    this.name = 'NoStoreError'
  }
}

/** Whether `ref` may be written under `writable`, the patterns a remote answered. */
export function mayWrite(writable: readonly string[], ref: string): boolean {
  return writable.some((pattern) =>
    pattern.endsWith('*') ? ref.startsWith(pattern.slice(0, -1)) : ref === pattern,
  )
}
