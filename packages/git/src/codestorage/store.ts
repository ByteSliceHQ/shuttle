import { Pierre } from '@pierre/sdk'
import { createToken, type RefPolicy } from '@pierre/sdk/auth'
import { APIError } from '@pierre/sdk/core'

import type { RepoRef } from '@shuttle/core/repo-ref'

import { basicAuthHeaders } from '../git-auth'
import type { ChangesetFile } from '../github/git-data'
import {
  NoStoreError,
  type StoreAccess,
  type StoreDiffFile,
  type StoreReader,
  type StoreRemoteRequest,
  type StoreTreeEntry,
} from '../store/port'

/**
 * Code Storage (https://code.storage) as a git store. This module is the only place in Shuttle
 * that knows it: everything else speaks `StoreAccess`.
 *
 * A host that signs Code Storage tokens itself supplies `CodeStorageTokens`; the standalone
 * default signs with `PIERRE_ORG` and `PIERRE_PRIVATE_KEY`. Session work goes to Code Storage's
 * ephemeral namespace, which is never mirrored anywhere, on a token that may push only that
 * session's branches. Publishing commits through the API, on a token for the one branch.
 */

export interface CodeStorageToken {
  /** The store's organization: the git host is https://<org>.code.storage. */
  readonly org: string
  readonly repoName: string
  readonly token: string
  /** Epoch milliseconds. */
  readonly expiresAt: number
}

export interface CodeStorageTokens {
  /**
   * A token for `repo.store` and one purpose: `read` (clone, fetch, list); `session` (push only
   * under the ephemeral refs/namespaces/ephemeral/refs/heads/sessions/<runId>/); `publish` (write
   * only `refs/heads/<branch>`; `branch` is required). An answer whose `repoName` is not
   * `repo.store.repoName` is refused.
   */
  token(request: StoreRemoteRequest): Promise<CodeStorageToken>
}

/** The part of the Code Storage client the store uses. The SDK's `Pierre` satisfies it. */
export interface CodeStorageClient {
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
    readonly commits: {
      get(params: { repo_name: string; ref: string }): PromiseLike<{
        commit: { sha: string; date: string; parent_shas: readonly string[] }
      }>
      create(params: {
        repo_name: string
        target_branch: string
        expected_target_sha: string
        commit_message: string
        author: { name: string; email: string }
        files: CodeStorageCommitFile[]
      }): PromiseLike<{ commit: { commit_sha: string; tree_sha: string } }>
    }
    readonly files: {
      list(params: {
        repo_name: string
        ref: string
        ephemeral: boolean
        recursive: boolean
        limit: number
        cursor: string | undefined
      }): PromiseLike<{
        readonly data: readonly {
          readonly path: string
          readonly type: string
          readonly mode: string
        }[]
        readonly next_cursor: string | undefined
      }>
      get(params: {
        repo_name: string
        ref: string
        ephemeral: boolean
        path: string
      }): PromiseLike<Response>
    }
    readonly diff: {
      get(params: {
        repo_name: string
        ref: string
        ref_is_ephemeral: boolean
        base_ref: string
        base_is_ephemeral: boolean
        path?: string[]
      }): PromiseLike<{ files: readonly { path: string; state: string; raw: string }[] }>
    }
  }
}

/** One file operation of a commit made through the API. */
export interface CodeStorageCommitFile {
  readonly path: string
  readonly operation: 'upsert' | 'delete'
  readonly content?: string
  readonly mode?: string
}

export interface CodeStorageStoreOptions {
  /** The client for one token. Defaults to the SDK's; a test passes a fake. */
  readonly connect?: (token: CodeStorageToken) => CodeStorageClient
}

/** Longest a token may live, in seconds. Code Storage's own limit. */
const TOKEN_TTL_SECONDS = 3600

/** Where Code Storage keeps branches that are never mirrored anywhere. */
const EPHEMERAL_REFS = 'refs/namespaces/ephemeral/refs/heads/'

/** What the store reads as "no such branch" when sent as the commit a new branch must not have. */
const NO_COMMIT = '0'.repeat(40)

