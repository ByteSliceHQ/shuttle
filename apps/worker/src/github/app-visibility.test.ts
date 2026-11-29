import { describe, expect, test } from 'bun:test'

import { appVisibility } from './app-visibility'

const jwt = async () => 'app-jwt'

/** GitHub answering `/app` with the App, and its public record with `status`. */
function github(status: number) {
  const asked: { url: string; authorized: boolean }[] = []

  // SAFETY: the code under test only calls the fetcher as a function; the extra static members of
  // `typeof fetch` (such as `preconnect`) are never used.
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input.toString()

    asked.push({ url, authorized: new Headers(init?.headers).has('authorization') })

    return url.endsWith('/app')
      ? Response.json({ slug: 'shuttle-test', owner: { login: 'acme' } })
      : Response.json({}, { status })
  }) as typeof fetch

  return { fetcher, asked }
}

const env = (id: string) => ({ GITHUB_APP_ID: id, GITHUB_APP_PRIVATE_KEY: 'key' })

describe('appVisibility', () => {
  test('an App no one can read without credentials is private', async () => {
    const { fetcher, asked } = github(404)

    expect(await appVisibility(env('1'), fetcher, 0, jwt)).toEqual({ owner: 'acme', private: true })

    // The App is asked about itself with its credentials, and its public record with none.
    expect(asked).toEqual([
      { url: 'https://api.github.com/app', authorized: true },
      { url: 'https://api.github.com/apps/shuttle-test', authorized: false },
    ])
  })

  test('an App anyone can read is public, and the answer is kept for a while', async () => {
    const { fetcher, asked } = github(200)

    expect(await appVisibility(env('2'), fetcher, 0, jwt)).toEqual({
      owner: 'acme',
      private: false,
    })

    expect(await appVisibility(env('2'), fetcher, 1_000, jwt)).toEqual({
      owner: 'acme',
      private: false,
    })

    expect(asked).toHaveLength(2)
  })

  test('a rate limit says nothing, and neither does a deployment with no App', async () => {
    expect(await appVisibility(env('3'), github(403).fetcher, 0, jwt)).toBeNull()
    expect(await appVisibility({}, github(404).fetcher, 0, jwt)).toBeNull()
  })
})
