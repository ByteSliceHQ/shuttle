import { describe, expect, test } from 'bun:test'

import { typeIds, type EventEnvelope } from '@swirls/looms/core'

import { liveLeadThreadId } from './lead'
import { createSessionThread, type SessionState } from './thread'

const thread = createSessionThread()
const ctx = { runId: 'run_1', threadId: 'thr_session', parentThreadId: null, ids: typeIds }

function started(input: { readonly [key: string]: string | number | null }): SessionState {
  return thread.initialState({
    ...ctx,
    definitionName: 'coding',
    definitionVersion: '1',
    input: { goal: 'Build it', lessons: [], playbookVersion: 0, ...input },
  })
}

/** One event of the session's own thread, as its log holds it. */
function recorded(seq: number, type: string, payload: EventEnvelope['payload']): EventEnvelope {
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

describe('the session thread and the agents it started', () => {
  test('follows its lead, whoever answers beside the work, and anyone handed work', () => {
    const state = fold(started({}), [
      recorded(1, 'shuttle.agent.spawned', {
        childThreadId: 'thr_lead',
        agent: 'engineer',
        role: 'lead',
        generation: 0,
        reason: 'initial',
      }),
      recorded(2, 'shuttle.agent.spawned', {
        childThreadId: 'thr_aside',
        agent: 'aside',
        role: 'aside',
        messageId: 'm1',
      }),
      recorded(3, 'shuttle.agent.spawned', {
        childThreadId: 'thr_helper',
        agent: 'engineer-helper',
        role: 'helper',
        toolCallId: 'call_1',
        recruiter: 'thr_lead',
      }),
      recorded(4, 'shuttle.agent.spawned', {
        childThreadId: 'thr_helper',
        agent: 'engineer-helper',
        role: 'helper',
      }),
    ])

    expect(liveLeadThreadId(state.conductor)).toBe('thr_lead')
    expect(state.asides).toEqual(['thr_aside'])
    expect(state.workerThreadIds).toEqual(['thr_helper'])
    expect(state.reviewerSpawned).toBe(false)
  })

  test('takes the lead of a session on a pull request for its reviewer', () => {
    const state = fold(started({}), [
      recorded(1, 'shuttle.agent.spawned', {
        childThreadId: 'thr_reviewer',
        agent: 'reviewer',
        role: 'reviewer',
        generation: 0,
        reason: 'initial',
      }),
    ])

    expect(state.reviewerSpawned).toBe(true)
    expect(liveLeadThreadId(state.conductor)).toBeNull()
  })

  test('still reads a log written before `agent.spawned`', () => {
    const state = fold(started({}), [
      recorded(1, 'shuttle.conductor.spawned', {
        childThreadId: 'thr_conductor',
        generation: 0,
        reason: 'initial',
      }),
      // A narrator answered once and was gone: there is nothing to follow.
      recorded(2, 'shuttle.narrator.spawned', { messageId: 'm1', childThreadId: 'thr_narrator' }),
    ])

    expect(liveLeadThreadId(state.conductor)).toBe('thr_conductor')
    expect(state.asides).toEqual([])
  })
})
