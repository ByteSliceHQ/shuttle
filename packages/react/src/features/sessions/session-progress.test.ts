import { describe, expect, test } from 'bun:test'

import { sessionEvent } from '../../testing/session-event'
import {
  previewAddress,
  previewLinks,
  previewName,
  previewsByMessage,
  samePreview,
  sessionProgress,
  type OpenedPreview,
} from './session-progress'

/** Folds events as the run store does, from the projection's own start. */
function fold(events: readonly ReturnType<typeof sessionEvent>[]) {
  let state = sessionProgress.initialState

  for (const event of events) {
    state = sessionProgress.reduce(state, event)
  }

  return state
}

describe('the session progress projection', () => {
  test('folds the plan and opened pages a session records, as the engine does', () => {
    const { progress } = fold([
      sessionEvent(
        'shuttle.plan.updated',
        {
          items: [{ id: 'build', title: 'Build the page', status: 'in_progress' }],
          by: 'thr_lead',
          source: 'agent',
          revision: 1,
        },
        { seq: 1 },
      ),
      sessionEvent('shuttle.preview.opened', { port: 5173, by: 'thr_lead' }, { seq: 2 }),
      sessionEvent(
        'shuttle.preview.opened',
        { file: 'shop/mock.html', by: 'thr_lead' },
        { seq: 3 },
      ),
    ])

    expect(progress.version).toBe(1)

    expect(progress.plan.items).toEqual([
      { id: 'build', title: 'Build the page', status: 'in_progress' },
    ])

    expect(progress.previews).toEqual([
      { target: { port: 5173 }, by: 'thr_lead', seq: 2 },
      { target: { file: 'shop/mock.html' }, by: 'thr_lead', seq: 3 },
    ])
  })

  test('keeps the same state for an event that changes nothing, so readers do not draw again', () => {
    const before = fold([
      sessionEvent('shuttle.preview.opened', { port: 5173, by: 'thr_lead' }, { seq: 1 }),
    ])

    const after = sessionProgress.reduce(
      before,
      sessionEvent('shuttle.preview.opened', { port: 5173, by: 'thr_lead' }, { seq: 1 }),
    )

    expect(after.progress.previews).toBe(before.progress.previews)
  })
})

function opened(target: OpenedPreview['target'], by: string, seq: number): OpenedPreview {
  return { target, by, seq }
}

describe('placing opened pages under messages', () => {
  const items = [
    { kind: 'agent', seq: 4, threadId: 'thr_lead' },
    { kind: 'tools', seq: 6, threadId: 'thr_lead' },
    { kind: 'agent', seq: 8, threadId: 'thr_worker' },
    { kind: 'agent', seq: 10, threadId: 'thr_lead' },
    { kind: 'agent', seq: 14, threadId: 'thr_lead' },
  ]

  test("a page goes under its agent's first message after it was opened", () => {
    const placed = previewsByMessage(items, [
      opened({ port: 5173 }, 'thr_lead', 5),
      opened({ file: 'shop/mock.html' }, 'thr_lead', 7),
      opened({ port: 3000, path: '/admin' }, 'thr_worker', 7),
    ])

    expect([...placed]).toEqual([
      [10, [{ port: 5173 }, { file: 'shop/mock.html' }]],
      [8, [{ port: 3000, path: '/admin' }]],
    ])
  })

  test('a page whose agent has said nothing since is under no message yet', () => {
    expect(previewsByMessage(items, [opened({ port: 5173 }, 'thr_lead', 15)]).size).toBe(0)
    expect(previewsByMessage(items, [opened({ port: 5173 }, 'thr_gone', 1)]).size).toBe(0)
  })
})

describe('what a message links to', () => {
  test('the pages its agent opened are the fact, whatever its words say', () => {
    expect(
      previewLinks('The app is on port 3000 and http://localhost:8080.', [{ port: 5173 }]),
    ).toEqual([{ port: 5173 }])
  })

  test('a message with none is read for the ports it names', () => {
    expect(previewLinks('The app is running on port 3000.', undefined)).toEqual([{ port: 3000 }])
    expect(previewLinks('The app is running on port 3000.', [])).toEqual([{ port: 3000 }])
    expect(previewLinks('All done.', undefined)).toEqual([])
  })

  test('a port named in words is the page the session last opened on it', () => {
    const known = [
      opened({ port: 3000, path: '/old' }, 'thr_lead', 3),
      opened({ file: 'shop/mock.html' }, 'thr_lead', 4),
      opened({ port: 3000, path: '/admin' }, 'thr_lead', 5),
    ]

    expect(previewLinks('The app is on port 3000 and port 8080.', undefined, known)).toEqual([
      { port: 3000, path: '/admin' },
      { port: 8080 },
    ])
  })

  test('names a page as the Browser tab takes it', () => {
    expect(previewAddress({ port: 5173 })).toBe('5173')
    expect(previewAddress({ port: 5173, path: '/settings' })).toBe('5173/settings')
    expect(previewAddress({ file: 'my.site/index.html' })).toBe('file:my.site/index.html')
    expect(previewName({ port: 5173, path: '/settings' })).toBe('port 5173/settings')
    expect(previewName({ file: 'shop/mock.html' })).toBe('shop/mock.html')
    expect(samePreview({ port: 5173 }, { port: 5173 })).toBe(true)
    expect(samePreview({ port: 5173 }, { port: 5173, path: '/a' })).toBe(false)
  })
})
