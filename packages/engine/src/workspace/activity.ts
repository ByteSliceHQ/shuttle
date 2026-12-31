import { orgOfRun } from '@shuttle/api'
import { decodeSessionEvent } from '@shuttle/core/session-events'
import type { EventEnvelope } from '@swirls/looms/core'
import type { Projector } from '@swirls/looms/projectors'

import { workspaceRunId } from '../config'
import type { EngineEnv } from '../env'
import { runKindFor } from '../firehose/run-kind'
import { loomsStub } from '../looms-stub'
import { readSandboxBinding } from '../session/bind-sandbox'
import { savesWhenStopped, saveSessionWork } from '../session/handoff'
import { savingIsHopeless } from '../session/save-work'
import { requestSave } from '../session/signals'
import { sessionAccessOf } from '../tenancy/access'
import { listingRunIds } from '../tenancy/listings'
import {
  deriveSessionActivity,
  initialSessionActivityState,
  reduceRecordedEvent,
  type SessionActivityState,
} from './activity-state'
import { reportActivity, type SessionActivity } from './module'

const MEMBER_KEY = 'workspace-activity:launched-by-workspace'
const CHECKPOINT_KEY = 'workspace-activity:v6:checkpoint'
const WORKING_HEARTBEAT_MS = 60_000
/** How long the work of a run that has ended is tried to be saved. */
const ENDED_SAVE_MS = 24 * 60 * 60_000

interface ActivityCheckpoint {
  readonly cursor: number
  readonly state: SessionActivityState
  readonly lastTransitionAt: number
  readonly lastTransitionSeq: number
  readonly reported: {
    readonly activity: SessionActivity
    readonly at: number
  } | null
}

const emptyCheckpoint: ActivityCheckpoint = {
  cursor: -1,
  state: initialSessionActivityState,
  lastTransitionAt: 0,
  lastTransitionSeq: 0,
  reported: null,
}

function eventTimestamp(event: EventEnvelope): number {
  return Number.isFinite(event.ts) ? event.ts : Date.now()
}

/**
 * The session just stopped working: ask it to save what it did, which it does as an effect of its
 * own, with retries and its outcome on its log. The request is made before this projector moves
 * on, so one that could not be sent is sent again.
 *
 * A run that has ended takes no more events, so its work is saved from here. A save that fails is
 * tried again with the batch, for a day.
 */
async function saveStopped(
  env: EngineEnv,
  storage: DurableObjectStorage,
  runId: string,
  checkpoint: ActivityCheckpoint,
  now = Date.now(),
): Promise<void> {
  if (!(await savesWhenStopped(env, storage))) {
    return
  }

  if (checkpoint.state.runStatus === 'running') {
    const run = loomsStub(env.LOOMS_RUN, runId)

    try {
      await run.signal([requestSave({ seq: checkpoint.lastTransitionSeq })], { wake: 'schedule' })

      return
    } catch (cause) {
      // It may have ended in events that are not in this batch, and refuses every try since.
      const status = await run.status().catch(() => null)

      if (status === null || status.status === 'running') {
        throw cause
      }
    }
  }

  const binding = await readSandboxBinding(storage, runId)

  try {
    await saveSessionWork(env, storage, runId, binding?.repos ?? [])
  } catch (cause) {
    if (!savingIsHopeless(cause) && now - checkpoint.lastTransitionAt < ENDED_SAVE_MS) {
      throw cause
    }

    console.error(`could not save the work of the ended session ${runId}`, cause)
  }
}

/**
 * Push session activity to the workspace runs that list the session, so the sidebar can show
 * working / needs_input / error / idle states without D1.
 *
 * Only runs the workspace launched report, so the playbook and legacy sessions never
 * signal (and thereby implicitly create) the workspace run before it is launched.
 */