/** Paths one listing page asks for. */
const LIST_PAGE = 1000

const SHA = /^[0-9a-f]{40}$/

/** Who a published commit is by: the store keeps no person's account. */
const AUTHOR = { name: 'Shuttle', email: 'shuttle@users.noreply.code.storage' }

/** The ephemeral branch prefix that holds one session's work. */
export function sessionBranchPrefix(runId: string): string {
  return `sessions/${runId}/`
}

/**
 * What a session's token may push: only its own ephemeral branches. Everything else in the
 * repository, including every normal branch and every other session's, is read-only to it.
 */
export function sessionRefPolicies(runId: string): RefPolicy[] {
  return [
    { pattern: `${EPHEMERAL_REFS}${sessionBranchPrefix(runId)}*` },
    { pattern: '*', ops: ['no-push'] },
  ]
}

/** What a publish token may push: the one branch it was asked for. */
export function publishRefPolicies(branch: string): RefPolicy[] {
  return [{ pattern: `refs/heads/${branch}` }, { pattern: '*', ops: ['no-push'] }]
}

/** The private key as PEM. A key pasted on one line carries its line breaks as `\n`. */
function pemOf(key: string): string {
  return key.trim().replaceAll(String.raw`\n`, '\n')
}

/**
 * Tokens signed with PIERRE_ORG and PIERRE_PRIVATE_KEY, scoped to the store and the purpose;
 * null when either is blank.
 */
export function keyCodeStorageTokens(env: {
  readonly PIERRE_ORG?: string
  readonly PIERRE_PRIVATE_KEY?: string
}): CodeStorageTokens | null {
  const org = env.PIERRE_ORG?.trim() ?? ''
  const key = env.PIERRE_PRIVATE_KEY?.trim() ?? ''

  if (org === '' || key === '') {
    return null
  }

  const client = new Pierre({ org, privateKey: pemOf(key) })

  return {
    async token({ runId, repo, purpose, branch }) {
      if (repo.store === null) {
        throw new NoStoreError(repo.label)
      }

      const repoName = repo.store.repoName
      const subject = `${purpose}:${runId}`.slice(0, 128)

      const token = await (() => {
        switch (purpose) {
          case 'read':
            return createToken(client, {
              scopes: ['git:read'],
              repo: repoName,
              ttl: TOKEN_TTL_SECONDS,
              subject,
            })

          case 'session':
            return createToken(client, {
              scopes: ['git:read', 'git:write'],
              repo: repoName,
              ttl: TOKEN_TTL_SECONDS,
              ref_policies: sessionRefPolicies(runId),
              subject,
            })

          case 'publish': {
            if (branch === undefined || branch === '') {
              throw new Error('a publish token is asked for with the branch it may write')
            }

            return createToken(client, {
              scopes: ['git:read', 'git:write'],
              repo: repoName,
              ttl: TOKEN_TTL_SECONDS,
              ref_policies: publishRefPolicies(branch),
              subject,
            })
          }
        }
      })()

      return { org, repoName, token, expiresAt: Date.now() + TOKEN_TTL_SECONDS * 1000 }
    },
  }
}

/** A store's git URL, without credentials. `ephemeral` selects the session branches. */
export function codeStorageUrl(
  answer: Pick<CodeStorageToken, 'org' | 'repoName'>,
  kind: 'default' | 'ephemeral' = 'default',
): string {
  return `https://${answer.org}.code.storage/${answer.repoName}${kind === 'ephemeral' ? '+ephemeral' : ''}.git`
}

/** Whether `cause` is Code Storage answering `status`, such as a plain 409 for a branch that exists. */
export function isCodeStorageStatus(cause: unknown, status: number): boolean {
  return cause instanceof APIError && cause.status === status
}

/** An error as Code Storage answers one, for a fake of it in tests. */
export function codeStorageAnswer(status: number, detail: string): Error {
  return new APIError(status, { detail })
}

/** `read`, null when Code Storage answers 404. */
async function missingAsNull<T>(read: () => PromiseLike<T>): Promise<T | null> {
  try {
    return await read()
  } catch (cause) {
    if (isCodeStorageStatus(cause, 404)) {
      return null
    }

    throw cause
  }
}

