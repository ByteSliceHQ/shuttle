import {
  isJsonNumber,
  isJsonObject,
  isJsonString,
  type JsonObject,
  type JsonValue,
  type RunState,
} from '@swirls/looms/core'

import { jsonObject } from '../json'
import { SAID_KEY_PREFIX } from '../session/signals'
import type { SessionActivity } from './scope'

export type OpenToolCallState = 'executing' | 'spawned_child' | 'awaiting_effects'

export interface AgentThreadActivity {
  readonly kind: 'agent'
  readonly definitionName: string
  readonly lineCount: number
  readonly midCallLines: number
  readonly inTurn: boolean
  readonly needsLlmCall: boolean
  readonly deferWake: boolean
  readonly openToolCalls: Readonly<Record<string, OpenToolCallState>>
}

export interface EvaluatorThreadActivity {
  readonly kind: 'evaluator'
  readonly definitionName: string
}

export interface SessionCoordinatorActivity {
  readonly kind: 'shuttle-session'
  readonly definitionName: string
  readonly parkedOnMailbox: boolean
}

export interface GenericThreadActivity {
  readonly kind: 'other'
  readonly definitionName: string
  readonly activeWaits: readonly string[]
}

export type TrackedThreadActivity =
  | AgentThreadActivity
  | EvaluatorThreadActivity
  | SessionCoordinatorActivity
  | GenericThreadActivity

export interface SessionActivityState {
  readonly runStatus: 'running' | 'completed' | 'failed' | 'cancelled'
  readonly rootThreadId: string | null
  readonly conductorThreadId: string | null
  readonly bindingSandbox: boolean
  readonly queuedForConductor: boolean
  readonly sessionError: boolean
  readonly pendingUserMessages: readonly string[]
  /** Threads the session started for an agent that asked for them, while each runs. */
  readonly recruited?: readonly string[]
  /**
   * Those of them that ended with something to report which the session has not passed on yet.
   * The session is still working until it has: the report wakes the agent that asked.
   */
  readonly awaitingReports?: readonly string[]
  /** Maps open `approvalId` -> owning `threadId`. */
  readonly pendingApprovals: Readonly<Record<string, string>>
  readonly threads: Readonly<Record<string, TrackedThreadActivity>>
}

export interface ActivityEventLike {
  readonly seq: number
  readonly type: string
  readonly payload: JsonValue
  readonly threadId?: string | null
  readonly effectId?: string | null
  readonly id?: string
}

const DEFAULT_THREAD_ID = '__default__'

export const initialSessionActivityState: SessionActivityState = {
  runStatus: 'running',
  rootThreadId: null,
  conductorThreadId: null,
  bindingSandbox: false,
  queuedForConductor: false,
  sessionError: false,
  pendingUserMessages: [],
  pendingApprovals: {},
  threads: {},
}

function asRecord(value: JsonValue | undefined): JsonObject {
  return jsonObject(value)
}

/** The string, or null when it is missing or empty. */
function asString(value: JsonValue | undefined): string | null {
  return isJsonString(value) && value.length > 0 ? value : null
}

function asNumber(value: JsonValue | undefined): number | null {
  return isJsonNumber(value) && Number.isFinite(value) ? value : null
}

