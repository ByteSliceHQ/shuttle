import { describe, expect, test } from 'bun:test'

import { z } from 'zod'

import type { RepoRef } from '@shuttle/core/repo-ref'

import {
  codeStorageAccessOf,
  keyCodeStorageAccess,
  storeBasicAuth,
  storeGitUrl,
  storeToken,
  type CodeStorageAccess,
} from './access'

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

const docs: RepoRef = {
  id: 'repo_1',
  dir: 'docs',
  label: 'Docs',
  defaultBranch: 'main',
  private: true,
  origin: { kind: 'store' },
  store: { repoName: 'tenant-1/docs' },
  hostRef: null,
}

describe('Code Storage access', () => {
  test('without a key there is no default access', () => {
    expect(keyCodeStorageAccess({})).toBeNull()
    expect(keyCodeStorageAccess({ PIERRE_ORG: 'acme', PIERRE_PRIVATE_KEY: ' ' })).toBeNull()
    expect(codeStorageAccessOf({ PIERRE_ORG: 'acme' })).toBeNull()
  })

  test("a host's access is used over the key", async () => {
    const hosted: CodeStorageAccess = {
      token: async () => ({ org: 'h', repoName: 'tenant-1/docs', token: 't', expiresAt: 0 }),
    }

    const access = codeStorageAccessOf({
      CODE_STORAGE: hosted,
      PIERRE_ORG: 'acme',
      PIERRE_PRIVATE_KEY: await testKey(),
    })

    expect(access).toBe(hosted)
  })

  test('the key signs a token per purpose, confined to the store', async () => {
    const access = keyCodeStorageAccess({ PIERRE_ORG: 'acme', PIERRE_PRIVATE_KEY: await testKey() })

    if (access === null) {
      throw new Error('expected access from the key')
    }

    const read = await access.token({ runId: 'run-1', repo: docs, purpose: 'read' })
    const session = await access.token({ runId: 'run-1', repo: docs, purpose: 'session' })

    const publish = await access.token({
      runId: 'run-1',
      repo: docs,
      purpose: 'publish',
      branch: 'changes/a-1',
    })

    expect(read).toMatchObject({ org: 'acme', repoName: 'tenant-1/docs' })
    expect(claims(read.token)).toMatchObject({ repo: 'tenant-1/docs', scopes: ['git:read'] })

    expect(claims(session.token)).toMatchObject({
      scopes: ['git:read', 'git:write'],
      refs: [
        ['refs/namespaces/ephemeral/refs/heads/sessions/run-1/*', []],
        ['*', ['no-push']],
      ],
    })

    expect(claims(publish.token)).toMatchObject({
      scopes: ['git:read', 'git:write'],
      refs: [
        ['refs/heads/changes/a-1', []],
        ['*', ['no-push']],
      ],
    })

    expect(read.expiresAt).toBeGreaterThan(Date.now())

    expect(
      (await rejection(access.token({ runId: 'run-1', repo: docs, purpose: 'publish' }))).message,
    ).toContain('with the branch')
  })

  test('an answer for another repository is refused', async () => {
    const wrong: CodeStorageAccess = {
      token: async () => ({ org: 'acme', repoName: 'tenant-2/docs', token: 't', expiresAt: 0 }),
    }

    expect(
      (await rejection(storeToken(wrong, { runId: 'r', repo: docs, purpose: 'read' }))).message,
    ).toContain('not tenant-1/docs')

    expect(
      (
        await rejection(
          storeToken(wrong, { runId: 'r', repo: { ...docs, store: null }, purpose: 'read' }),
        )
      ).message,
    ).toContain('has no Code Storage repository')
  })

  test('git urls come from the answer and carry no credential', () => {
    const answer = { org: 'acme', repoName: 'tenant-1/docs' }

    expect(storeGitUrl(answer)).toBe('https://acme.code.storage/tenant-1/docs.git')

    expect(storeGitUrl(answer, 'ephemeral')).toBe(
      'https://acme.code.storage/tenant-1/docs+ephemeral.git',
    )

    expect(atob(storeBasicAuth('secret'))).toBe('t:secret')
  })
})
