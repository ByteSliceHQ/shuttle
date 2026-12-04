import type { RepoRef } from '@shuttle/core/repo-ref'
import {
  codeStorageAccessOf,
  isStoreStatus,
  storeClient,
  storeToken,
  type CodeStorageToken,
} from '@shuttle/git/codestorage/access'
import type { GitEnv } from '@shuttle/git/env'
import { commitChangeset, type ChangesetFile } from '@shuttle/git/github/git-data'
import {
  addToStack,
  createPullRequest,
  createStack,
  updatePullRequest,
} from '@shuttle/git/github/pulls'

/**
 * Where a session's published layers go: the seam between publishing a stack and the place that
 * holds the repository. A repository on GitHub gets a commit through the Git Data API and a pull
 * request per layer; a repository that lives only in its Code Storage store gets a commit on a
 * branch, and that branch is the change.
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

export interface ChangeHost {
  /** One commit holding `files` whose parent is `baseSha`, and `branch` pointing at it. No other ref moves. */
  commit(input: ChangeCommitInput): Promise<{ readonly sha: string; readonly treeSha: string }>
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

      return { sha: committed.commitSha, treeSha: committed.treeSha }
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

/** One file operation of a store commit. */
export interface StoreCommitFile {
  readonly path: string
  readonly operation: 'upsert' | 'delete'
  readonly content?: string
  readonly mode?: string
}

/** The part of the Code Storage client a store change host writes with. The SDK's `Pierre` satisfies it. */
export interface StoreChangeClient {
  readonly repos: {
    readonly branches: {
      get(params: {
        repo_name: string
        name: string
        ephemeral: boolean
      }): PromiseLike<{ branch: { head_sha: string } }>
      create(params: {
        repo_name: string
        base_ref: string
        target_branch: string
        expected_target_sha: string
        force: boolean
      }): PromiseLike<{ commit_sha?: string }>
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
    }
    readonly commits: {
      create(params: {
        repo_name: string
        target_branch: string
        expected_target_sha: string
        commit_message: string
        author: { name: string; email: string }
        files: StoreCommitFile[]
      }): PromiseLike<{ commit: { commit_sha: string; tree_sha: string } }>
    }
  }
}

export interface StoreChangeHostOptions {
  /** The client for one token. Defaults to the SDK's; a test passes a fake. */
  readonly connect?: (token: CodeStorageToken) => StoreChangeClient
}

/** What the store reads as "no such branch" when sent as the commit a new branch must not have. */
const NO_COMMIT = '0'.repeat(40)

/** Paths one listing page asks for. */
const LIST_PAGE = 1000

/** Who a store commit is by: the store keeps no person's account. */
const STORE_AUTHOR = { name: 'Shuttle', email: 'shuttle@users.noreply.code.storage' }

/** Where `branch` is, or null when it does not exist. */
async function tipOf(
  client: StoreChangeClient,
  repoName: string,
  branch: string,
): Promise<string | null> {
  try {
    const found = await client.repos.branches.get({
      repo_name: repoName,
      name: branch,
      ephemeral: false,
    })

    return found.branch.head_sha
  } catch (cause) {
    if (isStoreStatus(cause, 404)) {
      return null
    }

    throw cause
  }
}

/** Points `branch` at `sha`: makes it when `current` is null, else moves it from `current`. */
async function pointBranch(
  client: StoreChangeClient,
  repoName: string,
  branch: string,
  sha: string,
  current: string | null,
): Promise<string> {
  try {
    const made = await client.repos.branches.create({
      repo_name: repoName,
      base_ref: sha,
      target_branch: branch,
      // A new branch must not exist yet; an existing one must still be where it was read.
      expected_target_sha: current ?? NO_COMMIT,
      force: current !== null,
    })

    return made.commit_sha ?? (await tipOf(client, repoName, branch)) ?? sha
  } catch (cause) {
    // A plain 409 is the store saying the branch is there already: it is read, never taken for
    // a guard that failed.
    if (current === null && isStoreStatus(cause, 409)) {
      const there = await tipOf(client, repoName, branch)

      if (there !== null) {
        return there
      }
    }

    throw cause
  }
}

/** Every file (blob) path of the tree at `ref`, following the listing's cursor. */
async function filesAt(
  client: StoreChangeClient,
  repoName: string,
  ref: string,
): Promise<Set<string>> {
  const paths = new Set<string>()
  let cursor: string | undefined

  for (;;) {
    const page = await client.repos.files.list({
      repo_name: repoName,
      ref,
      recursive: true,
      limit: LIST_PAGE,
      cursor,
    })

    for (const entry of page.data) {
      if (entry.type === 'blob') {
        paths.add(entry.path)
      }
    }

    if (page.next_cursor === undefined || page.next_cursor === '') {
      return paths
    }

    cursor = page.next_cursor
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

/**
 * A repository that lives in its Code Storage store: each layer is a commit on its branch, made
 * through the SDK on a `publish` token for that one branch. `open` answers the branch itself.
 *
 * The branch is started at the base commit first and the commit is made on that tip: the store
 * cannot start a branch from a commit with no expected tip in a repository that has commits, and
 * answers a plain 409 when asked to start one that exists, which is read, not treated as a failed
 * guard. A re-published layer moves its own branch back to its new base before committing, which
 * the publish token allows for that branch alone. A file written under a path that is a file at
 * the base is refused here, because the store would accept it.
 */
export function storeChangeHost(env: GitEnv, options: StoreChangeHostOptions = {}): ChangeHost {
  const connect = options.connect ?? storeClient

  return {
    async commit(input) {
      const access = codeStorageAccessOf(env)

      if (access === null) {
        throw new Error(`${input.repo.label} has nowhere to publish: no Code Storage access`)
      }

      const token = await storeToken(access, {
        runId: input.runId,
        repo: input.repo,
        purpose: 'publish',
        branch: input.branch,
      })

      const client = connect(token)
      const repoName = token.repoName

      const blocked = fileUnderFile(await filesAt(client, repoName, input.baseSha), input.files)

      if (blocked !== null) {
        throw new Error(
          `Cannot publish ${blocked.path} in ${input.repo.label}: ${blocked.file} is a file`,
        )
      }

      const current = await tipOf(client, repoName, input.branch)

      const tip =
        current === input.baseSha
          ? current
          : await pointBranch(client, repoName, input.branch, input.baseSha, current)

      if (tip !== input.baseSha) {
        throw new Error(
          `${input.branch} in ${input.repo.label} is at ${tip}, not the base ${input.baseSha}`,
        )
      }

      const made = await client.repos.commits.create({
        repo_name: repoName,
        target_branch: input.branch,
        expected_target_sha: input.baseSha,
        commit_message: input.message,
        author: STORE_AUTHOR,
        files: input.files.map((file): StoreCommitFile => {
          if (file.status === 'deleted' || file.content === null) {
            return { path: file.path, operation: 'delete' }
          }

          return file.mode === undefined
            ? { path: file.path, operation: 'upsert', content: file.content }
            : { path: file.path, operation: 'upsert', content: file.content, mode: file.mode }
        }),
      })

      return { sha: made.commit.commit_sha, treeSha: made.commit.tree_sha }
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
    case 'store':
      return storeChangeHost(env)
    case 'demo':
      throw new Error('The demo repository has nowhere to publish changes')
  }
}
