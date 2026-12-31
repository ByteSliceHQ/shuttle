import { reduceSessionActivity, type SessionActivityState } from '@shuttle/core/session-activity'
import { decodeSessionEvent } from '@shuttle/core/session-events'
import {
  isJsonObject,
  isJsonString,
  type EventEnvelope,
  type JsonObject,
  type JsonValue,
  type RunState,
} from '@swirls/looms/core'

import { jsonObject } from '../json'
import { SAID_KEY_PREFIX } from '../session/signals'
import type { SessionActivity } from './scope'

// The fold itself is shared with what shows a session, so it lives in `@shuttle/core`. What reads
// a run's log or its hydrated state is here.
export * from '@shuttle/core/session-activity'

function asRecord(value: JsonValue | undefined): JsonObject {
  return jsonObject(value)
}

/** The string, or null when it is missing or empty. */
function asString(value: JsonValue | undefined): string | null {
  return isJsonString(value) && value.length > 0 ? value : null
}

/** Reduce one event as the log holds it: decoded by the session's catalogs, or ignored. */
export function reduceRecordedEvent(
  state: SessionActivityState,
  event: EventEnvelope,
): SessionActivityState {
  const decoded = decodeSessionEvent(event)

  return decoded === undefined ? state : reduceSessionActivity(state, decoded)
}

function waitAwaitsApproval(wait: RunState['waits'][string]): boolean {
  const tag = asRecord(wait.tag)

  if (asString(tag.approvalId) !== null) {
    return true
  }

  if ('type' in wait.on) {
    const waitedOn: JsonValue = wait.on.type
    const types: readonly JsonValue[] = Array.isArray(waitedOn) ? waitedOn : [waitedOn]

    // Session mailboxes may also listen for approval.decided so they can publish PRs.
    // Only treat a wait as needing input when it is approval-only (e.g. ask_user / gate).
    const approvalOnly = types.every((type) => asString(type)?.startsWith('approval.') === true)

    return approvalOnly && types.includes('approval.decided')
  }

  return false
}

/**
 * Whether the session holds a message on its way to an agent: recorded on the run but not yet
 * read by the session, waiting to be routed, or queued for a lead that is starting again.
 */
function hasUntakenMessage(run: RunState, rootState: JsonObject, lead: JsonObject): boolean {
  const pending = rootState.pendingMessages
  const queued = lead.queued
  const read = Array.isArray(rootState.processedMessageIds) ? rootState.processedMessageIds : []

  const unread = run.processedIdempotencyKeys.some(
    (key) => key.startsWith(SAID_KEY_PREFIX) && !read.includes(key.slice(SAID_KEY_PREFIX.length)),
  )

  return (
    unread ||
    (Array.isArray(pending) && pending.length > 0) ||
    isJsonObject(rootState.pendingRoute) ||
    (Array.isArray(queued) && queued.length > 0)
  )
}

/**
 * Derive authoritative `SessionActivity` directly from a hydrated `RunState`.
 * Used for workspace self-healing when an older projector or interrupted batch left
 * a stale `working` state behind.
 */
export function deriveActivityFromRunState(run: RunState): SessionActivity {
  switch (run.status) {
    case 'completed':
    case 'cancelled':
      return 'idle'

    case 'failed':
      return 'error'

    case 'running':
      break

    default: {
      const exhaustive: never = run.status
      return exhaustive
    }
  }

  for (const wait of Object.values(run.waits)) {
    const owner = run.threads[wait.threadId]

    if (
      owner &&
      owner.status !== 'completed' &&
      owner.status !== 'failed' &&
      owner.status !== 'cancelled' &&
      waitAwaitsApproval(wait)
    ) {
      return 'needs_input'
    }
  }

  // Saving what a session did is not the session working: it goes on after the session stopped.
  if (run.outstandingEffects.some(({ effect }) => effect.type !== 'shuttle.saveWork')) {
    return 'working'
  }

  for (const thread of Object.values(run.threads)) {
    if (
      thread.status === 'completed' ||
      thread.status === 'failed' ||
      thread.status === 'cancelled'
    ) {
      continue
    }

    if (thread.kind === 'evaluator') {
      return 'working'
    }

    if (thread.kind === 'agent') {
      const agentState = asRecord(thread.state)

      if (agentState.needsLlmCall === true) {
        return 'working'
      }

      const executing = agentState.executingToolCalls

      if (Array.isArray(executing) && executing.length > 0) {
        return 'working'
      }
    }
  }

  const root = run.rootThreadId !== null ? run.threads[run.rootThreadId] : undefined

  if (root?.status === 'failed') {
    return 'error'
  }

  if (root?.kind === 'shuttle-session') {
    const rootState = asRecord(root.state)
    const lead = asRecord(rootState.lead)

    // A message the session has recorded but no agent has taken up yet is work still to do, so a
    // stopped or finished session that was just sent one does not read as finished.
    if (hasUntakenMessage(run, rootState, lead)) {
      return 'working'
    }

    if (lead.status === 'down' && lead.reason === 'failed') {
      return 'error'
    }
  }

  return 'idle'
}
