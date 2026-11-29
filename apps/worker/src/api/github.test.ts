import { describe, expect, test } from 'bun:test'

import { z } from 'zod'

import { GithubAccess } from '@shuttle/api'
import type { Actor } from '@shuttle/engine/tenancy/access'
import { workspaceTree } from '@shuttle/engine/workspace/module'
import type { EventInput } from '@swirls/looms/core'

import type { ShuttleEnv } from '../env'
import { handleGithubPublicRoutes } from '../routes/github'
import { connectInstallation, installationConnected } from '../tenancy/installations'
import { TEST_AUTH_ENV } from '../testing/auth'
import { migratedD1 } from '../testing/fake-d1'
import { fakeEnv } from '../testing/fake-env'
import { handleApi } from './handler'

const admin: Actor = {
  userId: 'user1',
  orgId: 'org1',
  role: 'admin',
  name: 'Ada',
  email: 'ada@example.com',
}

const ACME = { login: 'acme', type: 'Organization', avatarUrl: '' }

const repo = (installationId: number, fullName: string) => ({
  installationId,
  owner: fullName.split('/')[0] ?? '',
  name: fullName.split('/')[1] ?? '',
  fullName,
  defaultBranch: 'main',
  private: false,
})

/** Two connected accounts; a folder with a repository from each, and one with acme's alone. */
const TREE = {
  ...workspaceTree.initialState,
  installations: {
    '42': { installationId: 42, account: ACME },
    '7': { installationId: 7, account: { ...ACME, login: 'other' } },
  },
  folders: {
    f1: { repos: [repo(42, 'acme/glue'), repo(7, 'other/tape')] },
    f2: { repos: [repo(42, 'acme/glue')] },
  },
}

/** Runs that answer every organization's workspace with `TREE` and record what they are told. */
async function fakeWorld(
  broken: { readonly unreadable?: boolean; readonly deafOrg?: string } = {},
) {
  const signals: { runId: string; types: string[] }[] = []
  const db = await migratedD1()

  const stub = (runId: string) => ({
    fetch: async (request: Request) =>
      new URL(request.url).pathname.endsWith('/workspaceTree') && broken.unreadable !== true
        ? Response.json({ value: TREE })
        : new Response('not found', { status: 404 }),
    getRun: async () => ({ startIdentity: 'started' }),
    launch: async () => {},
    signal: async (events: readonly EventInput[]) => {
      if (broken.deafOrg !== undefined && runId.includes(broken.deafOrg)) {
        throw new Error('the run is not answering')
      }

      signals.push({ runId, types: events.map((event) => event.type) })

      return {}
    },
  })

  const env = fakeEnv({
    ...TEST_AUTH_ENV,
    AUTH_DB: db,
    GITHUB_WEBHOOK_SECRET: 'hook-secret',
    // SAFETY: the routes under test only call `getByName` on the binding, and the fake answers it.
    LOOMS_RUN: { getByName: stub } as never,
  })

  await connectInstallation(db, 42, 'org1')
  await connectInstallation(db, 42, 'org2')
  await connectInstallation(db, 7, 'org1')

  return { env, db, signals }
}

function call(env: ShuttleEnv, actor: Actor, method: string, path: string) {
  return handleApi({
    env,
    actor,
    request: new Request(`https://worker.example.com${path}`, { method }),
  })
}

const workspaceSignals = (signals: { runId: string; types: string[] }[], org: string) =>
  signals.filter((item) => item.runId.includes(org) && item.runId.endsWith('workspace'))

