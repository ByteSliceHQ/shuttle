import { describe, expect, test } from 'bun:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { z } from 'zod'

import { agent, asAgentTool, asEffectsTool, defineAgent } from '@swirls/looms/agent'
import { approval, gate } from '@swirls/looms/approval'
import { emptyRunState, type EventEnvelope, type JsonValue } from '@swirls/looms/core'
import { evaluator } from '@swirls/looms/evaluator'
import { createLooms } from '@swirls/looms/runtime'

import { intake } from '../agents/intake'
import type { EngineEnv } from '../env'
import type { LoomsRunStub } from '../looms-stub'
import { codingSession, say, shuttleSession } from '../session/module'
import { fakeEnv } from '../testing/fake-env'
import { createWorkspaceActivityProjector } from './activity'
import {
  deriveActivityFromRunState,
  deriveSessionActivity,
  initialSessionActivityState,
  reduceSessionActivity,
} from './activity-state'

interface RecordedSignal {
  readonly type: string
  readonly payload: {
    readonly runId: string
    readonly activity: string
    readonly at: number
    readonly seq?: number
  }
  readonly idempotencyKey?: string
}

function createTestEnv(signals: RecordedSignal[]): EngineEnv {
  // SAFETY: the projector reaches the Looms run only through `signal`, which this answers; no
  // other method of the stub is called.
  const stub = {
    signal: async (events: RecordedSignal[]) => {
      signals.push(...events)

      return emptyRunState('shuttle-workspace')
    },
  } as LoomsRunStub

  return fakeEnv({
    SHUTTLE_WORKSPACE_RUN_ID: 'shuttle-workspace',
    LOOMS_RUN: { getByName: () => stub },
  })
}

function createMemoryStorage(): DurableObjectStorage {
  const store = new Map<string, JsonValue>()

  // SAFETY: a value is read back as the type it was stored under, and the projector uses only
  // `get` and `put`.
  return {
    get: async <T>(key: string) => store.get(key) as T | undefined,
    put: async (key: string, value: JsonValue) => {
      store.set(key, value)
    },
  } as DurableObjectStorage
}

/** A run event as the log holds it, with the fields these tests do not look at filled in. */
function envelope(
  fields: Pick<EventEnvelope, 'type' | 'seq' | 'ts' | 'payload'> & Partial<EventEnvelope>,
): EventEnvelope {
  return {
    id: `evt_${fields.seq}`,
    runId: 'session_abc',
    threadId: null,
    origin: { type: 'system' },
    ...fields,
  }
}

function launchedEvent(seq = 1, ts = 5): EventEnvelope {
  return envelope({
    type: 'runtime.run.started',
    seq,
    ts,
    payload: {
      rootThreadId: 'thr_session',
      launchedBy: {
        runId: 'shuttle-workspace',
        threadId: 'root',
        effectId: 'launch_session_abc',
        causationId: 'evt_1',
        causationSeq: 3,
      },
    },
  })
}

