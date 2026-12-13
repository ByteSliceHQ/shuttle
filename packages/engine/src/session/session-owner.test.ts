import { describe, expect, test } from 'bun:test'

import { scopedRunId } from '@shuttle/api'
import type { AgentRunState } from '@shuttle/sandbox/agent-runs'
import { userSandboxName } from '@shuttle/sandbox/names'
import type { LlmCompleteArgs } from '@swirls/looms/agent'
import type { JsonValue } from '@swirls/looms/core'

import { resolveLlm } from '../config'
import type { EngineEnv } from '../env'
import { HARNESS_STORAGE_KEY } from '../harness'
import {
  sponsorCredentials,
  type CredentialPort,
  type TurnCredentialRequest,
} from '../ports/credentials'
import { TEAM_STORAGE_KEY } from '../team'
import { fakeEnv } from '../testing/fake-env'
import { memoryStorage } from '../testing/memory-storage'
import { SANDBOX_BINDING_KEY, SANDBOX_PLACEMENT_KEY, sandboxNameForSession } from './bind-sandbox'
import { SESSION_OWNER_STORAGE_KEY, sessionOwner, UNCONFIRMED_RUN_HOLD_MS } from './session-owner'
import { SPONSOR_STORAGE_KEY } from './sponsor'

const ORG = 'orgA0000000000000000000000000000'
const runId = scopedRunId(ORG, 'session_1')
const BOUND = 'folder:f1'
const ALICE = userSandboxName(ORG, 'alice')

/**
 * A host where the organization pays for every agent a person has not connected themselves, and
 * for Shuttle's own loop, which nobody connects.
 */
function paysUnlessConnected(asked: TurnCredentialRequest[] = []): CredentialPort {
  return {
    ownerOf: (request) => {
      asked.push(request)

      return request.sponsorId !== null && request.sponsorConnected.includes(request.harness)
        ? { kind: 'person', userId: request.sponsorId }
        : request.orgId === null
          ? null
          : { kind: 'organization', orgId: request.orgId }
    },
  }
}

/** What a sandbox answers about a run, or that it cannot be asked. */
type SandboxSays = AgentRunState | 'asleep' | 'unreachable'

/** A Daytona deployment whose workspace run says who has connected what. */
function daytona(
  port: CredentialPort | undefined,
  connected: Record<string, readonly string[]> = {},
  runs: ReadonlyMap<string, SandboxSays> = new Map(),
): EngineEnv {
  const workspace = {
    listCredentials: async (userId: string) =>
      (connected[userId] ?? []).map((harness) => ({ harness, updatedAt: 1 })),
    getHarness: async () => ({ harness: 'shuttle' }),
    getTeam: async () => ({ team: null }),
    getVendorModelChoices: async () => ({ choices: {} }),
  }

  const env = fakeEnv({
    SHUTTLE_WORKSPACE_MODE: 'daytona',
    // SAFETY: the code under test calls only the methods this fake workspace run implements.
    LOOMS_RUN: { getByName: () => workspace } as never,
    // SAFETY: the code under test asks a sandbox only for the state of a run, by key, looking.
    SANDBOX: {
      getByName: (name: string) => ({
        agentRunState: async () => {
          throw new Error('asking this way wakes the sandbox')
        },
        peekAgentRunState: async (runKey: string) => {
          const state = runs.get(`${name} ${runKey}`) ?? 'missing'

          if (state === 'unreachable') {
            throw new Error('the provider is not answering')
          }

          return { state }
        },
      }),
    } as never,
  })

  return port === undefined ? env : { ...env, CREDENTIALS: port }
}

function session(values: Record<string, JsonValue>) {
  return memoryStorage(Object.entries(values))
}

/** The fake storage as a whole Durable Object storage, for `resolveLlm`. */
function asDurable(storage: ReturnType<typeof session>): DurableObjectStorage {
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: resolveLlm only gets, puts and lists keys in these tests, which the fake answers.
  return storage as unknown as DurableObjectStorage
}

