import { describe, expect, test } from 'bun:test'

import { z } from 'zod'

import type { AgentPolicy } from '@shuttle/api'
import type { RepoRef } from '@shuttle/core/repo-ref'
import type { EventInput } from '@swirls/looms/core'

import type { EngineEnv } from '../env'
import type { ShuttleHost } from '../ports/host'
import type { ActingFor } from '../ports/identity'
import type { SessionStartRequest } from '../ports/session-start'
import type { SessionAccess } from '../tenancy/access'
import { fakeEnv } from '../testing/fake-env'
import { solo, survey } from '../testing/teams'
import { NO_FOLDER } from '../workspace/scope'
import { HeadlessRequestError, startHeadlessSession, type HeadlessSessionRequest } from './start'

const RequestedTeam = z.object({ team: z.string().optional() })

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

interface Recorded {
  readonly run: string
  readonly signals: EventInput[]
  access: SessionAccess | null
  policy?: AgentPolicy
  harness: string | null
}

/** A Looms namespace that remembers what each run was told. */
function recordingNamespace() {
  const runs = new Map<string, Recorded>()

  const record = (name: string): Recorded => {
    const found = runs.get(name) ?? { run: name, signals: [], access: null, harness: null }

    runs.set(name, found)

    return found
  }

  const stubFor = (name: string) => {
    const recorded = record(name)

    return {
      getRun: async () => ({ startIdentity: { kind: 'x' } }),
      launch: async () => {},
      getAccess: async () => recorded.access,
      setAccess: async (access: SessionAccess) => {
        recorded.access = access
        return access
      },
      initializeAgentPolicy: async (policy: AgentPolicy) => {
        recorded.policy = policy
      },
      setHarness: async (harness: string) => {
        recorded.harness = harness
        return { harness }
      },
      signal: async (events: readonly EventInput[]) => {
        recorded.signals.push(...events)
        return {}
      },
    }
  }

  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: the namespace answers getByName, the only method a start calls on it, and each stub answers the calls a start makes to a run.
  const namespace = { getByName: stubFor } as unknown as EngineEnv['LOOMS_RUN']

  return { namespace, runs }
}

const repo: RepoRef = {
  id: 'r1',
  dir: 'glue',
  label: 'ByteSliceHQ/glue',
  defaultBranch: 'main',
  private: true,
  origin: {
    kind: 'github',
    owner: 'ByteSliceHQ',
    name: 'glue',
    repositoryId: '42',
    installationId: 42,
  },
  store: null,
  hostRef: null,
}

const person: ActingFor = {
  kind: 'person',
  actor: { userId: 'u1', orgId: 'org1', role: 'member', name: 'Ada', email: '' },
}

const organization: ActingFor = { kind: 'organization', orgId: 'org1', service: 'build-host' }

function request(overrides: Partial<HeadlessSessionRequest> = {}): HeadlessSessionRequest {
  return { acting: organization, brief: 'Fix the flaky test', repositories: [repo], ...overrides }
}

describe('a plan given with the start', () => {
  const RequestedPlan = z.object({
    plan: z.array(z.object({ id: z.string(), title: z.string(), status: z.string() })).optional(),
  })

  test('goes to the workspace with the request, and is left out when it is empty', async () => {
    const { namespace, runs } = recordingNamespace()
    const env = fakeEnv({ LOOMS_RUN: namespace })
    const plan = [{ id: 'build', title: 'Build the page', status: 'pending' }] as const

    await startHeadlessSession({ env }, request({ plan }))
    await startHeadlessSession({ env }, request({ plan: [] }))

    const requested = [...runs.values()]
      .flatMap((run) => run.signals)
      .filter((signal) => signal.type === 'workspace.session.requested')
      .map((signal) => RequestedPlan.parse(signal.payload).plan)

    expect(requested).toEqual([[...plan], undefined])
  })

  test('is refused whole when a step breaks a rule, before anything is started', async () => {
    const { namespace, runs } = recordingNamespace()
    const env = fakeEnv({ LOOMS_RUN: namespace })
    const step = { id: 'build', title: 'Build the page', status: 'pending' } as const

    const refused = await rejection(
      startHeadlessSession({ env }, request({ plan: [step, { ...step, title: 'Again' }] })),
    )

    expect(refused).toBeInstanceOf(HeadlessRequestError)
    expect(refused.message).toContain('Two items')
    expect(runs.size).toBe(0)
  })
})

