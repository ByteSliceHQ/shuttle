import { describe, expect, test } from 'bun:test'

import { signState } from '@shuttle/git/github/app'
import type { EventInput } from '@swirls/looms/core'

import { resolveActor } from '../auth/actor'
import { createAuth } from '../auth/auth'
import type { ShuttleEnv } from '../env'
import { installationConnected } from '../tenancy/installations'
import { signUp, TEST_AUTH_ENV, TEST_WEB_ORIGIN, testAuth } from '../testing/auth'
import { fakeEnv } from '../testing/fake-env'
import { finishSetup, handleGithubPublicRoutes, startInstall } from './github'

const ORG_ID = 'org1'

const app = {
  GITHUB_APP_SLUG: 'shuttle-test',
  GITHUB_STATE_SECRET: 'state-secret',
  SHUTTLE_WEB_URL: 'https://shuttle.example.com',
}

const oauth = { ...app, GITHUB_CLIENT_ID: 'client-id', GITHUB_CLIENT_SECRET: 'client-secret' }

function location(response: Response): URL {
  expect(response.status).toBe(302)

  return new URL(response.headers.get('location') ?? '')
}

describe('connecting github', () => {
  test('installing goes to the install page on GitHub, carrying who started it', async () => {
    for (const env of [fakeEnv(oauth), fakeEnv(app)]) {
      const target = location(await startInstall(env, ORG_ID))

      expect(target.origin + target.pathname).toBe(
        'https://github.com/apps/shuttle-test/installations/new',
      )

      expect(target.searchParams.get('state')).toStartWith(`install:${ORG_ID}:`)
    }
  })

  test('without an App slug there is nowhere to send the person', async () => {
    const response = await startInstall(fakeEnv({ ...oauth, GITHUB_APP_SLUG: undefined }), ORG_ID)

    expect(response.status).toBe(503)
  })

  test('coming back from an install identifies the person before connecting it', async () => {
    const env = fakeEnv(oauth)
    const state = location(await startInstall(env, ORG_ID)).searchParams.get('state') ?? ''

    const setup = new URL('https://worker.example.com/github/setup?installation_id=7')

    setup.searchParams.set('state', state)

    const target = location(await finishSetup(new Request(setup), env))

    expect(target.origin + target.pathname).toBe('https://github.com/login/oauth/authorize')
  })

  test('a change to an installation, which carries no state, connects nothing', async () => {
    const setup = new URL(
      'https://worker.example.com/github/setup?installation_id=7&setup_action=update',
    )

    const target = location(await finishSetup(new Request(setup), fakeEnv(oauth)))

    expect(target.toString()).toBe('https://shuttle.example.com/settings/github?github=unchanged')
  })

  test('an install that only asked the owners connects nothing', async () => {
    const setup = new URL('https://worker.example.com/github/setup?setup_action=request')
    const target = location(await finishSetup(new Request(setup), fakeEnv(oauth)))

    expect(target.toString()).toBe('https://shuttle.example.com/settings/github?github=requested')
  })
})

const INSTALLATION = { id: 7, app_id: 42, account: { login: 'acme', type: 'Organization' } }

/** A signed-in owner, their organization, and a Worker that shares their sign-in database. */
async function world() {
  const { auth, database } = await testAuth()
  const headers = await signUp(auth, 'Ada')
  const actor = await resolveActor(auth, new Request(TEST_WEB_ORIGIN, { headers }))
  const signals: string[] = []

  const stub = () => ({
    fetch: async () => new Response('not found', { status: 404 }),
    getRun: async () => ({ startIdentity: 'started' }),
    launch: async () => {},
    signal: async (events: readonly EventInput[]) => {
      signals.push(...events.map((event) => event.type))

      return {}
    },
  })

  const env = fakeEnv({
    ...oauth,
    ...TEST_AUTH_ENV,
    GITHUB_APP_ID: '42',
    AUTH_DB: database,
    // SAFETY: the routes under test only call `getByName` on the binding, and the fake answers it.
    LOOMS_RUN: { getByName: stub } as never,
  })

  return { env, database, headers, orgId: actor?.orgId ?? '', signals }
}

