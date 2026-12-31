import { Schema } from 'effect'

import { NoSessionStoreError } from '@shuttle/sandbox/repo-access'
import { EffectFailure, parseEffectId } from '@swirls/looms/core'

import type { EngineEnv } from '../env'
import { loomsStub } from '../looms-stub'
import { readSandboxBinding } from './bind-sandbox'
import {
  applyPendingPlacement,
  NOT_RESTORED,
  PENDING_PLACEMENT_KEY,
  saveSessionWork,
} from './handoff'
import { shuttleModule } from './scope'

const SAVE_TAG = 'save_work_'

/** Names the save made for the stop at `seq` among the session's effects. */
export const saveTag = (seq: number): string => `${SAVE_TAG}${seq}`

/** The stop a failed effect was saving the work of, or null when it was not a save. */
export function savedStop(effectId: string | null | undefined): number | null {
  const tag = parseEffectId(effectId ?? '')?.tag

  return tag?.startsWith(SAVE_TAG) === true ? Number(tag.slice(SAVE_TAG.length)) : null
}

/** How often a save is tried. A machine that is starting or a store that is down gets minutes. */
const SAVE_RETRY = {
  maxAttempts: 5,
  backoffMs: 5_000,
  backoffMultiplier: 3,
  maxBackoffMs: 120_000,
  startToCloseTimeoutMs: 15 * 60_000,
} as const

function reasonOf(cause: unknown): string {
  return (cause instanceof Error ? cause.message : String(cause)).slice(0, 500)
}

/**
 * Whether trying again could not help: the repository has nowhere to be saved to, or its last save
 * has to be restored first, which the next message does. An error that came from the sandbox's
 * object has lost its class and kept its message.
 */
export function savingIsHopeless(cause: unknown): boolean {
  return (
    cause instanceof Error &&
    [new NoSessionStoreError().message, NOT_RESTORED].some((why) => cause.message.includes(why))
  )
}

/**
 * Saves the session's work once it stops working, and records it as `work.saved`. When every try
 * failed or ran out of time, the session's thread records `work.save_failed`. A move that was
 * waiting for the session to stop is made after the save.
 */
export function createSaveWorkEffect(env: EngineEnv, storage?: DurableObjectStorage) {
  return shuttleModule.effect({
    type: 'shuttle.saveWork',
    placement: 'local',
    input: Schema.Struct({ seq: Schema.Finite }),
    retry: SAVE_RETRY,
    execute: async ({ seq }, ctx) => {
      if (storage === undefined) {
        return []
      }

      const binding = await readSandboxBinding(storage, ctx.runId)

      const saved = await saveSessionWork(env, storage, ctx.runId, binding?.repos ?? []).catch(
        (cause: unknown) => {
          throw savingIsHopeless(cause)
            ? new EffectFailure({ error: reasonOf(cause), nonRetryable: true })
            : cause
        },
      )

      const outcome = shuttleModule.input('work.saved', {
        seq,
        repos: saved?.repos.map((repo) => repo.name) ?? [],
      })

      if ((await storage.get(PENDING_PLACEMENT_KEY)) === undefined) {
        return [outcome]
      }

      // A save can take a while, and a session must never be moved from under a turn. One that is
      // working again, or cannot say, is moved when it next stops.
      const now = await loomsStub(env.LOOMS_RUN, ctx.runId)
        .getSessionActivitySnapshot()
        .catch(() => null)

      if (now === null || now.activity === 'working') {
        return [outcome]
      }

      try {
        await applyPendingPlacement(env, storage, ctx.runId, binding)

        return [outcome]
      } catch (cause) {
        return [outcome, shuttleModule.input('sandbox.move_failed', { error: reasonOf(cause) })]
      }
    },
  })
}
