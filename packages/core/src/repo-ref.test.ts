import { describe, expect, test } from 'bun:test'

import { Effect, Result } from 'effect'

import {
  DEMO_REPO,
  decodeRepoRefs,
  findRepo,
  isDemoRepo,
  readRepoRef,
  repoRefFromLegacy,
  type RepoRef,
} from './repo-ref'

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

const docs: RepoRef = {
  id: 'repo_01',
  dir: 'docs',
  label: 'Docs',
  defaultBranch: 'main',
  private: true,
  origin: { kind: 'store' },
  store: { repoName: 'tenant/docs' },
  hostRef: 'conn-1',
}

/** Why `decodeRepoRefs` refused `input`, or null when it decoded. */
function refusal(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- SAFETY: these tests feed the decoder malformed input on purpose; `decodeRepoRefs` is what parses it.
  input: unknown,
): string | null {
  const result = Effect.runSync(Effect.result(decodeRepoRefs(input)))

  return Result.isFailure(result) ? result.failure.reason : null
}

describe('RepoRef', () => {
  test('a list of repositories decodes as it was given', () => {
    expect(Effect.runSync(decodeRepoRefs([shop, docs, DEMO_REPO]))).toEqual([shop, docs, DEMO_REPO])
  })

  test('two repositories with one id are refused', () => {
    expect(refusal([shop, { ...docs, id: 'r1' }])).toContain('two repositories have the id "r1"')
  })

  test('two repositories with one directory are refused', () => {
    expect(refusal([shop, { ...docs, dir: 'shop' }])).toContain(
      'two repositories have the directory "shop"',
    )
  })

  test('a directory that cannot be a path segment or a ref part is refused', () => {
    for (const dir of ['Shop', '../etc', 'a..b', 'shop.lock', '-shop', '', 'a/b', 'x'.repeat(64)]) {
      expect(refusal([{ ...shop, dir }])).not.toBeNull()
    }
  })

  test('an entry that is not a repository fails the whole list, never dropped', () => {
    expect(refusal([shop, { ...docs, origin: { kind: 'gitlab' } }])).not.toBeNull()
    expect(refusal([shop, { id: 'r2' }])).not.toBeNull()
    expect(refusal('shop')).not.toBeNull()
  })

  test('an id outside its alphabet is refused', () => {
    expect(refusal([{ ...shop, id: 'acme/shop' }])).not.toBeNull()
  })

  test('the record of an older release is read as a GitHub repository', () => {
    const legacy = {
      installationId: 7,
      owner: 'acme',
      name: 'Shop.Web',
      fullName: 'acme/Shop.Web',
      defaultBranch: 'trunk',
      private: false,
    }

    expect(repoRefFromLegacy(legacy)).toEqual({
      id: 'github-acme--Shop_Web',
      dir: 'shop.web',
      label: 'acme/Shop.Web',
      defaultBranch: 'trunk',
      private: false,
      origin: {
        kind: 'github',
        owner: 'acme',
        name: 'Shop.Web',
        repositoryId: null,
        installationId: 7,
      },
      store: null,
      hostRef: null,
    })

    expect(readRepoRef(legacy)).toEqual(repoRefFromLegacy(legacy))
  })

  test('the old demo record and anything else are not read as a repository', () => {
    const oldDemo = {
      installationId: 0,
      owner: '',
      name: 'demo',
      fullName: '',
      defaultBranch: 'main',
      private: true,
    }

    expect(repoRefFromLegacy(oldDemo)).toBeNull()
    expect(repoRefFromLegacy({ fullName: 'acme/shop' })).toBeNull()
    expect(repoRefFromLegacy(shop)).toBeNull()
    expect(readRepoRef(shop)).toEqual(shop)
    expect(readRepoRef(null)).toBeNull()
  })

  test('the legacy record read back decodes as a RepoRef', () => {
    const legacy = repoRefFromLegacy({
      installationId: 1,
      owner: 'a'.repeat(39),
      name: 'b'.repeat(100),
      fullName: `${'a'.repeat(39)}/${'b'.repeat(100)}`,
      defaultBranch: 'main',
      private: true,
    })

    expect(refusal([legacy])).toBeNull()
  })

  test('the demo repository is the demo repository', () => {
    expect(isDemoRepo(DEMO_REPO)).toBe(true)
    expect(isDemoRepo(shop)).toBe(false)
  })

  test('a repository is found by id, then directory, then GitHub name', () => {
    expect(findRepo([shop, docs], 'repo_01')).toBe(docs)
    expect(findRepo([shop, docs], 'shop')).toBe(shop)
    expect(findRepo([shop, docs], 'acme/shop')).toBe(shop)
    expect(findRepo([shop, docs], 'nope')).toBeUndefined()
  })
})
