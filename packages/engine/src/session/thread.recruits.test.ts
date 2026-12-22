import { describe, expect, test } from 'bun:test'

import { z } from 'zod'

import { typeIds, type EventEnvelope, type JsonValue } from '@swirls/looms/core'

import { solo } from '../testing/teams'
import { MAX_HELPERS } from './helpers'
import { createSessionThread, type SessionState } from './thread'

const thread = createSessionThread({ offered: [solo], defaultTeam: 'solo', reviewTeam: 'solo' })
const ctx = { runId: 'run_1', threadId: 'thr_session', parentThreadId: null, ids: typeIds }

function started(): SessionState {
  return thread.initialState({
    ...ctx,
    definitionName: 'coding',
    definitionVersion: '1',
    input: { goal: 'Build it', lessons: [], playbookVersion: 0 },
  })
}

let seq = 0

/** One event of the session's own thread, as its log holds it. */
function recorded(type: string, payload: EventEnvelope['payload']): EventEnvelope {
  seq += 1

  return {
    id: `evt_${seq}`,
    runId: ctx.runId,
    seq,
    ts: seq,
    type,
    payload,
    threadId: ctx.threadId,
    origin: { type: 'thread', threadId: ctx.threadId },
  }
}

function fold(state: SessionState, events: readonly EventEnvelope[]): SessionState {
  return events.reduce((folded, event) => thread.step(folded, event, ctx), state)
}

function leadStarted(threadId = 'thr_lead', generation = 0): EventEnvelope {
  return recorded('shuttle.agent.spawned', {
    childThreadId: threadId,
    agent: 'engineer',
    role: 'lead',
    generation,
    reason: 'initial',
  })
}

function requested(toolCallId: string, by = 'thr_lead', agent = 'engineer-helper'): EventEnvelope {
  return recorded('shuttle.helper.requested', {
    toolCallId,
    recruiter: by,
    agent,
    task: `Task of ${toolCallId}`,
    input: { text: `Task of ${toolCallId}` },
  })
}

function helperStarted(threadId: string, toolCallId: string, by = 'thr_lead'): EventEnvelope {
  return recorded('shuttle.agent.spawned', {
    childThreadId: threadId,
    agent: 'engineer-helper',
    role: 'helper',
    toolCallId,
    recruiter: by,
  })
}

/** A helper's end as the session's own wait on it wakes the session with it. */
function ended(threadId: string, type: string, payload: { [key: string]: JsonValue }) {
  return recorded('runtime.wait.satisfied', {
    waitId: `wait_${threadId}`,
    tag: { kind: 'shuttle-worker', childThreadId: threadId },
    event: { type, threadId, payload: { threadId, ...payload } },
  })
}

/** The same end, as the session's mailbox wakes it. */
function endedInMailbox(threadId: string, type: string, payload: { [key: string]: JsonValue }) {
  return recorded('runtime.wait.satisfied', {
    waitId: 'wait_mailbox',
    tag: { kind: 'shuttle-mailbox' },
    event: { type, threadId, payload: { threadId, ...payload } },
  })
}

function said(messageId: string, text: string): EventEnvelope {
  return recorded('shuttle.user.said', { messageId, text })
}

/** A message the session read, sorted and passed on: what `decide` did with `messageId`. */
function routed(state: SessionState, messageId: string, text: string): SessionState {
  const heard = fold(state, [
    said(messageId, text),
    recorded('shuttle.message.dequeued', {
      messageId,
      kind: text === 'stop' ? 'stop' : 'task',
      targetThreadId: null,
      text,
    }),
  ])

  return fold(heard, [
    recorded('shuttle.routed', {
      messageId,
      kind: text === 'stop' ? 'stop' : 'task',
      summary: 'routed',
      queued: false,
      lead: text !== 'stop',
    }),
  ])
}

const Emit = z.object({
  type: z.literal('runtime.emit'),
  event: z.object({ type: z.string(), threadId: z.string().nullish(), payload: z.unknown() }),
})

