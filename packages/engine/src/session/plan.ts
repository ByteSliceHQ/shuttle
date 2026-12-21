import { Schema } from 'effect'

import {
  advancePlan,
  decodePlanRecord,
  emptyPlanRecord,
  PlanItemSchema,
  PlanSourceSchema,
  type PlanRecord,
  type PlanSource,
  type PlanWrite,
} from '@shuttle/core/session-progress'
import type { JsonValue } from '@swirls/looms/core'

import { planItemJson } from './json-object'
import { shuttleModule } from './scope'

/**
 * A session's plan between writes. Every write goes through {@link PlanStore.write}, whoever
 * makes it: the host, one of Shuttle's own agents, or a vendor agent from its sandbox. So the
 * rules of a plan (what an agent may not remove or rename) are kept in one place, and each write
 * gets the next revision.
 */
export interface PlanStore {
  read(): Promise<PlanRecord>
  /** Applies one write and answers with the plan as it now stands. */
  write(write: PlanWrite): Promise<PlanRecord>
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
      const next = advancePlan(await read(), write)

      if (storage === undefined) {
        memory = next
      } else {
        await storage.put(PLAN_KEY, next)
      }

      return next
    },
  }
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
    execute: async ({ items, source, by, toolCallId }) => [
      shuttleModule.input(
        'plan.updated',
        planUpdate(await store.write({ source, items }), { source, by, toolCallId }),
      ),
    ],
  })
}
