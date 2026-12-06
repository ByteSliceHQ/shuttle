import { afterEach, describe, expect, test } from 'bun:test'

import type { RepoRef } from '@shuttle/core/repo-ref'

import { fixedGitAccess, type GithubPeople } from '../access'
import { fakeEnv } from '../testing/fake-env'
import { commitChangeset } from './git-data'
import { createPullRequest, GITHUB_NOT_CONNECTED_TO_OPEN } from './pulls'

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

const target = { runId: 'run-1', repo: shop }
const pull = { target, title: 'feat: a change', body: '', head: 'shuttle/run-1/shop', base: 'main' }

const people: GithubPeople = {
  tokenOf: async (userId) => (userId === 'user_1' ? 'person-token' : null),
}

const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
})

interface Seen {
  readonly method: string
  readonly path: string
  readonly token: string
  readonly body: string
}

/** Answers GitHub's REST calls from `answer`, recording who each was made as. */
function fakeGithub(answer: (seen: Seen) => Response): Seen[] {
  const calls: Seen[] = []

  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)

      const seen = {
        method: request.method,
        path: new URL(request.url).pathname,
        token: (request.headers.get('authorization') ?? '').replace('Bearer ', ''),
        body: await request.text(),
      }

      calls.push(seen)
      return answer(seen)
    },
    { preconnect: realFetch.preconnect },
  )

  return calls
}

function opened(login: string): Response {
  return Response.json({
    number: 7,
    title: 'feat: a change',
    html_url: 'https://github.com/acme/shop/pull/7',
    state: 'open',
    draft: true,
    user: { login },
    head: { ref: 'shuttle/run-1/shop', sha: 'abc' },
    base: { ref: 'main', sha: 'def' },
    updated_at: '2026-12-04T00:00:00Z',
  })
}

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

describe('who a pull request is opened by', () => {
  test('the App, when nobody is named', async () => {
    const env = fakeEnv({ GIT_ACCESS: fixedGitAccess('app-token'), GITHUB_PEOPLE: people })
    const calls = fakeGithub(() => opened('shuttle-codes[bot]'))

    const summary = await createPullRequest(env, pull)

    expect(calls.map((call) => `${call.method} ${call.path} as ${call.token}`)).toEqual([
      'POST /repos/acme/shop/pulls as app-token',
    ])

    expect(summary.authorLogin).toBe('shuttle-codes[bot]')
  })

  test('the person named, with their own token and never the App’s', async () => {
    const env = fakeEnv({ GIT_ACCESS: fixedGitAccess('app-token'), GITHUB_PEOPLE: people })
    const calls = fakeGithub(() => opened('octocat'))

    const summary = await createPullRequest(env, { ...pull, openAsUserId: 'user_1' })

    expect(calls.map((call) => `${call.method} ${call.path} as ${call.token}`)).toEqual([
      'POST /repos/acme/shop/pulls as person-token',
    ])

    expect(summary.authorLogin).toBe('octocat')
  })

  test('nobody, when the person named has no GitHub account connected: nothing is sent', async () => {
    const env = fakeEnv({ GIT_ACCESS: fixedGitAccess('app-token'), GITHUB_PEOPLE: people })
    const calls = fakeGithub(() => opened('shuttle-codes[bot]'))

    const error = await rejection(createPullRequest(env, { ...pull, openAsUserId: 'user_2' }))

    expect(error.message).toBe(GITHUB_NOT_CONNECTED_TO_OPEN)
    expect(calls).toEqual([])
  })

  test('nobody, when GitHub refuses the person: the App does not open it in their place', async () => {
    const env = fakeEnv({ GIT_ACCESS: fixedGitAccess('app-token'), GITHUB_PEOPLE: people })
    const calls = fakeGithub(() => new Response('{}', { status: 403 }))

    const error = await rejection(createPullRequest(env, { ...pull, openAsUserId: 'user_1' }))

    expect(error.message).toContain('would not open the pull request as you (403)')
    expect(error.message).toContain('acme/shop')
    expect(calls.map((call) => call.token)).toEqual(['person-token'])
  })

  test('a refusal of the App is not retried with the host’s own token', async () => {
    const env = fakeEnv({
      GIT_ACCESS: { ...fixedGitAccess('app-token'), userToken: () => 'host-wide-token' },
    })

    const calls = fakeGithub(() => new Response('{}', { status: 403 }))

    await rejection(createPullRequest(env, pull))

    expect(calls.map((call) => call.token)).toEqual(['app-token'])
  })

  test('a pull request the branch already has is found as the person who asked', async () => {
    const env = fakeEnv({ GIT_ACCESS: fixedGitAccess('app-token'), GITHUB_PEOPLE: people })

    const calls = fakeGithub((seen) =>
      seen.method === 'POST' ? new Response('{}', { status: 422 }) : Response.json([]),
    )

    await rejection(createPullRequest(env, { ...pull, openAsUserId: 'user_1' }))

    expect(calls.map((call) => `${call.method} as ${call.token}`)).toEqual([
      'POST as person-token',
      'GET as person-token',
    ])
  })
})

describe('who a published commit is by', () => {
  test('no author or committer is sent, so GitHub credits and signs it as the App', async () => {
    const env = fakeEnv({ GIT_ACCESS: fixedGitAccess('app-token'), GITHUB_PEOPLE: people })

    const calls = fakeGithub((seen) => {
      if (seen.path.endsWith('/git/commits/base')) {
        return Response.json({ tree: { sha: 'base-tree' } })
      }

      if (seen.path.includes('/git/ref/heads/')) {
        return new Response('missing', { status: 404 })
      }

      return Response.json({ sha: 'made' })
    })

    await commitChangeset(env, {
      runId: 'run-1',
      repo: shop,
      baseSha: 'base',
      branch: 'shuttle/run-1/shop',
      files: [{ path: 'a.txt', status: 'added', content: 'a\n', mode: '100644' }],
      message: 'feat: a change',
    })

    const commit = calls.find(
      (call) => call.method === 'POST' && call.path === '/repos/acme/shop/git/commits',
    )

    expect(JSON.parse(commit?.body ?? '{}')).toEqual({
      message: 'feat: a change',
      tree: 'made',
      parents: ['base'],
    })

    expect(calls.every((call) => call.token === 'app-token')).toBe(true)
  })
})