const Spawn = z.object({
  type: z.literal('runtime.spawn'),
  childThreadId: z.string(),
  definitionName: z.string(),
})

const Cancel = z.object({ type: z.literal('runtime.cancel'), threadId: z.string() })

/** The effects of one kind among those `decide` returns for a state. */
function effectsOf<T>(state: SessionState, kind: z.ZodType<T>): T[] {
  return thread.effects(state, ctx).flatMap((effect) => {
    const read = kind.safeParse(effect)

    return read.success ? [read.data] : []
  })
}

/** The events of one type `decide` emits for a state, with whom each is addressed to. */
function emittedOf(state: SessionState, type: string) {
  return effectsOf(state, Emit)
    .map((effect) => effect.event)
    .filter((event) => event.type === type)
}

function spawnedBy(state: SessionState): string[] {
  return effectsOf(state, Spawn).map((effect) => effect.definitionName)
}

function cancelledBy(state: SessionState): string[] {
  return effectsOf(state, Cancel).map((effect) => effect.threadId)
}

describe('a session asked to start a helper', () => {
  test('starts it for its lead, once, however often the request is delivered', () => {
    const asked = fold(started(), [leadStarted(), requested('call_1'), requested('call_1')])

    expect(asked.pendingRecruits).toHaveLength(1)
    expect(spawnedBy(asked)).toEqual(['engineer-helper'])

    const [answer] = emittedOf(asked, 'shuttle.agent.spawned')

    expect(answer?.payload).toMatchObject({
      agent: 'engineer-helper',
      role: 'helper',
      toolCallId: 'call_1',
      recruiter: 'thr_lead',
      output: { status: 'started' },
    })

    const child = effectsOf(asked, Spawn)[0]?.childThreadId

    // Once it has started, the request is settled, and one delivered late starts nothing more.
    const working = fold(asked, [helperStarted(child ?? '', 'call_1'), requested('call_1')])

    expect(working.pendingRecruits).toEqual([])
    expect(working.refusedRecruits ?? []).toEqual([])
    expect(spawnedBy(working)).toEqual([])
    expect(working.helpers?.[child ?? '']).toMatchObject({ task: 'Task of call_1' })
  })

  test('refuses anyone but its lead, and any agent the team does not let the lead start', () => {
    const state = fold(started(), [
      leadStarted(),
      requested('call_1', 'thr_someone_else'),
      requested('call_2', 'thr_lead', 'intruder'),
      // A helper cannot recruit a helper of its own.
      requested('call_3', 'thr_helper'),
    ])

    expect(state.pendingRecruits ?? []).toEqual([])
    expect(spawnedBy(state)).toEqual([])

    expect(emittedOf(state, 'shuttle.helper.refused').map((refused) => refused.payload)).toEqual([
      {
        toolCallId: 'call_1',
        recruiter: 'thr_someone_else',
        agent: 'engineer-helper',
        error: '"engineer-helper" is not an agent you can start in this session.',
      },
      {
        toolCallId: 'call_2',
        recruiter: 'thr_lead',
        agent: 'intruder',
        error: '"intruder" is not an agent you can start in this session.',
      },
      {
        toolCallId: 'call_3',
        recruiter: 'thr_helper',
        agent: 'engineer-helper',
        error: '"engineer-helper" is not an agent you can start in this session.',
      },
    ])

    // Each refusal is said once.
    const told = fold(state, [
      recorded('shuttle.helper.refused', {
        toolCallId: 'call_1',
        recruiter: 'thr_someone_else',
        agent: 'engineer-helper',
        error: 'no',
      }),
    ])

    expect(emittedOf(told, 'shuttle.helper.refused')).toHaveLength(2)
  })

  test('counts the helpers at work and the ones it is about to start toward the most it runs', () => {
    const working = Array.from({ length: MAX_HELPERS - 1 }, (_, index) =>
      helperStarted(`thr_helper_${index}`, `call_${index}`),
    )

    const state = fold(started(), [
      leadStarted(),
      ...working,
      requested('call_last'),
      requested('call_over'),
    ])

    expect(state.pendingRecruits?.map((recruit) => recruit.toolCallId)).toEqual(['call_last'])
    expect(state.refusedRecruits?.map((refused) => refused.toolCallId)).toEqual(['call_over'])

    // One that has ended makes room.
    const room = fold(state, [
      ended('thr_helper_0', 'runtime.thread.completed', { output: { text: 'Done' } }),
      requested('call_again'),
    ])

    expect(room.pendingRecruits?.map((recruit) => recruit.toolCallId)).toEqual([
      'call_last',
      'call_again',
    ])
  })
})

