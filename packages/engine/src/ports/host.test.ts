import { describe, expect, test } from 'bun:test'

import { fixedGitAccess } from '@shuttle/git/access'
import { gitRemoteStore } from '@shuttle/git/store/git-remote'
import type { EnvironmentPort } from '@shuttle/sandbox/environment'
import type { RepoSnapshotSource } from '@shuttle/sandbox/snapshot-source'
import type { LoomsIds } from '@swirls/looms/core'
import type { Projector } from '@swirls/looms/projectors'

import { fakeEnv } from '../testing/fake-env'
import { neverExpire } from './approvals'
import { sponsorCredentials } from './credentials'
import { projectorsFor, resolveHost } from './host'
import { noIdentity } from './identity'
import { noPeople } from './people'
import { openSessionStart } from './session-start'

describe('a host with its own id format', () => {
  test('keeps it, and a host with none has none', () => {
    const ids: LoomsIds = {
      create: (kind) => `mine_${kind}_${crypto.randomUUID()}`,
      derive: (kind, parts) => `mine_${kind}_${parts.join('_')}`,
    }

    expect(resolveHost({ env: fakeEnv(), ids }).ids).toBe(ids)
    expect(resolveHost({ env: fakeEnv() }).ids).toBeUndefined()
  })
})

describe('a host that replaces nothing', () => {
  test('gets what a standalone Shuttle does for every port', async () => {
    const env = fakeEnv()
    const { env: resolved, ports } = resolveHost({ env })
    const { snapshots, ...rest } = ports

    expect(resolved).toEqual({ ...env, CREDENTIALS: sponsorCredentials })

    // The default snapshot source reads what `env` reaches; there is no other port to compare.
    expect(snapshots).not.toBeNull()

    expect(rest).toEqual({
      identity: noIdentity,
      sessionStart: openSessionStart,
      credentials: sponsorCredentials,
      approvals: neverExpire,
      git: null,
      githubPeople: null,
      store: null,
      environment: null,
      skills: null,
      people: noPeople,
      previews: null,
      llm: null,
    })

    expect(
      await ports.sessionStart.admit({ kind: 'person', orgId: 'org1', acting: null, repos: [] }),
    ).toEqual({ allowed: true })

    expect(
      ports.approvals.expiresAfterMs({
        kind: 'publish-pull-request',
        approvalId: 'pr_publish_1',
        orgId: 'org1',
      }),
    ).toBeNull()

    expect(
      ports.credentials.ownerOf({
        runId: 'o-org1-session_1',
        orgId: 'org1',
        harness: 'codex',
        sponsorId: 'ada',
        sponsorConnected: [],
      }),
    ).toEqual({ kind: 'person', userId: 'ada' })

    expect(await ports.identity.resolve(new Request('https://shuttle.test/'))).toBeNull()
  })
})

describe('a host that replaces a port', () => {
  test('keeps the standalone behaviour of the others', () => {
    const approvals = { expiresAfterMs: () => 60_000 }
    const { ports } = resolveHost({ env: fakeEnv(), ports: { approvals } })

    expect(ports.approvals).toBe(approvals)
    expect(ports.sessionStart).toBe(openSessionStart)
    expect(ports.credentials).toBe(sponsorCredentials)
  })

  test('its Git access is what the engine reads from the environment', () => {
    const git = fixedGitAccess('token')
    const { env, ports } = resolveHost({ env: fakeEnv(), ports: { git } })

    expect(ports.git).toBe(git)
    expect(env.GIT_ACCESS).toBe(git)
  })

  test('its git store and snapshot source are what the engine and sandbox read', () => {
    const store = gitRemoteStore({
      movesBranches: false,
      git: {
        root: '/tmp',
        git: async () => ({ exitCode: 1, stdout: new Uint8Array(), stderr: '' }),
      },
      remote: async () => ({
        url: 'https://git.example.test/r.git',
        headers: {},
        expiresAt: 0,
        writableRefs: [],
      }),
    })

    const snapshots: RepoSnapshotSource = {
      snapshot: async () => ({ baseSha: 'a'.repeat(40), files: [], skipped: 0 }),
    }

    const { env, ports } = resolveHost({ env: fakeEnv(), ports: { store, snapshots } })

    expect(ports.store).toBe(store)
    expect(ports.snapshots).toBe(snapshots)
    expect(env.STORE).toBe(store)
    expect(env.SNAPSHOT_SOURCE).toBe(snapshots)
  })

  test("its environment port is what the engine reads for a session's values", () => {
    const environment: EnvironmentPort = { values: async () => ({}) }
    const { env, ports } = resolveHost({ env: fakeEnv(), ports: { environment } })

    expect(ports.environment).toBe(environment)
    expect(env.ENVIRONMENT).toBe(environment)
    expect(resolveHost({ env: fakeEnv() }).env.ENVIRONMENT).toBeUndefined()
  })
})

/** A projector that does nothing, known by its name. */
const projector = (name: string): Projector => ({
  name,
  version: '1',
  project: () => Promise.resolve(),
})

describe('a host that copies runs’ events somewhere of its own', () => {
  test('has its projectors after Shuttle’s own, for the run it was asked about', () => {
    const asked: string[] = []
    const own = [projector('firehose'), projector('activity')]

    const projectors = projectorsFor(
      {
        env: fakeEnv(),
        projectors: ({ runId }) => {
          asked.push(runId)
          return [projector('stream'), projector('index')]
        },
      },
      'o-org1-session_1',
      own,
    )

    expect(projectors.map((each) => each.name)).toEqual(['firehose', 'activity', 'stream', 'index'])
    expect(asked).toEqual(['o-org1-session_1'])
  })

  test('a host that supplies none has Shuttle’s own and nothing more', () => {
    const own = [projector('firehose')]

    expect(projectorsFor({ env: fakeEnv() }, 'o-org1-session_1', own)).toEqual(own)
  })
})
