import { describe, expect, test } from 'bun:test'

import type { CodeStorageAccess, CodeStorageTokenRequest } from '@shuttle/git/codestorage/access'
import { DEMO_REPO, type RepoRef } from '@shuttle/git/repo-ref'

import { MemoryWorkspace } from './memory-workspace'
import { repoAccess, sessionRemote } from './repo-access'
import {
  noCommit,
  storeSnapshot,
  type RepoSnapshotSource,
  type SnapshotStoreClient,
} from './snapshot-source'
import { fakeEnv } from './testing/fake-env'

const RUN = 'o-orgA-session_1'

/** What a call rejects with; fails the test when the call succeeds. */
async function rejection(call: Promise<unknown>): Promise<Error> {
  try {
    await call
  } catch (error) {
    if (error instanceof Error) {
      return error
    }

    throw error
  }

  throw new Error('expected the call to fail')
}

const docs: RepoRef = {
  id: 'repo_docs',
  dir: 'docs',
  label: 'Docs',
  defaultBranch: 'main',
  private: true,
  origin: { kind: 'store' },
  store: { repoName: 'tenant/docs' },
  hostRef: null,
}

const shop: RepoRef = {
  id: 'r1',
  dir: 'shop',
  label: 'acme/shop',
  defaultBranch: 'main',
  private: true,
  origin: { kind: 'github', owner: 'acme', name: 'shop', repositoryId: '42', installationId: 42 },
  store: null,
  hostRef: null,
}

/** Code Storage access that records what it was asked for. */
function recordingStorage() {
  const asked: CodeStorageTokenRequest[] = []

  const access: CodeStorageAccess = {
    token: async (request) => {
      asked.push(request)

      return {
        org: 'acme',
        repoName: request.repo.store?.repoName ?? '',
        token: `${request.purpose}-token`,
        expiresAt: Date.now() + 60_000,
      }
    },
  }

  return { access, asked }
}

describe('reaching a repository', () => {
  test('a store repository is cloned from its store on a read token, on the run', async () => {
    const { access, asked } = recordingStorage()

    const reached = await repoAccess(fakeEnv({ CODE_STORAGE: access }), RUN, docs)

    expect(asked).toEqual([{ runId: RUN, repo: docs, purpose: 'read' }])
    expect(reached.url).toBe('https://acme.code.storage/tenant/docs.git')
    expect(atob(reached.basicAuth)).toBe('t:read-token')
  })

  test("a GitHub repository is cloned from GitHub, never from a store it doesn't have", async () => {
    const { access, asked } = recordingStorage()

    const reached = await repoAccess(
      fakeEnv({ CODE_STORAGE: access, GIT_ACCESS: { repoToken: async () => 'gh' } }),
      RUN,
      shop,
    )

    expect(asked).toEqual([])
    expect(reached.url).toBe('https://github.com/acme/shop.git')
  })

  test("a session's work is saved to the store on a session token", async () => {
    const { access, asked } = recordingStorage()

    const remote = await sessionRemote(fakeEnv({ CODE_STORAGE: access }), RUN, docs)

    expect(asked).toEqual([{ runId: RUN, repo: docs, purpose: 'session' }])
    expect(remote?.url).toBe('https://acme.code.storage/tenant/docs+ephemeral.git')
  })

  test('a repository with no store has nowhere to keep session work, and none is made', async () => {
    const { access, asked } = recordingStorage()

    expect(await sessionRemote(fakeEnv({ CODE_STORAGE: access }), RUN, shop)).toBeNull()
    expect(await sessionRemote(fakeEnv({}), RUN, DEMO_REPO)).toBeNull()
    expect(asked).toEqual([])
  })
})

/** A store holding `pages` of paths at one commit, `sha`, with `main` at `head`. */
function store(input: {
  readonly head: string
  readonly sha: string
  readonly pages: readonly (readonly string[])[]
}) {
  const cursors: (string | undefined)[] = []

  const client: SnapshotStoreClient = {
    repos: {
      branches: { get: async () => ({ branch: { head_sha: input.head } }) },
      files: {
        list: async ({ ref, cursor }) => {
          if (ref !== input.sha) {
            throw new Error('not found')
          }

          cursors.push(cursor)
          const index = cursor === undefined ? 0 : Number(cursor)
          const next = index + 1 < input.pages.length ? String(index + 1) : undefined

          return {
            data: (input.pages[index] ?? []).map((path) => ({ path, type: 'blob' })),
            next_cursor: next,
          }
        },
        get: async ({ path }) =>
          new Response(path.endsWith('.png') ? new Uint8Array([137, 80, 0, 1]) : `text of ${path}`),
      },
    },
  }

  return { client, cursors }
}

describe('snapshots', () => {
  test("a store repository's snapshot follows the listing across pages", async () => {
    const { client, cursors } = store({
      head: 'h'.repeat(40),
      sha: 'h'.repeat(40),
      pages: [['a.ts', 'logo.png'], ['b.ts']],
    })

    const snapshot = await storeSnapshot(client, 'tenant/docs', {
      runId: RUN,
      repo: docs,
      sha: null,
    })

    expect(cursors).toEqual([undefined, '1'])

    expect(snapshot).toEqual({
      baseSha: 'h'.repeat(40),
      files: [
        { path: 'a.ts', text: 'text of a.ts' },
        { path: 'b.ts', text: 'text of b.ts' },
      ],
      skipped: 1,
    })
  })

  test('a commit the store does not hold fails', async () => {
    const { client } = store({ head: 'h'.repeat(40), sha: 'h'.repeat(40), pages: [['a.ts']] })
    const missing = 'a'.repeat(40)

    expect(
      (
        await rejection(
          storeSnapshot(client, 'tenant/docs', { runId: RUN, repo: docs, sha: missing }),
        )
      ).message,
    ).toContain(noCommit(docs, missing).message)
  })

  test('the memory workspace reads exactly the base sha while the branch has moved past it', async () => {
    const old = 'b'.repeat(40)
    const asked: (string | null)[] = []

    const source: RepoSnapshotSource = {
      snapshot: async ({ sha }) => {
        asked.push(sha)

        return {
          baseSha: sha ?? 'c'.repeat(40),
          files: [{ path: 'README.md', text: sha === old ? 'old\n' : 'new\n' }],
          skipped: 0,
        }
      },
    }

    const workspace = new MemoryWorkspace(undefined, fakeEnv({ SNAPSHOT_SOURCE: source }))

    await workspace.ensureRepos(RUN, [docs], { repo_docs: old })
    await workspace.ensureWorktree(RUN, [docs])

    expect(asked).toEqual([old])
    expect(await workspace.readFile('/workspace/repos/docs/README.md')).toBe('old\n')
    expect((await workspace.changeset(RUN, 'docs')).baseSha).toBe(old)
  })

  test('the memory workspace fails when the source answers another commit', async () => {
    const source: RepoSnapshotSource = {
      snapshot: async () => ({ baseSha: 'c'.repeat(40), files: [], skipped: 0 }),
    }

    const workspace = new MemoryWorkspace(undefined, fakeEnv({ SNAPSHOT_SOURCE: source }))

    expect(
      (await rejection(workspace.ensureRepos(RUN, [docs], { repo_docs: 'b'.repeat(40) }))).message,
    ).toContain(`Docs has no commit ${'b'.repeat(40)}`)
  })
})