/** A ref as the API takes it: a branch name, with whether it is ephemeral, or a commit. */
interface ApiRef {
  readonly ref: string
  readonly ephemeral: boolean
}

function placeOf(ref: string): ApiRef {
  if (ref.startsWith(EPHEMERAL_REFS)) {
    return { ref: ref.slice(EPHEMERAL_REFS.length), ephemeral: true }
  }

  if (ref.startsWith('refs/heads/')) {
    return { ref: ref.slice('refs/heads/'.length), ephemeral: false }
  }

  return { ref, ephemeral: false }
}

type DiffParams = Parameters<CodeStorageClient['repos']['diff']['get']>[0]

function diffStatus(state: string): StoreDiffFile['status'] {
  return state.startsWith('A') ? 'added' : state.startsWith('D') ? 'deleted' : 'modified'
}

/** Reads one repository through the API, with one client. */
function codeStorageReader(client: CodeStorageClient, repoName: string): StoreReader {
  const commit = async (sha: string) => {
    const found = await missingAsNull(() =>
      client.repos.commits.get({ repo_name: repoName, ref: sha }),
    )

    if (found === null) {
      return null
    }

    const committedAt = Date.parse(found.commit.date)

    return {
      sha: found.commit.sha,
      parents: found.commit.parent_shas,
      committedAt: Number.isFinite(committedAt) ? committedAt : null,
    }
  }

  return {
    async head(ref) {
      if (SHA.test(ref)) {
        return (await commit(ref))?.sha ?? null
      }

      const place = placeOf(ref)

      const found = await missingAsNull(() =>
        client.repos.branches.get({
          repo_name: repoName,
          name: place.ref,
          ephemeral: place.ephemeral,
        }),
      )

      return found?.branch.head_sha ?? null
    },

    commit,

    async tree(ref) {
      const place = placeOf(ref)
      const entries: StoreTreeEntry[] = []
      let cursor: string | undefined

      for (;;) {
        const page = await missingAsNull(() =>
          client.repos.files.list({
            repo_name: repoName,
            ref: place.ref,
            ephemeral: place.ephemeral,
            recursive: true,
            limit: LIST_PAGE,
            cursor,
          }),
        )

        if (page === null) {
          return null
        }

        for (const entry of page.data) {
          if (entry.type === 'blob' || entry.type === 'symlink') {
            entries.push({ path: entry.path, mode: entry.mode, size: null })
          }
        }

        if (page.next_cursor === undefined || page.next_cursor === '') {
          return entries
        }

        cursor = page.next_cursor
      }
    },

    async file(ref, path) {
      const place = placeOf(ref)

      const response = await missingAsNull(() =>
        client.repos.files.get({
          repo_name: repoName,
          ref: place.ref,
          ephemeral: place.ephemeral,
          path,
        }),
      )

      return response !== null && response.ok ? new Uint8Array(await response.arrayBuffer()) : null
    },

    async diff(base, head, paths) {
      const from = placeOf(base)
      const to = placeOf(head)

      const params: DiffParams = {
        repo_name: repoName,
        ref: to.ref,
        ref_is_ephemeral: to.ephemeral,
        base_ref: from.ref,
        base_is_ephemeral: from.ephemeral,
      }

      if (paths !== undefined) {
        params.path = [...paths]
      }

      const { files } = await client.repos.diff.get(params)

      return files.map((file) => ({
        path: file.path,
        status: diffStatus(file.state),
        patch: file.raw.replace(/\n?$/, '\n'),
      }))
    },
  }
}

/** Where `branch` is, or null when it does not exist. */
async function tipOf(
  client: CodeStorageClient,
  repoName: string,
  branch: string,
): Promise<string | null> {
  const found = await missingAsNull(() =>
    client.repos.branches.get({ repo_name: repoName, name: branch, ephemeral: false }),
  )

  return found?.branch.head_sha ?? null
}

