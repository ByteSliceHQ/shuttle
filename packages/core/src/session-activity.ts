import { decodeSessionInput, decodeSessionWaitTag, leadsSession } from './session'
import type { SessionEvent } from './session-events'
import type { SessionActivity } from './workspace'

/**
 * Whether a session is working, waiting on a person, at rest or failed, folded from its run's
 * events. One fold for whoever shows or reports it: the engine's projectors and the React parts.
 */

export type OpenToolCallState = 'executing' | 'spawned_child' | 'awaiting_effects'

export interface AgentThreadActivity {
  readonly kind: 'agent'
  readonly definitionName: string
  readonly lineCount: number
  readonly midCallLines: number
  readonly inTurn: boolean
  readonly needsLlmCall: boolean
  readonly deferWake: boolean
  /**
   * What was added to the conversation since the call under way was given it, oldest first: each
   * line's message id, or null for one that has none. A call that read them all owes no turn.
   */
  readonly unread: readonly (string | null)[]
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
  /** Maps open `approvalId` -> owning `threadId`. */
  readonly pendingApprovals: Readonly<Record<string, string>>
  readonly threads: Readonly<Record<string, TrackedThreadActivity>>
}

/** What the reducer reads of a session event its catalogs decoded. */
type ActivityEventFrom<TEvent> = TEvent extends SessionEvent
  ? Pick<TEvent, 'type' | 'payload' | 'seq'> & {
      readonly threadId?: string | null
      readonly effectId?: string | null
    }
  : never

/** A decoded session event, as far as the reducer reads it. */
export type ActivityEvent = ActivityEventFrom<SessionEvent>

/** One type of `ActivityEvent`. */
export type ActivityEventOf<TType extends ActivityEvent['type']> = Extract<
  ActivityEvent,
  { type: TType }
>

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
}

