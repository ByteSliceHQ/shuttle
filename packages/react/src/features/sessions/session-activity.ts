import { decodeSessionInput, decodeSessionWaitTag } from '@shuttle/core/session'
import {
  decodeSessionEvent,
  type SessionEvent as DecodedSessionEvent,
  type SessionEventOf,
} from '@shuttle/core/session-events'
import type {
  AnyEventEnvelope,
  JsonValue,
  ProjectionDefinition,
  ThreadNode,
} from '@swirls/looms/core'

import { hasText } from '../../lib/text'
import type { SessionFeed, ToolCallItem } from './session-feed'

export type SessionActivity = 'working' | 'needs_input' | 'idle' | 'error'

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

type OpenToolCallState = 'executing' | 'spawned_child' | 'awaiting_effects'

interface AgentThreadActivity {
  readonly kind: 'agent'
  readonly definitionName: string
  readonly lineCount: number
  readonly midCallLines: number
  readonly inTurn: boolean
  readonly needsLlmCall: boolean
  readonly deferWake: boolean
  readonly openToolCalls: Readonly<Record<string, OpenToolCallState>>
}

interface EvaluatorThreadActivity {
  readonly kind: 'evaluator'
  readonly definitionName: string
}

interface SessionCoordinatorActivity {
  readonly kind: 'shuttle-session'
  readonly definitionName: string
  readonly parkedOnMailbox: boolean
}

interface GenericThreadActivity {
  readonly kind: 'other'
  readonly definitionName: string
  readonly activeWaits: readonly string[]
}

type TrackedThreadActivity =
  | AgentThreadActivity
  | EvaluatorThreadActivity
  | SessionCoordinatorActivity
  | GenericThreadActivity

export interface SessionActivityState {
  readonly runStatus: 'running' | 'completed' | 'failed' | 'cancelled'
  readonly rootThreadId: string | null
  readonly leadThreadId: string | null
  readonly bindingSandbox: boolean
  readonly queuedForLead: boolean
  readonly sessionError: boolean
  readonly pendingUserMessages: readonly string[]
  /** Threads the session started for an agent that asked for them, while each runs. */
  readonly recruited: readonly string[]
  /**
   * Those of them that ended with something to report which the session has not passed on yet.
   * The session is still working until it has: the report wakes the agent that asked.
   */
  readonly awaitingReports: readonly string[]
  readonly pendingApprovals: Readonly<Record<string, string>>
  readonly threads: Readonly<Record<string, TrackedThreadActivity>>
  readonly activity: SessionActivity
}

const DEFAULT_THREAD_ID = '__default__'

export const initialSessionActivityState: SessionActivityState = {
  runStatus: 'running',
  rootThreadId: null,
  leadThreadId: null,
  bindingSandbox: false,
  queuedForLead: false,
  sessionError: false,
  pendingUserMessages: [],
  recruited: [],
  awaitingReports: [],
  pendingApprovals: {},
  threads: {},
  activity: 'idle',
}

function withoutKey<T>(
  record: Readonly<Record<string, T>>,
  key: string,
): Readonly<Record<string, T>> {
  if (!(key in record)) {
    return record
  }

  return Object.fromEntries(Object.entries(record).filter(([entryKey]) => entryKey !== key))
}

function withoutApprovalsForThread(
  approvals: Readonly<Record<string, string>>,
  threadId: string,
): Readonly<Record<string, string>> {
  let changed = false
  const next: Record<string, string> = {}

  for (const [approvalId, owner] of Object.entries(approvals)) {
    if (owner === threadId) {
      changed = true
    } else {
      next[approvalId] = owner
    }
  }

  return changed ? next : approvals
}

function uniqueAppend(items: readonly string[], item: string): readonly string[] {
  return items.includes(item) ? items : [...items, item]
}

