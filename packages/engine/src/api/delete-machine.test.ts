import { describe, expect, test } from 'bun:test'

import type { WorkSaved } from '../session/saved-work'
import { fakeEnv } from '../testing/fake-env'
import { deleteMachine } from './delete-machine'

const MACHINE = 'user:org1:user_1'

interface FakeSession {
  readonly save: () => Promise<WorkSaved>
  /** How far its log is after it was saved. */
  readonly tail?: number
}

const savedAt = (tail: number) => async (): Promise<WorkSaved> => ({
  saved: true,
  tail,
  snapshots: [],
})

function world(
  sessions: Record<string, FakeSession>,
  outcome: 'deleted' | 'in-use' | 'kept' = 'deleted',
  unsaved: { name: string; left: string[]; commits: string[] }[] = [],
) {
  const did: string[] = []

  const env = fakeEnv({
    // SAFETY: `deleteMachine` asks a run only these two things.
    LOOMS_RUN: {
      getByName: (runId: string) => ({
        confirmWorkSaved: async (sandboxName: string, entries: readonly string[]) => {
          did.push(`save ${entries.join()} of ${runId} from ${sandboxName}`)

          return sessions[runId]?.save()
        },
        getStreamTail: async () => sessions[runId]?.tail ?? 5,
      }),
    } as never,
  })

  const machine = {
    sessionsOnDisk: async () => ({
      sessions: Object.keys(sessions).map((runId) => ({ runId, entries: ['web'] })),
      seen: 'then',
    }),
    unsavedOnDisk: async () => {
      did.push('look for what no save holds')

      return { repositories: unsaved }
    },
    destroy: async (seen?: string) => {
      did.push(`destroy unless used since ${String(seen)}`)

      return { outcome }
    },
  }

  return { did, run: () => deleteMachine(env, machine, MACHINE) }
}

describe('deleting a machine', () => {
  test('saves every session on its disk first', async () => {
    const { did, run } = world({
      'o-org1-session_a': { save: savedAt(5) },
      'o-org1-session_b': { save: savedAt(5) },
    })

    expect(await run()).toEqual({ deleted: true })

    expect(did).toEqual([
      `save web of o-org1-session_a from ${MACHINE}`,
      `save web of o-org1-session_b from ${MACHINE}`,
      'look for what no save holds',
      'destroy unless used since then',
    ])
  })

  test('is refused, naming each session that is not known to be saved', async () => {
    const { did, run } = world({
      'o-org1-session_a': { save: savedAt(5) },
      'o-org1-session_b': { save: async () => ({ saved: false, why: 'It is working.' }) },
      'o-org1-session_c': {
        save: async () => {
          throw new Error('the run did not answer')
        },
      },
      'o-org1-session_d': { save: savedAt(5), tail: 9 },
    })

    expect(await run()).toEqual({
      deleted: false,
      kept: {
        reason: 'unsaved',
        sessions: [
          { sessionId: 'o-org1-session_b', why: 'It is working.' },
          { sessionId: 'o-org1-session_c', why: 'the run did not answer' },
          { sessionId: 'o-org1-session_d', why: 'It did something while it was saved.' },
        ],
        repositories: [],
      },
    })

    expect(did.join()).not.toContain('destroy')
  })

  test('is refused, naming each repository with something no save holds', async () => {
    const many = Array.from({ length: 25 }, (_, index) => `commit-${index}`)

    const { did, run } = world({ 'o-org1-session_a': { save: savedAt(5) } }, 'deleted', [
      { name: 'web', left: ['a stash', 'commits', 'tags'], commits: many },
    ])

    expect(await run()).toEqual({
      deleted: false,
      kept: {
        reason: 'unsaved',
        sessions: [],
        repositories: [
          {
            name: 'web',
            why: 'It has a stash, commits, and tags that no save holds.',
            commits: many.slice(0, 20),
          },
        ],
      },
    })

    expect(did.join()).not.toContain('destroy')
  })

  test("asks nothing of another organization's session, and is refused", async () => {
    const { did, run } = world({ 'o-org2-session_a': { save: savedAt(5) } })

    expect(await run()).toMatchObject({ deleted: false, kept: { reason: 'unsaved' } })
    expect(did).toEqual([])
  })

  test('is refused while something is at work on it', async () => {
    expect(await world({}, 'in-use').run()).toEqual({ deleted: false, kept: { reason: 'in-use' } })
  })

  test('is an error where the host keeps its machines', () => {
    expect(world({}, 'kept').run()).rejects.toThrow('keeps the machines')
  })
})
