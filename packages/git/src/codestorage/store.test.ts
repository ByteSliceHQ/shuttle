import { describe, expect, test } from 'bun:test'

import type { RepoRef } from '@shuttle/core/repo-ref'

import { failureOf, storeContract } from '../store/testing/contract'
import { codeStorageStore, publishRefPolicies, sessionRefPolicies } from './store'
import { codeStorageFake } from './testing/fake'

const RUN = 'o-org1-session_1'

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

function setup(pageSize?: number) {
  const fake = codeStorageFake({
    repoName: 'acme/site',
    baseTree: { 'README.md': 'base\n', 'src/a.txt': 'a\n' },
    pageSize,
  })

  const store = codeStorageStore(fake.tokens, { connect: () => fake.client })

  return { fake, store }
}

storeContract('Code Storage', async () => {
  const { fake, store } = setup(1)

  return {
    store,
    repo: site,
    runId: RUN,
    base: fake.baseSha,
    setBranch: async (name, sha) => {
      fake.setBranch(name, sha)
    },
    close: async () => {},
  }
})

const change = (branch: string, baseSha: string, expected: string | null) => ({
  runId: RUN,
  repo: site,
  baseSha,
  branch,
  expected,
  message: 'Change',
  files: [{ path: 'a.txt', status: 'added' as const, content: 'a\n' }],
})

describe('Code Storage as a git store', () => {
  test('a remote is the store on its own host, with the token as basic auth', async () => {
    const { store } = setup()

    const read = await store.remote({ runId: RUN, repo: site, purpose: 'read' })
    const session = await store.remote({ runId: RUN, repo: site, purpose: 'session' })

    expect(read.url).toBe('https://acme.code.storage/acme/site.git')
    expect(read.headers).toEqual({ Authorization: `Basic ${btoa('t:store-token')}` })
    expect(session.url).toBe('https://acme.code.storage/acme/site+ephemeral.git')
    expect(session.writableRefs).toEqual([`refs/heads/sessions/${RUN}/*`])
  })

  test('saved work is read from the ephemeral namespace', async () => {
    const { fake, store } = setup()
    const { read } = store.sessionRefs(RUN)

    const saved = fake.saveEphemeral(`sessions/${RUN}/w/site`, fake.baseSha, {
      'README.md': 'saved\n',
    })

    const reader = await store.reader({ runId: RUN, repo: site })

    expect(await reader.head(`${read}w/site`)).toBe(saved)

    expect(
      new TextDecoder().decode(
        (await reader.file(`${read}w/site`, 'README.md')) ?? new Uint8Array(),
      ),
    ).toBe('saved\n')

    expect(await reader.head(`refs/heads/sessions/${RUN}/w/site`)).toBeNull()
  })

  test('a token answered for another repository is refused', async () => {
    const store = codeStorageStore({
      token: async () => ({
        org: 'acme',
        repoName: 'acme/other',
        token: 't',
        expiresAt: Date.now() + 1000,
      }),
    })

    expect(await failureOf(store.remote({ runId: RUN, repo: site, purpose: 'read' }))).toBe(
      'Code Storage answered a token for acme/other, not acme/site',
    )
  })

  test('a publish asks for a token for that one branch, with the run id', async () => {
    const { fake, store } = setup()

    await store.publish(change('changes/t1-s1-1', fake.baseSha, null))

    expect(fake.asked).toEqual([
      { runId: RUN, repo: site, purpose: 'publish', branch: 'changes/t1-s1-1' },
    ])
  })

  test('starts a new branch at the base, then commits on it', async () => {
    const { fake, store } = setup()
    const made = await store.publish(change('changes/t1-s1-1', fake.baseSha, null))

    expect(fake.calls).toEqual([
      `branch changes/t1-s1-1 at ${fake.baseSha}`,
      `commit changes/t1-s1-1 on ${fake.baseSha}: Change`,
    ])

    expect(fake.parentOf(made.sha)).toBe(fake.baseSha)
  })

  test("reads a branch that someone else started first: the store's plain 409 is not a failure", async () => {
    const { fake, store } = setup()

    fake.raceNextCreate(() => fake.setBranch('changes/t1-s1-1', fake.baseSha))

    const made = await store.publish(change('changes/t1-s1-1', fake.baseSha, null))

    expect(fake.parentOf(made.sha)).toBe(fake.baseSha)
  })

  test('refuses a branch someone else started somewhere else', async () => {
    const { fake, store } = setup()
    const other = await store.publish(change('changes/other', fake.baseSha, null))

    fake.raceNextCreate(() => fake.setBranch('changes/t1-s1-1', other.sha))

    expect(await failureOf(store.publish(change('changes/t1-s1-1', fake.baseSha, null)))).toBe(
      `changes/t1-s1-1 in Site is at ${other.sha}, not the base ${fake.baseSha}`,
    )
  })

  test('the session token may push only its own ephemeral branches, the publish token only its branch', () => {
    expect(sessionRefPolicies(RUN)).toEqual([
      { pattern: `refs/namespaces/ephemeral/refs/heads/sessions/${RUN}/*` },
      { pattern: '*', ops: ['no-push'] },
    ])

    expect(publishRefPolicies('changes/x')).toEqual([
      { pattern: 'refs/heads/changes/x' },
      { pattern: '*', ops: ['no-push'] },
    ])
  })
})
