import { afterEach, describe, expect, test } from 'bun:test'

import { readRepoRef, type RepoRef } from '@shuttle/core/repo-ref'
import type { Actor } from '@shuttle/engine/tenancy/access'
import { workspaceTree } from '@shuttle/engine/workspace/module'
import { fixedGitAccess } from '@shuttle/git/access'
import type { EventInput, JsonValue } from '@swirls/looms/core'

import { handleApi } from '../api/handler'
import type { ShuttleEnv } from '../env'
import { handleGithubPublicRoutes } from '../routes/github'
import { connectInstallation, installationConnected } from '../tenancy/installations'
import { TEST_AUTH_ENV } from '../testing/auth'
import { migratedD1 } from '../testing/fake-d1'
import { fakeEnv } from '../testing/fake-env'
import { deleteMirrorsWithoutLinks, unlinkedMirrors } from './repo-links'

const admin: Actor = {
  userId: 'user1',
  orgId: 'org1',
  role: 'admin',
  name: 'Ada',
  email: 'ada@example.com',
}

const ACME = { login: 'acme', type: 'Organization', avatarUrl: '' }

/** A repository as a folder links it, with the mirror linking made for `orgId`. */
function linked(orgId: string, installationId: number, fullName: string): RepoRef {
  const [owner = '', name = ''] = fullName.split('/')

  return {
    id: `github-${owner}--${name}`,
    dir: name,
    label: fullName,
    defaultBranch: 'main',
    private: true,
    origin: { kind: 'github', owner, name, repositoryId: null, installationId },
    store: { repoName: `org-${orgId}/${owner}--${name}` },
    hostRef: null,
  }
}

/** A repository linked by a release before `RepoRef`, which recorded no store. */
const legacy = (installationId: number, fullName: string) => ({
  installationId,
  owner: fullName.split('/')[0] ?? '',
  name: fullName.split('/')[1] ?? '',
  fullName,
  defaultBranch: 'main',
  private: false,
})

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

/**
 * Code Storage's API holding the repositories in `existing`. A delete of one in `stuck` is
 * refused. Records what happened, in order, into `log`. GitHub is here too, answering that the
 * App can access the repositories in `accessible` on the installation, or nothing when it is null.
 */
function fakeCodeStorage(
  log: string[],
  existing: Set<string>,
  stuck: ReadonlySet<string> = new Set(),
  accessible: readonly string[] | null = [],
): void {
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      const url = new URL(request.url)

      if (url.hostname === 'api.github.com') {
        return accessible === null
          ? Response.json({ message: 'unavailable' }, { status: 503 })
          : Response.json({
              repositories: accessible.map((fullName, index) => ({
                id: index + 1,
                name: fullName.split('/')[1] ?? '',
                full_name: fullName,
                private: true,
              })),
            })
      }

      const named = decodeURIComponent(url.pathname.replace(/^\/api\/repos\//, ''))

      if (request.method !== 'DELETE') {
        return Response.json({ error: 'unexpected', message: 'unexpected' }, { status: 500 })
      }

      if (stuck.has(named)) {
        return Response.json({ error: 'internal', message: 'try later' }, { status: 500 })
      }

      if (!existing.delete(named)) {
        return Response.json({ error: 'not found', message: 'not found' }, { status: 404 })
      }

      log.push(`delete ${named}`)

      return Response.json({ repo_name: named, message: 'deleted' })
    },
    { preconnect: realFetch.preconnect },
  )
}

interface Folders {
  readonly [folderId: string]: { readonly repos: readonly unknown[] }
}

/**
 * Runs that answer each organization's workspace with its folders from `trees`, and record what
 * they are signalled into `log`, alongside what Code Storage is asked to delete.
 */
