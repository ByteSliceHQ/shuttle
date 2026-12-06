import { describe, expect, test } from 'bun:test'

import { z } from 'zod'

import type { RepoRef } from '@shuttle/core/repo-ref'

import { failureOf } from '../store/testing/contract'
import {
  codeStorageClient,
  codeStorageConfigured,
  codeStorageRepoName,
  scratchRepoName,
} from './client'
import { codeStorageUrl, keyCodeStorageTokens } from './store'

/** Code Storage's own limit on how long a token may live, in seconds. */
const TOKEN_TTL_SECONDS = 3600

const repo: RepoRef = {
  id: 'r1',
  dir: 'b',
  label: 'a/b',
  defaultBranch: 'main',
  private: true,
  origin: { kind: 'store' },
  store: { repoName: 'org-1/a--b' },
  hostRef: null,
}

/** A signing key like the one Code Storage's Keys page hands out: ECDSA P-256, PKCS8 PEM. */
async function testKey(): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])

  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey))
  const body = btoa(String.fromCodePoint(...der)).replaceAll(/(.{64})/g, '$1\n')

  return `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----\n`
}

const ClaimsSchema = z.looseObject({ exp: z.number(), iat: z.number() })

function claims(token: string) {
  const payload = (token.split('.')[1] ?? '').replaceAll('-', '+').replaceAll('_', '/')

  return ClaimsSchema.parse(JSON.parse(atob(payload)))
}

const ORG = 'AQz2U7YhUr93mdvwWRF0xxKRNthpC0Gb'
const RUN = `o-${ORG}-session_1f0e`

describe('code storage names', () => {
  test('each Shuttle organization has its own mirror of a GitHub repository', () => {
    expect(codeStorageRepoName(ORG, 'ByteSliceHQ/Shuttle')).toBe(`org-${ORG}/byteslicehq--shuttle`)

    expect(codeStorageRepoName('otherOrg', 'ByteSliceHQ/Shuttle')).not.toBe(
      codeStorageRepoName(ORG, 'ByteSliceHQ/Shuttle'),
    )
  })

  test('a session with no linked repository has a scratch repository of its own', () => {
    expect(scratchRepoName(ORG, `o-${ORG}-session_1F0e`)).toBe(`org-${ORG}/scratch--session_1f0e`)

    expect(scratchRepoName(ORG, `o-${ORG}-session_a`)).not.toBe(
      scratchRepoName(ORG, `o-${ORG}-session_b`),
    )
  })

  test('git urls carry no credential', () => {
    const answer = { org: 'acme', repoName: 'org-1/a--b' }

    expect(codeStorageUrl(answer)).toBe('https://acme.code.storage/org-1/a--b.git')

    expect(codeStorageUrl(answer, 'ephemeral')).toBe(
      'https://acme.code.storage/org-1/a--b+ephemeral.git',
    )
  })

  test('is configured only with both an organization and a key', () => {
    expect(codeStorageConfigured({ PIERRE_ORG: 'acme', PIERRE_PRIVATE_KEY: 'x' })).toBe(true)
    expect(codeStorageConfigured({ PIERRE_ORG: 'acme' })).toBe(false)
    expect(codeStorageConfigured({ PIERRE_ORG: ' ', PIERRE_PRIVATE_KEY: 'x' })).toBe(false)
    expect(() => codeStorageClient({})).toThrow('Code Storage is unavailable')
  })
})

describe('code storage tokens', () => {
  test('without a key there are no tokens', () => {
    expect(keyCodeStorageTokens({})).toBeNull()
    expect(keyCodeStorageTokens({ PIERRE_ORG: 'acme', PIERRE_PRIVATE_KEY: ' ' })).toBeNull()
  })

  test('a read token reads one repository and nothing else', async () => {
    const tokens = keyCodeStorageTokens({ PIERRE_ORG: 'acme', PIERRE_PRIVATE_KEY: await testKey() })
    const answer = await tokens?.token({ runId: RUN, repo, purpose: 'read' })
    const token = claims(answer?.token ?? '')

    expect(answer?.org).toBe('acme')
    expect(answer?.repoName).toBe('org-1/a--b')

    expect(token).toMatchObject({ iss: 'acme', repo: 'org-1/a--b', scopes: ['git:read'] })
    expect(token.exp - token.iat).toBeLessThanOrEqual(TOKEN_TTL_SECONDS)
  })

  test('a session token is confined to its repository and its branches', async () => {
    // A key pasted into a one-line setting carries its line breaks as \n.
    const oneLine = (await testKey()).trim().replaceAll('\n', String.raw`\n`)
    const tokens = keyCodeStorageTokens({ PIERRE_ORG: 'acme', PIERRE_PRIVATE_KEY: oneLine })

    const token = claims(
      (await tokens?.token({ runId: RUN, repo, purpose: 'session' }))?.token ?? '',
    )

    expect(token).toMatchObject({
      iss: 'acme',
      repo: 'org-1/a--b',
      scopes: ['git:read', 'git:write'],
      refs: [
        [`refs/namespaces/ephemeral/refs/heads/sessions/${RUN}/*`, []],
        ['*', ['no-push']],
      ],
    })

    expect(token.exp - token.iat).toBeLessThanOrEqual(TOKEN_TTL_SECONDS)
  })

  test('a publish token may push only its one branch, and needs one', async () => {
    const tokens = keyCodeStorageTokens({ PIERRE_ORG: 'acme', PIERRE_PRIVATE_KEY: await testKey() })

    const token = claims(
      (await tokens?.token({ runId: RUN, repo, purpose: 'publish', branch: 'changes/x' }))?.token ??
        '',
    )

    expect(token).toMatchObject({
      refs: [
        ['refs/heads/changes/x', []],
        ['*', ['no-push']],
      ],
    })

    expect(
      await failureOf(tokens?.token({ runId: RUN, repo, purpose: 'publish' }) ?? Promise.resolve()),
    ).toContain('the branch it may write')
  })
})
