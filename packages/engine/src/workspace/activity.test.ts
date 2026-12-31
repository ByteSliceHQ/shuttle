import { describe, expect, test } from 'bun:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { z } from 'zod'

import { agent, asAgentTool, asEffectsTool, defineAgent } from '@swirls/looms/agent'
import { approval, gate } from '@swirls/looms/approval'
import { emptyRunState, type EventEnvelope, type JsonValue } from '@swirls/looms/core'
import { createLooms } from '@swirls/looms/runtime'

import type { EngineEnv } from '../env'
import type { LoomsRunStub } from '../looms-stub'
import { codingSession, say, shuttleSession } from '../session/module'
import { fakeEnv } from '../testing/fake-env'
import { STUB_TEAMS } from '../testing/stub-team'
import { createWorkspaceActivityProjector } from './activity'
import {
  deriveActivityFromRunState,
  deriveSessionActivity,
  initialSessionActivityState,
  reduceRecordedEvent,
  reduceSessionActivity,
  type ActivityEvent,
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

/** What a thread's `runtime.thread.started` carries, with the fields these tests do not read. */
function started(threadId: string, kind: string, definitionName: string) {
  return {
    threadId,
    kind,
    definitionName,
    definitionVersion: 'v1',
    input: {},
    parentThreadId: null,
  }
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
      kind: 'shuttle-session',
      definitionName: 'coding',
      definitionVersion: 'v1',
      input: null,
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
        payload: { turn: 1 },
      }),
    ])

    expect(signals).toHaveLength(0)

    const playbook = createWorkspaceActivityProjector(env, 'shuttle-playbook')

    await playbook.project([
      envelope({ type: 'runtime.run.started', seq: 1, ts: 5, payload: {} }),
      envelope({ type: 'agent.turn.started', seq: 2, ts: 10, payload: { turn: 1 } }),
    ])

    expect(signals).toHaveLength(0)

    const projector = createWorkspaceActivityProjector(env, 'session_abc')

    await projector.project([
      launchedEvent(0, 5),
      envelope({
        type: 'agent.turn.started',
        seq: 1,
        ts: 10,
        payload: { turn: 1 },
      }),
      envelope({
        type: 'approval.requested',
        seq: 2,
        ts: 20,
        payload: { approvalId: 'gate_1', title: 'Ship it?', actions: [] },
      }),
    ])

    expect(signals).toHaveLength(1)
    expect(signals[0]?.type).toBe('workspace.session.activity')
    expect(signals[0]?.payload.activity).toBe('needs_input')
    expect(signals[0]?.idempotencyKey).toBe('activity:session_abc:2')
  })

  describe("saving a session's work when it stops", () => {
    const turn = [
      launchedEvent(0, 5),
      envelope({ type: 'agent.turn.started', seq: 1, ts: 10, payload: { turn: 1 } }),
    ]

    const parked = envelope({
      type: 'approval.requested',
      seq: 2,
      ts: 20,
      payload: { approvalId: 'gate_1', title: 'Ship it?', actions: [] },
    })

    /** A session that worked in a person's own sandbox. */
    async function worked(options: {
      readonly own?: () => Promise<void>
      readonly status?: string
      readonly snapshot?: () => Promise<{ snapshot: null; why: 'absent' }>
    }) {
      const own: RecordedSignal[] = []
      const storage = createMemoryStorage()

      await storage.put('shuttle:sandbox-home', 'user:org1:user_1')

      const env = fakeEnv({
        SHUTTLE_WORKSPACE_RUN_ID: 'shuttle-workspace',
        SHUTTLE_WORKSPACE_MODE: 'archil',
        // SAFETY: the projector reaches runs only through these two.
        LOOMS_RUN: {
          getByName: (runId: string) => ({
            status: async () => ({ status: options.status ?? 'running' }),
            signal: async (events: RecordedSignal[]) => {
              if (runId === 'session_abc') {
                await options.own?.()
                own.push(...events)
              }
            },
          }),
        } as never,
        // SAFETY: saving asks a sandbox only for snapshots.
        SANDBOX: { getByName: () => ({ snapshotSession: options.snapshot }) } as never,
      })

      const projector = createWorkspaceActivityProjector(env, 'session_abc', storage)

      await projector.project(turn)

      return { own, projector }
    }

    test('is asked of the session, once it stops', async () => {
      const { own, projector } = await worked({})

      expect(own).toEqual([])

      await projector.project([parked])

      expect(own).toMatchObject([
        {
          type: 'shuttle.work.save_requested',
          payload: { seq: 2 },
          idempotencyKey: 'shuttle-save:2',
        },
      ])
    })

    test('is asked again when the session could not be told', async () => {
      let down = true

      const { own, projector } = await worked({
        own: async () => {
          if (down) {
            throw new Error('the run did not answer')
          }
        },
      })

      expect(projector.project([parked])).rejects.toThrow('the run did not answer')

      await sleep(0)
      down = false
      await projector.project([parked])

      expect(own).toHaveLength(1)
    })

    test('is done from here when the run ended after the events it was given', async () => {
      let saves = 0

      const { own, projector } = await worked({
        status: 'failed',
        own: async () => {
          throw new Error('the run has ended')
        },
        snapshot: async () => {
          saves += 1

          return { snapshot: null, why: 'absent' }
        },
      })

      await projector.project([parked])

      expect(saves).toBe(1)
      expect(own).toEqual([])
    })

    test('is done from here for a run that has ended, and tried again when it fails', async () => {
      let saves = 0

      const { own, projector } = await worked({
        snapshot: async () => {
          saves += 1

          if (saves === 1) {
            throw new Error('the machine is starting')
          }

          return { snapshot: null, why: 'absent' }
        },
      })

      const ended = envelope({
        type: 'runtime.run.cancelled',
        seq: 2,
        ts: Date.now(),
        payload: { reason: 'stopped' },
      })

      const first = await projector.project([ended]).then(
        () => 'done',
        (cause: unknown) => String(cause),
      )

      expect(first).toContain('the machine is starting')

      await projector.project([ended])

      expect(saves).toBe(2)
      expect(own).toEqual([])
    })
  })

  test('settles a conversational lead to idle on agent.turn.settled and keeps parallel workers working', async () => {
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
        payload: started('thr_session', 'shuttle-session', 'coding'),
      }),
      envelope({
        type: 'shuttle.agent.spawned',
        seq: 3,
        ts: 102,
        threadId: 'thr_session',
        payload: { childThreadId: 'thr_lead', agent: 'lead', role: 'lead' },
      }),
      envelope({
        type: 'runtime.thread.started',
        seq: 4,
        ts: 103,
        threadId: 'thr_lead',
        payload: started('thr_lead', 'agent', 'lead'),
      }),
      envelope({
        type: 'runtime.wait.registered',
        seq: 5,
        ts: 104,
        threadId: 'thr_session',
        payload: {
          waitId: 'w_mail',
          on: { type: 'shuttle.user.said' },
          tag: { kind: 'shuttle-mailbox' },
        },
      }),
      envelope({
        type: 'agent.turn.started',
        seq: 6,
        ts: 110,
        threadId: 'thr_lead',
        payload: { turn: 1, messageCount: 1 },
      }),
      envelope({
        type: 'agent.tool_call.requested',
        seq: 7,
        ts: 115,
        threadId: 'thr_lead',
        payload: { turn: 1, toolCall: { id: 'del_1', name: 'delegate', arguments: {} } },
      }),
      envelope({
        type: 'agent.tool_call.requested',
        seq: 8,
        ts: 116,
        threadId: 'thr_lead',
        payload: { turn: 1, toolCall: { id: 'del_2', name: 'delegate', arguments: {} } },
      }),
      envelope({
        type: 'agent.turn.settled',
        seq: 9,
        ts: 117,
        threadId: 'thr_lead',
        payload: { turn: 1 },
      }),
      envelope({
        type: 'agent.spawn.requested',
        seq: 10,
        ts: 118,
        threadId: 'thr_lead',
        payload: {
          toolCallId: 'del_1',
          childThreadId: 'thr_worker_1',
          kind: 'agent',
          definitionName: 'worker',
          input: {},
        },
      }),
      envelope({
        type: 'agent.spawn.requested',
        seq: 11,
        ts: 119,
        threadId: 'thr_lead',
        payload: {
          toolCallId: 'del_2',
          childThreadId: 'thr_worker_2',
          kind: 'agent',
          definitionName: 'worker',
          input: {},
        },
      }),
      envelope({
        type: 'runtime.thread.started',
        seq: 12,
        ts: 120,
        threadId: 'thr_worker_1',
        payload: started('thr_worker_1', 'agent', 'worker'),
      }),
      envelope({
        type: 'runtime.thread.started',
        seq: 13,
        ts: 121,
        threadId: 'thr_worker_2',
        payload: started('thr_worker_2', 'agent', 'worker'),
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
        threadId: 'thr_lead',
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

    // Worker 2 finishes, lead runs its summary turn, and settles without completing its thread.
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
        threadId: 'thr_lead',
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
        threadId: 'thr_lead',
        payload: { turn: 2, messageCount: 4 },
      }),
      envelope({
        type: 'agent.message',
        seq: 19,
        ts: 220,
        threadId: 'thr_lead',
        payload: { turn: 2, message: { role: 'assistant', content: 'All done!' } },
      }),
      envelope({
        type: 'agent.turn.settled',
        seq: 20,
        ts: 225,
        threadId: 'thr_lead',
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

    const lead = defineAgent({
      name: 'lead',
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

    const aside = defineAgent({
      name: 'aside',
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
        agent({ definitions: [lead, workerAgent, aside, reflector] }),
        approval(),
        shuttleSession({ teams: STUB_TEAMS, definitions: [codingSession], env: fakeEnv() }),
      ],
    })

    const foldAll = async (runId: string) => {
      const events = await looms.getEvents(runId)
      const state = events.reduce(reduceRecordedEvent, initialSessionActivityState)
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

      // 1. Lead pauses on ask_user -> 'needs_input'
      await waitUntilActivity(runId, 'needs_input')
      expect(deriveActivityFromRunState(await looms.getRun(runId))).toBe('needs_input')

      // 2. Developer approves -> Lead finishes turn 2 -> settles to 'idle'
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

      // 3. Follow-up task crashes Lead on turn 3 -> surfaces 'error'
      await looms.signal(runId, [
        say({ messageId: 'm_crash', text: 'do step 2', forceKind: 'task' }),
      ])

      await waitUntilActivity(runId, 'error')
      expect(deriveActivityFromRunState(await looms.getRun(runId))).toBe('error')

      // 4. Another message respawns Lead (gen 1) and settles back to 'idle'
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

/** A running session whose lead is idle, with `recorded` messages on the run and `read` read. */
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
      pendingRoute: null,
      lead: { status: 'live', threadId: 'thr_lead', generation: 0 },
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
function spawned(childThreadId: string, role: 'lead' | 'reviewer' | 'aside' | 'helper') {
  return reduceSessionActivity(initialSessionActivityState, {
    seq: 1,
    type: 'shuttle.agent.spawned',
    threadId: 'thr_session',
    payload: { childThreadId, agent: 'engineer', role },
  }).leadThreadId
}

describe('the lead a session started', () => {
  test('is followed from `agent.spawned`, and nobody else takes its place', () => {
    expect(spawned('thr_lead', 'lead')).toBe('thr_lead')
    expect(spawned('thr_reviewer', 'reviewer')).toBe('thr_reviewer')
    expect(spawned('thr_aside', 'aside')).toBeNull()
    expect(spawned('thr_helper', 'helper')).toBeNull()
  })
})

describe('a session sent a message it has not read yet', () => {
  test('is working until the session has read it', () => {
    expect(deriveActivityFromRunState(sessionRun(['m1'], []))).toBe('working')
    expect(deriveActivityFromRunState(sessionRun(['m1'], ['m1']))).toBe('idle')
  })
})

/** A decoded event before it has its place in the log. */
type Unplaced = ActivityEvent extends infer TEvent
  ? TEvent extends ActivityEvent
    ? Omit<TEvent, 'seq'>
    : never
  : never

/** A session whose lead has gone quiet while a helper the session started for it works. */
function helping() {
  const events: readonly Unplaced[] = [
    {
      type: 'runtime.run.started',
      payload: {
        rootThreadId: 'thr_root',
        kind: 'shuttle-session',
        definitionName: 'coding',
        definitionVersion: 'v1',
        input: null,
      },
    },
    {
      type: 'runtime.thread.started',
      threadId: 'thr_root',
      payload: started('thr_root', 'shuttle-session', 'coding'),
    },
    {
      type: 'runtime.wait.registered',
      threadId: 'thr_root',
      payload: {
        waitId: 'wait_mailbox',
        on: { type: 'shuttle.user.said' },
        tag: { kind: 'shuttle-mailbox' },
      },
    },
    {
      type: 'shuttle.agent.spawned',
      threadId: 'thr_root',
      payload: { childThreadId: 'thr_lead', agent: 'engineer', role: 'lead' },
    },
    {
      type: 'runtime.thread.started',
      threadId: 'thr_lead',
      payload: started('thr_lead', 'agent', 'engineer'),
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
      payload: started('thr_helper', 'agent', 'engineer-helper'),
    },
  ]

  return events.reduce(
    (state, event, index) => reduceSessionActivity(state, { seq: index + 1, ...event }),
    initialSessionActivityState,
  )
}

type Ended = 'runtime.thread.completed' | 'runtime.thread.failed' | 'runtime.thread.cancelled'

/** The end of `threadId`'s thread, `how` it ended. */
function threadEnded(how: Ended, threadId: string, seq: number): ActivityEvent {
  const place = { seq, threadId }

  if (how === 'runtime.thread.completed') {
    return { ...place, type: how, payload: { threadId, output: null } }
  }

  if (how === 'runtime.thread.failed') {
    return { ...place, type: how, payload: { threadId, error: 'failed' } }
  }

  return { ...place, type: how, payload: { threadId } }
}

function helperEnded(how: Ended): ActivityEvent {
  return threadEnded(how, 'thr_helper', 20)
}

const REPORTED: ActivityEvent = {
  seq: 21,
  type: 'shuttle.helper.reported',
  threadId: 'thr_root',
  payload: {
    childThreadId: 'thr_helper',
    recruiter: 'thr_lead',
    agent: 'engineer-helper',
    toolCallId: 'call_1',
    status: 'completed',
    messageId: 'helper_report_1',
  },
}

describe('a session whose lead recruited a helper', () => {
  test('is working while the helper works, though its lead has gone quiet', () => {
    expect(deriveSessionActivity(helping())).toBe('working')
  })

  test('is still working from the helper’s end until its report has been passed on', () => {
    for (const type of ['runtime.thread.completed', 'runtime.thread.failed'] as const) {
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
      payload: {
        messageId: 'm1',
        kind: 'stop',
        targetThreadId: null,
        summary: 'stop',
        queued: false,
      },
    })

    expect(deriveSessionActivity(stopped)).toBe('idle')

    const leaderless = reduceSessionActivity(
      ended,
      threadEnded('runtime.thread.completed', 'thr_lead', 21),
    )

    expect(deriveSessionActivity(leaderless)).toBe('idle')

    // A helper that outlives its lead ends with a report that waits for the next lead.
    const outlived = reduceSessionActivity(
      reduceSessionActivity(helping(), threadEnded('runtime.thread.completed', 'thr_lead', 20)),
      threadEnded('runtime.thread.completed', 'thr_helper', 21),
    )

    expect(deriveSessionActivity(outlived)).toBe('idle')
  })
})

describe('a session whose lead was interrupted mid-command', () => {
  const sleepCall = { id: 'call_sleep', name: 'bash', arguments: { command: 'sleep 30' } }

  const interrupted: readonly Unplaced[] = [
    {
      type: 'runtime.thread.started',
      threadId: 'thr_lead',
      payload: started('thr_lead', 'agent', 'engineer'),
    },
    { type: 'agent.turn.started', threadId: 'thr_lead', payload: { turn: 1, messageCount: 1 } },
    {
      type: 'agent.message',
      threadId: 'thr_lead',
      payload: { turn: 1, message: { role: 'assistant', content: '', toolCalls: [sleepCall] } },
    },
    {
      type: 'agent.tool_call.requested',
      threadId: 'thr_lead',
      payload: { turn: 1, toolCall: sleepCall },
    },
    { type: 'agent.turn.settled', threadId: 'thr_lead', payload: { turn: 1 } },
    {
      type: 'agent.steered',
      threadId: 'thr_lead',
      payload: { turn: 1, interrupt: true, message: { role: 'user', content: 'Skip the sleep.' } },
    },
    { type: 'agent.turn.started', threadId: 'thr_lead', payload: { turn: 2, messageCount: 3 } },
    {
      type: 'agent.message',
      threadId: 'thr_lead',
      payload: { turn: 2, message: { role: 'assistant', content: 'Skipped it.' } },
    },
    { type: 'agent.turn.settled', threadId: 'thr_lead', payload: { turn: 2 } },
  ]

  const lateResult: Unplaced = {
    type: 'agent.tool.result',
    threadId: 'thr_lead',
    payload: {
      turn: 1,
      toolCallId: 'call_sleep',
      name: 'bash',
      result: { stdout: '', stderr: '', exitCode: 0 },
      error: null,
    },
  }

  const nextQuestion: readonly Unplaced[] = [
    {
      type: 'agent.steered',
      threadId: 'thr_lead',
      payload: { turn: 2, message: { role: 'user', content: 'Which files are there?' } },
    },
    { type: 'agent.turn.started', threadId: 'thr_lead', payload: { turn: 3, messageCount: 5 } },
    {
      type: 'agent.message',
      threadId: 'thr_lead',
      payload: { turn: 3, message: { role: 'assistant', content: 'Two.' } },
    },
    { type: 'agent.turn.settled', threadId: 'thr_lead', payload: { turn: 3 } },
  ]

  function replay(events: readonly Unplaced[]) {
    return events.reduce(
      (state, event, index) => reduceSessionActivity(state, { seq: index + 1, ...event }),
      initialSessionActivityState,
    )
  }

  test('is idle once the command it skipped finishes after all, and after its next reply', () => {
    expect(deriveSessionActivity(replay([...interrupted, lateResult]))).toBe('idle')

    expect(deriveSessionActivity(replay([...interrupted, lateResult, ...nextQuestion]))).toBe(
      'idle',
    )
  })
})