function ensureAgentThread(
  threads: Readonly<Record<string, TrackedThreadActivity>>,
  threadId: string,
): AgentThreadActivity {
  const existing = threads[threadId]

  if (existing?.kind === 'agent') {
    return existing
  }

  return {
    kind: 'agent',
    definitionName: existing?.definitionName ?? 'agent',
    lineCount: 0,
    midCallLines: 0,
    inTurn: false,
    needsLlmCall: false,
    deferWake: false,
    openToolCalls: {},
  }
}

function threadHasPendingApproval(
  pendingApprovals: Readonly<Record<string, string>>,
  threadId: string,
): boolean {
  return Object.values(pendingApprovals).includes(threadId)
}

function isThreadActivelyWorking(
  state: Omit<SessionActivityState, 'activity'>,
  threadId: string,
  thread: TrackedThreadActivity,
): boolean {
  switch (thread.kind) {
    case 'agent': {
      if (thread.inTurn || thread.needsLlmCall) {
        return true
      }

      const blockedOnApproval = threadHasPendingApproval(state.pendingApprovals, threadId)

      for (const callState of Object.values(thread.openToolCalls)) {
        switch (callState) {
          case 'executing':
            return true
          case 'awaiting_effects':
            if (!blockedOnApproval) {
              return true
            }

            break
          case 'spawned_child':
            break

          default: {
            const exhaustive: never = callState
            return exhaustive
          }
        }
      }

      return false
    }

    case 'evaluator':
      return true

    case 'shuttle-session':
      return (
        !thread.parkedOnMailbox ||
        state.bindingSandbox ||
        state.pendingUserMessages.length > 0 ||
        state.queuedForLead
      )

    case 'other':
      return thread.activeWaits.length === 0

    default: {
      const exhaustive: never = thread
      return exhaustive
    }
  }
}

export function deriveSessionActivity(
  state: Omit<SessionActivityState, 'activity'>,
): SessionActivity {
  switch (state.runStatus) {
    case 'completed':
    case 'cancelled':
      return 'idle'

    case 'failed':
      return 'error'

    case 'running':
      break

    default: {
      const exhaustive: never = state.runStatus
      return exhaustive
    }
  }

  if (Object.keys(state.pendingApprovals).length > 0) {
    return 'needs_input'
  }

  for (const [threadId, thread] of Object.entries(state.threads)) {
    if (isThreadActivelyWorking(state, threadId, thread)) {
      return 'working'
    }
  }

  if (state.bindingSandbox || state.pendingUserMessages.length > 0 || state.queuedForLead) {
    return 'working'
  }

  if (state.awaitingReports.length > 0) {
    return 'working'
  }

  if (state.sessionError) {
    return 'error'
  }

  return 'idle'
}

function withDerivedActivity(next: Omit<SessionActivityState, 'activity'>): SessionActivityState {
  return {
    ...next,
    activity: deriveSessionActivity(next),
  }
}

function putThread(
  state: SessionActivityState,
  threadId: string,
  thread: TrackedThreadActivity,
): SessionActivityState {
  return withDerivedActivity({
    ...state,
    threads: {
      ...state.threads,
      [threadId]: thread,
    },
  })
}

/** A session event as the activity fold reads it: its type and typed payload, thread and place. */
type ActivityEventOf<TEvent> = TEvent extends DecodedSessionEvent
  ? Pick<TEvent, 'seq' | 'type' | 'payload'> & { readonly threadId?: string | null }
  : never

export type ActivityEvent = ActivityEventOf<DecodedSessionEvent>

/** A thread's wait on its mailbox: the session's own thread parks there between messages. */
function isMailboxWait(tag: JsonValue | undefined): boolean {
  return decodeSessionWaitTag(tag)?.kind === 'shuttle-mailbox'
}

/** The thread an agent event is on, or the one the fold keeps for events with none. */
function agentThreadOf(event: { readonly threadId?: string | null }): string {
  return hasText(event.threadId) ? event.threadId : DEFAULT_THREAD_ID
}

