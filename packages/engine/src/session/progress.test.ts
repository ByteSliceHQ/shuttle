import { describe, expect, test } from 'bun:test'

import {
  initialSessionProgress,
  type SessionProgress,
  type SessionProgressKey,
} from '@shuttle/core/session-progress'
import type { EventEnvelope } from '@swirls/looms/core'

import { fakeEnv } from '../testing/fake-env'
import { memoryStorage } from '../testing/memory-storage'
import {
  createSessionProgressProjector,
  ProgressReportError,
  readSessionProgress,
} from './progress'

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

function asked(seq: number): EventEnvelope {
  return envelope({
    type: 'approval.requested',
    seq,
    payload: { approvalId: 'apr_1', title: 'Which colour?', actions: [] },
  })
}

function answered(seq: number): EventEnvelope {
  return envelope({
    type: 'approval.decided',
    seq,
    payload: { approvalId: 'apr_1', actionId: 'answer', outcome: 'approve' },
  })
}

/** What a batch failed with, or undefined when it was taken. */
async function failure(work: Promise<void>): Promise<Error | undefined> {
  try {
    await work

    return undefined
  } catch (cause) {
    return cause instanceof Error ? cause : new Error(String(cause))
  }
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

  test('a log read from its start is reported once, as it stands at its end', async () => {
    const { reports, report } = recorder()
    const storage = memoryStorage()

    // A question the log goes on to answer, and a plan it goes on to finish.
    const log = [
      planned(1, 1, 'pending'),
      asked(2),
      opened(3, 3000),
      answered(4),
      planned(5, 2, 'completed'),
    ]

    const projector = createSessionProgressProjector(
      env,
      'session_abc',
      storage,
      report,
      async () => log.length,
    )

    // The run hands the log over a batch at a time, as it does a projector that starts behind.
    await projector.project(log.slice(0, 2))

    // The batch is folded and kept, and the host hears nothing of a question that is history.
    expect(reports).toEqual([])
    expect((await readSessionProgress(storage)).question).not.toBeNull()

    await projector.project(log.slice(2, 4))

    expect(reports).toEqual([])

    await projector.project(log.slice(4))

    expect(reports).toHaveLength(1)
    expect(reports[0]?.changed).toEqual(['previews', 'plan'])
    expect(reports[0]?.progress.question).toBeNull()
    expect(reports[0]?.progress.plan.revision).toBe(2)
  })

  test('a batch that ends where the log does is reported, however the log has grown', async () => {
    const { reports, report } = recorder()
    let tail = 1

    const projector = createSessionProgressProjector(
      env,
      'session_abc',
      memoryStorage(),
      report,
      async () => tail,
    )

    await projector.project([planned(1, 1, 'pending')])

    tail = 3
    // More was recorded while this batch was read: the one after it carries the report.
    await projector.project([opened(2, 3000)])
    await projector.project([planned(3, 2, 'completed')])

    expect(reports.map((entry) => entry.changed)).toEqual([['plan'], ['previews', 'plan']])
  })

  test('a report that fails fails the batch, and is made when the batch is delivered again', async () => {
    const taken: { changed: readonly SessionProgressKey[]; revision: number }[] = []
    const storage = memoryStorage()
    let failing = true

    const projector = createSessionProgressProjector(
      env,
      'session_abc',
      storage,
      async (progress, changed) => {
        if (failing) {
          throw new Error('the host is away')
        }

        taken.push({ changed, revision: progress.plan.revision })
      },
    )

    // The run delivers a batch again when its projector fails it, with nothing new recorded.
    expect(await failure(projector.project([planned(1, 1, 'pending')]))).toBeInstanceOf(
      ProgressReportError,
    )

    // The snapshot is kept all the same, for whoever reads it meanwhile.
    expect((await readSessionProgress(storage)).plan.revision).toBe(1)

    failing = false
    await projector.project([planned(1, 1, 'pending')])

    expect(taken).toEqual([{ changed: ['plan'], revision: 1 }])

    // Told once: the same batch a third time is nothing new.
    await projector.project([planned(1, 1, 'pending')])

    expect(taken).toHaveLength(1)
  })

  test('a host that stays away is given up on, and told all of it with the next event', async () => {
    const taken: { changed: readonly SessionProgressKey[]; revision: number }[] = []
    let failing = true
    let calls = 0

    const projector = createSessionProgressProjector(
      env,
      'session_abc',
      memoryStorage(),
      async (progress, changed) => {
        calls += 1

        if (failing) {
          throw new Error('the host is away')
        }

        taken.push({ changed, revision: progress.plan.revision })
      },
    )

    const batch = [planned(1, 1, 'pending')]

    expect(await failure(projector.project(batch))).toBeInstanceOf(ProgressReportError)
    expect(await failure(projector.project(batch))).toBeInstanceOf(ProgressReportError)
    expect(await failure(projector.project(batch))).toBeInstanceOf(ProgressReportError)
    // The fourth failure is let go, so the run moves on and never stops delivering to it.
    await projector.project(batch)

    expect(calls).toBe(4)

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