/** A session whose lead has one helper at work. */
function withHelper(): SessionState {
  return fold(started(), [leadStarted(), helperStarted('thr_helper', 'call_1')])
}

describe('a session whose helper has ended', () => {
  test('passes its lead the report once, though it learns of the end twice', () => {
    const done = { output: { output: { text: 'Seven tests' }, consumedSteerMessageIds: [] } }

    const state = fold(withHelper(), [
      ended('thr_helper', 'runtime.thread.completed', done),
      endedInMailbox('thr_helper', 'runtime.thread.completed', done),
    ])

    expect(state.helpers).toEqual({})
    expect(state.workerThreadIds).toEqual([])
    expect(state.pendingReports).toHaveLength(1)

    const [steer] = emittedOf(state, 'agent.steered')

    expect(steer?.threadId).toBe('thr_lead')

    expect(steer?.payload).toMatchObject({
      interrupt: false,
      messageId: 'helper_report_thr_helper',
      message: {
        content: '[Report from Engineer helper: finished]\n\nSeven tests',
        report: true,
      },
    })

    expect(emittedOf(state, 'shuttle.helper.reported').map((event) => event.payload)).toEqual([
      {
        childThreadId: 'thr_helper',
        recruiter: 'thr_lead',
        agent: 'engineer-helper',
        toolCallId: 'call_1',
        status: 'completed',
        messageId: 'helper_report_thr_helper',
        lead: true,
      },
    ])

    // Passed on, it is not passed on again, and the lead owes it an answer.
    const reported = fold(state, [
      recorded('shuttle.helper.reported', {
        childThreadId: 'thr_helper',
        recruiter: 'thr_lead',
        agent: 'engineer-helper',
        toolCallId: 'call_1',
        status: 'completed',
        messageId: 'helper_report_thr_helper',
        lead: true,
      }),
    ])

    expect(reported.pendingReports).toEqual([])
    expect(reported.leadReplyTo).toBe('helper_report_thr_helper')
    expect(emittedOf(reported, 'agent.steered')).toEqual([])
  })

  test('says a helper a person stopped on its own was stopped', () => {
    const state = fold(withHelper(), [
      ended('thr_helper', 'runtime.thread.cancelled', { reason: 'stopped' }),
    ])

    expect(state.pendingReports?.map((report) => report.status)).toEqual(['stopped'])

    expect(emittedOf(state, 'agent.steered')[0]?.payload).toMatchObject({
      message: {
        content:
          '[Report from Engineer helper: stopped by a person before it finished]\n\nDo not start it again unless someone asks.',
      },
    })
  })

  test('keeps the report for the next lead while it has none', () => {
    const leaderless = fold(withHelper(), [
      recorded('runtime.wait.satisfied', {
        waitId: 'wait_lead',
        tag: { kind: 'shuttle-lead', childThreadId: 'thr_lead', generation: 0 },
        event: {
          type: 'runtime.thread.failed',
          threadId: 'thr_lead',
          payload: { threadId: 'thr_lead', error: 'crashed' },
        },
      }),
      ended('thr_helper', 'runtime.thread.failed', { error: 'out of turns' }),
    ])

    // The helper outlived its lead, and nobody is there to read what it ended with.
    expect(leaderless.pendingReports).toHaveLength(1)
    expect(emittedOf(leaderless, 'agent.steered')).toEqual([])
    expect(emittedOf(leaderless, 'shuttle.helper.reported')).toEqual([])

    const again = fold(leaderless, [leadStarted('thr_lead_2', 1)])
    const [steer] = emittedOf(again, 'agent.steered')

    expect(steer?.threadId).toBe('thr_lead_2')

    expect(steer?.payload).toMatchObject({
      message: { content: '[Report from Engineer helper: failed]\n\nout of turns' },
    })

    expect(emittedOf(again, 'shuttle.helper.reported')[0]?.payload).toMatchObject({
      recruiter: 'thr_lead_2',
      status: 'failed',
    })
  })
})

