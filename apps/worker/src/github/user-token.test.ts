import { describe, expect, test } from 'bun:test'

import { createAuth } from '../auth/auth'
import { signUp, TEST_AUTH_ENV } from '../testing/auth'
import { migratedD1 } from '../testing/fake-d1'
import { githubTokenOf, githubTokenOfUser, type GithubTokenSource } from './user-token'

/** An auth instance that knows these accounts and hands out `token` for the GitHub one. */
function authWith(
  accounts: readonly { id: string; providerId: string }[],
  token: () => Promise<{ accessToken: string }>,
) {
  const asked: string[] = []

  const auth: GithubTokenSource = {
    api: {
      listUserAccounts: async () => accounts,
      getAccessToken: async ({ body }: { body: { accountId: string } }) => {
        asked.push(body.accountId)

        return token()
      },
    },
  }

  return { auth, asked }
}

const headers = new Headers()

describe('githubTokenOf', () => {
  test("is the token of the person's GitHub account, not of another sign-in they have", async () => {
    const { auth, asked } = authWith(
      [
        { id: 'acc_email', providerId: 'credential' },
        { id: 'acc_github', providerId: 'github' },
      ],
      async () => ({ accessToken: 'ghu_person' }),
    )

    expect(await githubTokenOf(auth, headers)).toBe('ghu_person')
    expect(asked).toEqual(['acc_github'])
  })

  test('is null for someone who has not connected GitHub', async () => {
    const { auth, asked } = authWith([{ id: 'acc_email', providerId: 'credential' }], async () => ({
      accessToken: 'unused',
    }))

    expect(await githubTokenOf(auth, headers)).toBeNull()
    expect(asked).toEqual([])
  })

  test('is null when GitHub will no longer renew the token', async () => {
    const { auth } = authWith([{ id: 'acc_github', providerId: 'github' }], async () => {
      throw new Error('refresh token expired')
    })

    expect(await githubTokenOf(auth, headers)).toBeNull()
  })
})

async function linkGithub(database: D1Database, userId: string, accessToken: string) {
  await database
    .prepare(
      `insert into "account" ("id", "accountId", "providerId", "userId", "accessToken", "accessTokenExpiresAt", "createdAt", "updatedAt")
       values (?, '583231', 'github', ?, ?, ?, ?, ?)`,
    )
    .bind(
      `acct_${userId}`,
      userId,
      accessToken,
      new Date(Date.now() + 3_600_000).toISOString(),
      new Date().toISOString(),
      new Date().toISOString(),
    )
    .run()
}

describe('githubTokenOfUser', () => {
  const GITHUB_ENV = {
    ...TEST_AUTH_ENV,
    GITHUB_CLIENT_ID: 'client',
    GITHUB_CLIENT_SECRET: 'secret',
  }

  /** A real auth instance, with one person signed up and their id. */
  async function person(name: string) {
    const database = await migratedD1()
    const auth = createAuth(GITHUB_ENV, database)
    const session = await auth.api.getSession({ headers: await signUp(auth, name) })

    if (session === null) {
      throw new Error('sign-up left no session')
    }

    return { auth, database, userId: session.user.id }
  }

  test('is the token of their linked GitHub account, with no request of theirs to go by', async () => {
    const { auth, database, userId } = await person('Ada')

    await linkGithub(database, userId, 'ghu_ada')

    expect(await githubTokenOfUser(auth, database, userId)).toBe('ghu_ada')
  })

  test('is null for someone who has not linked GitHub', async () => {
    const { auth, database, userId } = await person('Grace')

    expect(await githubTokenOfUser(auth, database, userId)).toBeNull()
  })

  test("is never another person's token", async () => {
    const { auth, database, userId } = await person('Ada')

    await linkGithub(database, userId, 'ghu_ada')

    expect(await githubTokenOfUser(auth, database, 'someone-else')).toBeNull()
  })
})