describe('workspace activity projector', () => {
  test('coalesces a batch and only reports runs the workspace launched', async () => {
    const signals: RecordedSignal[] = []
    const env = createTestEnv(signals)

    const self = createWorkspaceActivityProjector(env, 'shuttle-workspace')

    await self.project([
      envelope({
        type: 'agent.turn.started',
        seq: 1,
        ts: 10,
        payload: {},
      }),
    ])

    expect(signals).toHaveLength(0)

    const playbook = createWorkspaceActivityProjector(env, 'shuttle-playbook')

    await playbook.project([
      envelope({ type: 'runtime.run.started', seq: 1, ts: 5, payload: {} }),
      envelope({ type: 'agent.turn.started', seq: 2, ts: 10, payload: {} }),
    ])

    expect(signals).toHaveLength(0)

    const projector = createWorkspaceActivityProjector(env, 'session_abc')

    await projector.project([
      launchedEvent(0, 5),
      envelope({
        type: 'agent.turn.started',
        seq: 1,
        ts: 10,
        payload: {},
      }),
      envelope({
        type: 'approval.requested',
        seq: 2,
        ts: 20,
        payload: {},
      }),
    ])

    expect(signals).toHaveLength(1)
    expect(signals[0]?.type).toBe('workspace.session.activity')
    expect(signals[0]?.payload.activity).toBe('needs_input')
    expect(signals[0]?.idempotencyKey).toBe('activity:session_abc:2')
  })

  test('settles a conversational conductor to idle on agent.turn.settled and keeps parallel workers working', async () => {
    const signals: RecordedSignal[] = []
    const storage = createMemoryStorage()
    const env = createTestEnv(signals)

    const firstInstance = createWorkspaceActivityProjector(env, 'session_parallel', storage)

    await firstInstance.project([
      launchedEvent(1, 100),
      envelope({
        type: 'runtime.thread.started',
        seq: 2,
        ts: 101,
        threadId: 'thr_session',
        payload: { threadId: 'thr_session', kind: 'shuttle-session', definitionName: 'coding' },
      }),
      envelope({
        type: 'shuttle.agent.spawned',
        seq: 3,
        ts: 102,
        threadId: 'thr_session',
        payload: { childThreadId: 'thr_conductor', agent: 'conductor', role: 'lead' },
      }),
      envelope({
        type: 'runtime.thread.started',
        seq: 4,
        ts: 103,
        threadId: 'thr_conductor',
        payload: { threadId: 'thr_conductor', kind: 'agent', definitionName: 'conductor' },
      }),
      envelope({
        type: 'runtime.wait.registered',
        seq: 5,
        ts: 104,
        threadId: 'thr_session',
        payload: { waitId: 'w_mail', tag: { kind: 'shuttle-mailbox' } },
      }),
      envelope({
        type: 'agent.turn.started',
        seq: 6,
        ts: 110,
        threadId: 'thr_conductor',
        payload: { turn: 1, messageCount: 1 },
      }),
      envelope({
        type: 'agent.tool_call.requested',
        seq: 7,
        ts: 115,
        threadId: 'thr_conductor',
        payload: { turn: 1, toolCall: { id: 'del_1', name: 'delegate', arguments: {} } },
      }),
      envelope({
        type: 'agent.tool_call.requested',
        seq: 8,
        ts: 116,
        threadId: 'thr_conductor',
        payload: { turn: 1, toolCall: { id: 'del_2', name: 'delegate', arguments: {} } },
      }),
      envelope({
        type: 'agent.turn.settled',
        seq: 9,
        ts: 117,
        threadId: 'thr_conductor',
        payload: { turn: 1 },
      }),
      envelope({
        type: 'agent.spawn.requested',
        seq: 10,
        ts: 118,
        threadId: 'thr_conductor',
        payload: { toolCallId: 'del_1', childThreadId: 'thr_worker_1' },
      }),
      envelope({
        type: 'agent.spawn.requested',
        seq: 11,
        ts: 119,
        threadId: 'thr_conductor',
        payload: { toolCallId: 'del_2', childThreadId: 'thr_worker_2' },
      }),
      envelope({
        type: 'runtime.thread.started',
        seq: 12,
        ts: 120,
        threadId: 'thr_worker_1',
        payload: { threadId: 'thr_worker_1', kind: 'agent', definitionName: 'worker' },
      }),
      envelope({
        type: 'runtime.thread.started',
        seq: 13,
        ts: 121,
        threadId: 'thr_worker_2',
        payload: { threadId: 'thr_worker_2', kind: 'agent', definitionName: 'worker' },
      }),
    ])

    expect(signals).toHaveLength(1)
    expect(signals[0]?.payload.activity).toBe('working')

    // Simulate DO hibernation: re-instantiate projector backed by the same storage.
    // Worker 1 finishes, but Worker 2 is still running -> must stay 'working' without false 'idle'!
    const wokenInstance = createWorkspaceActivityProjector(env, 'session_parallel', storage)

    await wokenInstance.project([
      envelope({
        type: 'runtime.thread.completed',
        seq: 14,
        ts: 150,
        threadId: 'thr_worker_1',
        payload: { threadId: 'thr_worker_1', output: { ok: true } },
      }),
      envelope({
        type: 'agent.tool.result',
        seq: 15,
        ts: 151,
        threadId: 'thr_conductor',
        payload: {
          turn: 1,
          toolCallId: 'del_1',
          name: 'delegate',
          result: { ok: true },
          error: null,
        },
      }),
    ])

    // Still working (within 60s heartbeat window), so no redundant signal emitted.
    expect(signals).toHaveLength(1)

    // Worker 2 finishes, conductor runs its summary turn, and settles without completing its thread.
    await wokenInstance.project([
      envelope({
        type: 'runtime.thread.completed',
        seq: 16,
        ts: 200,
        threadId: 'thr_worker_2',
        payload: { threadId: 'thr_worker_2', output: { ok: true } },
      }),
      envelope({
        type: 'agent.tool.result',
        seq: 17,
        ts: 201,
        threadId: 'thr_conductor',
        payload: {
          turn: 1,
          toolCallId: 'del_2',
          name: 'delegate',
          result: { ok: true },
          error: null,
        },
      }),
      envelope({
        type: 'agent.turn.started',
        seq: 18,
        ts: 210,
        threadId: 'thr_conductor',
        payload: { turn: 2, messageCount: 4 },
      }),
      envelope({
        type: 'agent.message',
        seq: 19,
        ts: 220,
        threadId: 'thr_conductor',
        payload: { turn: 2, message: { role: 'assistant', content: 'All done!' } },
      }),
      envelope({
        type: 'agent.turn.settled',
        seq: 20,
        ts: 225,
        threadId: 'thr_conductor',
        payload: { turn: 2 },
      }),
    ])

    expect(signals).toHaveLength(2)

    expect(signals[1]?.payload).toEqual({
      runId: 'session_parallel',
      activity: 'idle',
      at: 220,
      seq: 19,
    })
  })

  test('tracks real Looms session transitions across ask_user, crash error, and recovery', async () => {
    const TextInput = z.object({ text: z.string().optional() })
    let turnNumber = 0

    const workerAgent = defineAgent({
      name: 'worker',
      input: TextInput,
      instructions: 'Work.',
      runTurn: () => ({
        message: { role: 'assistant', content: 'worker complete' },
        done: true,
      }),
    })

    const delegate = asAgentTool({
      name: 'delegate',
      description: 'Delegate to worker',
      input: z.object({ text: z.string() }),
      agent: workerAgent,
    })

    const askUserInput = z.object({ title: z.string() })

    const askUser = asEffectsTool({
      name: 'ask_user',
      description: 'Ask the human',
      input: askUserInput,
      effects: (input) =>
        gate({
          approvalId: 'gate_1',
          title: askUserInput.safeParse(input).data?.title ?? 'Approve?',
          actions: [
            { id: 'approve', label: 'Approve', outcome: 'approve' },
            { id: 'reject', label: 'Reject', outcome: 'reject' },
          ],
        }),
      waitOn: { type: 'approval.decided' },
    })

    const conductor = defineAgent({
      name: 'conductor',
      conversational: true,
      maxTurns: 20,
      input: TextInput,
      instructions: 'Conduct.',
      tools: [delegate, askUser],
      runTurn: () => {
        turnNumber += 1

        if (turnNumber === 1) {
          return {
            message: {
              role: 'assistant',
              content: '',
              toolCalls: [{ id: 'tc_ask', name: 'ask_user', arguments: { title: 'Ship it?' } }],
            },
            toolCalls: [{ id: 'tc_ask', name: 'ask_user', arguments: { title: 'Ship it?' } }],
          }
        }

        if (turnNumber === 2) {
          return {
            message: { role: 'assistant', content: 'Shipped after your answer.' },
            done: true,
          }
        }

        if (turnNumber === 3) {
          throw new Error('rate limit hit')
        }

        return {
          message: { role: 'assistant', content: 'Recovered cleanly.' },
          done: true,
        }
      },
    })

    const narrator = defineAgent({
      name: 'narrator',
      input: TextInput,
      instructions: 'Narrate.',
      runTurn: () => ({ message: { role: 'assistant', content: 'ok' }, done: true }),
    })

    const reflector = defineAgent({
      name: 'reflector',
      input: TextInput,
      instructions: 'Reflect.',
      runTurn: () => ({ message: { role: 'assistant', content: 'ok' }, done: true }),
    })

    const looms = createLooms({
      modules: [
        agent({ definitions: [conductor, workerAgent, narrator, reflector] }),
        evaluator({ definitions: [intake] }),
        approval(),
        shuttleSession({ definitions: [codingSession], env: fakeEnv() }),
      ],
    })

    const foldAll = async (runId: string) => {
      const events = await looms.getEvents(runId)
      const state = events.reduce(reduceSessionActivity, initialSessionActivityState)
      return deriveSessionActivity(state)
    }

    const waitUntilActivity = async (runId: string, expected: string) => {
      for (let i = 0; i < 80; i++) {
        if ((await foldAll(runId)) === expected) {
          return
        }

        await sleep(20)
      }

      throw new Error(`Expected activity "${expected}", got "${await foldAll(runId)}"`)
    }

    try {
      const { runId } = await looms.launch(codingSession, {
        goal: 'Add rate limiting',
        lessons: [],
        playbookVersion: 0,
      })

      // 1. Conductor pauses on ask_user -> 'needs_input'
      await waitUntilActivity(runId, 'needs_input')
      expect(deriveActivityFromRunState(await looms.getRun(runId))).toBe('needs_input')

      // 2. Developer approves -> Conductor finishes turn 2 -> settles to 'idle'
      await looms.signal(runId, [
        {
          type: 'approval.decided',
          payload: {
            approvalId: 'gate_1',
            actionId: 'approve',
            outcome: 'approve',
            payload: { answer: 'Yes' },
          },
        },
      ])

      await waitUntilActivity(runId, 'idle')
      expect(deriveActivityFromRunState(await looms.getRun(runId))).toBe('idle')

      // 3. Follow-up task crashes Conductor on turn 3 -> surfaces 'error'
      await looms.signal(runId, [
        say({ messageId: 'm_crash', text: 'do step 2', forceKind: 'task' }),
      ])

      await waitUntilActivity(runId, 'error')
      expect(deriveActivityFromRunState(await looms.getRun(runId))).toBe('error')

      // 4. Another message respawns Conductor (gen 1) and settles back to 'idle'
      await looms.signal(runId, [
        say({ messageId: 'm_recover', text: 'retry step 2', forceKind: 'task' }),
      ])

      await waitUntilActivity(runId, 'idle')
      expect(deriveActivityFromRunState(await looms.getRun(runId))).toBe('idle')
    } finally {
      await looms.stop()
    }
  })
})