describe('starting again with the same idempotency key', () => {
  const other: ActingFor = {
    kind: 'person',
    actor: { userId: 'u2', orgId: 'org1', role: 'member', name: 'Grace', email: '' },
  }

  test('returns the same session and leaves its harness as it was', async () => {
    const { namespace, runs } = recordingNamespace()
    const env = fakeEnv({ LOOMS_RUN: namespace })

    const first = await startHeadlessSession(
      { env },
      request({ acting: person, idempotencyKey: 'wi-7', harness: 'claude-code' }),
    )

    const again = await startHeadlessSession(
      { env },
      request({ acting: person, idempotencyKey: 'wi-7', harness: 'codex' }),
    )

    expect(again.runId).toBe(first.runId)
    expect(runs.get(first.runId)?.harness).toBe('claude-code')
  })

  test('asks the host once, however often the start is repeated', async () => {
    const { namespace } = recordingNamespace()
    let asked = 0

    const host: ShuttleHost = {
      env: fakeEnv({ LOOMS_RUN: namespace }),
      ports: {
        sessionStart: {
          admit: async () => {
            asked += 1
            return { allowed: true }
          },
        },
      },
    }

    await startHeadlessSession(host, request({ idempotencyKey: 'wi-7' }))
    await startHeadlessSession(host, request({ idempotencyKey: 'wi-7' }))

    expect(asked).toBe(1)
  })

  test("refuses a key that names another person's session, and changes nothing on it", async () => {
    const { namespace, runs } = recordingNamespace()
    const env = fakeEnv({ LOOMS_RUN: namespace })

    const { runId } = await startHeadlessSession(
      { env },
      request({ acting: person, idempotencyKey: 'wi-7' }),
    )

    const refused = await rejection(
      startHeadlessSession({ env }, request({ acting: other, idempotencyKey: 'wi-7' })),
    )

    expect(refused).toBeInstanceOf(HeadlessRequestError)

    expect(runs.get(runId)?.access).toEqual({
      ownerId: 'u1',
      memberIds: [],
      visibility: 'private',
    })
  })

  test("refuses an organization's key for a person's session", async () => {
    const { namespace } = recordingNamespace()
    const env = fakeEnv({ LOOMS_RUN: namespace })

    await startHeadlessSession({ env }, request({ acting: person, idempotencyKey: 'wi-7' }))

    const refused = await rejection(
      startHeadlessSession({ env }, request({ acting: organization, idempotencyKey: 'wi-7' })),
    )

    expect(refused).toBeInstanceOf(HeadlessRequestError)
  })
})

