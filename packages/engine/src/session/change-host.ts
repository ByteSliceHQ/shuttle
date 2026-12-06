import type { RepoRef } from '@shuttle/core/repo-ref'
import type { GitEnv } from '@shuttle/git/env'
import { commitChangeset, type ChangesetFile } from '@shuttle/git/github/git-data'
import {
  addToStack,
  createPullRequest,
  createStack,
  updatePullRequest,
} from '@shuttle/git/github/pulls'
import { NoStoreError, type StoreAccess } from '@shuttle/git/store/port'
import { storeOf } from '@shuttle/sandbox/stores'

/**
 * Where a session's published layers go: the seam between publishing a stack and the place that
 * holds the repository. A repository on GitHub gets a commit through the Git Data API and a pull
 * request per layer; a repository that lives only in its git store gets a commit on a branch, and
 * that branch is the change.
 */

/** How a published change is reviewed. */
export type ChangeReview =
  | {
      readonly kind: 'pull_request'
      readonly number: number
      readonly url: string
      readonly draft: boolean
    }
  | { readonly kind: 'branch' }

/** What GitHub says of a pull request a change host opened or updated. */
export interface GithubPullDetails {
  readonly installationId: number
  readonly fullName: string
  readonly number: number
  readonly url: string
  readonly draft: boolean
  readonly title: string
  readonly body: string
  readonly authorLogin: string
  readonly authorAvatarUrl: string
  readonly isFork: boolean
  readonly headRef: string
  readonly baseRef: string
  readonly updatedAt: number
}

/** A review as a change host answers it; a GitHub host adds what GitHub said of the pull request. */
export type OpenedChange = ChangeReview & { readonly github?: GithubPullDetails }

export interface ChangeCommitInput {
  readonly runId: string
  readonly repo: RepoRef
  /** The commit's parent. */
  readonly baseSha: string
  readonly branch: string
  readonly files: readonly ChangesetFile[]
  readonly message: string
}

export interface ChangeOpenInput {
  readonly runId: string
  readonly repo: RepoRef
  readonly branch: string
  readonly base: string
  /** Null when updating `existing`: its title (or body) is left as it is. */
  readonly title: string | null
  readonly body: string | null
  readonly draft: boolean
  /** The review the branch had before this publish. */
  readonly existing: ChangeReview | null
  /**
   * The host's user who opens a new review in their own name, where the change host can. Null:
   * the host's own identity opens it. An existing review keeps whoever opened it.
   */
  readonly openAsUserId?: string | null
}

/** A host's native stack of reviews. */
export interface NativeChangeStack {
  readonly number: number
  readonly url: string
}

export interface ChangeStackInput {
  readonly runId: string
  readonly repo: RepoRef
  /** The reviews to put in the stack, bottom first: all of them for a new stack, the new ones for `existing`. */
  readonly reviews: readonly ChangeReview[]
  /** The stack the reviews were already in, to add to rather than make again. */
  readonly existing: NativeChangeStack | null
}

/** A commit a change host made, and the branch that points at it. */
export interface ChangeCommitted {
  readonly sha: string
  readonly treeSha: string
  /**
   * The branch now at `sha`: the one asked for, or, for a store that does not move branches, a
   * fresh one when the branch asked for is somewhere else.
   */
  readonly branch: string
}

export interface ChangeHost {
  /**
   * One commit holding `files` whose parent is `baseSha`, and a branch pointing at it: `branch`,
   * or a fresh one the answer names. No other ref moves.
   */
  commit(input: ChangeCommitInput): Promise<ChangeCommitted>
  /** Opens or updates the review of `branch` into `base`. `existing` is the review it had. */
  open(input: ChangeOpenInput): Promise<OpenedChange>
  /** A native stack of reviews, where the host has one. */
  stack?(input: ChangeStackInput): Promise<NativeChangeStack>
}

function pullNumbers(reviews: readonly ChangeReview[]): number[] {
  return reviews.flatMap((review) => (review.kind === 'pull_request' ? [review.number] : []))
}

/**
 * GitHub: commits through the Git Data API and pull requests, on tokens from `repoToken(write)`.
 * A pull request someone opens in their own name is opened with their token (`GithubPeople`).
 */