function onRunEvent(
  state: SessionActivityState,
  event: ActivityEvent,
): SessionActivityState | undefined {
  if (event.type === 'runtime.run.started') {
    const { rootThreadId } = event.payload

    return withDerivedActivity({
      ...state,
      runStatus: 'running',
      rootThreadId: hasText(rootThreadId) ? rootThreadId : state.rootThreadId,
    })
  }

  if (event.type === 'runtime.run.completed') {
    const failed = hasText(event.payload.error)

    return withDerivedActivity({
      ...state,
      runStatus: failed ? 'failed' : 'completed',
      bindingSandbox: false,
      queuedForLead: false,
      sessionError: failed,
      pendingUserMessages: [],
      pendingApprovals: {},
      threads: {},
    })
  }

  if (event.type === 'runtime.run.cancelled') {
    return withDerivedActivity({
      ...state,
      runStatus: 'cancelled',
      bindingSandbox: false,
      queuedForLead: false,
      pendingUserMessages: [],
      pendingApprovals: {},
      threads: {},
    })
  }

  return undefined
}

function onThreadStarted(
  state: SessionActivityState,
  payload: SessionEventOf<'runtime.thread.started'>['payload'],
): SessionActivityState {
  const { threadId, kind, definitionName } = payload

  if (kind === 'shuttle-session') {
    return withDerivedActivity({
      ...state,
      rootThreadId: state.rootThreadId ?? threadId,
      bindingSandbox: hasText(decodeSessionInput(payload.input)?.sandboxName),
      threads: {
        ...state.threads,
        [threadId]: { kind: 'shuttle-session', definitionName, parkedOnMailbox: false },
      },
    })
  }

  if (kind === 'agent') {
    return putThread(state, threadId, {
      kind: 'agent',
      definitionName,
      lineCount: payload.input === null ? 0 : 1,
      midCallLines: 0,
      inTurn: false,
      needsLlmCall: true,
      deferWake: false,
      openToolCalls: {},
    })
  }

  if (kind === 'evaluator') {
    return putThread(state, threadId, { kind: 'evaluator', definitionName })
  }

  return putThread(state, threadId, { kind: 'other', definitionName, activeWaits: [] })
}

function onThreadEnded(
  state: SessionActivityState,
  threadId: string,
  ending: 'runtime.thread.completed' | 'runtime.thread.failed' | 'runtime.thread.cancelled',
): SessionActivityState {
  const nextThreads = withoutKey(state.threads, threadId)
  const nextApprovals = withoutApprovalsForThread(state.pendingApprovals, threadId)

  const isPrimaryThread =
    threadId === state.rootThreadId ||
    threadId === state.leadThreadId ||
    (state.leadThreadId === null && Object.keys(nextThreads).length === 0)

  const recruited = state.recruited
  const awaited = state.awaitingReports

  // A lead that is still there is woken by what an agent it asked for ended with. One the
  // session stopped ends with nothing to say.
  const reports =
    recruited.includes(threadId) &&
    ending !== 'runtime.thread.cancelled' &&
    state.leadThreadId !== null &&
    nextThreads[state.leadThreadId] !== undefined

  // With the lead gone, a report waits for the next one, and the session is not working.
  const awaitingReports =
    threadId === state.leadThreadId || threadId === state.rootThreadId
      ? []
      : reports
        ? uniqueAppend(awaited, threadId)
        : awaited

  return withDerivedActivity({
    ...state,
    bindingSandbox: threadId === state.rootThreadId ? false : state.bindingSandbox,
    sessionError: ending === 'runtime.thread.failed' && isPrimaryThread ? true : state.sessionError,
    pendingApprovals: nextApprovals,
    threads: nextThreads,
    recruited: recruited.filter((id) => id !== threadId),
    awaitingReports,
  })
}