/** Bob asks while Alice's last Codex turn, whose every attempt failed, is still marked pending. */
function bobAfterAFailedTurn(runs: ReadonlyMap<string, SandboxSays>, startedAt?: number) {
  return {
    env: daytona(undefined, {}, runs),
    storage: session({
      [HARNESS_STORAGE_KEY]: 'codex',
      [SPONSOR_STORAGE_KEY]: 'bob',
      [SESSION_OWNER_STORAGE_KEY]: { sponsorId: 'alice', harness: 'codex', personal: true },
      // Under a key no later turn uses, so nothing else would clear it.
      'shuttle:vendor:codex:thread:t9': {
        pending:
          startedAt === undefined
            ? { runKey: 'run_9', offset: 0 }
            : { runKey: 'run_9', offset: 0, startedAt },
      },
    }),
  }
}

describe('where a session works', () => {
  test("Shuttle's own answer: a session on its own loop works in its sponsor's sandbox", async () => {
    const storage = session({ [HARNESS_STORAGE_KEY]: 'shuttle', [SPONSOR_STORAGE_KEY]: 'alice' })

    expect(await sandboxNameForSession(daytona(undefined), storage, runId, BOUND)).toBe(ALICE)
  })

  test("Shuttle's own loop on a host that pays for it works in the session's sandbox", async () => {
    const asked: TurnCredentialRequest[] = []
    const storage = session({ [HARNESS_STORAGE_KEY]: 'shuttle', [SPONSOR_STORAGE_KEY]: 'alice' })

    const env = daytona(paysUnlessConnected(asked), { alice: ['claude-code'] })

    expect(await sandboxNameForSession(env, storage, runId, BOUND)).toBe(BOUND)

    // The port is asked about the session's harness, Shuttle's own loop.
    expect(asked.map(({ harness, sponsorId }) => ({ harness, sponsorId }))).toEqual([
      { harness: 'shuttle', sponsorId: 'alice' },
    ])
  })

  test('a port that gives Shuttle’s own loop to the person puts it in their sandbox', async () => {
    const storage = session({ [HARNESS_STORAGE_KEY]: 'shuttle', [SPONSOR_STORAGE_KEY]: 'alice' })

    const env = daytona({
      ownerOf: ({ sponsorId }) =>
        sponsorId === null ? null : { kind: 'person', userId: sponsorId },
      apiKeys: async () => null,
    })

    expect(await sandboxNameForSession(env, storage, runId, BOUND)).toBe(ALICE)
  })

  test("the first turn decides before it is placed, from the session's own harness", async () => {
    // The turn has just remembered who asked.
    const storage = session({ [SPONSOR_STORAGE_KEY]: 'alice' })
    const env = daytona(paysUnlessConnected(), { alice: ['claude-code'] })

    const decided = await sessionOwner(env, storage, runId, {
      sponsorId: 'alice',
      harness: 'claude-code',
      owner: { kind: 'person', userId: 'alice' },
    })

    expect(decided).toEqual({ sponsorId: 'alice', harness: 'claude-code', personal: true })
    expect(await sandboxNameForSession(env, storage, runId, BOUND, decided)).toBe(ALICE)
    expect(storage.values.get(SESSION_OWNER_STORAGE_KEY)).toEqual(decided)
  })

  test('turns of agents the conductor delegated to never move the session', async () => {
    // Alice's Claude Code session works in her sandbox. Codex is on the team, paid for by the
    // organization, because she has not connected it.
    const asked: TurnCredentialRequest[] = []
    const env = daytona(paysUnlessConnected(asked), { alice: ['claude-code'] })

    const storage = session({
      [HARNESS_STORAGE_KEY]: 'claude-code',
      [SPONSOR_STORAGE_KEY]: 'alice',
      [SESSION_OWNER_STORAGE_KEY]: { sponsorId: 'alice', harness: 'claude-code', personal: true },
    })

    // Both members working at once, and the tools and effects around them, see one answer.
    const names = await Promise.all([
      sandboxNameForSession(env, storage, runId, BOUND),
      sandboxNameForSession(env, storage, runId, BOUND),
      sessionOwner(env, storage, runId).then((owner) =>
        sandboxNameForSession(env, storage, runId, BOUND, owner),
      ),
    ])

    expect(names).toEqual([ALICE, ALICE, ALICE])
    expect(asked).toEqual([])
  })

  test("someone else's work never runs in a person's sandbox, kept while their agent works", async () => {
    // Alice's Codex turn is still running in her sandbox when Bob asks for something.
    const env = daytona(undefined, {}, new Map([[`${ALICE} run_1`, 'running']]))

    const storage = session({
      [HARNESS_STORAGE_KEY]: 'codex',
      [SPONSOR_STORAGE_KEY]: 'bob',
      [SESSION_OWNER_STORAGE_KEY]: { sponsorId: 'alice', harness: 'codex', personal: true },
      'shuttle:vendor:codex:member': { pending: { runKey: 'run_1', offset: 0 } },
    })

    // The decision stays Alice's, so nothing moves under her agent...
    expect((await sessionOwner(env, storage, runId, undefined, async () => ALICE)).sponsorId).toBe(
      'alice',
    )

    // ...and Bob's tools, setup and publishing run in the bound sandbox, not hers.
    expect(await sandboxNameForSession(env, storage, runId, BOUND)).toBe(BOUND)

    // Nor does work a service asked for.
    await storage.put(SPONSOR_STORAGE_KEY, 'service_engine')

    expect(await sandboxNameForSession(env, storage, runId, BOUND)).toBe(BOUND)
  })

  test('a turn left pending by a run that is gone does not hold the session', async () => {
    // The sandbox has never heard of the run: the pending turn is forgotten.
    const missing = bobAfterAFailedTurn(new Map())

    expect(await sandboxNameForSession(missing.env, missing.storage, runId, BOUND)).toBe(
      userSandboxName(ORG, 'bob'),
    )

    expect(missing.storage.values.get('shuttle:vendor:codex:thread:t9')).toEqual({})

    // The run stopped: it does not count, and stays for a retry to read.
    const exited = bobAfterAFailedTurn(new Map([[`${ALICE} run_9`, 'exited']]))

    expect(await sandboxNameForSession(exited.env, exited.storage, runId, BOUND)).toBe(
      userSandboxName(ORG, 'bob'),
    )
  })

  test('a sandbox that is not running has no agent running, and is not woken to say so', async () => {
    const asleep = bobAfterAFailedTurn(new Map([[`${ALICE} run_9`, 'asleep']]))

    expect(await sandboxNameForSession(asleep.env, asleep.storage, runId, BOUND)).toBe(
      userSandboxName(ORG, 'bob'),
    )

    // The run is not forgotten: the sandbox may come back, and the retried turn with it.
    expect(asleep.storage.values.get('shuttle:vendor:codex:thread:t9')).toEqual({
      pending: { runKey: 'run_9', offset: 0 },
    })
  })

  test('a sandbox that cannot be asked holds the session for a while, then no longer', async () => {
    const unreachable = new Map<string, SandboxSays>([[`${ALICE} run_9`, 'unreachable']])
    const lately = bobAfterAFailedTurn(unreachable, Date.now() - 60 * 1000)

    expect(await sandboxNameForSession(lately.env, lately.storage, runId, BOUND)).toBe(BOUND)

    const long = bobAfterAFailedTurn(unreachable, Date.now() - UNCONFIRMED_RUN_HOLD_MS - 60 * 1000)

    expect(await sandboxNameForSession(long.env, long.storage, runId, BOUND)).toBe(
      userSandboxName(ORG, 'bob'),
    )
  })

  test("changing the session's harness decides again", async () => {
    const env = daytona(paysUnlessConnected(), { alice: ['claude-code'] })

    const storage = session({
      [HARNESS_STORAGE_KEY]: 'shuttle',
      [SPONSOR_STORAGE_KEY]: 'alice',
      [SESSION_OWNER_STORAGE_KEY]: { sponsorId: 'alice', harness: 'claude-code', personal: true },
    })

    expect(await sandboxNameForSession(env, storage, runId, BOUND)).toBe(BOUND)
  })

  test('elsewhere a session works in the sandbox it was bound to, and the port is not asked', async () => {
    const asked: TurnCredentialRequest[] = []
    const storage = session({ [HARNESS_STORAGE_KEY]: 'codex', [SPONSOR_STORAGE_KEY]: 'alice' })

    const env = fakeEnv({
      SHUTTLE_WORKSPACE_MODE: 'container',
      CREDENTIALS: paysUnlessConnected(asked),
    })

    expect(await sandboxNameForSession(env, storage, runId, BOUND)).toBe(BOUND)
    expect(asked).toEqual([])
  })
})

