import type { RepoRef } from '@shuttle/core/repo-ref'

import { gitPublish, gitReader, type GitRunner } from './git-runner'
import {
  mayWrite,
  NoStoreError,
  type StoreAccess,
  type StoreReader,
  type StoreRemote,
  type StoreRemoteRequest,
} from './port'

/**
 * Any plain smart-HTTP git remote as a git store: a host that fronts its git with its own domain
 * and its own short-lived tokens hands Shuttle such a remote for each repository and purpose.
 *
 * Session work goes to refs under the prefix the host names (`refs/heads/sessions/<runId>/` unless
 * it says otherwise, such as a hidden `refs/shuttle/sessions/<runId>/`). A publish writes one named
 * branch and never force-moves another. For a remote that refuses to move a branch to a commit
 * that does not descend from it (`movesBranches` false), a layer published again on a new base
 * goes to a fresh branch instead. Reads and publishes run plain git through the host's `git`
 * runner, unless the host has a read API and passes `reader`.
 */
export interface GitRemoteStoreOptions {
  /**
   * The host's remote for a repository and a purpose: its URL, the headers that authenticate to
   * it, when they expire, and the refs the purpose may write. A `publish` answer must allow
   * `refs/heads/<branch>`; a `session` answer, the session's own refs.
   */
  remote(request: StoreRemoteRequest): Promise<StoreRemote>
  /** Where Shuttle runs git for the store's reads and publishes. */
  readonly git: GitRunner
  /** Whether the remote accepts a push that moves a branch to a commit not descended from it. */
  readonly movesBranches: boolean
  /** Where one session's work goes, ending in `/`. Default `refs/heads/sessions/<runId>/`. */
  readonly sessionRefs?: (runId: string) => string
  /** The host's own read API, in place of reading with git. */
  readonly reader?: (request: {
    readonly runId: string
    readonly repo: RepoRef
  }) => Promise<StoreReader>
  /** Who a published commit is by. Default Shuttle. */
  readonly author?: { readonly name: string; readonly email: string }
}

const DEFAULT_AUTHOR = { name: 'Shuttle', email: 'shuttle@users.noreply.localhost' }

/** The default place for a session's work: plain branches under `sessions/<runId>/`. */
export function defaultSessionRefs(runId: string): string {
  return `refs/heads/sessions/${runId}/`
}

export function gitRemoteStore(options: GitRemoteStoreOptions): StoreAccess {
  const sessionRefs = options.sessionRefs ?? defaultSessionRefs
  const author = options.author ?? DEFAULT_AUTHOR

  const remote = async (request: StoreRemoteRequest): Promise<StoreRemote> => {
    if (request.repo.store === null) {
      throw new NoStoreError(request.repo.label)
    }

    const answer = await options.remote(request)

    if (!/^https?:\/\//.test(answer.url)) {
      throw new Error(`the store's remote for ${request.repo.label} is not an HTTP URL`)
    }

    const needed =
      request.purpose === 'publish'
        ? `refs/heads/${request.branch ?? ''}`
        : request.purpose === 'session'
          ? `${sessionRefs(request.runId)}w`
          : null

    if (needed !== null && !mayWrite(answer.writableRefs, needed)) {
      throw new Error(
        `the store's ${request.purpose} remote for ${request.repo.label} may not write ${needed}`,
      )
    }

    return answer
  }

  return {
    movesBranches: options.movesBranches,

    sessionRefs: (runId) => {
      const prefix = sessionRefs(runId)

      return { push: prefix, read: prefix }
    },

    remote,

    async reader(request) {
      if (options.reader !== undefined) {
        return options.reader(request)
      }

      return gitReader(options.git, await remote({ ...request, purpose: 'read' }))
    },

    async publish(request) {
      if (
        request.expected !== null &&
        request.expected !== request.baseSha &&
        !options.movesBranches
      ) {
        throw new Error(
          `${request.branch} in ${request.repo.label} is at ${request.expected}, and this store does not move branches`,
        )
      }

      const answer = await remote({
        runId: request.runId,
        repo: request.repo,
        purpose: 'publish',
        branch: request.branch,
      })

      return gitPublish(options.git, answer, {
        baseSha: request.baseSha,
        branch: request.branch,
        expected: request.expected,
        files: request.files,
        message: request.message,
        author,
      })
    },
  }
}