async function fakeWorld(
  trees: { readonly [orgId: string]: Folders },
  options: {
    readonly codeStorage?: boolean
    readonly stuck?: readonly string[]
    /** What GitHub says the App can still access; null when GitHub does not answer. */
    readonly accessible?: readonly string[] | null
  } = {},
) {
  const log: string[] = []
  const db = await migratedD1()

  const mirrors = new Set(
    Object.entries(trees).flatMap(([orgId, folders]) =>
      Object.values(folders).flatMap((folder) =>
        folder.repos.flatMap((repo) => {
          const read = readRepoRef(repo)

          return read === null ? [] : [`org-${orgId}/${read.label.replace('/', '--')}`]
        }),
      ),
    ),
  )

  const orgOf = (runId: string) => Object.keys(trees).find((orgId) => runId.includes(orgId)) ?? ''

  const stub = (runId: string) => ({
    fetch: async (request: Request) =>
      new URL(request.url).pathname.endsWith('/workspaceTree')
        ? Response.json({
            value: {
              ...workspaceTree.initialState,
              installations: { '42': { installationId: 42, account: ACME } },
              folders: trees[orgOf(runId)] ?? {},
            },
          })
        : new Response('not found', { status: 404 }),
    getRun: async () => ({ startIdentity: 'started' }),
    launch: async () => {},
    signal: async (events: readonly EventInput[]) => {
      if (runId.endsWith('workspace')) {
        log.push(...events.map((event) => `${orgOf(runId)} ${event.type}`))
      }

      return {}
    },
  })

  const env = fakeEnv({
    ...TEST_AUTH_ENV,
    AUTH_DB: db,
    GITHUB_WEBHOOK_SECRET: 'hook-secret',
    GIT_ACCESS: fixedGitAccess('github-token'),
    PIERRE_ORG: options.codeStorage === false ? undefined : 'shuttle',
    PIERRE_PRIVATE_KEY: options.codeStorage === false ? undefined : await testKey(),
    // SAFETY: the routes under test only call `getByName` on the binding, and the fake answers it.
    LOOMS_RUN: { getByName: stub } as never,
  })

  fakeCodeStorage(log, mirrors, new Set(options.stuck), options.accessible)

  for (const orgId of Object.keys(trees)) {
    await connectInstallation(db, 42, orgId)
  }

  return { env, db, log, mirrors }
}

function unlink(env: ShuttleEnv, folderId: string, repoId: string, role: Actor['role'] = 'admin') {
  return handleApi({
    env,
    actor: { ...admin, role },
    request: new Request(`https://worker.example.com/workspace/folders/${folderId}/repos`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ repoId }),
    }),
  })
}

/** A delivery from GitHub, signed as GitHub signs it. */
async function deliver(
  env: ShuttleEnv,
  event: string,
  payload: JsonValue,
): Promise<Response | null> {
  const body = JSON.stringify(payload)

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
      headers: { 'x-github-event': event, 'x-hub-signature-256': `sha256=${hex}` },
      body,
    }),
    env,
  )
}

describe('which mirrors are left with no link', () => {
  const glue = linked('org1', 42, 'acme/glue')

  test('one whose repository no folder links any more', () => {
    expect(unlinkedMirrors('org1', ['acme/glue'], [linked('org1', 42, 'acme/tape')])).toEqual([
      'org-org1/acme--glue',
    ])
  })

  test('not one another folder still links, however the name is spelled or was recorded', () => {
    expect(unlinkedMirrors('org1', ['Acme/Glue'], [glue])).toEqual([])

    const old = readRepoRef(legacy(42, 'acme/glue'))

    expect(old?.store).toBeNull()
    expect(unlinkedMirrors('org1', ['acme/glue'], old === null ? [] : [old])).toEqual([])
  })

  test('each once, and only for a name that is a repository', () => {
    expect(unlinkedMirrors('org1', ['acme/glue', 'ACME/glue', 'acme', ''], [])).toEqual([
      'org-org1/acme--glue',
    ])
  })
})

