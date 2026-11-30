import { Pierre } from '@pierre/sdk'
import { createToken, type RefPolicy } from '@pierre/sdk/auth'
import { APIError } from '@pierre/sdk/core'

import type { RepoRef } from '@shuttle/core/repo-ref'

/**
 * How Shuttle gets a credential for a repository's Code Storage repository (its `store`): the
 * host port beside `GitAccess`.
 *
 * Shuttle never signs a Code Storage token itself when a host supplies this port, and never
 * derives a store's name: it asks for a token for `repo.store` and one purpose, and builds every
 * Code Storage client and git URL from the answer.
 */
export type CodeStoragePurpose = 'read' | 'session' | 'publish'

export interface CodeStorageToken {
  /** The store's organization: the git host is https://<org>.code.storage. */
  readonly org: string
  readonly repoName: string
  readonly token: string
  /** Epoch milliseconds. */
  readonly expiresAt: number
}

/** What a Code Storage token is asked for with. */
export interface CodeStorageTokenRequest {
  readonly runId: string
  readonly repo: RepoRef
  readonly purpose: CodeStoragePurpose
  readonly branch?: string
}

export interface CodeStorageAccess {
  /**
   * A token for `repo.store` and one purpose: `read` (clone, fetch, list); `session` (push only
   * under the ephemeral refs/namespaces/ephemeral/refs/heads/sessions/<runId>/); `publish` (write
   * only `refs/heads/<branch>`; `branch` is required). Shuttle refuses an answer whose `repoName`
   * is not `repo.store.repoName`.
   */
  token(request: CodeStorageTokenRequest): Promise<CodeStorageToken>
}

/** Longest a token may live, in seconds. Code Storage's own limit. */
const TOKEN_TTL_SECONDS = 3600

/** Where Code Storage keeps branches that are never mirrored anywhere. */
const EPHEMERAL_REFS = 'refs/namespaces/ephemeral/refs/heads/'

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
 * The standalone default from PIERRE_ORG and PIERRE_PRIVATE_KEY; null when either is blank. It
 * signs each token itself, scoped to the store and the purpose.
 */
export function keyCodeStorageAccess(env: {
  readonly PIERRE_ORG?: string
  readonly PIERRE_PRIVATE_KEY?: string
}): CodeStorageAccess | null {
  const org = env.PIERRE_ORG?.trim() ?? ''
  const key = env.PIERRE_PRIVATE_KEY?.trim() ?? ''

  if (org === '' || key === '') {
    return null
  }

  const client = new Pierre({ org, privateKey: pemOf(key) })

  return {
    async token({ runId, repo, purpose, branch }) {
      if (repo.store === null) {
        throw new Error(`${repo.label} has no Code Storage repository`)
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

/**
 * A token from `access` for `repo`'s store, refused when the answer names another repository.
 * Every Code Storage token Shuttle uses comes through here.
 */
export async function storeToken(
  access: CodeStorageAccess,
  request: CodeStorageTokenRequest,
): Promise<CodeStorageToken> {
  if (request.repo.store === null) {
    throw new Error(`${request.repo.label} has no Code Storage repository`)
  }

  const answer = await access.token(request)

  if (answer.repoName !== request.repo.store.repoName) {
    throw new Error(
      `Code Storage answered a token for ${answer.repoName}, not ${request.repo.store.repoName}`,
    )
  }

  return answer
}

/** A Code Storage client that acts with one token, for the repository that token is for. */
export function storeClient(answer: CodeStorageToken): Pierre {
  return new Pierre({ org: answer.org, getToken: async () => answer.token })
}

/** A store's git URL, without credentials. `ephemeral` selects the session branches. */
export function storeGitUrl(
  answer: Pick<CodeStorageToken, 'org' | 'repoName'>,
  kind: 'default' | 'ephemeral' = 'default',
): string {
  return `https://${answer.org}.code.storage/${answer.repoName}${kind === 'ephemeral' ? '+ephemeral' : ''}.git`
}

/** The value of an `Authorization: Basic` header that carries `token` to Code Storage over git. */
export function storeBasicAuth(token: string): string {
  return btoa(`t:${token}`)
}

/** The Code Storage access a host supplied, else the standalone default from the key. */
export function codeStorageAccessOf(env: {
  readonly CODE_STORAGE?: CodeStorageAccess
  readonly PIERRE_ORG?: string
  readonly PIERRE_PRIVATE_KEY?: string
}): CodeStorageAccess | null {
  return env.CODE_STORAGE ?? keyCodeStorageAccess(env)
}

/** Whether `cause` is Code Storage answering `status`, such as a plain 409 for a branch that exists. */
export function isStoreStatus(cause: unknown, status: number): boolean {
  return cause instanceof APIError && cause.status === status
}

/** An error as Code Storage answers one, for a fake of it in tests. */
export function storeAnswer(status: number, detail: string): Error {
  return new APIError(status, { detail })
}
