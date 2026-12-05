import { describe, expect, test } from 'bun:test'

import { openAsChoice } from './pull-request-opener'

const linked = { you: { login: 'octocat' }, connectable: true }

describe('who the publish card opens a pull request as', () => {
  test('the person approving it, when GitHub is connected', () => {
    expect(openAsChoice(linked, null)).toBe('you')
  })

  test('Shuttle, once they pick it, and themselves again if they change their mind', () => {
    expect(openAsChoice(linked, 'shuttle')).toBe('shuttle')
    expect(openAsChoice(linked, 'you')).toBe('you')
  })

  test('no choice is sent while who they are on GitHub is not known', () => {
    expect(openAsChoice(undefined, null)).toBeNull()
  })

  test('no choice is sent by someone with no GitHub account connected', () => {
    expect(openAsChoice({ you: null, connectable: true }, null)).toBeNull()
    expect(openAsChoice({ you: null, connectable: false }, 'you')).toBeNull()
  })
})
