import { z } from 'zod'

import { createAppJwt } from '@shuttle/git/github/client'

import type { ShuttleEnv } from '../env'

/**
 * Whether the GitHub App is private. A private App ("Only on this account") can be installed
 * on the account that owns it and nowhere else, so GitHub's install page has no other account
 * to offer: it opens the owner's existing installation instead.
 *
 * GitHub does not report this on the App itself. It shows in who may read the App's public
 * record: anyone for a public App, no one without credentials for a private one.
 */

type AppEnv = Pick<ShuttleEnv, 'GITHUB_APP_ID' | 'GITHUB_APP_PRIVATE_KEY'>

export interface AppVisibility {
  /** The account that owns the App. */
  readonly owner: string
  readonly private: boolean
}

const AppSchema = z.object({
  slug: z.string(),
  owner: z.object({ login: z.string() }),
})

const HEADERS = {
  accept: 'application/vnd.github+json',
  'user-agent': 'shuttle',
  'x-github-api-version': '2022-11-28',
}

/**
 * The anonymous question is rate limited, so the answer is kept. Not for long: someone who has
 * just made the App public is looking at the page that says it is private.
 */
const TTL_MS = 5 * 60_000
const known = new Map<string, { readonly at: number; readonly value: AppVisibility }>()

/**
 * The App's owner and whether it is private. Null when there is no App configured or GitHub
 * would not say, which callers treat as "can be installed anywhere".
 */
export async function appVisibility(
  env: AppEnv,
  fetcher: typeof fetch = fetch,
  now = Date.now(),
  jwt: (env: AppEnv) => Promise<string> = createAppJwt,
): Promise<AppVisibility | null> {
  const appId = env.GITHUB_APP_ID?.trim() ?? ''

  if (appId === '' || (env.GITHUB_APP_PRIVATE_KEY?.trim() ?? '') === '') {
    return null
  }

  const cached = known.get(appId)

  if (cached !== undefined && now - cached.at < TTL_MS) {
    return cached.value
  }

  try {
    const own = await fetcher('https://api.github.com/app', {
      headers: { ...HEADERS, authorization: `Bearer ${await jwt(env)}` },
    })

    const app = AppSchema.safeParse(await own.json().catch(() => null))

    if (!own.ok || !app.success) {
      return null
    }

    // Asked as no one. A rate limit or an outage answers neither 200 nor 404, and says nothing.
    const open = await fetcher(`https://api.github.com/apps/${encodeURIComponent(app.data.slug)}`, {
      headers: HEADERS,
    })

    if (open.status !== 200 && open.status !== 404) {
      return null
    }

    const value = { owner: app.data.owner.login, private: open.status === 404 }

    known.set(appId, { at: now, value })

    return value
  } catch {
    return null
  }
}
