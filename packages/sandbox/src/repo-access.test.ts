import { describe, expect, test } from 'bun:test'

import { codeStorageStore } from '@shuttle/git/codestorage/store'
import { codeStorageFake } from '@shuttle/git/codestorage/testing/fake'
import { DEMO_REPO, type RepoRef } from '@shuttle/git/repo-ref'
import type { ScratchStores } from '@shuttle/git/store/port'

import { MemoryWorkspace } from './memory-workspace'
import { repoAccess, sessionRemote } from './repo-access'
import { noCommit, storeSnapshot, type RepoSnapshotSource } from './snapshot-source'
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

/** A Code Storage store over a fake, holding `tree` on `main`, that records the tokens it asked for. */
function recordingStore(
  tree: Readonly<Record<string, string>> = { 'README.md': 'docs\n' },
  pageSize?: number,
) {
  const fake = codeStorageFake({ repoName: 'tenant/docs', baseTree: tree, pageSize })
  const store = codeStorageStore(fake.tokens, { connect: () => fake.client })

  return { store, asked: fake.asked, baseSha: fake.baseSha }
}

describe('reaching a repository', () => {
  test('a store repository is cloned from its store on a read remote, on the run', async () => {
    const { store, asked } = recordingStore()

    const reached = await repoAccess(fakeEnv({ STORE: store }), RUN, docs)

    expect(asked).toEqual([{ runId: RUN, repo: docs, purpose: 'read' }])
    expect(reached.url).toBe('https://acme.code.storage/tenant/docs.git')
    expect(reached.headers).toEqual({ Authorization: `Basic ${btoa('t:store-token')}` })
  })

  test("a GitHub repository is cloned from GitHub, never from a store it doesn't have", async () => {
    const { store, asked } = recordingStore()

    const reached = await repoAccess(
      fakeEnv({ STORE: store, GIT_ACCESS: { repoToken: async () => 'gh' } }),
      RUN,
      shop,
    )

    expect(asked).toEqual([])
    expect(reached.url).toBe('https://github.com/acme/shop.git')
    expect(reached.headers).toEqual({ Authorization: `Basic ${btoa('x-access-token:gh')}` })
  })

  test("a session's work is saved to the store on a session remote, under the session's refs", async () => {
    const { store, asked } = recordingStore()

    const remote = await sessionRemote(fakeEnv({ STORE: store }), RUN, docs)

    expect(asked).toEqual([{ runId: RUN, repo: docs, purpose: 'session' }])
    expect(remote?.url).toBe('https://acme.code.storage/tenant/docs+ephemeral.git')
    expect(remote?.refs).toBe(`refs/heads/sessions/${RUN}/`)
  })

  test('a repository with no store has nowhere to keep session work, and none is made', async () => {
    const { store, asked } = recordingStore()

    expect(await sessionRemote(fakeEnv({ STORE: store }), RUN, shop)).toBeNull()
    expect(await sessionRemote(fakeEnv({}), RUN, DEMO_REPO)).toBeNull()
    expect(asked).toEqual([])
  })

  test("the demo repository's work goes to the session's scratch store, made first", async () => {
    const { store } = recordingStore()
    const made: string[] = []

    const scratch: ScratchStores = {
      of: () => ({ store, repo: { ...DEMO_REPO, store: { repoName: 'tenant/docs' } } }),
      ensure: async (runId) => {
        made.push(runId)
      },
      delete: async () => {},
    }

    const remote = await sessionRemote(fakeEnv({ SCRATCH_STORES: scratch }), RUN, DEMO_REPO)

    expect(made).toEqual([RUN])
    expect(remote?.url).toBe('https://acme.code.storage/tenant/docs+ephemeral.git')
  })
})

describe('snapshots', () => {
  test("a store repository's snapshot reads every text file, across listing pages", async () => {
    const { store, baseSha } = recordingStore(
      { 'a.ts': 'text of a.ts', 'b.ts': 'text of b.ts', 'logo.png': '\u0000png' },
      1,
    )

    const reader = await store.reader({ runId: RUN, repo: docs })

    const snapshot = await storeSnapshot(reader, { runId: RUN, repo: docs, sha: null })

    expect(snapshot).toEqual({
      baseSha,
      files: [
        { path: 'a.ts', text: 'text of a.ts' },
        { path: 'b.ts', text: 'text of b.ts' },
      ],
      skipped: 1,
    })
  })

  test('a commit the store does not hold fails', async () => {
    const { store } = recordingStore()
    const reader = await store.reader({ runId: RUN, repo: docs })
    const missing = 'a'.repeat(40)

    expect(
      (await rejection(storeSnapshot(reader, { runId: RUN, repo: docs, sha: missing }))).message,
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
