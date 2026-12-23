import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import { useSteadySession, type SessionOpening, type SteadySession } from '../../index'
import {
  ENGINEER,
  memoryStorage,
  replayedSession,
  sessionEvents,
} from '../../testing/replayed-session'

const { session } = await replayedSession('o-org1-opening', sessionEvents())

/** Hands the session to the test, as a part of a host's own would hold it. */
function Held({ hold }: { hold: (session: SteadySession) => void }) {
  hold(useSteadySession())

  return null
}

/** The session as its parts have it, for a test that presses what they press. */
function sessionWith(onOpen?: (opening: SessionOpening) => void): SteadySession {
  const held: SteadySession[] = []

  session(<Held hold={(value) => held.push(value)} />, { onOpen })

  const last = held.at(-1)

  if (last === undefined) {
    throw new Error('The session did not draw')
  }

  return last
}

// Which tab is in front, and which panes are out, are kept in the browser as they change.
let kept = memoryStorage()
const before = new Map<string, PropertyDescriptor | undefined>()

beforeEach(() => {
  kept = memoryStorage()

  for (const name of ['localStorage', 'sessionStorage']) {
    before.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { value: kept, configurable: true })
  }
})

afterEach(() => {
  for (const [name, descriptor] of before) {
    if (descriptor === undefined) {
      Reflect.deleteProperty(globalThis, name)
    } else {
      Object.defineProperty(globalThis, name, descriptor)
    }
  }
})

/** What was brought out: a tab in front, or the artifacts pane. */
const shown = () => kept.keys().filter((key) => /active-tab|artifacts-open/.test(key))

describe('where things open in a session', () => {
  test('in Shuttle’s own tabs, when the host says nothing', () => {
    sessionWith().openArtifact('browser', '3000')
    expect(shown()).not.toEqual([])
  })

  test('where the host puts them, when it takes them: no tab opens and no pane comes out', () => {
    const asked: SessionOpening[] = []
    const held = sessionWith((opening) => asked.push(opening))

    held.openArtifact('file', 'src/index.ts')
    held.openArtifact('media')
    held.inspect(ENGINEER, 3)
    held.inspect(ENGINEER)

    expect(asked).toEqual([
      { kind: 'artifact', artifact: 'file', target: 'src/index.ts' },
      { kind: 'artifact', artifact: 'media', target: undefined },
      { kind: 'events', threadId: ENGINEER, seq: 3 },
      { kind: 'events', threadId: ENGINEER, seq: undefined },
    ])

    expect(shown()).toEqual([])
  })
})
