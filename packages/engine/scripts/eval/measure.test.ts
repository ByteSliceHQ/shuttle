import { describe, expect, test } from 'bun:test'

import type { JsonValue } from '@swirls/looms/core'

import type { SessionEvent } from './deployment'
import { measure } from './measure'

/** A session's log, in the order given. */
function log(entries: readonly (readonly [string, string | null, JsonValue])[]): SessionEvent[] {
  return entries.map(([type, threadId, payload], index) => ({
    seq: index + 1,
    ts: index * 1000,
    type,
    threadId,
    payload,
  }))
}

const said = (content: string, calls: number): JsonValue => ({
  message: {
    role: 'assistant',
    content,
    toolCalls: Array.from({ length: calls }, (_, index) => ({ id: `c${index}` })),
  },
})

const events = log([
  ['runtime.thread.started', 'root', { threadId: 'root', kind: 'session', parentThreadId: null }],
  ['runtime.thread.started', 'lead', { threadId: 'lead', kind: 'agent', parentThreadId: 'root' }],
  ['shuttle.agent.spawned', 'root', { childThreadId: 'lead', role: 'lead' }],
  // The session starts a recruited helper itself, beside the lead.
  ['runtime.thread.started', 'help', { threadId: 'help', kind: 'agent', parentThreadId: 'root' }],
  ['shuttle.agent.spawned', 'root', { childThreadId: 'help', role: 'helper' }],
  ['agent.message', 'lead', said('Reading.', 3)],
  ['agent.turn.usage', 'lead', { input: 100, output: 50, cacheRead: 80, reasoning: 30 }],
  ['agent.message', 'help', said('Nothing wrong.', 1)],
  ['agent.turn.usage', 'help', { input: 40, output: 10 }],
])

describe('what a session spent', () => {
  test('says what the cache served, what went on thinking and which replies made several calls', () => {
    expect(measure(events, 0)).toMatchObject({
      inputTokens: 140,
      cachedTokens: 80,
      outputTokens: 60,
      thinkingTokens: 30,
      batchedReplies: 1,
    })
  })

  test('counts a recruited helper, and does not take its report for a reply to the person', () => {
    const measured = measure(events, 0)

    expect(measured.helpers).toBe(1)
    expect(measured.replies).toEqual(['Reading.'])
  })

  test('says nothing of the cache or thinking when no turn reports them', () => {
    expect(measure(events.slice(-1), 0)).toMatchObject({ cachedTokens: null, thinkingTokens: null })
  })
})