describe('a session stopped while helpers work', () => {
  test('drops what it was asked to start and what it had still to pass on', () => {
    const busy = fold(started(), [
      leadStarted(),
      helperStarted('thr_done', 'call_1'),
      helperStarted('thr_working', 'call_2'),
      ended('thr_done', 'runtime.thread.completed', { output: { text: 'Seven tests' } }),
      requested('call_3'),
    ])

    expect(busy.pendingReports).toHaveLength(1)
    expect(busy.pendingRecruits).toHaveLength(1)

    const stopped = routed(busy, 'm1', 'stop')

    expect(stopped.pendingReports).toEqual([])
    expect(stopped.pendingRecruits).toEqual([])
    expect(spawnedBy(stopped)).toEqual([])
    expect(emittedOf(stopped, 'agent.steered')).toEqual([])

    // The helper still at work ends without a word, however it ends.
    const quiet = fold(stopped, [
      ended('thr_working', 'runtime.thread.completed', { output: { text: 'Nine files' } }),
    ])

    expect(quiet.helpers).toEqual({})
    expect(quiet.pendingReports).toEqual([])
    expect(emittedOf(quiet, 'agent.steered')).toEqual([])

    // A request that was on its way when the stop landed starts nothing.
    const late = fold(quiet, [requested('call_4')])

    expect(late.pendingRecruits).toEqual([])

    expect(emittedOf(late, 'shuttle.helper.refused')[0]?.payload).toMatchObject({
      toolCallId: 'call_4',
      error: 'The session was stopped, so nothing new is started. Wait for a message.',
    })

    // The next message the lead is handed ends the hold.
    const resumed = fold(routed(late, 'm2', 'carry on'), [requested('call_5')])

    expect(resumed.pendingRecruits?.map((recruit) => recruit.toolCallId)).toEqual(['call_5'])
  })

  test('cancels a helper whose start was already under way when the stop landed', () => {
    const asked = fold(started(), [leadStarted(), requested('call_1')])
    const stopped = routed(asked, 'm1', 'stop')

    // Its start had been sent for before the stop dropped the request.
    const behind = fold(stopped, [helperStarted('thr_stray', 'call_1')])

    expect(cancelledBy(behind)).toEqual(['thr_stray'])

    const gone = fold(behind, [
      ended('thr_stray', 'runtime.thread.cancelled', { reason: 'cancelled' }),
    ])

    expect(gone.helpers).toEqual({})
    expect(gone.pendingReports ?? []).toEqual([])
    expect(cancelledBy(gone)).toEqual([])
  })
})

/** A stop from outside the conversation, of one agent's turn or of the whole session. */
function stopRequested(threadId?: string): EventEnvelope {
  return recorded('shuttle.turn.stop.requested', threadId === undefined ? {} : { threadId })
}

/** A session with one helper done and unreported, one at work, and one asked for. */
function midWork(): SessionState {
  return fold(started(), [
    leadStarted(),
    helperStarted('thr_done', 'call_1'),
    helperStarted('thr_working', 'call_2'),
    ended('thr_done', 'runtime.thread.completed', { output: { text: 'Seven tests' } }),
    requested('call_3'),
  ])
}

