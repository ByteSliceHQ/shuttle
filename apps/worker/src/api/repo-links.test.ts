import { afterEach, describe, expect, test } from 'bun:test'

import { z } from 'zod'

import { readRepoRef, type RepoRef } from '@shuttle/core/repo-ref'
import { codeStorageStore } from '@shuttle/git/codestorage/store'
import type { StoreRemoteRequest } from '@shuttle/git/store/port'
import { sessionRemote } from '@shuttle/sandbox/repo-access'
import type { EventInput } from '@swirls/looms/core'

import { fakeEnv } from '../testing/fake-env'
import { adoptLegacyLink } from './workspace'

/** A signing key like the one Code Storage hands out: ECDSA P-256, PKCS8 PEM. */
async function testKey(): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])

  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey))

  return `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCodePoint(...der))}\n-----END PRIVATE KEY-----\n`
}

const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
})

/** Code Storage's API, holding the repositories named in `existing`, recording each call. */
function fakeCodeStorage(existing: Set<string>): string[] {
  const calls: string[] = []

  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      const url = new URL(request.url)
      calls.push(`${request.method} ${url.pathname}`)

      if (request.method === 'POST' && url.pathname.endsWith('/repos')) {
        const name = z.object({ repo_name: z.string() }).parse(await request.json()).repo_name
        existing.add(name)

        return Response.json({ repo_name: name, default_branch: 'main' })
      }

      const named = decodeURIComponent(
        url.pathname.replace(/^\/api\/repos\//, '').split('/upstream')[0] ?? '',
      )

      return existing.has(named)
        ? Response.json({ repo_name: named, default_branch: 'main' })
        : Response.json({ error: 'not found', message: 'not found' }, { status: 404 })
    },
    { preconnect: realFetch.preconnect },
  )

  return calls
}

/** A workspace run that records what it is signalled. */
function recordingRuns() {
  const signals: EventInput[] = []

  return {
    signals,
    // SAFETY: `adoptLegacyLink` only calls `getByName(...).signal(...)`, which the fake answers.
    LOOMS_RUN: {
      getByName: () => ({
        signal: async (events: readonly EventInput[]) => {
          signals.push(...events)
          return {}
        },
      }),
    } as never,
  }
}

const OLD_LINK = {
  installationId: 42,
  owner: 'acme',
  name: 'glue',
  fullName: 'acme/glue',
  defaultBranch: 'main',
  private: false,
}

describe('a repository linked before RepoRef', () => {
  test('gets the mirror that release made for it, once, and keeps its saved work there', async () => {
    const legacy = readRepoRef(OLD_LINK)

    if (legacy === null) {
      throw new Error('the old link should read as a repository')
    }

    expect(legacy.store).toBeNull()

    const calls = fakeCodeStorage(new Set())
    const { signals, LOOMS_RUN } = recordingRuns()
    const env = fakeEnv({ LOOMS_RUN, PIERRE_ORG: 'acme', PIERRE_PRIVATE_KEY: await testKey() })

    const adopted = await adoptLegacyLink(env, 'org1', 'f1', legacy)

    // The name the earlier release derived, so what its sessions saved is still there.
    expect(adopted.store).toEqual({ repoName: 'org-org1/acme--glue' })
    expect(calls.filter((call) => call.startsWith('POST'))).toHaveLength(1)

    // The link is written again with its store, so the next read needs no mirror made.
    expect(signals).toHaveLength(1)

    expect(signals[0]).toMatchObject({
      type: 'workspace.repo.linked',
      payload: {
        folderId: 'f1',
        repo: { id: legacy.id, store: { repoName: 'org-org1/acme--glue' } },
      },
    })

    // Adopting a link that has its store changes nothing more.
    expect(await adoptLegacyLink(env, 'org1', 'f1', adopted)).toBe(adopted)
    expect(signals).toHaveLength(1)

    // A session on it saves its work to that store.
    const asked: StoreRemoteRequest[] = []

    await sessionRemote(
      fakeEnv({
        STORE: codeStorageStore({
          token: async (request) => {
            asked.push(request)
            return {
              org: 'acme',
              repoName: request.repo.store?.repoName ?? '',
              token: 't',
              expiresAt: 0,
            }
          },
        }),
      }),
      'o-org1-session_1',
      adopted,
    )

    expect(asked.map(({ purpose, repo }) => [purpose, repo.store?.repoName])).toEqual([
      ['session', 'org-org1/acme--glue'],
    ])
  })

  test('without Code Storage it is left as it was', async () => {
    const legacy: RepoRef | null = readRepoRef(OLD_LINK)

    if (legacy === null) {
      throw new Error('the old link should read as a repository')
    }

    const { signals, LOOMS_RUN } = recordingRuns()

    expect(await adoptLegacyLink(fakeEnv({ LOOMS_RUN }), 'org1', 'f1', legacy)).toBe(legacy)
    expect(signals).toEqual([])
  })
})