export function githubChangeHost(env: GitEnv): ChangeHost {
  return {
    async commit(input) {
      const committed = await commitChangeset(env, {
        runId: input.runId,
        repo: input.repo,
        baseSha: input.baseSha,
        branch: input.branch,
        files: input.files,
        message: input.message,
      })

      return { sha: committed.commitSha, treeSha: committed.treeSha, branch: input.branch }
    },

    async open(input) {
      const target = { runId: input.runId, repo: input.repo }

      const pull =
        input.existing?.kind === 'pull_request'
          ? await updatePullRequest(env, {
              target,
              number: input.existing.number,
              title: input.title ?? undefined,
              body: input.body ?? undefined,
              base: input.base,
            })
          : await createPullRequest(env, {
              target,
              title: input.title ?? '',
              body: input.body ?? '',
              head: input.branch,
              base: input.base,
              draft: input.draft,
              openAsUserId: input.openAsUserId ?? null,
            })

      return {
        kind: 'pull_request',
        number: pull.number,
        url: pull.url,
        draft: pull.draft,
        github: {
          installationId: pull.installationId,
          fullName: pull.fullName,
          number: pull.number,
          url: pull.url,
          draft: pull.draft,
          title: pull.title,
          body: pull.body,
          authorLogin: pull.authorLogin,
          authorAvatarUrl: pull.authorAvatarUrl,
          isFork: pull.isFork,
          headRef: pull.headRef,
          baseRef: pull.baseRef,
          updatedAt: pull.updatedAt,
        },
      }
    },

    async stack(input) {
      const target = { runId: input.runId, repo: input.repo }
      const numbers = pullNumbers(input.reviews)

      if (input.existing === null) {
        const made = await createStack(env, target, numbers)

        return { number: made.number, url: made.url }
      }

      const added = await addToStack(env, target, input.existing.number, numbers)

      return { number: added.number, url: added.url }
    },
  }
}

/**
 * The first file of `files` that would be written under a path that is a file at the base and
 * stays one. The store would take such a write and replace the file with a directory.
 */
function fileUnderFile(
  base: ReadonlySet<string>,
  files: readonly ChangesetFile[],
): { readonly path: string; readonly file: string } | null {
  const removed = new Set(
    files.filter((file) => file.status === 'deleted').map((file) => file.path),
  )

  for (const file of files) {
    if (file.status === 'deleted') {
      continue
    }

    const parts = file.path.split('/')

    for (let end = 1; end < parts.length; end += 1) {
      const parent = parts.slice(0, end).join('/')

      if (base.has(parent) && !removed.has(parent)) {
        return { path: file.path, file: parent }
      }
    }
  }

  return null
}

/** Longest a fresh branch name is looked for before giving up. */
const MAX_FRESH_BRANCHES = 100

/**
 * A repository that lives in its git store: each layer is one commit on its branch, written by the
 * store's `publish`. `open` answers the branch itself.
 *
 * A layer published again on a new base moves its own branch back to that base, where the store
 * moves branches. Where it does not, the layer goes to a fresh branch (`<branch>-2`, `-3`, …) and
 * the old one stays as it was. A file written under a path that is a file at the base is refused
 * here, because some stores would accept it and turn the file into a directory.
 */
export function storeChangeHost(store: StoreAccess): ChangeHost {
  return {
    async commit(input) {
      const reader = await store.reader({ runId: input.runId, repo: input.repo })
      const base = await reader.tree(input.baseSha)

      if (base === null) {
        throw new Error(`${input.repo.label} has no commit ${input.baseSha}`)
      }

      const blocked = fileUnderFile(new Set(base.map((entry) => entry.path)), input.files)

      if (blocked !== null) {
        throw new Error(
          `Cannot publish ${blocked.path} in ${input.repo.label}: ${blocked.file} is a file`,
        )
      }

      let branch = input.branch
      let current = await reader.head(`refs/heads/${branch}`)

      for (
        let fresh = 2;
        current !== null && current !== input.baseSha && !store.movesBranches;
        fresh += 1
      ) {
        if (fresh > MAX_FRESH_BRANCHES) {
          throw new Error(`${input.branch} in ${input.repo.label} has no free branch name left`)
        }

        branch = `${input.branch}-${fresh}`
        current = await reader.head(`refs/heads/${branch}`)
      }

      const published = await store.publish({
        runId: input.runId,
        repo: input.repo,
        baseSha: input.baseSha,
        branch,
        expected: current,
        files: input.files,
        message: input.message,
      })

      return { sha: published.sha, treeSha: published.treeSha, branch }
    },

    async open() {
      return { kind: 'branch' }
    },
  }
}

/** The change host for `repo`: GitHub for a GitHub repository, its store for one that lives there. */
export function changeHostFor(env: GitEnv, repo: RepoRef): ChangeHost {
  switch (repo.origin.kind) {
    case 'github':
      return githubChangeHost(env)

    case 'store': {
      const store = storeOf(env)

      if (store === null) {
        throw new NoStoreError(repo.label)
      }

      return storeChangeHost(store)
    }

    case 'demo':
      throw new Error('The demo repository has nowhere to publish changes')
  }
}
