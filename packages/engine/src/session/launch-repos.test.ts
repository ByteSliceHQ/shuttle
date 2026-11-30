import { describe, expect, test } from 'bun:test'

import { StoredRepoZ } from '@shuttle/api'
import { DEMO_REPO, repoRefFromLegacy } from '@shuttle/core/repo-ref'
import type { JsonValue } from '@swirls/looms/core'

import { githubRepo } from '../testing/repos'
import { repoRefJson } from './json-object'
import { createSessionThread, readLaunchRepos } from './thread'

const shop = githubRepo('acme', 'shop', { id: 'r1' })

/** The session thread started with `input`, as the runtime starts it. */
function start(input: JsonValue) {
  return createSessionThread().initialState({
    runId: 'o-org1-session_1',
    threadId: 'thr_1',
    parentThreadId: null,
    definitionName: 'coding',
    definitionVersion: '1',
    input,
    ids: { create: (kind) => `${kind}_1`, derive: (kind, parts) => `${kind}_${parts.join('_')}` },
  })
}

describe("a session's repositories at launch", () => {
  test('are read as the launch named them', () => {
    expect(start({ goal: 'Fix it', repos: [repoRefJson(shop)] }).repos).toEqual([shop])
  })

  test('a launch an earlier release persisted is read as a GitHub repository', () => {
    const repos = readLaunchRepos([
      {
        installationId: 42,
        owner: 'acme',
        name: 'shop',
        fullName: 'acme/shop',
        defaultBranch: 'main',
        private: true,
      },
    ])

    expect(repos.map((repo) => [repo.id, repo.dir, repo.label])).toEqual([
      ['github-acme--shop', 'shop', 'acme/shop'],
    ])
  })

  test('the contract reads a record of an earlier release as the core does', () => {
    for (const legacy of [
      {
        installationId: 7,
        owner: 'Acme.Inc',
        name: '.Shop.Web.lock',
        fullName: 'Acme.Inc/.Shop.Web.lock',
        defaultBranch: '',
        private: false,
      },
      {
        installationId: 1,
        owner: 'a'.repeat(39),
        name: 'b'.repeat(100),
        fullName: `${'a'.repeat(39)}/${'b'.repeat(100)}`,
        defaultBranch: 'main',
        private: true,
      },
    ]) {
      const read = repoRefFromLegacy(legacy)

      expect(read).not.toBeNull()
      expect(StoredRepoZ.parse(legacy)).toEqual(read ?? DEMO_REPO)
    }
  })

  test('a repository that cannot be read fails the session, and nothing falls back to the demo one', () => {
    expect(() => start({ goal: 'Fix it', repos: [repoRefJson(shop), { fullName: 'x' }] })).toThrow(
      'repository 2 is not a repository',
    )

    expect(() => start({ goal: 'Fix it', repos: 'acme/shop' })).toThrow('not a list')
  })

  test('two repositories with one directory fail the session', () => {
    expect(() =>
      start({
        goal: 'Fix it',
        repos: [repoRefJson(shop), repoRefJson({ ...shop, id: 'r2' })],
      }),
    ).toThrow('two repositories have the directory "shop"')
  })

  test('base shas are carried into the session', () => {
    const sha = 'a'.repeat(40)

    expect(
      start({ goal: 'Fix it', repos: [repoRefJson(shop)], baseShas: { r1: sha } }).baseShas,
    ).toEqual({ r1: sha })
  })
})
