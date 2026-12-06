import { describe, expect, test } from 'bun:test'

import type { RepoRef } from '@shuttle/core/repo-ref'
import { codeStorageStore } from '@shuttle/git/codestorage/store'
import { codeStorageFake } from '@shuttle/git/codestorage/testing/fake'

import { fakeEnv } from '../testing/fake-env'
import { githubRepo } from '../testing/repos'
import { changeHostFor, storeChangeHost } from './change-host'

const site: RepoRef = {
  id: 'r9',
  dir: 'site',
  label: 'Site',
  defaultBranch: 'main',
  private: true,
  origin: { kind: 'store' },
  store: { repoName: 'acme/site' },
  hostRef: null,
}

/** A change host over a Code Storage fake; `movesBranches` false stands for a store that never moves one. */
function setup(
  baseTree: Readonly<Record<string, string>>,
  pageSize?: number,
  movesBranches = true,
) {
  const store = codeStorageFake({ repoName: 'acme/site', baseTree, pageSize })
  const access = codeStorageStore(store.tokens, { connect: () => store.client })
  const host = storeChangeHost({ ...access, movesBranches })

  return { store, host, BASE: store.baseSha }
}

function codeStorageFakeStore() {
  const fake = codeStorageFake({ repoName: 'acme/site', baseTree: {} })

  return { fake, store: codeStorageStore(fake.tokens, { connect: () => fake.client }) }
}

const commit = (
  branch: string,
  baseSha: string,
  files: { path: string; content: string | null }[],
) => ({
  runId: 'o-org1-session_1',
  repo: site,
  baseSha,
  branch,
  message: 'Change',
  files: files.map((file) => ({
    path: file.path,
    status: file.content === null ? ('deleted' as const) : ('added' as const),
    content: file.content,
  })),
})