/** A running session whose conductor is idle, with `recorded` messages on the run and `read` read. */
const sessionRun = (recorded: readonly string[], read: readonly string[]) => {
  const root = {
    threadId: 'thr_root',
    kind: 'shuttle-session',
    definitionName: 'coding-session',
    definitionVersion: 'v1',
    parentThreadId: null,
    status: 'waiting',
    input: null,
    output: null,
    error: null,
    state: {
      processedMessageIds: [...read],
      pendingMessages: [],
      activeIntake: null,
      pendingRoute: null,
      conductor: { status: 'live', threadId: 'thr_conductor', generation: 0 },
    },
  } as const

  return {
    ...emptyRunState('run_1'),
    status: 'running',
    rootThreadId: root.threadId,
    threads: { [root.threadId]: root },
    processedIdempotencyKeys: recorded.map((id) => `shuttle-say:${id}`),
  } as const
}

/** The thread the reducer takes for the lead after one spawn event on a new session. */
function spawned(type: string, payload: { childThreadId: string; role?: string }) {
  return reduceSessionActivity(initialSessionActivityState, {
    seq: 1,
    type,
    threadId: 'thr_session',
    payload,
  }).conductorThreadId
}

describe('the lead a session started', () => {
  test('is followed from `agent.spawned`, and nobody else takes its place', () => {
    expect(spawned('shuttle.agent.spawned', { childThreadId: 'thr_lead', role: 'lead' })).toBe(
      'thr_lead',
    )

    expect(
      spawned('shuttle.agent.spawned', { childThreadId: 'thr_reviewer', role: 'reviewer' }),
    ).toBe('thr_reviewer')

    expect(
      spawned('shuttle.agent.spawned', { childThreadId: 'thr_aside', role: 'aside' }),
    ).toBeNull()

    expect(
      spawned('shuttle.agent.spawned', { childThreadId: 'thr_helper', role: 'helper' }),
    ).toBeNull()
  })

  test('is still followed in a log written before `agent.spawned`', () => {
    expect(spawned('shuttle.conductor.spawned', { childThreadId: 'thr_conductor' })).toBe(
      'thr_conductor',
    )
  })
})