const delegated: LlmCompleteArgs = {
  model: 'vendor:codex',
  agent: { name: 'codex', version: '1' },
  turn: 1,
  input: 'Write the tests',
  instructions: '',
  tools: [],
  messages: [{ role: 'user', content: 'Write the tests' }],
  run: { runId, threadId: 'thr_1', attributes: {}, secrets: {} },
}

const asked: LlmCompleteArgs = {
  ...delegated,
  model: 'any',
  agent: { name: 'conductor', version: '1' },
  messages: [{ role: 'user', content: 'Fix the build', name: 'bob' }],
}

describe("a session's own turn", () => {
  test("for someone else, while a person's agent works in their sandbox, waits", async () => {
    const env = daytona(undefined, {}, new Map([[`${ALICE} run_1`, 'running']]))

    const storage = session({
      [SANDBOX_BINDING_KEY]: { sandboxName: BOUND, repos: [] },
      [HARNESS_STORAGE_KEY]: 'codex',
      [SPONSOR_STORAGE_KEY]: 'alice',
      [SESSION_OWNER_STORAGE_KEY]: { sponsorId: 'alice', harness: 'codex', personal: true },
      'shuttle:vendor:codex:member': { pending: { runKey: 'run_1', offset: 0 } },
    })

    const answered = await resolveLlm(env, sponsorCredentials, asDurable(storage), runId).complete(
      asked,
    )

    expect(answered.message.content).toContain('still working for alice')

    // Bob's refused message changes nothing: the session still works for Alice, in her sandbox,
    // so her work is not moved out from under her agent.
    expect(storage.values.get(SPONSOR_STORAGE_KEY)).toBe('alice')

    expect(storage.values.get(SESSION_OWNER_STORAGE_KEY)).toEqual({
      sponsorId: 'alice',
      harness: 'codex',
      personal: true,
    })

    expect(await sandboxNameForSession(env, storage, runId, BOUND)).toBe(ALICE)
  })

  test("on a person's machine, one that is nobody's does not run on their sign-in", async () => {
    const env = daytona(undefined)

    const storage = session({
      [SANDBOX_BINDING_KEY]: { sandboxName: BOUND, repos: [] },
      [HARNESS_STORAGE_KEY]: 'codex',
      // Nobody has asked for anything, and the session is on Alice's machine.
      [SANDBOX_PLACEMENT_KEY]: { kind: 'local', userId: 'alice', deviceId: 'dev_1' },
    })

    const answered = await resolveLlm(env, sponsorCredentials, asDurable(storage), runId).complete({
      ...asked,
      messages: [{ role: 'user', content: 'Fix the build' }],
    })

    expect(answered.message.content).toContain('Codex is not connected for this session')
  })
})

