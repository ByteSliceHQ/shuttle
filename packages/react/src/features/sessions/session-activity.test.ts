import { describe, expect, test } from 'bun:test'

import { isSessionUnread } from './seen-sessions'
import {
  initialSessionActivityState,
  reduceSessionActivity,
  resolveFolderIndicator,
  resolveSessionIndicator,
  resolveThreadActivityTone,
  sessionActivity,
  type ActivityEvent,
} from './session-activity'

type Role = 'lead' | 'reviewer' | 'aside' | 'helper' | 'member'

function runStarted(seq: number, rootThreadId: string): ActivityEvent {
  return {
    seq,
    type: 'runtime.run.started',
    payload: {
      rootThreadId,
      kind: 'shuttle-session',
      definitionName: 'coding',
      definitionVersion: '1',
      input: null,
    },
  }
}

/** A lead told something while its turn ran, and the turn's end as Codex's reaches the log. */
const toldMidTurn = (deliveredMessageIds: string[]): ActivityEvent[] => {
  const threadId = 'thr_lead'

  const say = (seq: number, messageId: string): ActivityEvent => ({
    seq,
    type: 'agent.steered',
    threadId,
    payload: { turn: 0, messageId, message: { role: 'user', content: messageId, messageId } },
  })

  return [
    threadStarted(1, threadId, 'agent', 'engineer'),
    say(2, 'msg_1'),
    // Read by the call under way, which the log is told of only as it ends.
    say(3, 'msg_2'),
    { seq: 4, type: 'agent.turn.started', threadId, payload: { turn: 1, messageCount: 2 } },
    {
      seq: 5,
      type: 'agent.message',
      threadId,
      payload: { turn: 1, message: { role: 'assistant', content: 'Both are combined.' } },
    },
    { seq: 6, type: 'agent.turn.settled', threadId, payload: { turn: 1, deliveredMessageIds } },
  ]
}

/** A thread's start. An agent starts with a message to read; the session starts with no sandbox. */
function threadStarted(
  seq: number,
  threadId: string,
  kind: string,
  definitionName: string,
): ActivityEvent {
  return {
    seq,
    type: 'runtime.thread.started',
    threadId,
    payload: {
      threadId,
      kind,
      definitionName,
      definitionVersion: '1',
      input: kind === 'agent' ? 'Start.' : {},
      parentThreadId: null,
    },
  }
}

type ThreadEnding =
  | 'runtime.thread.completed'
  | 'runtime.thread.failed'
  | 'runtime.thread.cancelled'

function threadEnded(seq: number, type: ThreadEnding, threadId: string): ActivityEvent {
  if (type === 'runtime.thread.completed') {
    return { seq, type, threadId, payload: { threadId, output: {} } }
  }

  if (type === 'runtime.thread.failed') {
    return { seq, type, threadId, payload: { threadId, error: 'It broke.' } }
  }

  return { seq, type, threadId, payload: { threadId } }
}

function mailboxWait(seq: number, threadId: string): ActivityEvent {
  return {
    seq,
    type: 'runtime.wait.registered',
    threadId,
    payload: {
      waitId: 'wait_mailbox',
      on: { type: 'shuttle.user.said' },
      tag: { kind: 'shuttle-mailbox' },
    },
  }
}

function agentSpawned(
  seq: number,
  childThreadId: string,
  role: Role,
  recruit?: { readonly toolCallId: string; readonly recruiter: string },
): ActivityEvent {
  return {
    seq,
    type: 'shuttle.agent.spawned',
    threadId: 'thr_root',
    payload: { childThreadId, agent: 'engineer', role, ...recruit },
  }
}

/** The thread the reducer takes for the lead after one spawn event on a new session. */
function spawned(childThreadId: string, role: Role) {
  return reduceSessionActivity(initialSessionActivityState, agentSpawned(1, childThreadId, role))
    .leadThreadId
}