describe('a session sent a message it has not read yet', () => {
  test('is working until the session has read it', () => {
    expect(deriveActivityFromRunState(sessionRun(['m1'], []))).toBe('working')
    expect(deriveActivityFromRunState(sessionRun(['m1'], ['m1']))).toBe('idle')
  })
})

/** A session whose lead has gone quiet while a helper the session started for it works. */
function helping() {
  const events: readonly {
    readonly type: string
    readonly threadId?: string
    readonly payload: { readonly [key: string]: string | number | { readonly kind: string } }
  }[] = [
    { type: 'runtime.run.started', payload: { rootThreadId: 'thr_root' } },
    {
      type: 'runtime.thread.started',
      threadId: 'thr_root',
      payload: { threadId: 'thr_root', kind: 'shuttle-session', definitionName: 'coding' },
    },
    {
      type: 'runtime.wait.registered',
      threadId: 'thr_root',
      payload: { waitId: 'wait_mailbox', tag: { kind: 'shuttle-mailbox' } },
    },
    {
      type: 'shuttle.agent.spawned',
      threadId: 'thr_root',
      payload: { childThreadId: 'thr_lead', agent: 'engineer', role: 'lead' },
    },
    {
      type: 'runtime.thread.started',
      threadId: 'thr_lead',
      payload: { threadId: 'thr_lead', kind: 'agent', definitionName: 'engineer' },
    },
    { type: 'agent.turn.started', threadId: 'thr_lead', payload: { turn: 1 } },
    { type: 'agent.turn.settled', threadId: 'thr_lead', payload: { turn: 1 } },
    {
      type: 'shuttle.agent.spawned',
      threadId: 'thr_root',
      payload: {
        childThreadId: 'thr_helper',
        agent: 'engineer-helper',
        role: 'helper',
        toolCallId: 'call_1',
        recruiter: 'thr_lead',
      },
    },
    {
      type: 'runtime.thread.started',
      threadId: 'thr_helper',
      payload: { threadId: 'thr_helper', kind: 'agent', definitionName: 'engineer-helper' },
    },
  ]

  return events.reduce(
    (state, event, index) => reduceSessionActivity(state, { seq: index + 1, ...event }),
    initialSessionActivityState,
  )
}

