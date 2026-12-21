import {
  deriveSessionActivity,
  initialSessionActivityState as initialSessionActivityFold,
  isThreadActivelyWorking,
  reduceSessionActivity as foldSessionActivity,
  type ActivityEvent,
  type SessionActivityState as SessionActivityFold,
} from '@shuttle/core/session-activity'
import { decodeSessionEvent } from '@shuttle/core/session-events'
import type { SessionActivity } from '@shuttle/core/workspace'
import type { AnyEventEnvelope, ProjectionDefinition, ThreadNode } from '@swirls/looms/core'

import { hasText } from '../../lib/text'
import type { SessionFeed, ToolCallItem } from './session-feed'


export type SessionIndicatorTone =
  | 'starting'
  | 'working'
  | 'needs_input'
  | 'ready'
  | 'failed'
  | 'idle'
  | 'completed'
  | 'cancelled'

export type ThreadActivityTone =
  | 'working'
  | 'delegating'
  | 'needs_input'
  | 'idle'
  | 'completed'
  | 'failed'
  | 'cancelled'

/** The fold's state as `@shuttle/core` keeps it, with the activity it comes to. */
export interface SessionActivityState extends SessionActivityFold {
  readonly activity: SessionActivity
}

export const initialSessionActivityState: SessionActivityState = {
  ...initialSessionActivityFold,
  activity: 'idle',
}

export { deriveSessionActivity, type ActivityEvent, type SessionActivity }

/** The engine's fold (`@shuttle/core/session-activity`), with the activity kept beside it. */
export function reduceSessionActivity(
  state: SessionActivityState,
  event: ActivityEvent,
): SessionActivityState {
  const next = foldSessionActivity(state, event)

  return next === state ? state : { ...next, activity: deriveSessionActivity(next) }
}

export const sessionActivity: ProjectionDefinition<SessionActivityState> = {
  name: 'shuttleSessionActivity',
  initialState: initialSessionActivityState,
  reduce(state, event: AnyEventEnvelope): SessionActivityState {
    const decoded = decodeSessionEvent(event)

    return decoded === undefined ? state : reduceSessionActivity(state, decoded)
  },
}

/** Resolve a single thread node's true live status for AgentTree. */
export function resolveThreadActivityTone(
  state: SessionActivityState,
  node: Pick<ThreadNode, 'threadId' | 'kind' | 'status'>,
): ThreadActivityTone {
  if (node.status === 'completed' || node.status === 'failed' || node.status === 'cancelled') {
    return node.status
  }

  if (
    state.runStatus === 'completed' ||
    state.runStatus === 'failed' ||
    state.runStatus === 'cancelled'
  ) {
    return state.runStatus
  }

  if (Object.values(state.pendingApprovals).includes(node.threadId)) {
    return 'needs_input'
  }

  const tracked = state.threads[node.threadId]

  if (!tracked) {
    return node.status === 'waiting' ? 'idle' : 'working'
  }

  switch (tracked.kind) {
    case 'shuttle-session': {
      switch (state.activity) {
        case 'needs_input':
          return 'needs_input'
        case 'working':
          return 'working'
        case 'error':
          return 'failed'
        case 'idle':
          return 'idle'

        default: {
          const exhaustive: never = state.activity
          return exhaustive
        }
      }
    }

    case 'agent': {
      if (isThreadActivelyWorking(state, node.threadId, tracked)) {
        return 'working'
      }

      if (Object.values(tracked.openToolCalls).includes('spawned_child')) {
        return 'delegating'
      }

      return 'idle'
    }

    case 'evaluator':
      return 'working'

    case 'other':
      return tracked.activeWaits.length > 0 ? 'idle' : 'working'

    default: {
      const exhaustive: never = tracked
      return exhaustive
    }
  }
}

export function resolveSessionIndicator(input: {
  readonly status: string
  readonly activity: string
  readonly unread?: boolean
}): SessionIndicatorTone {
  if (input.status === 'failed') {
    return 'failed'
  }

  if (input.status === 'cancelled') {
    return 'cancelled'
  }

  if (input.status === 'completed') {
    return input.unread === true ? 'ready' : 'completed'
  }

  if (input.status === 'requested') {
    return 'starting'
  }

  switch (input.activity) {
    case 'needs_input':
      return 'needs_input'
    case 'working':
      return 'working'
    case 'error':
      return 'failed'
    default:
      return input.unread === true ? 'ready' : 'idle'
  }
}

const SESSION_INDICATOR_LABELS: Record<SessionIndicatorTone, string> = {
  starting: 'Starting',
  working: 'Working',
  needs_input: 'Needs input',
  ready: 'Ready for review',
  failed: 'Failed',
  idle: 'Idle',
  completed: 'Completed',
  cancelled: 'Cancelled',
}

