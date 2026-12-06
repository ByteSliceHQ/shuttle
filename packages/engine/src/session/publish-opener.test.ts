import { describe, expect, test } from 'bun:test'

import type { GithubPeople } from '@shuttle/git/access'
import { GITHUB_NOT_CONNECTED_TO_OPEN } from '@shuttle/git/github/pulls'

import { pullRequestOpener } from './publish-pr'

/** People with a GitHub token each, recording who was asked for. */
function people(tokens: Readonly<Record<string, string>>) {
  const asked: string[] = []

  const port: GithubPeople = {
    tokenOf: async (userId) => {
      asked.push(userId)
      return tokens[userId] ?? null
    },
  }

  return { env: { GITHUB_PEOPLE: port }, asked }
}

describe('who opens the pull requests of a publish', () => {
  test('the approver, when they chose themselves and GitHub is connected', async () => {
    const { env } = people({ user_1: 'ghu_1' })

    expect(await pullRequestOpener(env, 'you', 'user_1')).toEqual({ userId: 'user_1' })
  })

  test('the approver by default, when GitHub is connected', async () => {
    const { env } = people({ user_1: 'ghu_1' })

    expect(await pullRequestOpener(env, null, 'user_1')).toEqual({ userId: 'user_1' })
  })

  test('Shuttle by default, when the approver has no GitHub account connected', async () => {
    const { env } = people({})

    expect(await pullRequestOpener(env, null, 'user_1')).toEqual({ userId: null })
  })

  test('Shuttle when the approver chose it, without asking for their token', async () => {
    const { env, asked } = people({ user_1: 'ghu_1' })

    expect(await pullRequestOpener(env, 'shuttle', 'user_1')).toEqual({ userId: null })
    expect(asked).toEqual([])
  })

  test("Shuttle when the host's policy approved: there is no person to open it as", async () => {
    const { env, asked } = people({ user_1: 'ghu_1' })

    expect(await pullRequestOpener(env, null, null)).toEqual({ userId: null })
    expect(await pullRequestOpener(env, 'you', null)).toEqual({ userId: null })
    expect(asked).toEqual([])
  })

  test('an approver who chose themselves with no GitHub connected is told, not replaced by Shuttle', async () => {
    const { env } = people({})

    expect(await pullRequestOpener(env, 'you', 'user_1')).toEqual({
      error: GITHUB_NOT_CONNECTED_TO_OPEN,
    })
  })

  test('a host that cannot act as its people opens every pull request itself by default', async () => {
    expect(await pullRequestOpener({}, null, 'user_1')).toEqual({ userId: null })

    expect(await pullRequestOpener({}, 'you', 'user_1')).toEqual({
      error: GITHUB_NOT_CONNECTED_TO_OPEN,
    })
  })

  test('a token lookup that fails counts as not connected', async () => {
    const env = {
      GITHUB_PEOPLE: {
        tokenOf: async (): Promise<string | null> => {
          throw new Error('the sign-in store is down')
        },
      },
    }

    expect(await pullRequestOpener(env, null, 'user_1')).toEqual({ userId: null })
  })
})
