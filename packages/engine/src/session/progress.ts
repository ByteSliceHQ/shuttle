import { decodeSessionEvent } from '@shuttle/core/session-events'
import {
  initialSessionProgress,
  initialSessionProgressState,
  reduceSessionProgress,
  sessionProgressChanges,
  type SessionProgress,
  type SessionProgressKey,
  type SessionProgressState,
} from '@shuttle/core/session-progress'
import type { EventEnvelope } from '@swirls/looms/core'
import type { Projector } from '@swirls/looms/projectors'

import type { EngineEnv } from '../env'
import { runKindFor } from '../firehose/run-kind'

/**
 * Takes a session's progress each time it changes: the whole snapshot, and which parts of it
 * differ from the one before. Whatever it does with it is the host's.
 */
export type ProgressReport = (
  progress: SessionProgress,
  changed: readonly SessionProgressKey[],
) => Promise<void>

type ProgressStorage = Pick<DurableObjectStorage, 'get' | 'put'>

const CHECKPOINT_KEY = 'session-progress:v1:checkpoint'

interface ProgressCheckpoint {
  /** The last event folded. */
  readonly cursor: number
  readonly state: SessionProgressState
  /** The snapshot the host last took, which the next one is compared with. */
  readonly reported: SessionProgress
  /** How many times in a row the host has failed to take the snapshot it is owed. */
  readonly failures: number
}

const emptyCheckpoint: ProgressCheckpoint = {
  cursor: -1,
  state: initialSessionProgressState,
  reported: initialSessionProgress,
  failures: 0,
}

/**
 * How many times in a row a report is tried before it is given up. Each failure but the last
 * fails the batch, which the run delivers again after a wait that doubles from a second. Kept
 * well under the number of failures after which the run stops delivering to a projector for
 * good, so a host that is away never ends the snapshot.
 */
const REPORT_ATTEMPTS = 4

/** The host did not take a snapshot. Raised so the run delivers the batch, and the report, again. */
export class ProgressReportError extends Error {
  override readonly name = 'ProgressReportError'
}

/** Where the run's log ends: the seq of its last event. */
export type LogTail = () => Promise<number>

/** Where a session stands, as its progress projector last folded it. */
export async function readSessionProgress(storage: ProgressStorage): Promise<SessionProgress> {
  const checkpoint = await storage.get<ProgressCheckpoint>(CHECKPOINT_KEY)

  return checkpoint?.state.progress ?? initialSessionProgress
}

/**
 * Keeps a session's progress as one snapshot beside its log: its activity, open question, pull
 * requests and changes, previews, agents and plan, folded from its events by the same reducer a
 * browser uses. The snapshot is kept in the run's storage, where `readSessionProgress` reads it,
 * and `report` is called with it only when it differs from the one last reported.
 *
 * The host is told where the session stands now, never where it once stood: a batch that does
 * not reach the end of the log (`tail`) is folded and kept without a report, so a projector
 * reading a long log from its start, as on its first deploy, calls the host once, with the
 * snapshot at the log's end. Without `tail` every batch is taken to reach it.
 *
 * A report that fails is made again: the batch fails, and the run delivers it again after a
 * wait, a few times over. After that it is given up, so a host that stays away does not hold up
 * the snapshot, and the next event reports again with everything that changed since the host
 * last took one.
 */
export function createSessionProgressProjector(
  env: EngineEnv,
  runId: string,
  storage?: ProgressStorage,
  report?: ProgressReport,
  tail?: LogTail,
): Projector {
  let cached: ProgressCheckpoint | undefined

  async function load(firstSeq: number): Promise<ProgressCheckpoint> {
    cached ??= (await storage?.get<ProgressCheckpoint>(CHECKPOINT_KEY)) ?? emptyCheckpoint

    // The log is being read from its start again: fold it afresh, against what the host has.
    return firstSeq <= 1 && cached.cursor >= firstSeq
      ? { ...emptyCheckpoint, reported: cached.reported, failures: cached.failures }
      : cached
  }

  async function save(checkpoint: ProgressCheckpoint): Promise<void> {
    cached = checkpoint
    await storage?.put(CHECKPOINT_KEY, checkpoint)
  }

  return {
    name: 'session-progress',
    version: '1',
    async project(events: ReadonlyArray<EventEnvelope>): Promise<void> {
      const [first] = events

      if (first === undefined || runKindFor(env, runId) !== 'session') {
        return
      }

      const loaded = await load(first.seq)
      let { state } = loaded
      let { cursor } = loaded

      for (const event of events) {
        if (event.seq <= cursor) {
          continue
        }

        const decoded = decodeSessionEvent(event)

        state = decoded === undefined ? state : reduceSessionProgress(state, decoded)
        cursor = event.seq
      }

      const folded: ProgressCheckpoint = { ...loaded, cursor, state }
      const changed = sessionProgressChanges(loaded.reported, state.progress)

      // Kept before the host is told, so a snapshot read while it works is already this one.
      await save(folded)

      if (report === undefined || changed.length === 0) {
        return
      }

      // More of the log is still to come: what this batch ends on is already history.
      if (tail !== undefined && cursor < (await tail())) {
        return
      }

      try {
        await report(state.progress, changed)
      } catch (cause) {
        const failures = loaded.failures + 1

        if (failures < REPORT_ATTEMPTS) {
          await save({ ...folded, failures })

          throw new ProgressReportError("could not report the session's progress to the host", {
            cause,
          })
        }

        console.warn("gave up reporting the session's progress to the host for now", cause)
        await save({ ...folded, failures: 0 })

        return
      }

      await save({ ...folded, reported: state.progress, failures: 0 })
    },
  }
}
