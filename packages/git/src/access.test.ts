import { afterEach, describe, expect, test } from 'bun:test'

import type { RepoRef } from '@shuttle/core/repo-ref'

import { fixedGitAccess, type GitAccess, type RepoTokenRequest } from './access'
import {
  clearInstallationTokenCache,
  fetchRepoTarball,
  getInstallationToken,
  getRepoToken,
  githubUserToken,
  resolveRefSha,
} from './github/client'
import { commitChangeset } from './github/git-data'
import { fakeEnv } from './testing/fake-env'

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

/** A `GitAccess` that records every request and refuses installation tokens. */
function recordingAccess() {
  const asked: RepoTokenRequest[] = []

  const access: GitAccess = {
    repoToken: async (request) => {
      asked.push(request)
      return 'repo-token'
    },
    installationToken: async () => {
      throw new Error('installation tokens are not for repository calls')
    },
  }

  return { access, asked }
}

const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
  clearInstallationTokenCache()
})

/** Answers GitHub's REST calls from `answer`, recording each request. */
function fakeGithub(answer: (url: string, body: string) => Response): Request[] {
  const seen: Request[] = []

  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      seen.push(request)
      return answer(request.url, await request.clone().text())
    },
    { preconnect: realFetch.preconnect },
  )

  return seen
}

describe('Git access port', () => {
  test('repository tokens come from the host when it supplies access', async () => {
    const env = fakeEnv({ GIT_ACCESS: fixedGitAccess('host-token') })

    expect(await getRepoToken(env, { runId: 'run-1', repo: shop }, 'read')).toBe('host-token')
  })

  test('a read asks the host for read access to that repository, never an installation token', async () => {
    const { access, asked } = recordingAccess()
    const env = fakeEnv({ GIT_ACCESS: access })

    fakeGithub(() => Response.json({ sha: 'abc' }))
    await resolveRefSha(env, { runId: 'run-1', repo: shop }, 'main')

    fakeGithub(() => new Response(new Uint8Array([1, 2, 3])))
    await fetchRepoTarball(env, { runId: 'run-1', repo: shop })

    expect(asked).toEqual([
      { runId: 'run-1', repo: shop, access: 'read' },
      { runId: 'run-1', repo: shop, access: 'read' },
    ])
  })

  test('a commit asks the host for write access to that repository', async () => {
    const { access, asked } = recordingAccess()
    const env = fakeEnv({ GIT_ACCESS: access })

    fakeGithub((url) => {
      if (url.endsWith('/git/commits/base')) {
        return Response.json({ tree: { sha: 'base-tree' } })
      }

      if (url.includes('/git/ref/heads/')) {
        return new Response('missing', { status: 404 })
      }

      return Response.json({ sha: 'made' })
    })

    await commitChangeset(env, {
      runId: 'run-1',
      repo: shop,
      baseSha: 'base',
      branch: 'feature',
      files: [{ path: 'a.txt', status: 'added', content: 'a' }],
      message: 'Add a',
    })

    expect(asked).toEqual([{ runId: 'run-1', repo: shop, access: 'write' }])
  })

  test('a repository that is not on GitHub has no GitHub token', async () => {
    const env = fakeEnv({ GIT_ACCESS: fixedGitAccess('host-token') })
    const store: RepoRef = { ...shop, origin: { kind: 'store' }, store: { repoName: 'acme/shop' } }

    const error = await rejection(getRepoToken(env, { runId: 'run-1', repo: store }, 'read'))

    expect(error.message).toContain('is not a GitHub repository')
  })

  test('a host without installation tokens refuses installation-level calls', async () => {
    const env = fakeEnv({ GIT_ACCESS: { repoToken: async () => 'repo-token' } })

    const error = await rejection(getInstallationToken(env, 42))

    expect(error.message).toContain('does not hand out installation tokens')
  })

  test('a host that does not supply a user token has none, whatever GITHUB_TOKEN says', () => {
    const env = fakeEnv({
      GITHUB_TOKEN: 'pat',
      GIT_ACCESS: { repoToken: async () => 'host-token' },
    })

    expect(githubUserToken(env)).toBeNull()
  })

  test('without a port the user token is the one configured', () => {
    expect(githubUserToken(fakeEnv({ GITHUB_TOKEN: ' pat ' }))).toBe('pat')
    expect(githubUserToken(fakeEnv())).toBeNull()
  })

  test('without a port, tokens are minted narrowed to the repository and cached per access', async () => {
    const key = await crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify'],
    )

    const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', key.privateKey))
    const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...pkcs8))}\n-----END PRIVATE KEY-----`
    const env = fakeEnv({ GITHUB_APP_ID: '1', GITHUB_APP_PRIVATE_KEY: pem })
    const bodies: string[] = []
    let minted = 0

    const seen = fakeGithub((_url, body) => {
      minted += 1
      bodies.push(body)
      return Response.json({
        token: `t${minted}`,
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      })
    })

    const other: RepoRef = {
      ...shop,
      id: 'r2',
      dir: 'docs',
      origin: {
        kind: 'github',
        owner: 'acme',
        name: 'docs',
        repositoryId: null,
        installationId: 42,
      },
    }

    expect(await getRepoToken(env, { runId: 'a', repo: shop }, 'read')).toBe('t1')
    expect(await getRepoToken(env, { runId: 'b', repo: shop }, 'read')).toBe('t1')
    expect(await getRepoToken(env, { runId: 'a', repo: shop }, 'write')).toBe('t2')
    expect(await getRepoToken(env, { runId: 'a', repo: other }, 'read')).toBe('t3')

    expect(seen.map((request) => new URL(request.url).pathname)).toEqual([
      '/app/installations/42/access_tokens',
      '/app/installations/42/access_tokens',
      '/app/installations/42/access_tokens',
    ])

    expect(bodies).toEqual([
      JSON.stringify({ repository_ids: [42] }),
      JSON.stringify({ repository_ids: [42] }),
      JSON.stringify({ repositories: ['docs'] }),
    ])
  })

  test('without a port and without an App, minting a token fails clearly', async () => {
    const error = await rejection(getRepoToken(fakeEnv(), { runId: 'run-1', repo: shop }, 'read'))

    expect(error.message).toContain('GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY are required')
  })
})
