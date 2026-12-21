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
}

const emptyCheckpoint: ProgressCheckpoint = {
  cursor: -1,
  state: initialSessionProgressState,
  reported: initialSessionProgress,
}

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
 * A report that fails does not hold up the session's events: the snapshot is kept, and the next
 * event that arrives reports it again with everything that changed since the host last took one.
 */
export function createSessionProgressProjector(
  env: EngineEnv,
  runId: string,
  storage?: ProgressStorage,
  report?: ProgressReport,
): Projector {
  let cached: ProgressCheckpoint | undefined

  async function load(firstSeq: number): Promise<ProgressCheckpoint> {
    cached ??= (await storage?.get<ProgressCheckpoint>(CHECKPOINT_KEY)) ?? emptyCheckpoint

    // The log is being read from its start again: fold it afresh, against what the host has.
    return firstSeq <= 1 && cached.cursor >= firstSeq
      ? { ...emptyCheckpoint, reported: cached.reported }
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

      const folded: ProgressCheckpoint = { cursor, state, reported: loaded.reported }
      const changed = sessionProgressChanges(loaded.reported, state.progress)

      if (report === undefined || changed.length === 0) {
        await save(folded)

        return
      }

      // Kept before the host is told, so a snapshot read while it works is already this one.
      await save(folded)

      try {
        await report(state.progress, changed)
      } catch (cause) {
        console.warn("could not report the session's progress to the host", cause)

        return
      }

      await save({ ...folded, reported: state.progress })
    },
  }
}
