import { describe, expect, test } from 'bun:test'

import type { EventEnvelope, JsonValue } from '@swirls/looms/core'

import { offeredTeams, teams } from '../team/conducted'
import { createWork, workInitialState, type WorkProjectionState } from './work-projection'

const offered = offeredTeams([teams.solo(), teams.conducted()], 'solo')
const work = createWork(() => offered)

function fold(events: readonly (readonly [string, string | null, JsonValue])[]) {
  return events.reduce<WorkProjectionState>((state, [type, threadId, payload], index) => {
    const event: EventEnvelope = {
      id: `ev_${index}`,
      runId: 'run_session',
      seq: index + 1,
      ts: 1_000 + index,
      type,
      payload,
      threadId,
      origin: { type: 'external' },
    }

    return work.reduce(state, event)
  }, workInitialState)
}

function started(threadId: string, definitionName: string, kind = 'agent', input: JsonValue = {}) {
  return ['runtime.thread.started', threadId, { threadId, kind, definitionName, input }] as const
}

function labels(state: WorkProjectionState): Record<string, string> {
  return Object.fromEntries(state.entries.map((entry) => [entry.label, entry.role]))
}

describe('work projection on a team', () => {
  test('labels a solo session by its own agents: the engineer leads and its helpers are numbered', () => {
    const state = fold([
      started('thr_session', 'coding', 'shuttle-session', { goal: 'Ship it', team: 'solo' }),
      started('thr_engineer', 'engineer'),
      [
        'agent.tool_call.requested',
        'thr_engineer',
        {
          turn: 1,
          toolCall: { id: 'rec_1', name: 'recruit', arguments: { text: 'Map the routes' } },
        },
      ],
      [
        'agent.spawn.requested',
        'thr_engineer',
        { childThreadId: 'thr_h1', toolCallId: 'rec_1', definitionName: 'engineer-helper' },
      ],
      started('thr_h1', 'engineer-helper'),
      [
        'agent.spawn.requested',
        'thr_engineer',
        { childThreadId: 'thr_h2', definitionName: 'engineer-helper' },
      ],
      started('thr_h2', 'engineer-helper'),
      started('thr_aside', 'aside'),
    ])

    expect(state.team).toBe('solo')

    expect(labels(state)).toEqual({
      engineer: 'conductor',
      'engineer-helper 1': 'worker',
      'engineer-helper 2': 'worker',
      aside: 'narrator',
    })

    // What the engineer recruited the helper for is the helper's task.
    expect(state.entries.find((entry) => entry.threadId === 'thr_h1')?.task).toBe('Map the routes')
  })

  test('keeps a session that names no team on the conducted team, whatever the default is', () => {
    const state = fold([
      started('thr_session', 'coding', 'shuttle-session', { goal: 'Ship it' }),
      started('thr_conductor', 'conductor'),
      ['agent.spawn.requested', 'thr_conductor', { childThreadId: 'thr_w1' }],
      started('thr_w1', 'worker'),
      started('thr_narrator', 'narrator'),
    ])

    expect(state.team).toBeUndefined()

    expect(labels(state)).toEqual({
      conductor: 'conductor',
      'worker 1': 'worker',
      narrator: 'narrator',
    })
  })

  test('records that a session on a pull request reviews, so its reviewer leads', () => {
    const state = fold([
      started('thr_session', 'review', 'shuttle-session', {
        goal: 'Review it',
        pull: { owner: 'acme', name: 'glue', number: 7 },
      }),
      started('thr_reviewer', 'reviewer'),
    ])

    expect(state.review).toBe(true)
    expect(labels(state)).toEqual({ reviewer: 'conductor' })
  })
})
