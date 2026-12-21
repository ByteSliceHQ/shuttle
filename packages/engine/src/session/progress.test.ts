import { describe, expect, test } from 'bun:test'

import {
  initialSessionProgress,
  type SessionProgress,
  type SessionProgressKey,
} from '@shuttle/core/session-progress'
import type { EventEnvelope } from '@swirls/looms/core'

import { fakeEnv } from '../testing/fake-env'
import { memoryStorage } from '../testing/memory-storage'
import { createSessionProgressProjector, readSessionProgress } from './progress'

const env = fakeEnv({ SHUTTLE_WORKSPACE_RUN_ID: 'shuttle-workspace' })

/** A run event as the log holds it, with the fields these tests do not look at filled in. */
function envelope(fields: Pick<EventEnvelope, 'type' | 'seq' | 'payload'>): EventEnvelope {
  return {
    id: `evt_${fields.seq}`,
    runId: 'session_abc',
    threadId: null,
    ts: fields.seq * 10,
    origin: { type: 'system' },
    ...fields,
  }
}

function planned(seq: number, revision: number, status: 'pending' | 'completed'): EventEnvelope {
  return envelope({
    type: 'shuttle.plan.updated',
    seq,
    payload: {
      items: [{ id: 'build', title: 'Build the page', status }],
      by: 'thr_lead',
      source: 'agent',
      revision,
    },
  })
}

function opened(seq: number, port: number): EventEnvelope {
  return envelope({ type: 'shuttle.preview.opened', seq, payload: { port, by: 'thr_lead' } })
}

/** A host's `progress`, keeping every snapshot it was given. */
function recorder() {
  const reports: { progress: SessionProgress; changed: readonly SessionProgressKey[] }[] = []

  return {
    reports,
    report: async (progress: SessionProgress, changed: readonly SessionProgressKey[]) => {
      reports.push({ progress, changed })
    },
  }
}

describe('the session progress projector', () => {
  test('gives the host each snapshot once, and only when something in it changed', async () => {
    const { reports, report } = recorder()
    const projector = createSessionProgressProjector(env, 'session_abc', memoryStorage(), report)

    await projector.project([planned(1, 1, 'pending')])

    expect(reports).toHaveLength(1)
    expect(reports[0]?.changed).toEqual(['plan'])

    expect(reports[0]?.progress.plan).toEqual({
      revision: 1,
      source: 'agent',
      items: [{ id: 'build', title: 'Build the page', status: 'pending' }],
    })

    // An event that changes nothing in the snapshot is not a reason to call the host.
    await projector.project([envelope({ type: 'shuttle.turn.billed', seq: 2, payload: {} })])
    // Neither is a plan the snapshot is already past, nor the same events delivered again.
    await projector.project([planned(3, 1, 'completed')])
    await projector.project([planned(3, 1, 'completed')])

    expect(reports).toHaveLength(1)

    await projector.project([opened(4, 5173)])

    expect(reports).toHaveLength(2)
    expect(reports[1]?.changed).toEqual(['previews'])
    expect(reports[1]?.progress.previews.map((preview) => preview.target)).toEqual([{ port: 5173 }])
    // The parts that did not change are the ones the host already has.
    expect(reports[1]?.progress.plan).toEqual(reports[0]?.progress.plan)
  })

  test('tells the host once for a batch, with every part that changed in it', async () => {
    const { reports, report } = recorder()
    const projector = createSessionProgressProjector(env, 'session_abc', memoryStorage(), report)

    await projector.project([planned(1, 1, 'pending'), opened(2, 3000), planned(3, 2, 'completed')])

    expect(reports).toHaveLength(1)
    expect(reports[0]?.changed).toEqual(['previews', 'plan'])
    expect(reports[0]?.progress.plan.revision).toBe(2)
  })

  test('keeps its place across restarts of the run, and reads back from its storage', async () => {
    const { reports, report } = recorder()
    const storage = memoryStorage()

    await createSessionProgressProjector(env, 'session_abc', storage, report).project([
      planned(1, 1, 'pending'),
    ])

    const restarted = createSessionProgressProjector(env, 'session_abc', storage, report)

    // What the first already folded is passed over; only the new event counts.
    await restarted.project([planned(1, 1, 'pending'), opened(2, 3000)])

    expect(reports.map((entry) => entry.changed)).toEqual([['plan'], ['previews']])

    const read = await readSessionProgress(storage)

    expect(read).toEqual(reports[1]?.progress ?? initialSessionProgress)
    expect(read.version).toBe(1)
  })

  test('folds the log afresh when it is read from its start again, without telling the host twice', async () => {
    const { reports, report } = recorder()
    const storage = memoryStorage()
    const projector = createSessionProgressProjector(env, 'session_abc', storage, report)
    const log = [planned(1, 1, 'pending'), opened(2, 3000)]

    await projector.project(log)
    await projector.project(log)

    expect(reports).toHaveLength(1)
    expect((await readSessionProgress(storage)).previews).toHaveLength(1)
  })

  test('a report that fails is made again with the next event, with all that changed since', async () => {
    const taken: { changed: readonly SessionProgressKey[]; revision: number }[] = []
    let failing = true

    const projector = createSessionProgressProjector(
      env,
      'session_abc',
      memoryStorage(),
      async (progress, changed) => {
        if (failing) {
          throw new Error('the host is away')
        }

        taken.push({ changed, revision: progress.plan.revision })
      },
    )

    // The failure is the host's, and does not stop the session's events being taken.
    await projector.project([planned(1, 1, 'pending')])

    failing = false
    await projector.project([opened(2, 3000)])

    expect(taken).toEqual([{ changed: ['previews', 'plan'], revision: 1 }])
  })

  test('keeps the snapshot for a host that takes no reports', async () => {
    const storage = memoryStorage()

    await createSessionProgressProjector(env, 'session_abc', storage).project([
      planned(1, 1, 'pending'),
    ])

    expect((await readSessionProgress(storage)).plan.revision).toBe(1)
  })

  test('follows sessions only', async () => {
    const { reports, report } = recorder()
    const storage = memoryStorage()

    await createSessionProgressProjector(env, 'shuttle-workspace', storage, report).project([
      planned(1, 1, 'pending'),
    ])

    expect(reports).toEqual([])
    expect(storage.values.size).toBe(0)
    expect(await readSessionProgress(storage)).toEqual(initialSessionProgress)
  })
})