describe('sessionActivity reducer and thread tones', () => {
  test('distinguishes working, delegating, needs_input, error, and idle across threads', () => {
    let state = initialSessionActivityState

    state = reduceSessionActivity(state, runStarted(1, 'thr_root'))

    state = reduceSessionActivity(state, threadStarted(2, 'thr_root', 'shuttle-session', 'coding'))

    state = reduceSessionActivity(state, agentSpawned(3, 'thr_lead', 'lead'))

    state = reduceSessionActivity(state, threadStarted(4, 'thr_lead', 'agent', 'engineer'))

    state = reduceSessionActivity(state, mailboxWait(5, 'thr_root'))

    expect(state.activity).toBe('working')

    expect(
      resolveThreadActivityTone(state, {
        threadId: 'thr_lead',
        kind: 'agent',
        status: 'running',
      }),
    ).toBe('working')

    // The lead delegates to a worker: the lead becomes 'delegating', the worker is 'working'.
    state = reduceSessionActivity(state, {
      seq: 6,
      type: 'agent.turn.started',
      threadId: 'thr_lead',
      payload: { turn: 1, messageCount: 1 },
    })

    state = reduceSessionActivity(state, {
      seq: 7,
      type: 'agent.tool_call.requested',
      threadId: 'thr_lead',
      payload: { turn: 1, toolCall: { id: 'c_del', name: 'delegate', arguments: {} } },
    })

    state = reduceSessionActivity(state, {
      seq: 8,
      type: 'agent.turn.settled',
      threadId: 'thr_lead',
      payload: { turn: 1 },
    })

    state = reduceSessionActivity(state, {
      seq: 9,
      type: 'agent.spawn.requested',
      threadId: 'thr_lead',
      payload: {
        toolCallId: 'c_del',
        childThreadId: 'thr_worker',
        kind: 'agent',
        definitionName: 'worker',
        definitionVersion: '1',
        input: 'Do the part.',
      },
    })

    state = reduceSessionActivity(state, threadStarted(10, 'thr_worker', 'agent', 'worker'))

    expect(state.activity).toBe('working')

    expect(
      resolveThreadActivityTone(state, {
        threadId: 'thr_lead',
        kind: 'agent',
        status: 'waiting',
      }),
    ).toBe('delegating')

    expect(
      resolveThreadActivityTone(state, {
        threadId: 'thr_worker',
        kind: 'agent',
        status: 'running',
      }),
    ).toBe('working')

    // The worker completes and the lead settles its summary turn: both the session and the lead go 'idle'.
    state = reduceSessionActivity(state, threadEnded(11, 'runtime.thread.completed', 'thr_worker'))

    state = reduceSessionActivity(state, {
      seq: 12,
      type: 'agent.tool.result',
      threadId: 'thr_lead',
      payload: { turn: 1, toolCallId: 'c_del', name: 'delegate', result: {}, error: null },
    })

    state = reduceSessionActivity(state, {
      seq: 13,
      type: 'agent.turn.started',
      threadId: 'thr_lead',
      payload: { turn: 2, messageCount: 2 },
    })

    state = reduceSessionActivity(state, {
      seq: 14,
      type: 'agent.message',
      threadId: 'thr_lead',
      payload: { turn: 2, message: { role: 'assistant', content: 'Done' } },
    })

    state = reduceSessionActivity(state, {
      seq: 15,
      type: 'agent.turn.settled',
      threadId: 'thr_lead',
      payload: { turn: 2 },
    })

    expect(state.activity).toBe('idle')

    expect(
      resolveThreadActivityTone(state, {
        threadId: 'thr_root',
        kind: 'shuttle-session',
        status: 'waiting',
      }),
    ).toBe('idle')

    expect(
      resolveThreadActivityTone(state, {
        threadId: 'thr_lead',
        kind: 'agent',
        status: 'running',
      }),
    ).toBe('idle')

    expect(
      resolveThreadActivityTone(state, {
        threadId: 'thr_worker',
        kind: 'agent',
        status: 'completed',
      }),
    ).toBe('completed')
  })

  test('settles legacy turns that end at agent.message without agent.turn.settled', () => {
    let state = initialSessionActivityState

    state = reduceSessionActivity(state, threadStarted(1, 'thr_lead', 'agent', 'engineer'))

    state = reduceSessionActivity(state, {
      seq: 2,
      type: 'agent.turn.started',
      threadId: 'thr_lead',
      payload: { turn: 1, messageCount: 1 },
    })

    expect(state.activity).toBe('working')

    state = reduceSessionActivity(state, {
      seq: 3,
      type: 'agent.message',
      threadId: 'thr_lead',
      payload: { turn: 1, message: { role: 'assistant', content: 'Summary complete.' } },
    })

    state = reduceSessionActivity(state, {
      seq: 4,
      type: 'agent.turn.usage',
      threadId: 'thr_lead',
      payload: { turn: 1, input: 100, output: 50 },
    })

    expect(state.activity).toBe('idle')
  })

  test('is idle once a turn ends that read what it was told while it ran', () => {
    const state = toldMidTurn(['msg_2']).reduce(reduceSessionActivity, initialSessionActivityState)

    expect(state.activity).toBe('idle')
  })

  test('keeps working where a turn ended before it read what it was told', () => {
    const state = toldMidTurn([]).reduce(reduceSessionActivity, initialSessionActivityState)

    expect(state.activity).toBe('working')
  })

  test('is idle after a result comes in for a call an interruption already closed', () => {
    const lead = 'thr_lead'

    const events: ActivityEvent[] = [
      threadStarted(1, lead, 'agent', 'engineer'),
      { seq: 2, type: 'agent.turn.started', threadId: lead, payload: { turn: 1, messageCount: 1 } },
      {
        seq: 3,
        type: 'agent.message',
        threadId: lead,
        payload: {
          turn: 1,
          message: {
            role: 'assistant',
            content: '',
            toolCalls: [{ id: 'call_sleep', name: 'bash', arguments: { command: 'sleep 30' } }],
          },
        },
      },
      {
        seq: 4,
        type: 'agent.tool_call.requested',
        threadId: lead,
        payload: {
          turn: 1,
          toolCall: { id: 'call_sleep', name: 'bash', arguments: { command: 'sleep 30' } },
        },
      },
      { seq: 5, type: 'agent.turn.settled', threadId: lead, payload: { turn: 1 } },
      {
        seq: 6,
        type: 'agent.steered',
        threadId: lead,
        payload: {
          turn: 1,
          interrupt: true,
          message: { role: 'user', content: 'Skip the sleep.' },
        },
      },
      { seq: 7, type: 'agent.turn.started', threadId: lead, payload: { turn: 2, messageCount: 3 } },
      {
        seq: 8,
        type: 'agent.message',
        threadId: lead,
        payload: { turn: 2, message: { role: 'assistant', content: 'Skipped it.' } },
      },
      { seq: 9, type: 'agent.turn.settled', threadId: lead, payload: { turn: 2 } },
      {
        seq: 10,
        type: 'agent.tool.result',
        threadId: lead,
        payload: {
          turn: 1,
          toolCallId: 'call_sleep',
          name: 'bash',
          result: { stdout: '', stderr: '', exitCode: 0 },
          error: null,
        },
      },
    ]

    let state = events.reduce(reduceSessionActivity, initialSessionActivityState)

    expect(state.activity).toBe('idle')

    const nextQuestion: ActivityEvent[] = [
      {
        seq: 11,
        type: 'agent.steered',
        threadId: lead,
        payload: { turn: 2, message: { role: 'user', content: 'Which files are there?' } },
      },
      {
        seq: 12,
        type: 'agent.turn.started',
        threadId: lead,
        payload: { turn: 3, messageCount: 5 },
      },
      {
        seq: 13,
        type: 'agent.message',
        threadId: lead,
        payload: { turn: 3, message: { role: 'assistant', content: 'Two.' } },
      },
      { seq: 14, type: 'agent.turn.settled', threadId: lead, payload: { turn: 3 } },
    ]

    state = nextQuestion.reduce(reduceSessionActivity, state)

    expect(state.activity).toBe('idle')
  })
})