describe('a turn of an agent the conductor delegated to', () => {
  const TEAM = {
    workers: true,
    codex: true,
    claudeCode: true,
    cursor: false,
    antigravity: false,
    preset: 'none',
  }

  test("does not run in a person's sandbox on anyone else's account", async () => {
    const port = paysUnlessConnected()
    const env = daytona(port, { alice: ['claude-code'] })

    const storage = session({
      [SANDBOX_BINDING_KEY]: { sandboxName: BOUND, repos: [] },
      [HARNESS_STORAGE_KEY]: 'claude-code',
      [SPONSOR_STORAGE_KEY]: 'alice',
      [TEAM_STORAGE_KEY]: TEAM,
      [SESSION_OWNER_STORAGE_KEY]: { sponsorId: 'alice', harness: 'claude-code', personal: true },
    })

    const llm = resolveLlm(env, port, asDurable(storage), runId)
    const answered = await llm.complete(delegated)

    expect(answered.message.content).toContain('Codex is not connected for this session')

    // The session is where it was.
    expect(storage.values.get(SESSION_OWNER_STORAGE_KEY)).toEqual({
      sponsorId: 'alice',
      harness: 'claude-code',
      personal: true,
    })
  })

  test('is refused when the host does not offer its agent', async () => {
    const env = { ...daytona(undefined), HARNESSES: ['claude-code'] as const }

    const storage = session({
      [SANDBOX_BINDING_KEY]: { sandboxName: BOUND, repos: [] },
      [HARNESS_STORAGE_KEY]: 'claude-code',
      [SPONSOR_STORAGE_KEY]: 'alice',
      [TEAM_STORAGE_KEY]: TEAM,
    })

    const llm = resolveLlm(env, sponsorCredentials, asDurable(storage), runId)
    const answered = await llm.complete(delegated)

    expect(answered.message.content).toBe(
      'Codex is not offered here. Pick another agent for this session.',
    )
  })
})