describe('the store change host', () => {
  test('starts a new branch at the base, then commits on it, moving no other ref', async () => {
    const { store, host, BASE } = setup({ 'README.md': 'base\n' })

    const made = await host.commit(
      commit('changes/t1-s1-1', BASE, [{ path: 'a.txt', content: 'a\n' }]),
    )

    expect(store.calls).toEqual([
      `branch changes/t1-s1-1 at ${BASE}`,
      `commit changes/t1-s1-1 on ${BASE}: Change`,
    ])

    expect(store.parentOf(made.sha)).toBe(BASE)
    expect(store.treeOf(made.sha)).toEqual({ 'README.md': 'base\n', 'a.txt': 'a\n' })
    expect(store.branches.get('changes/t1-s1-1')).toBe(made.sha)
    expect(store.branches.get('main')).toBe(BASE)
  })

  test('reads on read access, and publishes on access for that one branch, with the run id', async () => {
    const { store, host, BASE } = setup({ 'README.md': 'base\n' })

    await host.commit(commit('changes/t1-s1-1', BASE, [{ path: 'a.txt', content: 'a\n' }]))

    expect(store.asked).toEqual([
      { runId: 'o-org1-session_1', repo: site, purpose: 'read' },
      { runId: 'o-org1-session_1', repo: site, purpose: 'publish', branch: 'changes/t1-s1-1' },
    ])
  })

  test("reads a branch that someone else started first: the store's plain 409 is not a failure", async () => {
    const { store, host, BASE } = setup({ 'README.md': 'base\n' })

    store.raceNextCreate(() => store.setBranch('changes/t1-s1-1', BASE))

    const made = await host.commit(
      commit('changes/t1-s1-1', BASE, [{ path: 'a.txt', content: 'a\n' }]),
    )

    expect(store.parentOf(made.sha)).toBe(BASE)
    expect(store.branches.get('changes/t1-s1-1')).toBe(made.sha)
  })

  test('a re-published layer moves only its own branch back to its new base before committing', async () => {
    const { store, host, BASE } = setup({ 'README.md': 'base\n' })

    const first = await host.commit(
      commit('changes/t1-s1-1', BASE, [{ path: 'a.txt', content: 'a\n' }]),
    )

    store.calls.length = 0

    const second = await host.commit(
      commit('changes/t1-s1-1', BASE, [{ path: 'a.txt', content: 'a fixed\n' }]),
    )

    expect(store.calls).toEqual([
      `branch changes/t1-s1-1 at ${BASE} (force)`,
      `commit changes/t1-s1-1 on ${BASE}: Change`,
    ])

    expect(second.sha).not.toBe(first.sha)
    expect(store.parentOf(second.sha)).toBe(BASE)
    expect(store.treeOf(second.sha)?.['a.txt']).toBe('a fixed\n')
  })

  test('a store that never moves branches puts a re-published layer on a fresh branch', async () => {
    const { store, host, BASE } = setup({ 'README.md': 'base\n' }, undefined, false)

    const first = await host.commit(
      commit('changes/t1-s1-1', BASE, [{ path: 'a.txt', content: 'a\n' }]),
    )

    // Another layer already took the next name.
    store.setBranch('changes/t1-s1-1-2', first.sha)

    const second = await host.commit(
      commit('changes/t1-s1-1', BASE, [{ path: 'a.txt', content: 'a fixed\n' }]),
    )

    expect(first.branch).toBe('changes/t1-s1-1')
    expect(second.branch).toBe('changes/t1-s1-1-3')
    expect(store.branches.get('changes/t1-s1-1')).toBe(first.sha)
    expect(store.branches.get('changes/t1-s1-1-3')).toBe(second.sha)
    expect(store.parentOf(second.sha)).toBe(BASE)
    expect(store.calls.some((call) => call.includes('(force)'))).toBe(false)
  })

  test('a store that never moves branches still commits on top of a branch that is at the base', async () => {
    const { store, host, BASE } = setup({ 'README.md': 'base\n' }, undefined, false)

    store.setBranch('changes/t1-s1-1', BASE)

    const made = await host.commit(
      commit('changes/t1-s1-1', BASE, [{ path: 'a.txt', content: 'a\n' }]),
    )

    expect(made.branch).toBe('changes/t1-s1-1')
  })

  test('refuses a file under a path that is a file at the base, which the store would accept', async () => {
    // A small page, so the file in the way is found on a page after the first.
    const { store, host, BASE } = setup(
      { 'README.md': 'base\n', docs: 'a file\n', 'z.txt': 'z\n' },
      1,
    )

    const refused = await host
      .commit(commit('changes/t1-s1-1', BASE, [{ path: 'docs/guide.md', content: 'guide\n' }]))
      .then(
        () => null,
        (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)),
      )

    expect(refused).toBe('Cannot publish docs/guide.md in Site: docs is a file')
    expect(store.calls).toEqual([])
    expect(store.branches.has('changes/t1-s1-1')).toBe(false)
  })

  test('allows a file under a path whose file the same change deletes', async () => {
    const { store, host, BASE } = setup({ 'README.md': 'base\n', docs: 'a file\n' })

    const made = await host.commit(
      commit('changes/t1-s1-1', BASE, [
        { path: 'docs', content: null },
        { path: 'docs/guide.md', content: 'guide\n' },
      ]),
    )

    expect(store.treeOf(made.sha)).toEqual({ 'README.md': 'base\n', 'docs/guide.md': 'guide\n' })
  })

  test('opens a change as its branch: there is nothing else to review it in', async () => {
    const { host } = setup({})

    expect(
      await host.open({
        runId: 'r',
        repo: site,
        branch: 'changes/t1-s1-1',
        base: 'main',
        title: 'Change',
        body: '',
        draft: true,
        existing: null,
      }),
    ).toEqual({ kind: 'branch' })

    expect('stack' in host).toBe(false)
  })
})

describe('changeHostFor', () => {
  test('is GitHub for a GitHub repository and the store for one that lives there', () => {
    const { store } = codeStorageFakeStore()
    const env = fakeEnv({ STORE: store })

    expect('stack' in changeHostFor(env, githubRepo('acme', 'shop'))).toBe(true)
    expect('stack' in changeHostFor(env, site)).toBe(false)
  })

  test('refuses a store repository when there is no store', () => {
    expect(() => changeHostFor(fakeEnv(), site)).toThrow(
      'Site has no git store to keep its work in',
    )
  })

  test('refuses the demo repository', () => {
    expect(() =>
      changeHostFor(fakeEnv(), { ...site, origin: { kind: 'demo' }, store: null }),
    ).toThrow('The demo repository has nowhere to publish changes')
  })
})
