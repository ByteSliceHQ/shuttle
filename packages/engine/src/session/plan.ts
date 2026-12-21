import { Schema } from 'effect'

import {
  decodePlanRecord,
  emptyPlanRecord,
  PlanItemSchema,
  PlanSourceSchema,
  writePlan,
  type PlanItem,
  type PlanRecord,
  type PlanSource,
  type PlanWrite,
  type PlanWritten,
} from '@shuttle/core/session-progress'
import type { JsonValue } from '@swirls/looms/core'

import type { LoomsRunStub } from '../looms-stub'
import { planItemJson } from './json-object'
import { shuttleModule } from './scope'
import { reportPlan } from './signals'

/**
 * A session's plan between writes. Every write goes through {@link PlanStore.write}, whoever
 * makes it: the host, one of Shuttle's own agents, or a vendor agent from its sandbox. So the
 * rules of a plan (what an agent may not remove or rename, how many steps it holds) are kept in
 * one place, and each write gets the next revision.
 */
export interface PlanStore {
  read(): Promise<PlanRecord>
  /**
   * Applies one write and answers with the plan as it now stands, or with why the write was
   * refused, in which case the plan is as it was.
   */
  write(write: PlanWrite): Promise<PlanWritten>
}

const PLAN_KEY = 'shuttle:plan'

/**
 * The plan store of the run whose storage this is. With no storage, as in a unit test, the plan
 * is kept in memory for as long as the store is.
 */
export function planStore(storage: DurableObjectStorage | undefined): PlanStore {
  let memory = emptyPlanRecord

  const read = async (): Promise<PlanRecord> =>
    storage === undefined
      ? memory
      : (decodePlanRecord(await storage.get<JsonValue>(PLAN_KEY)) ?? emptyPlanRecord)

  return {
    read,
    write: async (write) => {
      const written = writePlan(await read(), write)

      if (!written.ok) {
        return written
      }

      if (storage === undefined) {
        memory = written.record
      } else {
        await storage.put(PLAN_KEY, written.record)
      }

      return written
    },
  }
}

/** Who a plan the host wrote is recorded as written by. */
export const HOST_AUTHOR = 'host'

/** What of a session's run a plan from its host is written through. */
type PlannedRun = Pick<LoomsRunStub, 'getRun' | 'signal'>

/**
 * Replaces a session's plan with its host's and records it on the session's log, so everything
 * that follows the session sees it, its lead among them. Null for a run that has not started:
 * it has no log to record the plan on, and one given with its start request is written when it
 * does. A list that cannot be a plan is refused and nothing is recorded.
 */
export async function recordHostPlan(
  run: PlannedRun,
  store: PlanStore,
  items: readonly PlanItem[],
): Promise<PlanWritten | null> {
  const { rootThreadId } = await run.getRun()

  if (rootThreadId === null || rootThreadId === '') {
    return null
  }

  const written = await store.write({ source: 'host', items })

  if (written.ok) {
    await run.signal(
      [reportPlan(planUpdate(written.record, { source: 'host', by: HOST_AUTHOR }))],
      { wake: 'schedule' },
    )
  }

  return written
}

/** Who wrote a plan and, for one of Shuttle's own agents, the tool call that did. */
export interface PlanAuthor {
  readonly source: PlanSource
  /** The thread of the agent, or `host`. */
  readonly by: string
  readonly toolCallId?: string
}

/** What `shuttle.plan.updated` says of a plan after a write. */
export function planUpdate(record: PlanRecord, author: PlanAuthor) {
  const update = {
    items: record.items.map(planItemJson),
    by: author.by,
    source: author.source,
    revision: record.revision,
  }

  return author.toolCallId === undefined ? update : { ...update, toolCallId: author.toolCallId }
}

/**
 * Writes the session's plan and records it. One of Shuttle's own agents reaches it from
 * `update_plan`, and the session from the plan its host started it with.
 */
export function createUpdatePlanEffect(storage?: DurableObjectStorage) {
  const store = planStore(storage)

  return shuttleModule.effect({
    type: 'shuttle.updatePlan',
    placement: 'local',
    input: Schema.Struct({
      items: Schema.Array(PlanItemSchema),
      source: PlanSourceSchema,
      by: Schema.String,
      toolCallId: Schema.optional(Schema.String),
    }),
    execute: async ({ items, source, by, toolCallId }) => {
      const written = await store.write({ source, items })

      if (written.ok) {
        return [
          shuttleModule.input(
            'plan.updated',
            planUpdate(written.record, { source, by, toolCallId }),
          ),
        ]
      }

      // The agent's call waits on this as it does on the plan, and is answered with the reason.
      const refused = { by, reason: written.problem }

      return [
        shuttleModule.input(
          'plan.refused',
          toolCallId === undefined ? refused : { ...refused, toolCallId },
        ),
      ]
    },
  })
}