describe('unlinking a repository from a folder', () => {
  test("deletes the organization's mirror when it was the last link, before unlinking", async () => {
    const { env, log, mirrors } = await fakeWorld({
      org1: { f1: { repos: [linked('org1', 42, 'acme/glue'), linked('org1', 42, 'acme/tape')] } },
      org2: { f1: { repos: [linked('org2', 42, 'acme/glue')] } },
    })

    expect((await unlink(env, 'f1', 'github-acme--glue'))?.status).toBe(200)

    expect(log).toEqual(['delete org-org1/acme--glue', 'org1 workspace.repo.unlinked'])
    // The folder's other repository, and the other organization's copy of this one, are kept.
    expect([...mirrors].toSorted()).toEqual(['org-org1/acme--tape', 'org-org2/acme--glue'])
  })

  test('a member may not take the last link away, which would delete what sessions saved', async () => {
    const { env, log, mirrors } = await fakeWorld({
      org1: { f1: { repos: [linked('org1', 42, 'acme/glue')] } },
    })

    const response = await unlink(env, 'f1', 'github-acme--glue', 'member')

    expect(response?.status).toBe(403)
    expect(log).toEqual([])
    expect([...mirrors]).toEqual(['org-org1/acme--glue'])
  })

  test('a member may unlink where nothing is deleted', async () => {
    const elsewhere = await fakeWorld({
      org1: {
        f1: { repos: [linked('org1', 42, 'acme/glue')] },
        f2: { repos: [linked('org1', 42, 'acme/glue')] },
      },
    })

    expect((await unlink(elsewhere.env, 'f1', 'github-acme--glue', 'member'))?.status).toBe(200)
    expect(elsewhere.log).toEqual(['org1 workspace.repo.unlinked'])

    const unmirrored = await fakeWorld(
      { org1: { f1: { repos: [legacy(42, 'acme/glue')] } } },
      { codeStorage: false },
    )

    expect((await unlink(unmirrored.env, 'f1', 'github-acme--glue', 'member'))?.status).toBe(200)
  })

  test('keeps the mirror while another folder links the repository', async () => {
    const { env, log } = await fakeWorld({
      org1: {
        f1: { repos: [linked('org1', 42, 'acme/glue')] },
        f2: { repos: [legacy(42, 'acme/glue')] },
      },
    })

    expect((await unlink(env, 'f1', 'github-acme--glue'))?.status).toBe(200)
    expect(log).toEqual(['org1 workspace.repo.unlinked'])
  })

  test('deletes the mirror an earlier release made for a link that records no store', async () => {
    const { env, log } = await fakeWorld({ org1: { f1: { repos: [legacy(42, 'acme/glue')] } } })

    expect((await unlink(env, 'f1', 'github-acme--glue'))?.status).toBe(200)
    expect(log).toEqual(['delete org-org1/acme--glue', 'org1 workspace.repo.unlinked'])
  })

  test('leaves the link in place when the mirror cannot be deleted, to be tried again', async () => {
    const { env, log, mirrors } = await fakeWorld(
      { org1: { f1: { repos: [linked('org1', 42, 'acme/glue')] } } },
      { stuck: ['org-org1/acme--glue'] },
    )

    const response = await unlink(env, 'f1', 'github-acme--glue')

    expect(response?.status).toBe(502)

    expect(await response?.json()).toMatchObject({
      error:
        'Code Storage could not delete its copy of acme/glue, so nothing was changed. Try again.',
    })

    expect(log).toEqual([])
    expect([...mirrors]).toEqual(['org-org1/acme--glue'])
  })

  test('a mirror that is already gone does not stop the unlink', async () => {
    const { env, log, mirrors } = await fakeWorld({
      org1: { f1: { repos: [linked('org1', 42, 'acme/glue')] } },
    })

    mirrors.clear()

    expect((await unlink(env, 'f1', 'github-acme--glue'))?.status).toBe(200)
    expect(log).toEqual(['org1 workspace.repo.unlinked'])
  })

  test('without Code Storage there is no mirror to delete', async () => {
    const { env, log } = await fakeWorld(
      { org1: { f1: { repos: [legacy(42, 'acme/glue')] } } },
      { codeStorage: false },
    )

    expect((await unlink(env, 'f1', 'github-acme--glue'))?.status).toBe(200)
    expect(log).toEqual(['org1 workspace.repo.unlinked'])
  })
})

describe('a mirror made for a link that was then not written', () => {
  test('is deleted, and one a folder does link is kept', async () => {
    const { env, log, mirrors } = await fakeWorld({
      org1: { f1: { repos: [linked('org1', 42, 'acme/tape')] } },
    })

    mirrors.add('org-org1/acme--glue')

    await deleteMirrorsWithoutLinks(env, 'org1', ['acme/glue', 'acme/tape'])

    expect(log).toEqual(['delete org-org1/acme--glue'])
    expect([...mirrors]).toEqual(['org-org1/acme--tape'])
  })
})

/** Two folders linking acme/glue, one also acme/tape, in each of two organizations. */
const bothOrgs = () => ({
  org1: {
    f1: { repos: [linked('org1', 42, 'acme/glue'), linked('org1', 42, 'acme/tape')] },
    f2: { repos: [linked('org1', 42, 'acme/glue')] },
  },
  org2: { f1: { repos: [linked('org2', 42, 'acme/glue')] } },
})

function disconnect(env: ShuttleEnv) {
  return handleApi({
    env,
    actor: admin,
    request: new Request('https://worker.example.com/github/accounts/42', { method: 'DELETE' }),
  })
}

