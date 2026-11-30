import type { CodeStorageAccess, CodeStorageTokenRequest } from '@shuttle/git/codestorage/access'
import { storeAnswer } from '@shuttle/git/codestorage/access'

import type { StoreChangeClient, StoreCommitFile } from '../change-host'

/** A commit's whole tree: file path to content. */
export type StoreTree = Readonly<Record<string, string>>

const NO_COMMIT = '0'.repeat(40)

/**
 * A Code Storage repository in memory, for a store change host to write to. It behaves as the
 * real store was found to, where that differs from what a writer might assume:
 *
 * 1. A commit sent with no expected tip (forty zeros) cannot start a branch in a repository that
 *    has commits: it is refused.
 * 2. Starting a branch that exists answers a plain 409, not a guard error naming the tip.
 * 3. A file written under a path that is a file is accepted, and the file becomes a directory.
 *
 * Every write is recorded in `calls`, and every listing pages by `next_cursor`.
 */
export function storeFake(options: {
  readonly baseSha: string
  readonly baseTree: StoreTree
  readonly pageSize?: number
}) {
  const commits = new Map<string, { readonly tree: StoreTree; readonly parent: string | null }>([
    [options.baseSha, { tree: options.baseTree, parent: null }],
  ])

  const branches = new Map<string, string>([['main', options.baseSha]])
  const calls: string[] = []
  const tokens: CodeStorageTokenRequest[] = []
  const pageSize = options.pageSize ?? 1000
  let made = 0

  /** Runs once, just before the next branch creation reaches the store: someone else's write. */
  let beforeCreate: (() => void) | null = null

  const client: StoreChangeClient = {
    repos: {
      branches: {
        get: async ({ name }) => {
          const sha = branches.get(name)

          if (sha === undefined) {
            throw storeAnswer(404, `branch ${name} not found`)
          }

          return { branch: { head_sha: sha } }
        },
        create: async ({ base_ref, target_branch, expected_target_sha, force }) => {
          beforeCreate?.()
          beforeCreate = null
          calls.push(`branch ${target_branch} at ${base_ref}${force ? ' (force)' : ''}`)

          if (!commits.has(base_ref)) {
            throw storeAnswer(404, `commit ${base_ref} not found`)
          }

          const current = branches.get(target_branch)

          if (current !== undefined) {
            // Fact 2: a plain conflict, whatever the guard said.
            if (expected_target_sha === NO_COMMIT || expected_target_sha !== current || !force) {
              throw storeAnswer(409, 'conflict')
            }
          } else if (expected_target_sha !== NO_COMMIT && expected_target_sha !== '') {
            throw storeAnswer(404, `branch ${target_branch} not found`)
          }

          branches.set(target_branch, base_ref)

          return { commit_sha: base_ref }
        },
      },
      files: {
        list: async ({ ref, cursor }) => {
          const commit = commits.get(branches.get(ref) ?? ref)

          if (commit === undefined) {
            throw storeAnswer(404, `ref ${ref} not found`)
          }

          const paths = Object.keys(commit.tree).toSorted()
          const start = cursor === undefined ? 0 : Number(cursor)
          const page = paths.slice(start, start + pageSize)
          const next = start + pageSize < paths.length ? String(start + pageSize) : undefined

          return { data: page.map((path) => ({ path, type: 'blob' })), next_cursor: next }
        },
      },
      commits: {
        create: async ({ target_branch, expected_target_sha, commit_message, files }) => {
          calls.push(`commit ${target_branch} on ${expected_target_sha}: ${commit_message}`)

          const current = branches.get(target_branch)

          if (current === undefined) {
            // Fact 1: no expected tip only starts the first commit of an empty repository.
            if (expected_target_sha === NO_COMMIT && commits.size > 0) {
              throw storeAnswer(409, 'the repository has commits')
            }

            throw storeAnswer(404, `branch ${target_branch} not found`)
          }

          if (expected_target_sha !== current) {
            throw storeAnswer(409, `${target_branch} is at ${current}`)
          }

          const parent = commits.get(current)

          if (parent === undefined) {
            throw storeAnswer(500, 'missing commit')
          }

          const tree = { ...parent.tree }

          for (const file of files) {
            applyFile(tree, file)
          }

          if (JSON.stringify(tree) === JSON.stringify(parent.tree)) {
            throw storeAnswer(412, 'no changes to commit')
          }

          made += 1
          const sha = `store${String(made).padStart(35, '0')}`

          commits.set(sha, { tree, parent: current })
          branches.set(target_branch, sha)

          return { commit: { commit_sha: sha, tree_sha: `${sha.slice(0, 30)}tree` } }
        },
      },
    },
  }

  const access: CodeStorageAccess = {
    token: async (request) => {
      tokens.push(request)

      return {
        org: 'acme',
        repoName: request.repo.store?.repoName ?? '',
        token: 'store-token',
        expiresAt: Date.now() + 60_000,
      }
    },
  }

  return {
    client,
    access,
    calls,
    tokens,
    branches,
    treeOf: (sha: string) => commits.get(sha)?.tree,
    parentOf: (sha: string) => commits.get(sha)?.parent ?? null,
    /** Sets a branch as someone else would, without a call being recorded. */
    setBranch: (name: string, sha: string) => {
      branches.set(name, sha)
    },
    /** Lets someone else write just before the next branch creation reaches the store. */
    raceNextCreate: (write: () => void) => {
      beforeCreate = write
    },
  }
}

/** Applies one file operation as the store does, including replacing a file with a directory. */
function applyFile(tree: Record<string, string>, file: StoreCommitFile): void {
  if (file.operation === 'delete') {
    delete tree[file.path]
    return
  }

  const parts = file.path.split('/')

  // Fact 3: a file in the way becomes a directory, with no complaint.
  for (let end = 1; end < parts.length; end += 1) {
    delete tree[parts.slice(0, end).join('/')]
  }

  tree[file.path] = file.content ?? ''
}
