import type { StoreRemoteRequest } from '../../store/port'
import {
  codeStorageAnswer,
  type CodeStorageClient,
  type CodeStorageCommitFile,
  type CodeStorageTokens,
} from '../store'

/** A commit's whole tree: file path to content. */
export type FakeTree = Readonly<Record<string, string>>

const NO_COMMIT = '0'.repeat(40)

/**
 * A Code Storage repository in memory. It behaves as the real store was found to, where that
 * differs from what a writer might assume:
 *
 * 1. A commit sent with no expected tip (forty zeros) cannot start a branch in a repository that
 *    has commits: it is refused.
 * 2. Starting a branch that exists answers a plain 409, not a guard error naming the tip.
 * 3. A file written under a path that is a file is accepted, and the file becomes a directory.
 *
 * Branches and ephemeral branches are kept apart. Every write is recorded in `calls`, every token
 * asked for in `tokens`, and every listing pages by `next_cursor`.
 */
export function codeStorageFake(options: {
  readonly repoName: string
  readonly baseTree: FakeTree
  /** The base commit's sha. Default one the fake makes. */
  readonly baseSha?: string
  readonly pageSize?: number
}) {
  let made = 0

  const nextSha = (kind: string) => {
    made += 1

    return `${kind}${made.toString(16).padStart(39, '0')}`
  }

  const baseSha = options.baseSha ?? nextSha('a')

  const commits = new Map<
    string,
    { readonly tree: FakeTree; readonly parent: string | null; readonly date: string }
  >([[baseSha, { tree: options.baseTree, parent: null, date: '2026-01-02T03:04:05Z' }]])

  const branches = new Map<string, string>([['main', baseSha]])
  const ephemeral = new Map<string, string>()
  const calls: string[] = []
  const tokens: StoreRemoteRequest[] = []
  const pageSize = options.pageSize ?? 1000

  /** Runs once, just before the next branch creation reaches the store: someone else's write. */
  let beforeCreate: (() => void) | null = null

  const space = (isEphemeral: boolean) => (isEphemeral ? ephemeral : branches)

  const resolve = (ref: string, isEphemeral: boolean) => {
    const sha = space(isEphemeral).get(ref) ?? ref
    const commit = commits.get(sha)

    return commit === undefined ? null : { sha, commit }
  }

  const checkRepo = (name: string) => {
    if (name !== options.repoName) {
      throw codeStorageAnswer(404, `repository ${name} not found`)
    }
  }

  const client: CodeStorageClient = {
    repos: {
      branches: {
        get: async ({ repo_name, name, ephemeral: isEphemeral }) => {
          checkRepo(repo_name)

          const sha = space(isEphemeral).get(name)

          if (sha === undefined) {
            throw codeStorageAnswer(404, `branch ${name} not found`)
          }

          return { branch: { head_sha: sha } }
        },

        create: async ({ repo_name, base_ref, target_branch, expected_target_sha, force }) => {
          checkRepo(repo_name)
          beforeCreate?.()
          beforeCreate = null
          calls.push(`branch ${target_branch} at ${base_ref}${force ? ' (force)' : ''}`)

          if (!commits.has(base_ref)) {
            throw codeStorageAnswer(404, `commit ${base_ref} not found`)
          }

          const current = branches.get(target_branch)

          if (current !== undefined) {
            // Fact 2: a plain conflict, whatever the guard said.
            if (expected_target_sha === NO_COMMIT || expected_target_sha !== current || !force) {
              throw codeStorageAnswer(409, 'conflict')
            }
          } else if (expected_target_sha !== NO_COMMIT && expected_target_sha !== '') {
            throw codeStorageAnswer(404, `branch ${target_branch} not found`)
          }

          branches.set(target_branch, base_ref)

          return { commit_sha: base_ref }
        },
      },

      commits: {
        get: async ({ repo_name, ref }) => {
          checkRepo(repo_name)

          const found = resolve(ref, false)

          if (found === null) {
            throw codeStorageAnswer(404, `commit ${ref} not found`)
          }

          return {
            commit: {
              sha: found.sha,
              date: found.commit.date,
              parent_shas: found.commit.parent === null ? [] : [found.commit.parent],
            },
          }
        },

        create: async ({
          repo_name,
          target_branch,
          expected_target_sha,
          commit_message,
          files,
        }) => {
          checkRepo(repo_name)
          calls.push(`commit ${target_branch} on ${expected_target_sha}: ${commit_message}`)

          const current = branches.get(target_branch)

          if (current === undefined) {
            // Fact 1: no expected tip only starts the first commit of an empty repository.
            if (expected_target_sha === NO_COMMIT && commits.size > 0) {
              throw codeStorageAnswer(409, 'the repository has commits')
            }

            throw codeStorageAnswer(404, `branch ${target_branch} not found`)
          }

          if (expected_target_sha !== current) {
            throw codeStorageAnswer(409, `${target_branch} is at ${current}`)
          }

          const parent = commits.get(current)

          if (parent === undefined) {
            throw codeStorageAnswer(500, 'missing commit')
          }

          const tree = { ...parent.tree }

          for (const file of files) {
            applyFile(tree, file)
          }

          if (JSON.stringify(tree) === JSON.stringify(parent.tree)) {
            throw codeStorageAnswer(412, 'no changes to commit')
          }

          const sha = nextSha('c')

          commits.set(sha, { tree, parent: current, date: new Date().toISOString() })
          branches.set(target_branch, sha)

          return { commit: { commit_sha: sha, tree_sha: nextSha('f') } }
        },
      },

      files: {
        list: async ({ repo_name, ref, ephemeral: isEphemeral, cursor }) => {
          checkRepo(repo_name)

          const found = resolve(ref, isEphemeral)

          if (found === null) {
            throw codeStorageAnswer(404, `ref ${ref} not found`)
          }

          const paths = Object.keys(found.commit.tree).toSorted()
          const start = cursor === undefined ? 0 : Number(cursor)
          const page = paths.slice(start, start + pageSize)
          const next = start + pageSize < paths.length ? String(start + pageSize) : undefined

          return {
            data: page.map((path) => ({ path, type: 'blob', mode: '100644' })),
            next_cursor: next,
          }
        },

        get: async ({ repo_name, ref, ephemeral: isEphemeral, path }) => {
          checkRepo(repo_name)

          const content = resolve(ref, isEphemeral)?.commit.tree[path]

          if (content === undefined) {
            throw codeStorageAnswer(404, `${path} not found at ${ref}`)
          }

          return new Response(content)
        },
      },

      diff: {
        get: async ({ repo_name, ref, ref_is_ephemeral, base_ref, base_is_ephemeral, path }) => {
          checkRepo(repo_name)

          const head = resolve(ref, ref_is_ephemeral)
          const base = resolve(base_ref, base_is_ephemeral)

          if (head === null || base === null) {
            throw codeStorageAnswer(404, `ref ${head === null ? ref : base_ref} not found`)
          }

          const paths = [
            ...new Set([...Object.keys(base.commit.tree), ...Object.keys(head.commit.tree)]),
          ]
            .toSorted()
            .filter((name) => path === undefined || path.includes(name))

          return {
            files: paths.flatMap((name) => {
              const before = base.commit.tree[name]
              const after = head.commit.tree[name]

              if (before === after) {
                return []
              }

              const state = before === undefined ? 'A' : after === undefined ? 'D' : 'M'

              const lines = [
                `diff --git a/${name} b/${name}`,
                ...(before === undefined
                  ? []
                  : before
                      .split('\n')
                      .filter(Boolean)
                      .map((line) => `-${line}`)),
                ...(after === undefined
                  ? []
                  : after
                      .split('\n')
                      .filter(Boolean)
                      .map((line) => `+${line}`)),
              ]

              return [{ path: name, state, raw: lines.join('\n') }]
            }),
          }
        },
      },
    },
  }

  const access: CodeStorageTokens = {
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
    tokens: access,
    baseSha,
    calls,
    asked: tokens,
    branches,
    ephemeral,
    treeOf: (sha: string) => commits.get(sha)?.tree,
    parentOf: (sha: string) => commits.get(sha)?.parent ?? null,
    /** Sets a branch as someone else would, without a call being recorded. */
    setBranch: (name: string, sha: string) => {
      branches.set(name, sha)
    },
    /** Saves a commit to an ephemeral branch, as a session's push would. */
    saveEphemeral: (name: string, parent: string, tree: FakeTree) => {
      const sha = nextSha('e')

      commits.set(sha, { tree, parent, date: '2026-02-03T04:05:06Z' })
      ephemeral.set(name, sha)

      return sha
    },
    /** Lets someone else write just before the next branch creation reaches the store. */
    raceNextCreate: (write: () => void) => {
      beforeCreate = write
    },
  }
}

/** Applies one file operation as the store does, including replacing a file with a directory. */
function applyFile(tree: Record<string, string>, file: CodeStorageCommitFile): void {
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