describe('a session whose lead a person stopped with the stop button', () => {
  test('cancels the helpers at work and passes nothing on', () => {
    const stopped = fold(midWork(), [stopRequested('thr_lead')])

    expect(cancelledBy(stopped)).toEqual(['thr_working'])
    expect(stopped.pendingReports).toEqual([])
    expect(stopped.pendingRecruits).toEqual([])
    expect(spawnedBy(stopped)).toEqual([])
    expect(emittedOf(stopped, 'agent.steered')).toEqual([])

    // However the cancelled helper ends, the lead the person stopped hears nothing of it.
    const quiet = fold(stopped, [
      ended('thr_working', 'runtime.thread.failed', { error: 'Model call failed' }),
    ])

    expect(quiet.helpers).toEqual({})
    expect(quiet.pendingReports).toEqual([])
    expect(emittedOf(quiet, 'agent.steered')).toEqual([])

    // Nothing new is started until the lead is handed a message.
    expect(fold(quiet, [requested('call_4')]).pendingRecruits).toEqual([])

    const resumed = fold(routed(quiet, 'm1', 'carry on'), [requested('call_5')])

    expect(resumed.pendingRecruits?.map((recruit) => recruit.toolCallId)).toEqual(['call_5'])
  })

  test('does the same for a stop of the whole session', () => {
    const stopped = fold(midWork(), [stopRequested()])

    expect(cancelledBy(stopped)).toEqual(['thr_working'])
    expect(stopped.pendingReports).toEqual([])
    expect(stopped.pendingRecruits).toEqual([])
  })

  test('leaves the lead and its other helpers be when the stop was of one helper', () => {
    const before = midWork()
    const stopped = fold(before, [stopRequested('thr_working')])

    expect(stopped).toEqual(before)
    expect(cancelledBy(stopped)).toEqual([])
  })
})

/** Whether `decide` would have the session reflect now. */
function reflects(state: SessionState): boolean {
  return emittedOf(state, 'shuttle.reflection.launched').length > 0
}

/** The lead's answer to `messageId`, as the session's wait on it wakes the session. */
function answered(messageId: string): EventEnvelope {
  return recorded('runtime.wait.satisfied', {
    waitId: `wait_reply_${messageId}`,
    tag: { kind: 'shuttle-lead-reply', messageId },
    event: {
      type: 'shuttle.agent.replied',
      threadId: 'thr_lead',
      payload: { threadId: 'thr_lead', turn: 2, status: 'answered', replyTo: messageId },
    },
  })
}

function reportPassed(): EventEnvelope {
  return recorded('shuttle.helper.reported', {
    childThreadId: 'thr_helper',
    recruiter: 'thr_lead',
    agent: 'engineer-helper',
    toolCallId: 'call_1',
    status: 'completed',
    messageId: 'helper_report_thr_helper',
    lead: true,
  })
}

describe('a session waiting to reflect', () => {
  test('does not while a helper works or its report is unanswered', () => {
    const replied = fold(routed(fold(started(), [leadStarted()]), 'm1', 'add dark mode'), [
      answered('m1'),
    ])

    expect(reflects(replied)).toBe(true)

    const helping = fold(replied, [helperStarted('thr_helper', 'call_1')])

    expect(reflects(helping)).toBe(false)

    const done = fold(helping, [
      ended('thr_helper', 'runtime.thread.completed', { output: { text: 'Seven tests' } }),
    ])

    expect(reflects(done)).toBe(false)

    const passed = fold(done, [reportPassed()])

    expect(reflects(passed)).toBe(false)

    // The person's message was answered before the report came, and that still counts.
    expect(reflects(fold(passed, [answered('helper_report_thr_helper')]))).toBe(true)
  })

  test('does not take an answer to a report for an answer to a person', () => {
    const state = fold(started(), [
      leadStarted(),
      helperStarted('thr_helper', 'call_1'),
      ended('thr_helper', 'runtime.thread.completed', { output: { text: 'Seven tests' } }),
      reportPassed(),
      answered('helper_report_thr_helper'),
    ])

    expect(state.leadReplyTo).toBeNull()
    expect(state.leadReplied).not.toBe(true)
    expect(reflects(state)).toBe(false)
  })
})