function helperEnded(type: string) {
  return { seq: 20, type, threadId: 'thr_helper', payload: { threadId: 'thr_helper' } }
}

const REPORTED = {
  seq: 21,
  type: 'shuttle.helper.reported',
  threadId: 'thr_root',
  payload: { childThreadId: 'thr_helper', recruiter: 'thr_lead', messageId: 'helper_report_1' },
}

describe('a session whose lead recruited a helper', () => {
  test('is working while the helper works, though its lead has gone quiet', () => {
    expect(deriveSessionActivity(helping())).toBe('working')
  })

  test('is still working from the helper’s end until its report has been passed on', () => {
    for (const type of ['runtime.thread.completed', 'runtime.thread.failed']) {
      const ended = reduceSessionActivity(helping(), helperEnded(type))

      expect(deriveSessionActivity(ended)).toBe('working')
      expect(deriveSessionActivity(reduceSessionActivity(ended, REPORTED))).toBe('idle')
    }
  })

  test('has nothing left to do once a helper that was stopped has ended', () => {
    const cancelled = reduceSessionActivity(helping(), helperEnded('runtime.thread.cancelled'))

    expect(deriveSessionActivity(cancelled)).toBe('idle')
  })

  test('does not wait on a report a stop dropped, or one no lead is there to read', () => {
    const ended = reduceSessionActivity(helping(), helperEnded('runtime.thread.completed'))

    const stopped = reduceSessionActivity(ended, {
      seq: 21,
      type: 'shuttle.routed',
      threadId: 'thr_root',
      payload: { messageId: 'm1', kind: 'stop', queued: false },
    })

    expect(deriveSessionActivity(stopped)).toBe('idle')

    const leaderless = reduceSessionActivity(ended, {
      seq: 21,
      type: 'runtime.thread.completed',
      threadId: 'thr_lead',
      payload: { threadId: 'thr_lead' },
    })

    expect(deriveSessionActivity(leaderless)).toBe('idle')

    // A helper that outlives its lead ends with a report that waits for the next lead.
    const outlived = reduceSessionActivity(
      reduceSessionActivity(helping(), {
        seq: 20,
        type: 'runtime.thread.completed',
        threadId: 'thr_lead',
        payload: { threadId: 'thr_lead' },
      }),
      { ...helperEnded('runtime.thread.completed'), seq: 21 },
    )

    expect(deriveSessionActivity(outlived)).toBe('idle')
  })
})