/** The address GitHub sends the browser back to once the person has identified themselves. */
async function callback(env: ShuttleEnv, orgId: string, issuedAt = Date.now()): Promise<string> {
  const state = await signState(env, `link:${orgId}:nonce:${issuedAt}:${INSTALLATION.id}`)

  return `${TEST_WEB_ORIGIN}/github/callback?code=the-code&state=${encodeURIComponent(state)}`
}

/** GitHub accepting the code and listing `installations` as what the person can access. */
async function withGithub<Result>(
  installations: readonly unknown[],
  run: (asked: string[]) => Promise<Result>,
): Promise<Result> {
  const real = globalThis.fetch
  const asked: string[] = []

  // SAFETY: the code under test only calls `fetch` as a function; its static members are unused.
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : input.toString()

    asked.push(url)

    return url.includes('/login/oauth/access_token')
      ? Response.json({ access_token: 'user-token' })
      : Response.json({ installations })
  }) as typeof fetch

  try {
    return await run(asked)
  } finally {
    globalThis.fetch = real
  }
}

describe('coming back from GitHub to connect an account', () => {
  test('an owner who installed it gets that one account connected', async () => {
    const { env, database, headers, orgId, signals } = await world()

    const response = await withGithub(
      [INSTALLATION, { ...INSTALLATION, id: 8, account: { login: 'other', type: 'User' } }],
      async () =>
        handleGithubPublicRoutes(new Request(await callback(env, orgId), { headers }), env),
    )

    expect(response?.headers.get('location')).toBe(
      `${TEST_WEB_ORIGIN}/settings/github?github=connected`,
    )

    expect(await installationConnected(database, 7, orgId)).toBe(true)
    // The other account the person can access is left for them to connect.
    expect(await installationConnected(database, 8, orgId)).toBe(false)
    expect(signals).toEqual(['workspace.github.connected'])
  })

  test('someone else following the link connects nothing, and GitHub is never asked', async () => {
    const { env, database, orgId } = await world()
    const victim = await signUp(createAuth(TEST_AUTH_ENV, database), 'Vic')

    for (const headers of [victim, new Headers()]) {
      const response = await withGithub([INSTALLATION], async (asked) => {
        const answer = await handleGithubPublicRoutes(
          new Request(await callback(env, orgId), { headers }),
          env,
        )

        expect(asked).toEqual([])

        return answer
      })

      expect(response?.headers.get('location')).toBe(
        `${TEST_WEB_ORIGIN}/settings/github?github=forbidden`,
      )
    }

    expect(await installationConnected(database, 7, orgId)).toBe(false)
  })

  test('an account GitHub does not list for the person is not connected', async () => {
    const { env, database, headers, orgId } = await world()

    const response = await withGithub([], async () =>
      handleGithubPublicRoutes(new Request(await callback(env, orgId), { headers }), env),
    )

    expect(response?.headers.get('location')).toBe(
      `${TEST_WEB_ORIGIN}/settings/github?github=not_found`,
    )

    expect(await installationConnected(database, 7, orgId)).toBe(false)
  })

  test('a way back that is too old is refused', async () => {
    const { env, headers, orgId } = await world()
    const hourAgo = Date.now() - 61 * 60 * 1000

    const stale = await handleGithubPublicRoutes(
      new Request(await callback(env, orgId, hourAgo), { headers }),
      env,
    )

    expect(stale?.headers.get('location')).toContain('github=invalid_state')

    // An install started over an hour ago no longer names an organization to connect to.
    const state = await signState(env, `install:${orgId}:nonce:${hourAgo}`)
    const setup = `https://worker.example.com/github/setup?installation_id=7&state=${encodeURIComponent(state)}`
    const target = location(await finishSetup(new Request(setup, { headers }), env))

    expect(target.searchParams.get('github')).toBe('unchanged')
  })
})