export function sessionIndicatorLabel(tone: SessionIndicatorTone): string {
  return SESSION_INDICATOR_LABELS[tone]
}

export interface FolderIndicatorRollup {
  readonly tone: 'needs_input' | 'failed' | 'working' | 'ready'
  readonly count: number
  readonly label: string
}

const ROUTE_WAIT_FALLBACK_MS = 5_000

export interface RouteWaitFallback {
  readonly threadId: string
  readonly toolName: string
  readonly elapsedMs: number
}

/**
 * An agent thread that is mid-turn or executing a tool, for route wait UX. An aside, which
 * answers beside the work, is not what a message waits on.
 */
export function findInFlightToolCall(
  activity: Omit<SessionActivityState, 'activity'>,
  asides: Readonly<Record<string, string>>,
): { readonly threadId: string; readonly toolName: string } | null {
  let pick: { threadId: string; toolName: string } | null = null

  for (const [threadId, thread] of Object.entries(activity.threads)) {
    if (thread.kind !== 'agent' || asides[threadId] !== undefined) {
      continue
    }

    if (thread.inTurn) {
      return { threadId, toolName: 'turn' }
    }

    if (!pick && Object.values(thread.openToolCalls).includes('executing')) {
      pick = { threadId, toolName: 'tool' }
    }
  }

  return pick
}

/** Prefer feed tool rows when names and timestamps are available. */
export function findRunningToolInFeed(feed: SessionFeed): {
  readonly threadId: string
  readonly call: ToolCallItem
} | null {
  for (let index = feed.items.length - 1; index >= 0; index -= 1) {
    const item = feed.items[index]

    if (item?.kind !== 'tools') {
      continue
    }

    const running = item.calls.filter((call) => call.status === 'running')

    const last = running.at(-1)

    if (last === undefined) {
      continue
    }

    return { threadId: item.threadId, call: last }
  }

  return null
}

export function shouldShowRouteWaitFallback(
  messageTs: number,
  hasRoute: boolean,
  now: number,
): boolean {
  return !hasRoute && now - messageTs >= ROUTE_WAIT_FALLBACK_MS
}

export function deriveRouteWaitFallback(input: {
  readonly messageTs: number
  readonly hasRoute: boolean
  readonly now: number
  readonly activity: SessionActivityState
  readonly feed: SessionFeed
}): RouteWaitFallback | null {
  if (!shouldShowRouteWaitFallback(input.messageTs, input.hasRoute, input.now)) {
    return null
  }

  const fromFeed = findRunningToolInFeed(input.feed)

  if (fromFeed) {
    const elapsedMs = Math.max(0, input.now - (fromFeed.call.startedAt ?? input.messageTs))

    return {
      threadId: fromFeed.threadId,
      toolName: fromFeed.call.name,
      elapsedMs,
    }
  }

  const fromActivity = findInFlightToolCall(input.activity, input.feed.asides)

  if (!fromActivity) {
    return null
  }

  return {
    threadId: fromActivity.threadId,
    toolName: fromActivity.toolName,
    elapsedMs: Math.max(0, input.now - input.messageTs),
  }
}

/**
 * Summarize actionable session states inside a collapsed folder or hidden overflow slice.
 * Returns `null` when every session is quiet (`idle`, `completed`, `cancelled`).
 */
export function resolveFolderIndicator(
  tones: readonly SessionIndicatorTone[],
): FolderIndicatorRollup | null {
  let needsInput = 0
  let failed = 0
  let working = 0
  let ready = 0

  for (const tone of tones) {
    switch (tone) {
      case 'needs_input':
        needsInput += 1
        break
      case 'failed':
        failed += 1
        break
      case 'starting':
      case 'working':
        working += 1
        break
      case 'ready':
        ready += 1
        break
      case 'idle':
      case 'completed':
      case 'cancelled':
        break

      default: {
        const exhaustive: never = tone
        void exhaustive
      }
    }
  }

  if (needsInput > 0) {
    return {
      tone: 'needs_input',
      count: needsInput,
      label: needsInput === 1 ? '1 session needs input' : `${needsInput} sessions need input`,
    }
  }

  if (failed > 0) {
    return {
      tone: 'failed',
      count: failed,
      label: failed === 1 ? '1 session failed' : `${failed} sessions failed`,
    }
  }

  if (working > 0) {
    return {
      tone: 'working',
      count: working,
      label: working === 1 ? '1 session working' : `${working} sessions working`,
    }
  }

  if (ready > 0) {
    return {
      tone: 'ready',
      count: ready,
      label: ready === 1 ? '1 session ready for review' : `${ready} sessions ready for review`,
    }
  }

  return null
}
