import { describe, expect, test } from 'bun:test'

import { scopedRunId } from '@shuttle/api'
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
import { SANDBOX_BINDING_KEY, sandboxNameForSession } from './bind-sandbox'
import { SESSION_OWNER_STORAGE_KEY, sessionOwner } from './session-owner'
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

/** A Daytona deployment whose workspace run says who has connected what. */
function daytona(
  port: CredentialPort | undefined,
  connected: Record<string, readonly string[]> = {},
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
    // SAFETY: the code under test only names sandboxes here; it never calls one.
    SANDBOX: { getByName: () => ({}) } as never,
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
    const storage = session({})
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

  test('a different person asking moves the session, but never under a working agent', async () => {
    const env = daytona(undefined)

    const storage = session({
      [HARNESS_STORAGE_KEY]: 'codex',
      [SPONSOR_STORAGE_KEY]: 'bob',
      [SESSION_OWNER_STORAGE_KEY]: { sponsorId: 'alice', harness: 'codex', personal: true },
      // Alice's Codex turn is still running.
      'shuttle:vendor:codex:member': { pending: { runKey: 'run_1', offset: 0 } },
    })

    expect(await sandboxNameForSession(env, storage, runId, BOUND)).toBe(ALICE)

    await storage.put('shuttle:vendor:codex:member', {})

    expect(await sandboxNameForSession(env, storage, runId, BOUND)).toBe(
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
