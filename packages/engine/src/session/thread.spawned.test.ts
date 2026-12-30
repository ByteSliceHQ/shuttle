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

    expect(liveLeadThreadId(state.lead)).toBe('thr_lead')
    expect(state.asides).toEqual(['thr_aside'])
    expect(state.workerThreadIds).toEqual(['thr_helper'])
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

    expect(liveLeadThreadId(state.lead)).toBe('thr_reviewer')
  })

  describe('in a session on a pull request that was open before its reviewer led it', () => {
    const pull = { fullName: 'acme/glue', number: 8, headSha: 'aaa', baseSha: 'bbb' }

    // As it was saved: the reviewer beside a lead that never started.
    const saved: SessionState = {
      ...thread.initialState({
        ...ctx,
        definitionName: 'review',
        definitionVersion: '1',
        input: { goal: 'Review it', lessons: [], playbookVersion: 0, pull },
      }),
      sandboxBound: true,
      reviewerThreadId: 'thr_old_reviewer',
    }

    const spawnedAgents = (state: SessionState) =>
      thread
        .effects(state, ctx)
        .flatMap((effect) => (effect.type === 'runtime.spawn' ? [effect] : []))

    test('takes that reviewer for its lead, and starts no other', () => {
      const state = fold(saved, [recorded(1, 'shuttle.setup.ran', { reports: [] })])

      expect(liveLeadThreadId(state.lead)).toBe('thr_old_reviewer')
      expect(spawnedAgents(state)).toEqual([])
    })

    test('hands it the messages that waited for a lead, each once', () => {
      const waiting = { messageId: 'm1', text: 'Look at the tests too' }

      const state = fold(
        { ...saved, lead: { status: 'starting', generation: 0, queued: [waiting] } },
        [recorded(1, 'shuttle.setup.ran', { reports: [] })],
      )

      expect(spawnedAgents(state)).toEqual([])
      expect(state.leadReplyTo).toBe('m1')
      expect(state.steered).toEqual([{ messageId: 'm1', threadId: 'thr_old_reviewer' }])

      const later = fold(state, [recorded(2, 'shuttle.setup.ran', { reports: [] })])

      for (const decided of [state, later]) {
        const handed = JSON.stringify(thread.effects(decided, ctx))

        expect(handed).toContain('Look at the tests too')
        expect(handed.split('steer_held_m1')).toHaveLength(2)
      }
    })
  })
})

describe('a message sent while the session has no lead', () => {
  test('is held for the next lead', () => {
    const state = fold(started({}), [
      recorded(1, 'shuttle.user.said', { messageId: 'm1', text: 'Use zod' }),
      recorded(2, 'shuttle.message.dequeued', {
        messageId: 'm1',
        kind: 'task',
        targetThreadId: null,
        text: 'Use zod',
      }),
      recorded(3, 'shuttle.routed', {
        messageId: 'm1',
        kind: 'task',
        targetThreadId: null,
        summary: 'held for the lead',
        queued: true,
      }),
    ])

    expect(state.lead.status).toBe('starting')

    expect(state.lead.status === 'live' ? [] : state.lead.queued).toMatchObject([
      { messageId: 'm1', text: 'Use zod' },
    ])
  })
})

/** The session's plan as its log records a write to it. */
function plan(
  seq: number,
  source: 'host' | 'agent',
  items: readonly { readonly id: string; readonly title: string; readonly status: string }[],
): EventEnvelope {
  return recorded(seq, 'shuttle.plan.updated', {
    items: items.map((item) => ({ ...item })),
    by: source === 'host' ? 'host' : 'thr_lead',
    source,
    revision: seq,
  })
}

describe("the steps a session's host gave it", () => {
  const design = { id: 'design', title: 'Agree the design', status: 'pending' } as const
  const build = { id: 'build', title: 'Build the page', status: 'pending' } as const

  const planned = thread.initialState({
    ...ctx,
    definitionName: 'coding',
    definitionVersion: '1',
    input: { goal: 'Build it', lessons: [], playbookVersion: 0, plan: [design, build] },
  })

  test('are what its lead starts with, and recording them is no news to it', () => {
    expect(planned.givenPlan).toEqual([design, build])

    const seeded = fold(planned, [plan(1, 'host', [design, build])])

    expect(seeded.givenPlan).toEqual([design, build])
    expect(seeded.planNotice).toBeUndefined()
  })

  test("follow the lead's writes, without its own steps, and are no news to it either", () => {
    const moved = fold(planned, [
      plan(1, 'host', [design, build]),
      plan(2, 'agent', [
        { ...design, status: 'completed' },
        build,
        { id: 'tests', title: 'Write the tests', status: 'in_progress' },
      ]),
    ])

    // What a lead that starts after this one is told: the host's steps as they now stand.
    expect(moved.givenPlan).toEqual([{ ...design, status: 'completed' }, build])
    expect(moved.planNotice).toBeUndefined()
  })

  test('are owed to the lead again when the host replaces them, or takes them back', () => {
    const ship = { id: 'ship', title: 'Ship it', status: 'pending' } as const
    const replaced = fold(planned, [plan(1, 'host', [design, build]), plan(2, 'host', [ship])])

    expect(replaced.givenPlan).toEqual([ship])
    expect(replaced.planNotice).toBe(2)

    const cleared = fold(replaced, [plan(3, 'host', [])])

    expect(cleared.givenPlan).toBeUndefined()
    expect(cleared.planNotice).toBe(3)

    // A session given its first steps after it started hears of them the same way.
    const late = fold(started({}), [plan(1, 'host', [ship])])

    expect(late.givenPlan).toEqual([ship])
    expect(late.planNotice).toBe(1)
  })
})