describe('startHeadlessSession', () => {
  test('requests a session with no folder, carrying the host metadata', async () => {
    const { namespace, runs } = recordingNamespace()
    const env = fakeEnv({ LOOMS_RUN: namespace })

    const { runId } = await startHeadlessSession(
      { env },
      request({ metadata: { workItem: 'WI-7' }, idempotencyKey: 'wi-7' }),
    )

    expect(runId).toBe('o-org1-session_wi-7')

    const requested = [...runs.values()]
      .flatMap((run) => run.signals)
      .find((event) => event.type === 'workspace.session.requested')

    expect(requested?.payload).toMatchObject({
      runId,
      folderId: NO_FOLDER,
      goal: 'Fix the flaky test',
      hostMetadata: { workItem: 'WI-7' },
      repos: [{ id: 'r1', dir: 'glue', origin: { owner: 'ByteSliceHQ', installationId: 42 } }],
    })
  })

  test('base shas travel with the request, as metadata does', async () => {
    const { namespace, runs } = recordingNamespace()
    const env = fakeEnv({ LOOMS_RUN: namespace })
    const sha = 'a'.repeat(40)

    await startHeadlessSession({ env }, request({ baseShas: { r1: sha } }))

    const requested = [...runs.values()]
      .flatMap((run) => run.signals)
      .find((event) => event.type === 'workspace.session.requested')

    expect(requested?.payload).toMatchObject({ baseShas: { r1: sha } })
  })

  test("an organization's session is open to it; a person's is private to them", async () => {
    const { namespace, runs } = recordingNamespace()
    const env = fakeEnv({ LOOMS_RUN: namespace })

    const shared = await startHeadlessSession({ env }, request())
    const own = await startHeadlessSession({ env }, request({ acting: person }))

    expect(runs.get(shared.runId)?.access).toEqual({
      ownerId: null,
      memberIds: [],
      visibility: 'public',
    })

    expect(runs.get(own.runId)?.access).toEqual({
      ownerId: 'u1',
      memberIds: [],
      visibility: 'private',
    })
  })

  test('a refusal from the host creates nothing', async () => {
    const { namespace, runs } = recordingNamespace()
    const env = fakeEnv({ LOOMS_RUN: namespace })

    const error = await rejection(
      startHeadlessSession(
        {
          env,
          ports: {
            sessionStart: { admit: async () => ({ allowed: false, reason: 'plan limit' }) },
          },
        },
        request(),
      ),
    )

    expect(error).toMatchObject({ reason: 'plan limit' })
    expect(runs.size).toBe(0)
  })

  test('the host is asked first, with the metadata it gave', async () => {
    const { namespace } = recordingNamespace()
    const asked: SessionStartRequest[] = []

    await startHeadlessSession(
      {
        env: fakeEnv({ LOOMS_RUN: namespace }),
        ports: {
          sessionStart: {
            admit: async (start) => {
              asked.push(start)
              return { allowed: true }
            },
          },
        },
      },
      request({ metadata: { threadId: 't1' } }),
    )

    expect(asked).toEqual([
      {
        kind: 'host',
        orgId: 'org1',
        acting: organization,
        repos: ['r1'],
        metadata: { threadId: 't1' },
      },
    ])
  })

  test('a harness the host does not offer is refused before anything starts', async () => {
    const { namespace, runs } = recordingNamespace()
    const env = fakeEnv({ LOOMS_RUN: namespace })

    const error = await rejection(
      startHeadlessSession({ env, harnesses: ['claude-code'] }, request({ harness: 'codex' })),
    )

    expect(error.message).toContain('not offered')
    expect(runs.size).toBe(0)
  })

  test('a protected host launch requires native execution and a retry cannot change its policy', async () => {
    const { namespace, runs } = recordingNamespace()
    const env = fakeEnv({ LOOMS_RUN: namespace })
    const initialPolicy = { mode: 'plan', workerTurns: 5 } as const

    const error = await rejection(
      startHeadlessSession({ env }, request({ harness: 'codex', initialPolicy })),
    )

    expect(error.message).toContain('Shuttle harness')

    const { runId } = await startHeadlessSession(
      { env },
      request({ harness: 'shuttle', initialPolicy, idempotencyKey: 'plan' }),
    )

    await startHeadlessSession(
      { env },
      request({
        harness: 'shuttle',
        initialPolicy: { mode: 'build', workerTurns: null },
        idempotencyKey: 'plan',
      }),
    )

    expect(runs.get(runId)?.policy).toEqual(initialPolicy)
  })

  test('the session runs on the harness the host chose, set before it is requested', async () => {
    const { namespace, runs } = recordingNamespace()

    const { runId } = await startHeadlessSession(
      { env: fakeEnv({ LOOMS_RUN: namespace }) },
      request({ harness: 'claude-code' }),
    )

    expect(runs.get(runId)?.harness).toBe('claude-code')
    expect(runs.get(runId)?.signals).toEqual([])
  })

  test('without a harness the session keeps the default', async () => {
    const { namespace, runs } = recordingNamespace()

    const { runId } = await startHeadlessSession(
      { env: fakeEnv({ LOOMS_RUN: namespace }) },
      request(),
    )

    expect(runs.get(runId)?.harness).toBeNull()
  })

  test('rejects a request that cannot be a session', async () => {
    const { namespace } = recordingNamespace()
    const host = { env: fakeEnv({ LOOMS_RUN: namespace }) }

    for (const bad of [
      request({ brief: '   ' }),
      request({ repositories: [] }),
      request({ repositories: [{ ...repo, dir: 'Not/A/Dir' }] }),
      request({ repositories: [repo, { ...repo, id: 'r2' }] }),
      request({ repositories: [repo, { ...repo, dir: 'other' }] }),
      request({
        repositories: Array.from({ length: 21 }, (_, i) => ({
          ...repo,
          id: `r${i}`,
          dir: `d${i}`,
        })),
      }),
      request({ baseShas: { nope: 'a'.repeat(40) } }),
      request({ baseShas: { r1: 'main' } }),
      request({ idempotencyKey: 'has space' }),
      request({ metadata: { key: 'x'.repeat(3000) } }),
      // SAFETY: deliberately not a harness, to see it refused.
      request({ harness: 'not-a-harness' as 'claude-code' }),
    ]) {
      expect(await rejection(startHeadlessSession(host, bad))).toBeInstanceOf(HeadlessRequestError)
    }
  })

  test('rejects an environment or a branch prefix the session could not be given', async () => {
    const { namespace, runs } = recordingNamespace()
    const host = { env: fakeEnv({ LOOMS_RUN: namespace }) }
    const environment = { scope: null, setup: [], env: [] }

    const refusals: [HeadlessSessionRequest, string][] = [
      [
        request({ environment: { ...environment, setup: [{ repo: 'r2', command: 'make' }] } }),
        'the setup for "r2" names no repository of this request',
      ],
      [
        request({
          environment: {
            ...environment,
            setup: [
              { repo: 'r1', command: 'make' },
              { repo: 'r1', command: 'make again' },
            ],
          },
        }),
        '"r1" has more than one setup command',
      ],
      [
        request({ environment: { ...environment, setup: [{ repo: 'r1', command: '  ' }] } }),
        'a setup command is 1 to 4000 characters (the one for "r1" is not)',
      ],
      [
        request({ environment: { ...environment, env: ['NPM_TOKEN', 'not.a.name'] } }),
        '"not.a.name" is not an environment variable name',
      ],
      [
        request({
          environment: { ...environment, env: Array.from({ length: 51 }, (_, i) => `N${i}`) },
        }),
        'an environment names at most 50 variables',
      ],
      [
        request({ changeBranches: { prefix: 'Changes/x' } }),
        '"Changes/x" cannot begin a branch name',
      ],
      [
        request({ changeBranches: { prefix: 'changes//x' } }),
        '"changes//x" cannot begin a branch name',
      ],
      [
        request({ changeBranches: { prefix: 'changes/' } }),
        '"changes/" cannot begin a branch name',
      ],
    ]

    for (const [bad, reason] of refusals) {
      const refused = await rejection(startHeadlessSession(host, bad))

      expect(refused).toBeInstanceOf(HeadlessRequestError)
      expect(refused.message).toBe(reason)
    }

    expect([...runs.values()].flatMap((run) => run.signals)).toEqual([])
  })

  test('the environment and the branch prefix travel with the request, names and commands only', async () => {
    const { namespace, runs } = recordingNamespace()
    const env = fakeEnv({ LOOMS_RUN: namespace })

    const environment = {
      scope: 'team-1',
      setup: [{ repo: 'r1', command: 'bun install' }],
      env: ['NPM_TOKEN'],
    }

    await startHeadlessSession(
      { env },
      request({ environment, changeBranches: { prefix: 'changes/t1-s1' } }),
    )

    const requested = [...runs.values()]
      .flatMap((run) => run.signals)
      .find((event) => event.type === 'workspace.session.requested')

    expect(requested?.payload).toMatchObject({
      environment,
      changeBranches: { prefix: 'changes/t1-s1' },
    })
  })
})

describe('a start that names a team', () => {
  test('is refused a team the host does not offer, and starts nothing', async () => {
    const { namespace, runs } = recordingNamespace()
    const env = fakeEnv({ LOOMS_RUN: namespace })

    // A host that declares no teams offers Shuttle's own, and not one called solo.
    const refused = await rejection(startHeadlessSession({ env }, request({ team: 'solo' })))

    expect(refused).toBeInstanceOf(HeadlessRequestError)
    expect(refused.message).toBe('"solo" is not a team this host offers')
    expect([...runs.values()].flatMap((run) => run.signals)).toEqual([])
  })

  test('carries a team the host offers to the session it requests', async () => {
    const { namespace, runs } = recordingNamespace()
    const env = fakeEnv({ LOOMS_RUN: namespace })
    const host = { env, teams: [survey, solo] }

    await startHeadlessSession(host, request({ team: 'solo' }))
    await startHeadlessSession(host, request())

    const asked = [...runs.values()]
      .flatMap((run) => run.signals)
      .filter((event) => event.type === 'workspace.session.requested')
      .map((event) => RequestedTeam.parse(event.payload).team)

    expect(asked).toEqual(['solo', undefined])
  })
})
