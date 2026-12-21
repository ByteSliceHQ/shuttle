import { describe, expect, test } from 'bun:test'

import { recentSteps } from './run-step'
import { sessionFeed, type FeedItem, type SessionFeed, type ToolCallItem } from './session-feed'

function call(id: string, name: string, args: Record<string, string> = {}): ToolCallItem {
  return { toolCallId: id, name, args, seq: 1, status: id === 'now' ? 'running' : 'ok' }
}

function feedOf(...bursts: ToolCallItem[][]): SessionFeed {
  const items = bursts.map((calls, index): FeedItem => ({
    kind: 'tools',
    id: `burst_${index}`,
    seq: index,
    ts: index,
    threadId: 't1',
    calls,
    thoughts: [],
    steps: [],
  }))

  return { ...sessionFeed.initialState, items }
}

describe('recentSteps', () => {
  test('names each step by what it does, oldest first, under any vendor prefix', () => {
    const feed = feedOf(
      [call('a', 'mcp__shuttle__update_plan'), call('b', 'Bash', { command: 'ls' })],
      [call('now', 'Write', { file_path: '/repo/prototype/index.html' })],
    )

    expect(recentSteps(feed, 5)).toEqual([
      { id: 'a', label: 'Updating the plan', status: 'done' },
      { id: 'b', label: 'Running a command', status: 'done' },
      { id: 'now', label: 'Editing index.html', status: 'running' },
    ])
  })

  test('keeps the latest when there are more than asked for', () => {
    const feed = feedOf([call('a', 'read'), call('b', 'grep')], [call('now', 'open_preview')])

    expect(recentSteps(feed, 2).map((step) => step.label)).toEqual([
      'Searching the files',
      'Opening the page',
    ])
  })
})