function onWait(
  state: SessionActivityState,
  event: ActivityEvent,
): SessionActivityState | undefined {
  if (event.type === 'runtime.wait.registered') {
    const threadId = hasText(event.threadId) ? event.threadId : event.payload.threadId
    const existing = threadId === undefined ? undefined : state.threads[threadId]

    if (threadId === undefined || existing === undefined) {
      return state
    }

    if (existing.kind === 'shuttle-session') {
      return isMailboxWait(event.payload.tag)
        ? putThread(state, threadId, { ...existing, parkedOnMailbox: true })
        : state
    }

    if (existing.kind === 'other') {
      return putThread(state, threadId, {
        ...existing,
        activeWaits: uniqueAppend(existing.activeWaits, event.payload.waitId),
      })
    }

    return state
  }

  if (event.type === 'runtime.wait.satisfied') {
    const existing = hasText(event.threadId) ? state.threads[event.threadId] : undefined

    if (!hasText(event.threadId) || existing === undefined) {
      return state
    }

    if (existing.kind === 'shuttle-session') {
      return isMailboxWait(event.payload.tag)
        ? putThread(state, event.threadId, { ...existing, parkedOnMailbox: false })
        : state
    }

    if (existing.kind === 'other') {
      const { waitId } = event.payload

      return putThread(state, event.threadId, {
        ...existing,
        activeWaits: existing.activeWaits.filter((id) => id !== waitId),
      })
    }

    return state
  }

  return undefined
}

function onSessionEvent(
  state: SessionActivityState,
  event: ActivityEvent,
): SessionActivityState | undefined {
  if (event.type === 'shuttle.sandbox.bound') {
    return withDerivedActivity({ ...state, bindingSandbox: false })
  }

  if (event.type === 'shuttle.agent.spawned') {
    const { childThreadId, role } = event.payload

    // One the session started for an agent that asked for it reports back when it ends.
    if (role === 'helper' || role === 'member') {
      return hasText(event.payload.recruiter)
        ? { ...state, recruited: uniqueAppend(state.recruited, childThreadId) }
        : state
    }

    // Only the session's lead, or the lead of its review, takes the lead's place here.
    if (role !== 'lead' && role !== 'reviewer') {
      return state
    }

    return withDerivedActivity({
      ...state,
      leadThreadId: childThreadId,
      queuedForLead: false,
      sessionError: false,
    })
  }

  if (event.type === 'shuttle.user.said') {
    return withDerivedActivity({
      ...state,
      pendingUserMessages: uniqueAppend(state.pendingUserMessages, event.payload.messageId),
      sessionError: false,
    })
  }

  if (event.type === 'shuttle.routed') {
    const { messageId } = event.payload

    return withDerivedActivity({
      ...state,
      pendingUserMessages: state.pendingUserMessages.filter((id) => id !== messageId),
      queuedForLead: event.payload.queued === true,
      // A stop drops what ended agents had still to report.
      awaitingReports: event.payload.kind === 'stop' ? [] : state.awaitingReports,
    })
  }

  // A stop of the lead from outside the conversation drops them too: its helpers are cancelled
  // and say nothing. One aimed at another agent leaves them be.
  if (event.type === 'shuttle.turn.stop.requested') {
    const stopped = event.payload.threadId

    return !hasText(stopped) || stopped === state.leadThreadId
      ? withDerivedActivity({ ...state, awaitingReports: [] })
      : state
  }

  if (event.type === 'shuttle.helper.reported') {
    const { childThreadId } = event.payload

    return withDerivedActivity({
      ...state,
      awaitingReports: state.awaitingReports.filter((id) => id !== childThreadId),
    })
  }

  return undefined
}

function withOpenCall(
  state: SessionActivityState,
  event: { readonly threadId?: string | null },
  callId: string,
  callState: OpenToolCallState,
): SessionActivityState {
  const threadId = agentThreadOf(event)
  const thread = ensureAgentThread(state.threads, threadId)

  return putThread(state, threadId, {
    ...thread,
    needsLlmCall: callState === 'executing' ? false : thread.needsLlmCall,
    openToolCalls: { ...thread.openToolCalls, [callId]: callState },
  })
}