function withoutKey<T>(
  record: Readonly<Record<string, T>>,
  key: string,
): Readonly<Record<string, T>> {
  if (!(key in record)) {
    return record
  }

  return Object.fromEntries(Object.entries(record).filter(([name]) => name !== key))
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

function putThread(
  state: SessionActivityState,
  threadId: string,
  thread: TrackedThreadActivity,
): SessionActivityState {
  return {
    ...state,
    threads: {
      ...state.threads,
      [threadId]: thread,
    },
  }
}

function threadHasPendingApproval(state: SessionActivityState, threadId: string): boolean {
  return Object.values(state.pendingApprovals).includes(threadId)
}

export function isThreadActivelyWorking(
  state: SessionActivityState,
  threadId: string,
  thread: TrackedThreadActivity,
): boolean {
  switch (thread.kind) {
    case 'agent': {
      if (thread.inTurn || thread.needsLlmCall) {
        return true
      }

      const blockedOnApproval = threadHasPendingApproval(state, threadId)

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
        state.queuedForConductor
      )

    case 'other':
      return thread.activeWaits.length === 0

    default: {
      const exhaustive: never = thread
      return exhaustive
    }
  }
}

export function deriveSessionActivity(state: SessionActivityState): SessionActivity {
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

  if (state.bindingSandbox || state.pendingUserMessages.length > 0 || state.queuedForConductor) {
    return 'working'
  }

  if ((state.awaitingReports ?? []).length > 0) {
    return 'working'
  }

  if (state.sessionError) {
    return 'error'
  }

  return 'idle'
}

export function reduceSessionActivity(
  state: SessionActivityState,
  event: ActivityEventLike,
): SessionActivityState {
  const payload = asRecord(event.payload)

  switch (event.type) {
    case 'runtime.run.started': {
      return {
        ...state,
        runStatus: 'running',
        rootThreadId: asString(payload.rootThreadId) ?? state.rootThreadId,
      }
    }

    case 'runtime.run.completed': {
      const failed = Boolean(asString(payload.error))
      return {
        ...state,
        runStatus: failed ? 'failed' : 'completed',
        bindingSandbox: false,
        queuedForConductor: false,
        sessionError: failed,
        pendingUserMessages: [],
        pendingApprovals: {},
        threads: {},
      }
    }

    case 'runtime.run.cancelled': {
      return {
        ...state,
        runStatus: 'cancelled',
        bindingSandbox: false,
        queuedForConductor: false,
        pendingUserMessages: [],
        pendingApprovals: {},
        threads: {},
      }
    }

    case 'runtime.thread.started': {
      const threadId = asString(payload.threadId) ?? asString(event.threadId)

      if (threadId === null) {
        return state
      }

      const kind = asString(payload.kind) ?? 'other'
      const definitionName = asString(payload.definitionName) ?? ''

      if (kind === 'shuttle-session') {
        const input = asRecord(payload.input)
        return {
          ...putThread(state, threadId, {
            kind: 'shuttle-session',
            definitionName,
            parkedOnMailbox: false,
          }),
          rootThreadId: state.rootThreadId ?? threadId,
          bindingSandbox: Boolean(asString(input.sandboxName)),
        }
      }

      if (kind === 'agent') {
        const hasInput = payload.input !== null
        return putThread(state, threadId, {
          kind: 'agent',
          definitionName,
          lineCount: hasInput ? 1 : 0,
          midCallLines: 0,
          inTurn: false,
          needsLlmCall: true,
          deferWake: false,
          openToolCalls: {},
        })
      }

      if (kind === 'evaluator') {
        return putThread(state, threadId, {
          kind: 'evaluator',
          definitionName,
        })
      }

      return putThread(state, threadId, {
        kind: 'other',
        definitionName,
        activeWaits: [],
      })
    }

    case 'runtime.thread.completed':
    case 'runtime.thread.failed':

    case 'runtime.thread.cancelled': {
      const threadId = asString(payload.threadId) ?? asString(event.threadId)

      if (threadId === null) {
        return {
          ...state,
          bindingSandbox: false,
          sessionError: event.type === 'runtime.thread.failed' ? true : state.sessionError,
          pendingApprovals: {},
          threads: {},
          recruited: [],
          awaitingReports: [],
        }
      }

      const nextThreads = withoutKey(state.threads, threadId)
      const nextApprovals = withoutApprovalsForThread(state.pendingApprovals, threadId)

      const isPrimaryThread =
        threadId === state.rootThreadId ||
        threadId === state.conductorThreadId ||
        (state.conductorThreadId === null && Object.keys(nextThreads).length === 0)

      const recruited = state.recruited ?? []
      const awaited = state.awaitingReports ?? []

      // A lead that is still there is woken by what an agent it asked for ended with. One the
      // session stopped ends with nothing to say.
      const reports =
        recruited.includes(threadId) &&
        event.type !== 'runtime.thread.cancelled' &&
        state.conductorThreadId !== null &&
        nextThreads[state.conductorThreadId] !== undefined

      // With the lead gone, a report waits for the next one, and the session is not working.
      const awaitingReports =
        threadId === state.conductorThreadId || threadId === state.rootThreadId
          ? []
          : reports
            ? uniqueAppend(awaited, threadId)
            : awaited

      return {
        ...state,
        bindingSandbox: threadId === state.rootThreadId ? false : state.bindingSandbox,
        sessionError:
          event.type === 'runtime.thread.failed' && isPrimaryThread ? true : state.sessionError,
        pendingApprovals: nextApprovals,
        threads: nextThreads,
        recruited: recruited.filter((id) => id !== threadId),
        awaitingReports,
      }
    }

    case 'runtime.wait.registered': {
      const threadId = asString(event.threadId) ?? asString(payload.threadId)
      const waitId = asString(payload.waitId)

      if (threadId === null || waitId === null) {
        return state
      }

      const existing = state.threads[threadId]

      if (!existing) {
        return state
      }

      if (existing.kind === 'shuttle-session') {
        const tag = asRecord(payload.tag)

        if (tag.kind === 'shuttle-mailbox') {
          return putThread(state, threadId, { ...existing, parkedOnMailbox: true })
        }

        return state
      }

      if (existing.kind === 'other') {
        return putThread(state, threadId, {
          ...existing,
          activeWaits: uniqueAppend(existing.activeWaits, waitId),
        })
      }

      return state
    }

    case 'runtime.wait.satisfied': {
      const threadId = asString(event.threadId) ?? asString(payload.threadId)
      const waitId = asString(payload.waitId)

      if (threadId === null) {
        return state
      }

      const existing = state.threads[threadId]

      if (!existing) {
        return state
      }

      if (existing.kind === 'shuttle-session') {
        const tag = asRecord(payload.tag)

        if (tag.kind === 'shuttle-mailbox') {
          return putThread(state, threadId, { ...existing, parkedOnMailbox: false })
        }

        return state
      }

      if (existing.kind === 'other') {
        return putThread(state, threadId, {
          ...existing,
          activeWaits: waitId !== null ? existing.activeWaits.filter((id) => id !== waitId) : [],
        })
      }

      return state
    }

    case 'runtime.effect.completed':

    case 'runtime.effect.failed': {
      const threadId = asString(event.threadId)
      const effectId = asString(payload.effectId) ?? asString(event.effectId)

      if (
        (threadId !== null && threadId === state.rootThreadId) ||
        (effectId !== null && effectId.endsWith(':bind_sandbox'))
      ) {
        return { ...state, bindingSandbox: false }
      }

      return state
    }

    case 'shuttle.sandbox.bound':
      return { ...state, bindingSandbox: false }

    case 'shuttle.agent.spawned': {
      const childThreadId = asString(payload.childThreadId)

      // One the session started for an agent that asked for it reports back when it ends.
      if (payload.role === 'helper' || payload.role === 'member') {
        return childThreadId !== null && asString(payload.recruiter) !== null
          ? { ...state, recruited: uniqueAppend(state.recruited ?? [], childThreadId) }
          : state
      }

      // Only the session's lead, or the lead of its review, takes the lead's place here.
      if (payload.role !== 'lead' && payload.role !== 'reviewer') {
        return state
      }

      return {
        ...state,
        conductorThreadId: childThreadId ?? state.conductorThreadId,
        queuedForConductor: false,
        sessionError: false,
      }
    }

    // What a session recorded before `agent.spawned`, when its lead started.
    case 'shuttle.conductor.spawned': {
      const childThreadId = asString(payload.childThreadId)
      return {
        ...state,
        conductorThreadId: childThreadId ?? state.conductorThreadId,
        queuedForConductor: false,
        sessionError: false,
      }
    }

    case 'shuttle.user.said': {
      const messageId = asString(payload.messageId) ?? `msg_${event.seq}`
      return {
        ...state,
        pendingUserMessages: uniqueAppend(state.pendingUserMessages, messageId),
        sessionError: false,
      }
    }

    case 'shuttle.reroute': {
      const messageId = asString(payload.messageId) ?? `reroute_${event.seq}`
      return {
        ...state,
        pendingUserMessages: uniqueAppend(state.pendingUserMessages, messageId),
      }
    }

    case 'shuttle.routed': {
      const messageId = asString(payload.messageId)
      return {
        ...state,
        pendingUserMessages:
          messageId !== null ? state.pendingUserMessages.filter((id) => id !== messageId) : [],
        queuedForConductor: payload.queued === true,
        // A stop drops what ended agents had still to report.
        awaitingReports: payload.kind === 'stop' ? [] : (state.awaitingReports ?? []),
      }
    }

    // A stop of the lead from outside the conversation drops them too: its helpers are cancelled
    // and say nothing. One aimed at another agent leaves them be.
    case 'shuttle.turn.stop.requested': {
      const stopped = asString(payload.threadId)

      return stopped === null || stopped === state.conductorThreadId
        ? { ...state, awaitingReports: [] }
        : state
    }

    case 'shuttle.helper.reported': {
      const childThreadId = asString(payload.childThreadId)

      return {
        ...state,
        awaitingReports: (state.awaitingReports ?? []).filter((id) => id !== childThreadId),
      }
    }

    case 'agent.turn.started': {
      const threadId = asString(event.threadId) ?? DEFAULT_THREAD_ID
      const thread = ensureAgentThread(state.threads, threadId)
      const messageCount = asNumber(payload.messageCount) ?? thread.lineCount
      const arrivedMidCall = thread.lineCount > messageCount

      return {
        ...putThread(state, threadId, {
          ...thread,
          inTurn: true,
          needsLlmCall: false,
          deferWake: arrivedMidCall,
          midCallLines: arrivedMidCall ? thread.lineCount - messageCount : 0,
        }),
        sessionError: false,
      }
    }

    case 'agent.message': {
      const threadId = asString(event.threadId) ?? DEFAULT_THREAD_ID
      const existing = state.threads[threadId]

      if (existing?.kind !== 'agent') {
        return state
      }

      const message = asRecord(payload.message)
      const toolCallsRaw = Array.isArray(message.toolCalls) ? message.toolCalls : []
      let openToolCalls = existing.openToolCalls

      for (const item of toolCallsRaw) {
        const call = asRecord(item)
        const callId = asString(call.id)

        if (callId !== null && openToolCalls[callId] === undefined) {
          openToolCalls = { ...openToolCalls, [callId]: 'executing' }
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

    case 'agent.context.compacted': {
      const threadId = asString(event.threadId) ?? DEFAULT_THREAD_ID
      const existing = state.threads[threadId]

      if (existing?.kind !== 'agent') {
        return state
      }

      const compactedCount = asNumber(payload.compactedCount) ?? existing.lineCount

      return putThread(state, threadId, {
        ...existing,
        lineCount: compactedCount + existing.midCallLines,
      })
    }

    case 'agent.tool_call.requested': {
      const threadId = asString(event.threadId) ?? DEFAULT_THREAD_ID
      const thread = ensureAgentThread(state.threads, threadId)
      const toolCall = asRecord(payload.toolCall)
      const callId = asString(toolCall.id) ?? `call_${event.seq}`

      return putThread(state, threadId, {
        ...thread,
        needsLlmCall: false,
        openToolCalls: {
          ...thread.openToolCalls,
          [callId]: 'executing',
        },
      })
    }

    case 'agent.turn.settled':

    case 'agent.turn.completed': {
      const threadId = asString(event.threadId) ?? DEFAULT_THREAD_ID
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

    case 'agent.spawn.requested': {
      const threadId = asString(event.threadId) ?? DEFAULT_THREAD_ID
      const thread = ensureAgentThread(state.threads, threadId)
      const toolCallId = asString(payload.toolCallId)

      if (toolCallId === null) {
        return state
      }

      return putThread(state, threadId, {
        ...thread,
        openToolCalls: {
          ...thread.openToolCalls,
          [toolCallId]: 'spawned_child',
        },
      })
    }

    case 'agent.effects.requested': {
      const threadId = asString(event.threadId) ?? DEFAULT_THREAD_ID
      const thread = ensureAgentThread(state.threads, threadId)
      const toolCallId = asString(payload.toolCallId)

      if (toolCallId === null) {
        return state
      }

      return putThread(state, threadId, {
        ...thread,
        openToolCalls: {
          ...thread.openToolCalls,
          [toolCallId]: 'awaiting_effects',
        },
      })
    }

    case 'agent.tool.result': {
      const threadId = asString(event.threadId) ?? DEFAULT_THREAD_ID
      const thread = ensureAgentThread(state.threads, threadId)
      const toolCallId = asString(payload.toolCallId)
      const openToolCalls = toolCallId !== null ? withoutKey(thread.openToolCalls, toolCallId) : {}

      return putThread(state, threadId, {
        ...thread,
        lineCount: thread.lineCount + 1,
        openToolCalls,
        needsLlmCall: Object.keys(openToolCalls).length === 0,
      })
    }

    case 'agent.message.received': {
      const threadId = asString(event.threadId) ?? DEFAULT_THREAD_ID
      const thread = ensureAgentThread(state.threads, threadId)

      return putThread(state, threadId, {
        ...thread,
        lineCount: thread.lineCount + 1,
        needsLlmCall: Object.keys(thread.openToolCalls).length === 0,
      })
    }

    case 'agent.steered': {
      const threadId = asString(event.threadId) ?? DEFAULT_THREAD_ID
      const thread = ensureAgentThread(state.threads, threadId)
      const interrupt = payload.interrupt === true

      if (interrupt) {
        return {
          ...putThread(state, threadId, {
            ...thread,
            lineCount: thread.lineCount + 1,
            midCallLines: 0,
            inTurn: false,
            needsLlmCall: true,
            deferWake: false,
            openToolCalls: {},
          }),
          pendingApprovals: withoutApprovalsForThread(state.pendingApprovals, threadId),
        }
      }

      return putThread(state, threadId, {
        ...thread,
        lineCount: thread.lineCount + 1,
        needsLlmCall: Object.keys(thread.openToolCalls).length === 0,
      })
    }

    case 'agent.turn.stopped': {
      const threadId = asString(event.threadId) ?? DEFAULT_THREAD_ID
      const existing = state.threads[threadId]
      const nextApprovals = withoutApprovalsForThread(state.pendingApprovals, threadId)

      if (existing?.kind !== 'agent') {
        return nextApprovals === state.pendingApprovals
          ? state
          : { ...state, pendingApprovals: nextApprovals }
      }

      return {
        ...putThread(state, threadId, {
          ...existing,
          midCallLines: 0,
          inTurn: false,
          needsLlmCall: false,
          deferWake: false,
          openToolCalls: {},
        }),
        pendingApprovals: nextApprovals,
      }
    }

    case 'approval.requested': {
      const approvalId = asString(payload.approvalId) ?? `approval_${event.seq}`
      const owner = asString(event.threadId) ?? DEFAULT_THREAD_ID

      return {
        ...state,
        pendingApprovals: {
          ...state.pendingApprovals,
          [approvalId]: owner,
        },
      }
    }

    case 'approval.decided':

    case 'approval.timed_out': {
      const approvalId = asString(payload.approvalId)

      return {
        ...state,
        pendingApprovals: approvalId !== null ? withoutKey(state.pendingApprovals, approvalId) : {},
      }
    }

    default:
      return state
  }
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
 * read by the session, waiting for intake, being classified, waiting to be routed, or queued for
 * a conductor that is starting again.
 */
function hasUntakenMessage(run: RunState, rootState: JsonObject, conductor: JsonObject): boolean {
  const pending = rootState.pendingMessages
  const queued = conductor.queued
  const read = Array.isArray(rootState.processedMessageIds) ? rootState.processedMessageIds : []

  const unread = run.processedIdempotencyKeys.some(
    (key) => key.startsWith(SAID_KEY_PREFIX) && !read.includes(key.slice(SAID_KEY_PREFIX.length)),
  )

  return (
    unread ||
    (Array.isArray(pending) && pending.length > 0) ||
    isJsonObject(rootState.activeIntake) ||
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

  if (run.outstandingEffects.length > 0) {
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
    const conductor = asRecord(rootState.conductor)

    // A message the session has recorded but no agent has taken up yet is work still to do, so a
    // stopped or finished session that was just sent one does not read as finished.
    if (hasUntakenMessage(run, rootState, conductor)) {
      return 'working'
    }

    if (conductor.status === 'down' && conductor.reason === 'failed') {
      return 'error'
    }
  }

  return 'idle'
}