export function createWorkspaceActivityProjector(
  env: EngineEnv,
  runId: string,
  storage?: DurableObjectStorage,
): Projector {
  const orgId = orgOfRun(runId)
  let member: boolean | undefined
  let cachedCheckpoint: ActivityCheckpoint | undefined

  async function launchedByWorkspace(events: ReadonlyArray<EventEnvelope>): Promise<boolean> {
    const started = events
      .map(decodeSessionEvent)
      .find((event) => event?.type === 'runtime.run.started')

    if (started?.type === 'runtime.run.started') {
      // An organization's workspace or a person's own may have launched it.
      const launcher = started.payload.launchedBy?.runId

      member =
        launcher !== undefined &&
        orgOfRun(launcher) === orgId &&
        runKindFor(env, launcher) === 'workspace'

      await storage?.put(MEMBER_KEY, member)
      return member
    }

    member ??= (await storage?.get<boolean>(MEMBER_KEY)) ?? false
    return member
  }

  async function loadCheckpoint(firstSeq: number): Promise<ActivityCheckpoint> {
    if (firstSeq <= 1) {
      const hasZeroSeq = firstSeq === 0

      if (hasZeroSeq) {
        return emptyCheckpoint
      }

      cachedCheckpoint ??=
        (await storage?.get<ActivityCheckpoint>(CHECKPOINT_KEY)) ?? emptyCheckpoint

      return cachedCheckpoint.cursor <= 0 ? cachedCheckpoint : emptyCheckpoint
    }

    cachedCheckpoint ??= (await storage?.get<ActivityCheckpoint>(CHECKPOINT_KEY)) ?? emptyCheckpoint
    return cachedCheckpoint
  }

  async function saveCheckpoint(checkpoint: ActivityCheckpoint): Promise<void> {
    cachedCheckpoint = checkpoint
    await storage?.put(CHECKPOINT_KEY, checkpoint)
  }

  return {
    name: 'workspace-activity',
    version: '6',
    async project(events: ReadonlyArray<EventEnvelope>): Promise<void> {
      if (runKindFor(env, runId) !== 'session' || events.length === 0) {
        return
      }

      if (!(await launchedByWorkspace(events))) {
        return
      }

      const first = events[0]

      if (!first) {
        return
      }

      let checkpoint = await loadCheckpoint(first.seq)
      let prevActivity = checkpoint.cursor >= 0 ? deriveSessionActivity(checkpoint.state) : null

      for (const event of events) {
        if (event.seq <= checkpoint.cursor) {
          continue
        }

        const nextState = reduceRecordedEvent(checkpoint.state, event)
        const nextActivity = deriveSessionActivity(nextState)
        const ts = eventTimestamp(event)
        const transitioned = prevActivity === null || nextActivity !== prevActivity

        checkpoint = {
          cursor: event.seq,
          state: nextState,
          lastTransitionAt:
            transitioned || checkpoint.lastTransitionAt === 0 ? ts : checkpoint.lastTransitionAt,
          lastTransitionSeq:
            transitioned || checkpoint.lastTransitionSeq === 0
              ? event.seq
              : checkpoint.lastTransitionSeq,
          reported: checkpoint.reported,
        }

        prevActivity = nextActivity
      }

      const activity = deriveSessionActivity(checkpoint.state)
      const lastEvent = events.at(-1)
      const latestTs = lastEvent ? eventTimestamp(lastEvent) : checkpoint.lastTransitionAt
      const activityChanged = checkpoint.reported?.activity !== activity

      const heartbeatDue =
        activity === 'working' &&
        checkpoint.reported !== null &&
        latestTs - checkpoint.reported.at >= WORKING_HEARTBEAT_MS

      if (!activityChanged && !heartbeatDue) {
        await saveCheckpoint(checkpoint)
        return
      }

      const reportAt =
        activityChanged && checkpoint.lastTransitionAt !== 0
          ? checkpoint.lastTransitionAt
          : latestTs

      const reportSeq =
        activityChanged && checkpoint.lastTransitionSeq !== 0
          ? checkpoint.lastTransitionSeq
          : checkpoint.cursor

      // Read each time: the session may have been shared or made public since the last report.
      const access = storage ? await sessionAccessOf(storage, runId) : null

      const listings =
        orgId !== null && orgId !== ''
          ? listingRunIds(env, orgId, access)
          : [workspaceRunId(env, null)]

      const built = reportActivity({
        runId,
        activity,
        at: reportAt,
        seq: reportSeq,
      })

      await Promise.all(
        listings.map((workspaceId) =>
          loomsStub(env.LOOMS_RUN, workspaceId).signal([
            {
              ...built,
              idempotencyKey: `activity:${runId}:${reportSeq}`,
            },
          ]),
        ),
      )

      if (activityChanged && activity !== 'working' && storage) {
        await saveStopped(env, storage, runId, checkpoint)
      }

      await saveCheckpoint({
        ...checkpoint,
        reported: { activity, at: reportAt },
      })
    },
  }
}