/** The text, or null when it is missing or empty. */
function present(text: string | null | undefined): string | null {
  return text === undefined || text === null || text === '' ? null : text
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
    unread: [],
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

function onRunEnded(state: SessionActivityState, failed: boolean): SessionActivityState {
  return {
    ...state,
    runStatus: failed ? 'failed' : 'completed',
    bindingSandbox: false,
    queuedForLead: false,
    sessionError: failed,
    pendingUserMessages: [],
    pendingApprovals: {},
    threads: {},
  }
}

function onThreadStarted(
  state: SessionActivityState,
  event: ActivityEventOf<'runtime.thread.started'>,
): SessionActivityState {
  const threadId = present(event.payload.threadId) ?? present(event.threadId)

  if (threadId === null) {
    return state
  }

  const { kind, definitionName, input } = event.payload

  if (kind === 'shuttle-session') {
    return {
      ...putThread(state, threadId, {
        kind: 'shuttle-session',
        definitionName,
        parkedOnMailbox: false,
      }),
      rootThreadId: state.rootThreadId ?? threadId,
      bindingSandbox: present(decodeSessionInput(input)?.sandboxName) !== null,
    }
  }

  if (kind === 'agent') {
    return putThread(state, threadId, {
      kind: 'agent',
      definitionName,
      lineCount: input === null ? 0 : 1,
      midCallLines: 0,
      inTurn: false,
      needsLlmCall: true,
      deferWake: false,
      unread: [],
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
  event: ActivityEventOf<
    'runtime.thread.completed' | 'runtime.thread.failed' | 'runtime.thread.cancelled'
  >,
): SessionActivityState {
  const threadId = present(event.payload.threadId) ?? present(event.threadId)
  const failed = event.type === 'runtime.thread.failed'

  if (threadId === null) {
    return {
      ...state,
      bindingSandbox: false,
      sessionError: failed ? true : state.sessionError,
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
    threadId === state.leadThreadId ||
    (state.leadThreadId === null && Object.keys(nextThreads).length === 0)

  const recruited = state.recruited
  const awaited = state.awaitingReports

  // A lead that is still there is woken by what an agent it asked for ended with. One the
  // session stopped ends with nothing to say.
  const reports =
    recruited.includes(threadId) &&
    event.type !== 'runtime.thread.cancelled' &&
    state.leadThreadId !== null &&
    nextThreads[state.leadThreadId] !== undefined

  // With the lead gone, a report waits for the next one, and the session is not working.
  const awaitingReports =
    threadId === state.leadThreadId || threadId === state.rootThreadId
      ? []
      : reports
        ? uniqueAppend(awaited, threadId)
        : awaited

  return {
    ...state,
    bindingSandbox: threadId === state.rootThreadId ? false : state.bindingSandbox,
    sessionError: failed && isPrimaryThread ? true : state.sessionError,
    pendingApprovals: nextApprovals,
    threads: nextThreads,
    recruited: recruited.filter((id) => id !== threadId),
    awaitingReports,
  }
}

function onWait(
  state: SessionActivityState,
  event: ActivityEventOf<'runtime.wait.registered' | 'runtime.wait.satisfied'>,
): SessionActivityState {
  const registered = event.type === 'runtime.wait.registered'

  const threadId =
    present(event.threadId) ??
    (event.type === 'runtime.wait.registered' ? present(event.payload.threadId) : null)

  if (threadId === null) {
    return state
  }

  const existing = state.threads[threadId]

  if (existing?.kind === 'shuttle-session') {
    return decodeSessionWaitTag(event.payload.tag)?.kind === 'shuttle-mailbox'
      ? putThread(state, threadId, { ...existing, parkedOnMailbox: registered })
      : state
  }

  if (existing?.kind !== 'other') {
    return state
  }

  const waitId = present(event.payload.waitId)

  if (registered) {
    return waitId === null
      ? state
      : putThread(state, threadId, {
          ...existing,
          activeWaits: uniqueAppend(existing.activeWaits, waitId),
        })
  }

  return putThread(state, threadId, {
    ...existing,
    activeWaits: waitId === null ? [] : existing.activeWaits.filter((id) => id !== waitId),
  })
}

function onSpawned(
  state: SessionActivityState,
  event: ActivityEventOf<'shuttle.agent.spawned'>,
): SessionActivityState {
  const { role, recruiter } = event.payload
  const childThreadId = present(event.payload.childThreadId)

  // One the session started for an agent that asked for it reports back when it ends.
  if (role === 'helper' || role === 'member') {
    return childThreadId !== null && present(recruiter) !== null
      ? { ...state, recruited: uniqueAppend(state.recruited, childThreadId) }
      : state
  }

  if (!leadsSession(role)) {
    return state
  }

  return {
    ...state,
    leadThreadId: childThreadId ?? state.leadThreadId,
    queuedForLead: false,
    sessionError: false,
  }
}

function onAgentMessage(
  state: SessionActivityState,
  event: ActivityEventOf<'agent.message'>,
): SessionActivityState {
  const threadId = present(event.threadId) ?? DEFAULT_THREAD_ID
  const existing = state.threads[threadId]

  if (existing?.kind !== 'agent') {
    return state
  }

  let openToolCalls = existing.openToolCalls

  for (const call of event.payload.message.toolCalls ?? []) {
    if (call.id !== '' && openToolCalls[call.id] === undefined) {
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

/** The agent thread an event is on, as the reducer tracks it. */
interface AgentOnThread {
  readonly threadId: string
  readonly thread: AgentThreadActivity
}

function agentOf(state: SessionActivityState, event: ActivityEvent): AgentOnThread {
  const threadId = present(event.threadId) ?? DEFAULT_THREAD_ID

  return { threadId, thread: ensureAgentThread(state.threads, threadId) }
}

/** Records a tool call the agent has out, by how it is answered. */
function withOpenCall(
  state: SessionActivityState,
  event: ActivityEvent,
  toolCallId: string,
  callState: OpenToolCallState,
): SessionActivityState {
  const { threadId, thread } = agentOf(state, event)

  if (toolCallId === '') {
    return state
  }

  return putThread(state, threadId, {
    ...thread,
    openToolCalls: { ...thread.openToolCalls, [toolCallId]: callState },
  })
}

function onSteered(
  state: SessionActivityState,
  event: ActivityEventOf<'agent.steered'>,
): SessionActivityState {
  const { threadId, thread } = agentOf(state, event)

  if (event.payload.interrupt === true) {
    return {
      ...putThread(state, threadId, {
        ...thread,
        lineCount: thread.lineCount + 1,
        midCallLines: 0,
        inTurn: false,
        needsLlmCall: true,
        deferWake: false,
        unread: [],
        openToolCalls: {},
      }),
      pendingApprovals: withoutApprovalsForThread(state.pendingApprovals, threadId),
    }
  }

  return putThread(state, threadId, {
    ...thread,
    lineCount: thread.lineCount + 1,
    unread: [...thread.unread, present(event.payload.messageId)],
    needsLlmCall: Object.keys(thread.openToolCalls).length === 0,
  })
}

function onTurnStopped(
  state: SessionActivityState,
  event: ActivityEventOf<'agent.turn.stopped'>,
): SessionActivityState {
  const threadId = present(event.threadId) ?? DEFAULT_THREAD_ID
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
      unread: [],
      openToolCalls: {},
    }),
    pendingApprovals: nextApprovals,
  }
}

/** Where the run and the session's own events leave the session. */
function reduceRunEvent(
  state: SessionActivityState,
  event: ActivityEvent,
): SessionActivityState | undefined {
  if (event.type === 'runtime.run.started') {
    return {
      ...state,
      runStatus: 'running',
      rootThreadId: present(event.payload.rootThreadId) ?? state.rootThreadId,
    }
  }

  if (event.type === 'runtime.run.completed') {
    return onRunEnded(state, present(event.payload.error) !== null)
  }

  if (event.type === 'runtime.run.cancelled') {
    return {
      ...state,
      runStatus: 'cancelled',
      bindingSandbox: false,
      queuedForLead: false,
      pendingUserMessages: [],
      pendingApprovals: {},
      threads: {},
    }
  }

  if (event.type === 'runtime.thread.started') {
    return onThreadStarted(state, event)
  }

  if (
    event.type === 'runtime.thread.completed' ||
    event.type === 'runtime.thread.failed' ||
    event.type === 'runtime.thread.cancelled'
  ) {
    return onThreadEnded(state, event)
  }

  if (event.type === 'runtime.wait.registered' || event.type === 'runtime.wait.satisfied') {
    return onWait(state, event)
  }

  if (event.type === 'runtime.effect.completed' || event.type === 'runtime.effect.failed') {
    const threadId = present(event.threadId)
    const effectId = present(event.payload.effectId) ?? present(event.effectId)

    return (threadId !== null && threadId === state.rootThreadId) ||
      (effectId !== null && effectId.endsWith(':bind_sandbox'))
      ? { ...state, bindingSandbox: false }
      : state
  }

  if (event.type === 'shuttle.sandbox.bound') {
    return { ...state, bindingSandbox: false }
  }

  if (event.type === 'shuttle.agent.spawned') {
    return onSpawned(state, event)
  }

  if (event.type === 'shuttle.user.said') {
    const messageId = present(event.payload.messageId) ?? `msg_${event.seq}`

    return {
      ...state,
      pendingUserMessages: uniqueAppend(state.pendingUserMessages, messageId),
      sessionError: false,
    }
  }

  if (event.type === 'shuttle.routed') {
    const messageId = present(event.payload.messageId)

    return {
      ...state,
      pendingUserMessages:
        messageId === null ? [] : state.pendingUserMessages.filter((id) => id !== messageId),
      queuedForLead: event.payload.queued === true,
      // A stop drops what ended agents had still to report.
      awaitingReports: event.payload.kind === 'stop' ? [] : state.awaitingReports,
    }
  }

  // A stop of the lead from outside the conversation drops them too: its helpers are cancelled
  // and say nothing. One aimed at another agent leaves them be.
  if (event.type === 'shuttle.turn.stop.requested') {
    const stopped = present(event.payload.threadId)

    return stopped === null || stopped === state.leadThreadId
      ? { ...state, awaitingReports: [] }
      : state
  }

  if (event.type === 'shuttle.helper.reported') {
    const { childThreadId } = event.payload

    return {
      ...state,
      awaitingReports: state.awaitingReports.filter((id) => id !== childThreadId),
    }
  }

  return undefined
}

/** Where an agent's own events, and the approvals it waits on, leave the session. */
function reduceAgentEvent(state: SessionActivityState, event: ActivityEvent): SessionActivityState {
  if (event.type === 'agent.turn.started') {
    const { threadId, thread } = agentOf(state, event)
    const messageCount = event.payload.messageCount ?? thread.lineCount
    const arrivedMidCall = thread.lineCount > messageCount

    return {
      ...putThread(state, threadId, {
        ...thread,
        inTurn: true,
        needsLlmCall: false,
        deferWake: arrivedMidCall,
        midCallLines: arrivedMidCall ? thread.lineCount - messageCount : 0,
        unread: arrivedMidCall ? thread.unread.slice(messageCount - thread.lineCount) : [],
      }),
      sessionError: false,
    }
  }

  if (event.type === 'agent.message') {
    return onAgentMessage(state, event)
  }

  if (event.type === 'agent.context.compacted') {
    const threadId = present(event.threadId) ?? DEFAULT_THREAD_ID
    const existing = state.threads[threadId]

    return existing?.kind === 'agent'
      ? putThread(state, threadId, {
          ...existing,
          lineCount: event.payload.compactedCount + existing.midCallLines,
        })
      : state
  }

  if (event.type === 'agent.tool_call.requested') {
    const { threadId, thread } = agentOf(state, event)
    const callId = present(event.payload.toolCall.id) ?? `call_${event.seq}`

    return putThread(state, threadId, {
      ...thread,
      needsLlmCall: false,
      openToolCalls: { ...thread.openToolCalls, [callId]: 'executing' },
    })
  }

  if (event.type === 'agent.turn.settled') {
    const { threadId, thread } = agentOf(state, event)
    const hasOpenTools = Object.keys(thread.openToolCalls).length > 0
    const delivered = event.payload.deliveredMessageIds ?? []

    // Codex and Claude Code read a message while they work, so it is owed no turn of its own.
    const readAll =
      thread.unread.length > 0 &&
      thread.unread.every((messageId) => messageId !== null && delivered.includes(messageId))

    return putThread(state, threadId, {
      ...thread,
      inTurn: false,
      needsLlmCall: (thread.needsLlmCall || thread.deferWake) && !hasOpenTools && !readAll,
      deferWake: false,
      midCallLines: 0,
      unread: [],
    })
  }

  if (event.type === 'agent.spawn.requested') {
    return withOpenCall(state, event, event.payload.toolCallId, 'spawned_child')
  }

  if (event.type === 'agent.effects.requested') {
    return withOpenCall(state, event, event.payload.toolCallId, 'awaiting_effects')
  }

  if (event.type === 'agent.tool.result') {
    const { threadId, thread } = agentOf(state, event)
    const toolCallId = event.payload.toolCallId

    // A result for a call an interruption or a stop already closed comes too late: Looms leaves
    // it out of the conversation, so it adds no line and wakes nothing.
    if (thread.openToolCalls[toolCallId] === undefined) {
      return state
    }

    const openToolCalls = withoutKey(thread.openToolCalls, toolCallId)

    return putThread(state, threadId, {
      ...thread,
      lineCount: thread.lineCount + 1,
      unread: [...thread.unread, null],
      openToolCalls,
      needsLlmCall: Object.keys(openToolCalls).length === 0,
    })
  }

  if (event.type === 'agent.message.received') {
    const { threadId, thread } = agentOf(state, event)

    return putThread(state, threadId, {
      ...thread,
      lineCount: thread.lineCount + 1,
      unread: [...thread.unread, null],
      needsLlmCall: Object.keys(thread.openToolCalls).length === 0,
    })
  }

  if (event.type === 'agent.steered') {
    return onSteered(state, event)
  }

  if (event.type === 'agent.turn.stopped') {
    return onTurnStopped(state, event)
  }

  if (event.type === 'approval.requested') {
    const approvalId = present(event.payload.approvalId) ?? `approval_${event.seq}`
    const owner = present(event.threadId) ?? DEFAULT_THREAD_ID

    return { ...state, pendingApprovals: { ...state.pendingApprovals, [approvalId]: owner } }
  }

  if (event.type === 'approval.decided' || event.type === 'approval.timed_out') {
    const approvalId = present(event.payload.approvalId)

    return {
      ...state,
      pendingApprovals: approvalId === null ? {} : withoutKey(state.pendingApprovals, approvalId),
    }
  }

  return state
}

export function reduceSessionActivity(
  state: SessionActivityState,
  event: ActivityEvent,
): SessionActivityState {
  return reduceRunEvent(state, event) ?? reduceAgentEvent(state, event)
}