describe('session and folder indicator resolution', () => {
  test('maps session status, activity, and unread completion to distinct tones', () => {
    expect(resolveSessionIndicator({ status: 'requested', activity: 'idle' })).toBe('starting')
    expect(resolveSessionIndicator({ status: 'running', activity: 'working' })).toBe('working')

    expect(resolveSessionIndicator({ status: 'running', activity: 'needs_input' })).toBe(
      'needs_input',
    )

    expect(resolveSessionIndicator({ status: 'running', activity: 'error' })).toBe('failed')
    expect(resolveSessionIndicator({ status: 'failed', activity: 'idle' })).toBe('failed')

    expect(resolveSessionIndicator({ status: 'running', activity: 'idle', unread: true })).toBe(
      'ready',
    )

    expect(resolveSessionIndicator({ status: 'running', activity: 'idle', unread: false })).toBe(
      'idle',
    )

    expect(resolveSessionIndicator({ status: 'completed', activity: 'idle' })).toBe('completed')
    expect(resolveSessionIndicator({ status: 'cancelled', activity: 'idle' })).toBe('cancelled')
  })

  test('prioritizes folder rollup by urgency and stays quiet when all sessions are idle', () => {
    expect(resolveFolderIndicator(['idle', 'completed', 'cancelled'])).toBeNull()

    expect(resolveFolderIndicator(['idle', 'ready', 'working'])).toEqual({
      tone: 'working',
      count: 1,
      label: '1 session working',
    })

    expect(resolveFolderIndicator(['working', 'failed', 'ready'])).toEqual({
      tone: 'failed',
      count: 1,
      label: '1 session failed',
    })

    expect(resolveFolderIndicator(['working', 'needs_input', 'failed', 'needs_input'])).toEqual({
      tone: 'needs_input',
      count: 2,
      label: '2 sessions need input',
    })
  })

  test('follows the lead a session started, in a log written before or after `agent.spawned`', () => {
    expect(spawned('thr_lead', 'lead')).toBe('thr_lead')
    expect(spawned('thr_reviewer', 'reviewer')).toBe('thr_reviewer')

    // Nobody else the session starts takes the lead's place.
    expect(spawned('thr_aside', 'aside')).toBeNull()
    expect(spawned('thr_helper', 'helper')).toBeNull()
  })

  test('computes unread completion against baseline and active route', () => {
    const snapshot = { baselineAt: 1000, seen: { s_seen: 2500 } }

    // Pre-baseline completion is not marked unread.
    expect(isSessionUnread({ runId: 's_old', lastCompletedAt: 900 }, { snapshot })).toBe(false)

    // Post-baseline unseen completion is marked unread.
    expect(isSessionUnread({ runId: 's_new', lastCompletedAt: 1500 }, { snapshot })).toBe(true)

    // Actively open session is never unread.
    expect(
      isSessionUnread(
        { runId: 's_new', lastCompletedAt: 1500 },
        { activeRunId: 's_new', snapshot },
      ),
    ).toBe(false)

    // Already seen after completion is not unread.
    expect(isSessionUnread({ runId: 's_seen', lastCompletedAt: 2000 }, { snapshot })).toBe(false)
  })
})

