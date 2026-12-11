import { describe, expect, test } from 'bun:test'

import { draftOf, draftsFrom, readDraft, withDraft } from './composer-drafts'

describe('composer drafts', () => {
  test('keeps what is being written to a session, with its picks', () => {
    const stored = withDraft(
      {},
      'run_a',
      { text: 'look at @src/a.ts', references: [{ kind: 'file', path: 'src/a.ts' }] },
      10,
    )

    expect(draftOf(draftsFrom(JSON.stringify(stored)), 'run_a')).toEqual({
      text: 'look at @src/a.ts',
      references: [{ kind: 'file', path: 'src/a.ts' }],
    })
  })

  test('keeps each session’s draft apart', () => {
    const one = withDraft({}, 'run_a', { text: 'first', references: [] }, 10)
    const two = withDraft(one, 'run_b', { text: 'second', references: [] }, 20)

    expect(draftOf(two, 'run_a').text).toBe('first')
    expect(draftOf(two, 'run_b').text).toBe('second')
    expect(draftOf(two, 'run_c')).toEqual({ text: '', references: [] })
  })

  test('forgets a draft once the box is empty', () => {
    const one = withDraft({}, 'run_a', { text: 'first', references: [] }, 10)

    expect(withDraft(one, 'run_a', { text: '  ', references: [] }, 20)).toEqual({})
  })

  test('drops the oldest drafts past the limit', () => {
    let stored = {}

    for (let index = 0; index < 35; index += 1) {
      stored = withDraft(stored, `run_${index}`, { text: 'draft', references: [] }, index)
    }

    expect(Object.keys(stored)).toHaveLength(30)
    expect(draftOf(stored, 'run_0').text).toBe('')
    expect(draftOf(stored, 'run_34').text).toBe('draft')
  })

  test('reads nothing from storage that holds something else', () => {
    expect(draftsFrom('not json')).toEqual({})
    expect(draftsFrom('[1, 2]')).toEqual({})
    expect(draftsFrom(JSON.stringify({ run_a: { text: 4 } }))).toEqual({})

    const stored = draftsFrom(
      JSON.stringify({ run_a: { text: 'kept', references: [{ kind: 'nothing' }], at: 1 } }),
    )

    expect(draftOf(stored, 'run_a')).toEqual({ text: 'kept', references: [] })
  })

  test('has no draft where there is no storage', () => {
    expect(readDraft('run_a')).toEqual({ text: '', references: [] })
  })
})
