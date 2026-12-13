import { expect, test } from 'bun:test'

import type { SessionEvent } from '../events/event-catalog'
import { browserRequests, browserRequestTtlMs } from './browser-requests'

function asked(requestId: string, ts: number, ephemeral = true): SessionEvent {
  return {
    id: `evt_${requestId}`,
    runId: 'run_test',
    seq: 0,
    ts,
    type: 'shuttle.browser.requested',
    payload: { turn: 1, runKey: 'run_test_key', requestId, query: '{"what":"summary"}' },
    threadId: 'thr_root',
    origin: { type: 'system' },
    ephemeral,
  }
}

test('keeps the questions an agent is still waiting on, and only live ones', () => {
  const state = [asked('a', 1000), asked('b', 1000 + browserRequestTtlMs + 1)].reduce(
    (held, next) => browserRequests.reduce(held, next),
    browserRequests.initialState,
  )

  expect(state.map((request) => request.requestId)).toEqual(['b'])
  expect(state[0]).toMatchObject({ runKey: 'run_test_key', query: '{"what":"summary"}' })

  // A kept event would be a question nobody waits on any more.
  expect(browserRequests.reduce(state, asked('c', 1000, false))).toBe(state)
})