/** A session whose lead has gone quiet while a helper the session started for it works. */
function helping() {
  const events: readonly ActivityEvent[] = [
    runStarted(1, 'thr_root'),
    threadStarted(2, 'thr_root', 'shuttle-session', 'coding'),
    mailboxWait(3, 'thr_root'),
    agentSpawned(4, 'thr_lead', 'lead'),
    threadStarted(5, 'thr_lead', 'agent', 'engineer'),
    { seq: 6, type: 'agent.turn.started', threadId: 'thr_lead', payload: { turn: 1 } },
    { seq: 7, type: 'agent.turn.settled', threadId: 'thr_lead', payload: { turn: 1 } },
    agentSpawned(8, 'thr_helper', 'helper', { toolCallId: 'call_1', recruiter: 'thr_lead' }),
    threadStarted(9, 'thr_helper', 'agent', 'engineer-helper'),
  ]

  return events.reduce(reduceSessionActivity, initialSessionActivityState)
}

function helperEnded(type: ThreadEnding, seq = 20): ActivityEvent {
  return threadEnded(seq, type, 'thr_helper')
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
    expect(helping().activity).toBe('working')
  })

  test('is still working from the helper’s end until its report has been passed on', () => {
    for (const type of ['runtime.thread.completed', 'runtime.thread.failed'] as const) {
      const ended = reduceSessionActivity(helping(), helperEnded(type))

      expect(ended.activity).toBe('working')
      expect(reduceSessionActivity(ended, REPORTED).activity).toBe('idle')
    }
  })

  test('has nothing left to do once a helper that was stopped has ended', () => {
    const cancelled = reduceSessionActivity(helping(), helperEnded('runtime.thread.cancelled'))

    expect(cancelled.activity).toBe('idle')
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
        summary: 'Stop.',
        queued: false,
      },
    })

    expect(stopped.activity).toBe('idle')

    const leaderless = reduceSessionActivity(
      ended,
      threadEnded(21, 'runtime.thread.completed', 'thr_lead'),
    )

    expect(leaderless.activity).toBe('idle')

    // A helper that outlives its lead ends with a report that waits for the next lead.
    const outlived = reduceSessionActivity(
      reduceSessionActivity(helping(), threadEnded(20, 'runtime.thread.completed', 'thr_lead')),
      helperEnded('runtime.thread.completed', 21),
    )

    expect(outlived.activity).toBe('idle')
  })
})

/** A `shuttle.user.said` as a run's log holds it, before its catalog has read it. */
function saidEnvelope(seq: number, payload: { readonly [key: string]: string }) {
  return {
    id: `evt_${seq}`,
    runId: 'run_test',
    seq,
    ts: 1_000 + seq,
    type: 'shuttle.user.said',
    payload,
    threadId: 'thr_root',
    origin: { type: 'system' as const },
  }
}

describe('the session activity projection', () => {
  test('reads an event its catalog declares, and passes over one whose payload it rejects', () => {
    const said = sessionActivity.reduce(
      initialSessionActivityState,
      saidEnvelope(1, { messageId: 'm1', text: 'Hello' }),
    )

    expect(said.pendingUserMessages).toEqual(['m1'])

    // No message id: not a `shuttle.user.said` the catalog accepts, so nothing is pending.
    const rejected = sessionActivity.reduce(
      initialSessionActivityState,
      saidEnvelope(2, { text: 'Hi' }),
    )

    expect(rejected).toBe(initialSessionActivityState)
  })
})
