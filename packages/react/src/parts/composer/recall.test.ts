import { describe, expect, test } from 'bun:test'

import { recallStep, type RecallState } from './recall'

const history = ['first', 'second\nline two', 'third']

function at(state: Partial<RecallState>): RecallState {
  const text = state.text ?? ''

  return { history, index: null, text, caretStart: text.length, caretEnd: text.length, ...state }
}

describe('recallStep', () => {
  test('brings back the last message from an empty box, then the ones before', () => {
    expect(recallStep('ArrowUp', at({}))).toEqual({ index: 0, text: 'third' })

    expect(recallStep('ArrowUp', at({ index: 0, text: 'third' }))).toEqual({
      index: 1,
      text: 'second\nline two',
    })
  })

  test('stops at the oldest message', () => {
    expect(recallStep('ArrowUp', at({ index: 2, text: 'first' }))).toBe(undefined)
  })

  test('leaves the arrows to the caret while the reader is writing', () => {
    expect(recallStep('ArrowUp', at({ text: 'something new' }))).toBe(undefined)
    expect(recallStep('ArrowDown', at({ text: 'something new' }))).toBe(undefined)
  })

  test('lets the caret move through a recalled message of several lines first', () => {
    const recalled = at({ index: 1, text: 'second\nline two' })

    // The caret is on the last line: Up moves it to the first.
    expect(recallStep('ArrowUp', recalled)).toBe(undefined)

    expect(recallStep('ArrowUp', { ...recalled, caretStart: 3, caretEnd: 3 })).toEqual({
      index: 2,
      text: 'first',
    })

    expect(recallStep('ArrowDown', { ...recalled, caretStart: 3, caretEnd: 3 })).toBe(undefined)
  })

  test('comes forward again, and ends at the empty box', () => {
    expect(recallStep('ArrowDown', at({ index: 1, text: 'second\nline two' }))).toEqual({
      index: 0,
      text: 'third',
    })

    expect(recallStep('ArrowDown', at({ index: 0, text: 'third' }))).toEqual({
      index: null,
      text: '',
    })
  })

  test('has nothing to bring back when nothing was sent', () => {
    expect(recallStep('ArrowUp', { ...at({}), history: [] })).toBe(undefined)
  })
})