describe('disconnecting a GitHub account', () => {
  test("clears both records of the connection and unlinks the account's repositories", async () => {
    const { env, db, signals } = await fakeWorld()

    const response = await call(env, admin, 'DELETE', '/github/accounts/42')

    expect(response?.status).toBe(200)

    expect(await response?.json()).toEqual({
      installationId: 42,
      unlinked: [
        { folderId: 'f1', fullName: 'acme/glue' },
        { folderId: 'f2', fullName: 'acme/glue' },
      ],
    })

    expect(await installationConnected(db, 42, 'org1')).toBe(false)
    // The other account, and the other organization's use of this one, are untouched.
    expect(await installationConnected(db, 7, 'org1')).toBe(true)
    expect(await installationConnected(db, 42, 'org2')).toBe(true)

    expect(workspaceSignals(signals, 'org1').map((item) => item.types)).toEqual([
      ['workspace.repo.unlinked', 'workspace.repo.unlinked', 'workspace.github.disconnected'],
    ])
  })

  test('changes nothing when the folders cannot be read, so it can be tried again', async () => {
    const { env, db, signals } = await fakeWorld({ unreadable: true })

    // With no tree to list it, the table is what says the account is connected.
    const response = await call(env, admin, 'DELETE', '/github/accounts/42')

    expect(response?.status).toBe(500)
    expect(await installationConnected(db, 42, 'org1')).toBe(true)
    expect(workspaceSignals(signals, 'org1')).toEqual([])
  })

  test('is for owners and admins', async () => {
    const { env, db } = await fakeWorld()

    const response = await call(env, { ...admin, role: 'member' }, 'DELETE', '/github/accounts/42')

    expect(response?.status).toBe(403)
    expect(await installationConnected(db, 42, 'org1')).toBe(true)
  })

  test('an account that is not connected is not found', async () => {
    const { env } = await fakeWorld()

    expect((await call(env, admin, 'DELETE', '/github/accounts/999'))?.status).toBe(404)
  })
})

describe('connecting a GitHub account', () => {
  test('is for owners and admins', async () => {
    const { env } = await fakeWorld()

    const response = await handleApi({
      env,
      actor: { ...admin, role: 'member' },
      request: new Request('https://worker.example.com/github/accounts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ installationId: 42 }),
      }),
    })

    expect(response?.status).toBe(403)
  })

  test('needs the person to have linked their own GitHub account', async () => {
    const { env } = await fakeWorld()

    const response = await handleApi({
      env,
      actor: admin,
      request: new Request('https://worker.example.com/github/accounts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ installationId: 42 }),
      }),
    })

    expect(response?.status).toBe(409)

    expect(z.object({ message: z.string() }).parse(await response?.json()).message).toBe(
      'github_not_connected',
    )
  })
})

describe('github access', () => {
  test('lists the connected accounts to someone with no GitHub account of their own', async () => {
    const { env } = await fakeWorld()

    const response = await call(env, { ...admin, role: 'member' }, 'GET', '/github/access')
    const access = GithubAccess.parse(await response?.json())

    expect(access.you).toBeNull()
    expect(access.canManage).toBe(false)

    expect(access.accounts.map((item) => [item.account.login, item.connected, item.yours])).toEqual(
      [
        ['acme', true, false],
        ['other', true, false],
      ],
    )
  })
})

/** GitHub telling the Worker that installation 42 was uninstalled, signed as GitHub signs it. */
async function deliverUninstall(env: ShuttleEnv): Promise<Response | null> {
  const body = JSON.stringify({ action: 'deleted', installation: { id: 42 } })

  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode('hook-secret'),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )

  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)))
  const hex = Array.from(mac, (byte) => byte.toString(16).padStart(2, '0')).join('')

  return handleGithubPublicRoutes(
    new Request('https://worker.example.com/github/webhooks', {
      method: 'POST',
      headers: { 'x-github-event': 'installation', 'x-hub-signature-256': `sha256=${hex}` },
      body,
    }),
    env,
  )
}

describe('the App being uninstalled on GitHub', () => {
  test('disconnects the account from every organization that used it', async () => {
    const { env, db, signals } = await fakeWorld()
    const response = await deliverUninstall(env)

    expect(response?.status).toBe(200)
    expect(await installationConnected(db, 42, 'org1')).toBe(false)
    expect(await installationConnected(db, 42, 'org2')).toBe(false)
    expect(await installationConnected(db, 7, 'org1')).toBe(true)

    for (const org of ['org1', 'org2']) {
      expect(workspaceSignals(signals, org)[0]?.types).toContain('workspace.github.disconnected')
    }
  })

  test('one organization failing does not stop the others, and the delivery can be sent again', async () => {
    const { env, db } = await fakeWorld({ deafOrg: 'org1' })
    const response = await deliverUninstall(env)

    // Reported as failed, so GitHub shows it and it can be redelivered.
    expect(response?.status).toBe(500)
    expect(await installationConnected(db, 42, 'org2')).toBe(false)
    // Still connected, so the next delivery finds this organization and tries again.
    expect(await installationConnected(db, 42, 'org1')).toBe(true)
  })
})
