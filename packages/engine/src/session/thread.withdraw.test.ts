import { describe, expect, test } from 'bun:test'

import { z } from 'zod'

import { typeIds, type EventEnvelope } from '@swirls/looms/core'

import { solo } from '../testing/teams'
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

const leadStarted = () =>
  recorded('shuttle.agent.spawned', {
    childThreadId: 'thr_lead',
    agent: 'engineer',
    role: 'lead',
    generation: 0,
    reason: 'initial',
  })

const said = (messageId: string) => recorded('shuttle.user.said', { messageId, text: 'Use zod' })
const withdrew = (messageId: string) => recorded('shuttle.user.withdrew', { messageId })

const Emit = z.object({
  type: z.literal('runtime.emit'),
  event: z.object({ type: z.string(), threadId: z.string().nullish(), payload: z.unknown() }),
})

/** The events of one type `decide` emits for a state. */
function emittedOf(state: SessionState, type: string) {
  return thread
    .effects(state, ctx)
    .flatMap((effect) => {
      const read = Emit.safeParse(effect)

      return read.success ? [read.data.event] : []
    })
    .filter((event) => event.type === type)
}

describe('a message a person takes back', () => {
  test('is dropped while the session still holds it, and never routed', () => {
    const state = fold(started(), [leadStarted(), said('m1'), withdrew('m1')])

    expect(state.pendingMessages).toEqual([])

    expect(emittedOf(state, 'shuttle.message.withdraw.handled')).toMatchObject([
      { payload: { messageId: 'm1', outcome: 'withdrawn' } },
    ])

    expect(emittedOf(state, 'agent.steer.withdraw.requested')).toEqual([])
  })

  test('is dropped from what waits for the next lead', () => {
    const state = fold(started(), [
      said('m1'),
      recorded('shuttle.message.dequeued', {
        messageId: 'm1',
        kind: 'task',
        targetThreadId: null,
        text: 'Use zod',
      }),
      recorded('shuttle.routed', {
        messageId: 'm1',
        kind: 'task',
        targetThreadId: null,
        summary: 'held for the lead',
        queued: true,
      }),
      withdrew('m1'),
    ])

    expect(state.lead.status === 'live' ? ['live'] : state.lead.queued).toEqual([])

    expect(emittedOf(state, 'shuttle.message.withdraw.handled')).toMatchObject([
      { payload: { messageId: 'm1', outcome: 'withdrawn' } },
    ])
  })

  test('is asked back of the agent it waits for once handed on', () => {
    const state = fold(started(), [
      leadStarted(),
      said('m1'),
      recorded('shuttle.message.dequeued', {
        messageId: 'm1',
        kind: 'task',
        targetThreadId: null,
        text: 'Use zod',
      }),
      recorded('shuttle.routed', {
        messageId: 'm1',
        kind: 'task',
        targetThreadId: null,
        summary: 'steered engineer',
        queued: false,
        lead: true,
        steeredThreadId: 'thr_lead',
      }),
      withdrew('m1'),
    ])

    expect(emittedOf(state, 'agent.steer.withdraw.requested')).toMatchObject([
      { threadId: 'thr_lead', payload: { messageId: 'm1' } },
    ])

    expect(emittedOf(state, 'shuttle.message.withdraw.handled')).toMatchObject([
      { payload: { messageId: 'm1', outcome: 'forwarded', threadId: 'thr_lead' } },
    ])

    const handled = fold(state, [
      recorded('shuttle.message.withdraw.handled', {
        messageId: 'm1',
        outcome: 'forwarded',
        threadId: 'thr_lead',
      }),
    ])

    expect(handled.withdrawals).toEqual([])
    expect(emittedOf(handled, 'agent.steer.withdraw.requested')).toEqual([])
  })

  test('taken back while it is handed on, is asked back of where it went', () => {
    const state = fold(started(), [
      leadStarted(),
      said('m1'),
      recorded('shuttle.message.dequeued', {
        messageId: 'm1',
        kind: 'task',
        targetThreadId: null,
        text: 'Use zod',
      }),
      withdrew('m1'),
    ])

    expect(emittedOf(state, 'shuttle.message.withdraw.handled')).toEqual([])

    const routed = fold(state, [
      recorded('shuttle.routed', {
        messageId: 'm1',
        kind: 'task',
        targetThreadId: null,
        summary: 'steered engineer',
        queued: false,
        lead: true,
        steeredThreadId: 'thr_lead',
      }),
    ])

    expect(emittedOf(routed, 'agent.steer.withdraw.requested')).toMatchObject([
      { threadId: 'thr_lead', payload: { messageId: 'm1' } },
    ])
  })

  test('is refused once the agent it was handed to has read it', () => {
    const state = fold(started(), [
      leadStarted(),
      said('m1'),
      recorded('shuttle.message.dequeued', {
        messageId: 'm1',
        kind: 'task',
        targetThreadId: null,
        text: 'Use zod',
      }),
      recorded('shuttle.routed', {
        messageId: 'm1',
        kind: 'task',
        targetThreadId: null,
        summary: 'steered engineer',
        queued: false,
        lead: true,
        steeredThreadId: 'thr_lead',
      }),
      recorded('shuttle.steer.delivered', { messageId: 'm1' }),
      withdrew('m1'),
    ])

    expect(emittedOf(state, 'agent.steer.withdraw.requested')).toEqual([])

    expect(emittedOf(state, 'shuttle.message.withdraw.handled')).toMatchObject([
      { payload: { messageId: 'm1', outcome: 'refused' } },
    ])
  })

  test('is refused when the session never had it', () => {
    const state = fold(started(), [leadStarted(), withdrew('m9')])

    expect(emittedOf(state, 'shuttle.message.withdraw.handled')).toMatchObject([
      { payload: { messageId: 'm9', outcome: 'refused' } },
    ])
  })
})