function onTurnEvent(
  state: SessionActivityState,
  event: ActivityEvent,
): SessionActivityState | undefined {
  if (event.type === 'agent.turn.started') {
    const threadId = agentThreadOf(event)
    const thread = ensureAgentThread(state.threads, threadId)
    const messageCount = event.payload.messageCount ?? thread.lineCount
    const arrivedMidCall = thread.lineCount > messageCount

    return withDerivedActivity({
      ...state,
      sessionError: false,
      threads: {
        ...state.threads,
        [threadId]: {
          ...thread,
          inTurn: true,
          needsLlmCall: false,
          deferWake: arrivedMidCall,
          midCallLines: arrivedMidCall ? thread.lineCount - messageCount : 0,
        },
      },
    })
  }

  if (event.type === 'agent.message') {
    const threadId = agentThreadOf(event)
    const existing = state.threads[threadId]

    if (existing?.kind !== 'agent') {
      return state
    }

    let openToolCalls = existing.openToolCalls

    for (const call of event.payload.message.toolCalls ?? []) {
      if (openToolCalls[call.id] === undefined) {
        openToolCalls = { ...openToolCalls, [call.id]: 'executing' }
      }
    }

    const hasOpenTools = Object.keys(openToolCalls).length > 0

    return putThread(state, threadId, {
      ...existing,
      lineCount: existing.lineCount + 1,
      inTurn: false,
      needsLlmCall: (existing.needsLlmCall || existing.deferWake) && !hasOpenTools,
      deferWake: false,
      midCallLines: 0,
      openToolCalls,
    })
  }

  if (event.type === 'agent.context.compacted') {
    const threadId = agentThreadOf(event)
    const existing = state.threads[threadId]

    if (existing?.kind !== 'agent') {
      return state
    }

    return putThread(state, threadId, {
      ...existing,
      lineCount: event.payload.compactedCount + existing.midCallLines,
    })
  }

  if (event.type === 'agent.turn.settled') {
    const threadId = agentThreadOf(event)
    const thread = ensureAgentThread(state.threads, threadId)
    const hasOpenTools = Object.keys(thread.openToolCalls).length > 0

    return putThread(state, threadId, {
      ...thread,
      inTurn: false,
      needsLlmCall: (thread.needsLlmCall || thread.deferWake) && !hasOpenTools,
      deferWake: false,
      midCallLines: 0,
    })
  }

  if (event.type === 'agent.turn.stopped') {
    const threadId = agentThreadOf(event)
    const existing = state.threads[threadId]
    const nextApprovals = withoutApprovalsForThread(state.pendingApprovals, threadId)

    if (existing?.kind !== 'agent') {
      return nextApprovals === state.pendingApprovals
        ? state
        : withDerivedActivity({ ...state, pendingApprovals: nextApprovals })
    }

    return withDerivedActivity({
      ...state,
      pendingApprovals: nextApprovals,
      threads: {
        ...state.threads,
        [threadId]: {
          ...existing,
          midCallLines: 0,
          inTurn: false,
          needsLlmCall: false,
          deferWake: false,
          openToolCalls: {},
        },
      },
    })
  }

  return undefined
}

