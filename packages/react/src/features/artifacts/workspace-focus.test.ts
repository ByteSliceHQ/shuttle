import { describe, expect, test } from 'bun:test'

import { focusAfterTree } from './workspace-focus'

describe('focusAfterTree', () => {
  test('a file opened from the tree in a narrow pane takes focus to its tab', () => {
    expect(focusAfterTree('elsewhere', { treeShown: false, sideBySide: false })[0]).toBe('tab')
  })

  test('showing the tree in a narrow pane goes into it, as the button is gone', () => {
    expect(focusAfterTree('toggle', { treeShown: true, sideBySide: false })).toEqual(['tree'])
  })

  test('the tree button keeps focus while it stays on screen', () => {
    expect(focusAfterTree('toggle', { treeShown: false, sideBySide: false })[0]).toBe('toggle')
    expect(focusAfterTree('toggle', { treeShown: true, sideBySide: true })[0]).toBe('toggle')
    expect(focusAfterTree('toggle', { treeShown: false, sideBySide: true })[0]).toBe('toggle')
  })

  test('falls back to the tree button when no file is open to take focus', () => {
    expect(focusAfterTree('elsewhere', { treeShown: false, sideBySide: false })).toEqual([
      'tab',
      'toggle',
    ])
  })
})