describe('disconnecting a GitHub account', () => {
  test("deletes the organization's mirror of each repository it unlinks, and no other", async () => {
    const { env, db, log, mirrors } = await fakeWorld(bothOrgs())

    expect((await disconnect(env))?.status).toBe(200)

    expect(log.filter((line) => line.startsWith('delete')).toSorted()).toEqual([
      'delete org-org1/acme--glue',
      'delete org-org1/acme--tape',
    ])

    // The copies go before anything says the repositories are unlinked.
    expect(log.slice(2)).toEqual([
      'org1 workspace.repo.unlinked',
      'org1 workspace.repo.unlinked',
      'org1 workspace.repo.unlinked',
      'org1 workspace.github.disconnected',
    ])

    expect([...mirrors]).toEqual(['org-org2/acme--glue'])
    expect(await installationConnected(db, 42, 'org1')).toBe(false)
  })

  test('changes nothing when a mirror cannot be deleted, so it can be tried again', async () => {
    const { env, db, log } = await fakeWorld(bothOrgs(), { stuck: ['org-org1/acme--tape'] })

    expect((await disconnect(env))?.status).toBe(502)
    expect(log).toEqual(['delete org-org1/acme--glue'])
    expect(await installationConnected(db, 42, 'org1')).toBe(true)
  })
})

describe('the App being uninstalled on GitHub', () => {
  test('deletes the mirrors of every organization that used it', async () => {
    const { env, mirrors } = await fakeWorld(bothOrgs())

    const response = await deliver(env, 'installation', {
      action: 'deleted',
      installation: { id: 42 },
    })

    expect(response?.status).toBe(200)
    expect([...mirrors]).toEqual([])
  })
})

function removed(env: ShuttleEnv, ...fullNames: string[]) {
  return deliver(env, 'installation_repositories', {
    action: 'removed',
    installation: { id: 42 },
    repositories_removed: fullNames.map((fullName) => ({ full_name: fullName })),
  })
}

describe("repositories taken out of the App's access on GitHub", () => {
  test('are unlinked from every folder of every organization, and their mirrors deleted', async () => {
    const { env, db, log, mirrors } = await fakeWorld(bothOrgs())

    expect((await removed(env, 'acme/glue'))?.status).toBe(200)

    expect(log).toEqual([
      'delete org-org1/acme--glue',
      'org1 workspace.repo.unlinked',
      'org1 workspace.repo.unlinked',
      'delete org-org2/acme--glue',
      'org2 workspace.repo.unlinked',
    ])

    // The account is still connected, and the repository it can still access is still linked.
    expect([...mirrors]).toEqual(['org-org1/acme--tape'])
    expect(await installationConnected(db, 42, 'org1')).toBe(true)
  })

  test('a delivery sent again after a failure finishes the job', async () => {
    const world = await fakeWorld(bothOrgs(), { stuck: ['org-org1/acme--glue'] })

    expect((await removed(world.env, 'acme/glue'))?.status).toBe(500)
    // The organization whose mirror would not go keeps its links; the other is done.
    expect(world.log).toEqual(['delete org-org2/acme--glue', 'org2 workspace.repo.unlinked'])

    // Sent again once Code Storage answers.
    fakeCodeStorage(world.log, world.mirrors)

    expect((await removed(world.env, 'acme/glue'))?.status).toBe(200)

    expect(world.log.slice(2)).toEqual([
      'delete org-org1/acme--glue',
      'org1 workspace.repo.unlinked',
      'org1 workspace.repo.unlinked',
      // Nothing of the other organization's was left to delete; its links are unlinked again,
      // which changes nothing.
      'org2 workspace.repo.unlinked',
    ])
  })

  test('a mirror left behind with no link is deleted all the same', async () => {
    const { env, log, mirrors } = await fakeWorld({ org1: { f1: { repos: [] } } })

    mirrors.add('org-org1/acme--glue')

    expect((await removed(env, 'acme/glue'))?.status).toBe(200)
    expect(log).toEqual(['delete org-org1/acme--glue'])
  })

  test('one GitHub says the App can still access is left alone, with its mirror', async () => {
    // A delivery that is late, or sent again after the repository was added back.
    const { env, log, mirrors } = await fakeWorld(bothOrgs(), { accessible: ['Acme/Glue'] })

    expect((await removed(env, 'acme/glue', 'acme/tape'))?.status).toBe(200)

    expect(log).toEqual(['delete org-org1/acme--tape', 'org1 workspace.repo.unlinked'])

    expect([...mirrors].toSorted()).toEqual(['org-org1/acme--glue', 'org-org2/acme--glue'])
  })

  test('nothing is taken away while GitHub cannot be asked, and the delivery fails', async () => {
    const { env, log } = await fakeWorld(bothOrgs(), { accessible: null })

    expect((await removed(env, 'acme/glue'))?.status).toBe(500)
    expect(log).toEqual([])
  })

  test('repositories added to it change nothing', async () => {
    const { env, log } = await fakeWorld(bothOrgs())

    const response = await deliver(env, 'installation_repositories', {
      action: 'added',
      installation: { id: 42 },
      repositories_added: [{ full_name: 'acme/new' }],
    })

    expect(response?.status).toBe(200)
    expect(log).toEqual([])
  })
})