function onToolEvent(
  state: SessionActivityState,
  event: ActivityEvent,
): SessionActivityState | undefined {
  if (event.type === 'agent.tool_call.requested') {
    return withOpenCall(state, event, event.payload.toolCall.id, 'executing')
  }

  if (event.type === 'agent.spawn.requested') {
    return withOpenCall(state, event, event.payload.toolCallId, 'spawned_child')
  }

  if (event.type === 'agent.effects.requested') {
    return withOpenCall(state, event, event.payload.toolCallId, 'awaiting_effects')
  }

  if (event.type === 'agent.tool.result') {
    const threadId = agentThreadOf(event)
    const thread = ensureAgentThread(state.threads, threadId)

    // A result for a call an interruption or a stop already closed comes too late: Looms leaves
    // it out of the conversation, so it adds no line and wakes nothing.
    if (thread.openToolCalls[event.payload.toolCallId] === undefined) {
      return state
    }

    const openToolCalls = withoutKey(thread.openToolCalls, event.payload.toolCallId)

    return putThread(state, threadId, {
      ...thread,
      lineCount: thread.lineCount + 1,
      openToolCalls,
      needsLlmCall: Object.keys(openToolCalls).length === 0,
    })
  }

  return undefined
}

function onMessageEvent(
  state: SessionActivityState,
  event: ActivityEvent,
): SessionActivityState | undefined {
  if (event.type === 'agent.message.received') {
    const threadId = agentThreadOf(event)
    const thread = ensureAgentThread(state.threads, threadId)

    return putThread(state, threadId, {
      ...thread,
      lineCount: thread.lineCount + 1,
      needsLlmCall: Object.keys(thread.openToolCalls).length === 0,
    })
  }

  if (event.type === 'agent.steered') {
    const threadId = agentThreadOf(event)
    const thread = ensureAgentThread(state.threads, threadId)

    if (event.payload.interrupt === true) {
      return withDerivedActivity({
        ...state,
        pendingApprovals: withoutApprovalsForThread(state.pendingApprovals, threadId),
        threads: {
          ...state.threads,
          [threadId]: {
            ...thread,
            lineCount: thread.lineCount + 1,
            midCallLines: 0,
            inTurn: false,
            needsLlmCall: true,
            deferWake: false,
            openToolCalls: {},
          },
        },
      })
    }

    return putThread(state, threadId, {
      ...thread,
      lineCount: thread.lineCount + 1,
      needsLlmCall: Object.keys(thread.openToolCalls).length === 0,
    })
  }

  return undefined
}

function onApprovalEvent(
  state: SessionActivityState,
  event: ActivityEvent,
): SessionActivityState | undefined {
  if (event.type === 'approval.requested') {
    return withDerivedActivity({
      ...state,
      pendingApprovals: {
        ...state.pendingApprovals,
        [event.payload.approvalId]: agentThreadOf(event),
      },
    })
  }

  if (event.type === 'approval.decided' || event.type === 'approval.timed_out') {
    return withDerivedActivity({
      ...state,
      pendingApprovals: withoutKey(state.pendingApprovals, event.payload.approvalId),
    })
  }

  return undefined
}

/** Pure session activity fold — keep transitions in sync with packages/engine/src/workspace/activity-state.ts. */
export function reduceSessionActivity(
  state: SessionActivityState,
  event: ActivityEvent,
): SessionActivityState {
  if (event.type === 'runtime.thread.started') {
    return onThreadStarted(state, event.payload)
  }

  if (
    event.type === 'runtime.thread.completed' ||
    event.type === 'runtime.thread.failed' ||
    event.type === 'runtime.thread.cancelled'
  ) {
    return onThreadEnded(state, event.payload.threadId, event.type)
  }

  if (event.type === 'runtime.effect.completed' || event.type === 'runtime.effect.failed') {
    const { threadId } = event

    return (hasText(threadId) && threadId === state.rootThreadId) ||
      event.payload.effectId.endsWith(':bind_sandbox')
      ? withDerivedActivity({ ...state, bindingSandbox: false })
      : state
  }

  return (
    onRunEvent(state, event) ??
    onWait(state, event) ??
    onSessionEvent(state, event) ??
    onTurnEvent(state, event) ??
    onToolEvent(state, event) ??
    onMessageEvent(state, event) ??
    onApprovalEvent(state, event) ??
    state
  )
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

  if (threadHasPendingApproval(state.pendingApprovals, node.threadId)) {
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