/** Points `branch` at `sha`: makes it when `current` is null, else moves it from `current`. */
async function pointBranch(
  client: CodeStorageClient,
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
    if (current === null && isCodeStorageStatus(cause, 409)) {
      const there = await tipOf(client, repoName, branch)

      if (there !== null) {
        return there
      }
    }

    throw cause
  }
}

function commitFile(file: ChangesetFile): CodeStorageCommitFile {
  if (file.status === 'deleted' || file.content === null) {
    return { path: file.path, operation: 'delete' }
  }

  return file.mode === undefined
    ? { path: file.path, operation: 'upsert', content: file.content }
    : { path: file.path, operation: 'upsert', content: file.content, mode: file.mode }
}

/** The store's name for `repo`, refused when it has none. */
function storeName(repo: RepoRef): string {
  if (repo.store === null) {
    throw new NoStoreError(repo.label)
  }

  return repo.store.repoName
}

/**
 * Code Storage as a `StoreAccess`, on tokens from `tokens`.
 *
 * A publish starts its branch at the base commit first and commits on that tip: the store cannot
 * start a branch from a commit with no expected tip in a repository that has commits, and answers
 * a plain 409 when asked to start one that exists, which is read, not treated as a failed guard.
 * A branch that is somewhere else is moved back to the base, which the publish token allows for
 * that branch alone.
 */
export function codeStorageStore(
  tokens: CodeStorageTokens,
  options: CodeStorageStoreOptions = {},
): StoreAccess {
  const connect =
    options.connect ??
    ((answer: CodeStorageToken) =>
      new Pierre({ org: answer.org, getToken: async () => answer.token }))

  const token = async (request: StoreRemoteRequest): Promise<CodeStorageToken> => {
    const expected = storeName(request.repo)
    const answer = await tokens.token(request)

    if (answer.repoName !== expected) {
      throw new Error(`Code Storage answered a token for ${answer.repoName}, not ${expected}`)
    }

    return answer
  }

  return {
    movesBranches: true,

    sessionRefs: (runId) => ({
      push: `refs/heads/${sessionBranchPrefix(runId)}`,
      read: `${EPHEMERAL_REFS}${sessionBranchPrefix(runId)}`,
    }),

    async remote(request) {
      const answer = await token(request)

      return {
        url: codeStorageUrl(answer, request.purpose === 'session' ? 'ephemeral' : 'default'),
        headers: basicAuthHeaders('t', answer.token),
        expiresAt: answer.expiresAt,
        writableRefs:
          request.purpose === 'read'
            ? []
            : request.purpose === 'session'
              ? [`refs/heads/${sessionBranchPrefix(request.runId)}*`]
              : [`refs/heads/${request.branch ?? ''}`],
      }
    },

    async reader({ runId, repo }) {
      const answer = await token({ runId, repo, purpose: 'read' })

      return codeStorageReader(connect(answer), answer.repoName)
    },

    async publish(request) {
      const answer = await token({
        runId: request.runId,
        repo: request.repo,
        purpose: 'publish',
        branch: request.branch,
      })

      const client = connect(answer)
      const repoName = answer.repoName

      const tip =
        request.expected === request.baseSha
          ? request.expected
          : await pointBranch(client, repoName, request.branch, request.baseSha, request.expected)

      if (tip !== request.baseSha) {
        throw new Error(
          `${request.branch} in ${request.repo.label} is at ${tip}, not the base ${request.baseSha}`,
        )
      }

      const made = await client.repos.commits.create({
        repo_name: repoName,
        target_branch: request.branch,
        expected_target_sha: request.baseSha,
        commit_message: request.message,
        author: AUTHOR,
        files: request.files.map(commitFile),
      })

      return { sha: made.commit.commit_sha, treeSha: made.commit.tree_sha }
    },
  }
}

/** The standalone default: Code Storage on tokens signed with Shuttle's own key. Null without one. */
export function keyCodeStorageStore(env: {
  readonly PIERRE_ORG?: string
  readonly PIERRE_PRIVATE_KEY?: string
}): StoreAccess | null {
  const tokens = keyCodeStorageTokens(env)

  return tokens === null ? null : codeStorageStore(tokens)
}
