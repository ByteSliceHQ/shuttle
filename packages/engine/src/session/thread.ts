import { Option, Predicate, Schema } from 'effect'

import { reflectionRunId } from '@shuttle/api'
import { decodeRepoRefsSync, type RepoRef } from '@shuttle/core/repo-ref'
import {
  decodeSessionWaitTag,
  SessionInputSchema,
  type PlanItem,
  type SessionInput,
} from '@shuttle/core/session'
import { decodeSessionEventInput, type SessionEventInput } from '@shuttle/core/session-events'
import { hostPlanBrief, samePlanItems } from '@shuttle/core/session-progress'
import type { SessionEnvironment } from '@shuttle/sandbox/environment'
import {
  cancel,
  createWaitId,
  emit,
  invoke,
  launch,
  spawn,
  wait,
  asJson,
  type JsonValue,
  type RuntimeEffect,
  type ThreadDefinition,
} from '@swirls/looms/core'

import { withAttachmentManifest } from '../assets/sandbox'
import { teamOfLaunch } from '../team/describe'
import { SHUTTLE_TEAMS } from '../team/offered'
import { startedAnswer } from '../team/recruit'
import { workingMembers, type SessionTeams, type ShuttleTeam } from '../team/team'
import { attributed, attributedWithFiles } from './attribution'
import { isHardStop } from './hard-stop'
import {
  labelOf,
  MAX_HELPERS,
  outputText,
  recruitedRole,
  reportMessageId,
  reportText,
  taskLine,
  type HelperRecord,
  type HelperReport,
  type PendingRecruit,
  type RefusedRecruit,
  type ReportStatus,
} from './helpers'
import { environmentJson, planItemJson, repoRefJson, type JsonObjectBuilder } from './json-object'
import {
  buildLeadInput,
  leadChildThreadId,
  leadEndReason,
  initialLead,
  liveLeadThreadId,
  markLeadDown,
  markLeadLive,
  queueForLead,
  shouldSpawnLead,
  spawnReason,
  type LeadState,
  queuedAttachments,
} from './lead'
import { HOST_AUTHOR } from './plan'
import {
  actorOfEvent,
  appendPrPublishEffects,
  decidedByPolicy,
  withPrApprovalDecision,
} from './publish-effects'
import { reportEvent, routeForEffects, steerEvent, stopReachesLead } from './route-effects'
import { savedStop, saveTag } from './save-work'
import {
  shuttleModule,
  type AttachmentRef,
  type MessageAuthor,
  type MessageReference,
} from './scope'
import {
  withPrProposal,
  withPrPublishSettled,
  withStackPublished,
  type PendingPrPublish,
  type SessionRepoStack,
} from './stack-state'

export type { SessionRepoStack, SessionStackLayer, SessionStackNative } from './stack-state'

export type InterjectionKind = 'question' | 'idea' | 'constraint' | 'correction' | 'task' | 'stop'

/** What `shuttle.routed` records of a message the session passed on. */
type RoutedPayload = {
  messageId: string
  kind: InterjectionKind
  targetThreadId: string | null
  summary: string
  queued: boolean
  lead: boolean
  steeredThreadId?: string
}

export interface PendingMessage {
  readonly messageId: string
  readonly text: string
  readonly forceKind?: InterjectionKind
  readonly targetThreadId?: string
  readonly author?: MessageAuthor
  readonly attachments?: readonly AttachmentRef[]
  readonly references?: readonly MessageReference[]
}

export interface PendingRoute {
  readonly messageId: string
  readonly kind: InterjectionKind
  readonly targetThreadId: string | null
  readonly text: string
  readonly author?: MessageAuthor
  readonly attachments?: readonly AttachmentRef[]
  readonly references?: readonly MessageReference[]
}

export interface SessionPullRef {
  /** The `RepoRef` id of the pull request's repository, when the request named it. */
  readonly repo?: string
  readonly fullName: string
  readonly number: number
  readonly headSha: string
  readonly baseSha: string
}

/** A message handed to an agent, to be read at its next step. */
export interface SteeredMessage {
  readonly messageId: string
  readonly threadId: string
}

/**
 * What became of a message a person took back: dropped while the session held it, forwarded to
 * the agent it waits for, or refused once read or never had.
 */
export interface Withdrawal {
  readonly messageId: string
  readonly outcome: 'withdrawn' | 'forwarded' | 'refused'
  readonly threadId?: string
}

/** How many steered messages the session remembers, to withdraw one from its agent. */
const STEERED_KEPT = 50

/** Take back a message: drop it while the session holds it, else ask the agent it waits for. */
function withdrawMessage(state: SessionState, messageId: string): SessionState {
  const held = (message: PendingMessage) => message.messageId === messageId
  const steered = state.steered.find((message) => message.messageId === messageId)
  const lead = state.lead

  const record = (withdrawal: Withdrawal): Withdrawal[] => [
    ...state.withdrawals.filter((item) => item.messageId !== messageId),
    withdrawal,
  ]

  if (state.pendingMessages.some(held)) {
    return {
      ...state,
      pendingMessages: state.pendingMessages.filter((message) => !held(message)),
      withdrawals: record({ messageId, outcome: 'withdrawn' }),
    }
  }

  if (lead.status !== 'live' && lead.queued.some(held)) {
    return {
      ...state,
      lead: { ...lead, queued: lead.queued.filter((message) => !held(message)) },
      withdrawals: record({ messageId, outcome: 'withdrawn' }),
    }
  }

  // Being handed on now: what became of it is known once it is.
  if (state.pendingRoute?.messageId === messageId) {
    return { ...state, withdrawOnRoute: messageId }
  }

  if (steered !== undefined) {
    return {
      ...state,
      steered: state.steered.filter((message) => message.messageId !== messageId),
      withdrawals: record({ messageId, outcome: 'forwarded', threadId: steered.threadId }),
    }
  }

  return { ...state, withdrawals: record({ messageId, outcome: 'refused' }) }
}

export interface SessionState {
  /**
   * Everyone who has spoken in the session, starting with the person who began it. Once there
   * is more than one, agents are told who each message is from.
   */
  readonly speakerIds: readonly string[]
  readonly initialAttachments?: readonly AttachmentRef[]
  readonly goal: string
  readonly repoUrl: string | null
  readonly folderId: string | null
  /** What the host that started the session attached to it. Absent for sessions Shuttle started. */
  readonly hostMetadata?: Readonly<Record<string, string>>
  /** The plan the host laid out before the session started. Absent: none. */
  readonly hostPlan?: readonly PlanItem[]
  /**
   * The steps the host gave the session, as the plan last recorded them: what the lead is told
   * when it starts. Absent: the host gave none, or took them back.
   */
  readonly givenPlan?: readonly PlanItem[]
  /**
   * The revision at which the host last replaced the plan after the session started, which the
   * lead is told of in a message. Absent: the plan is the one the session started with.
   */
  readonly planNotice?: number
  readonly workspaceRunId: string | null
  readonly sandboxName: string | null
  readonly repos: readonly RepoRef[]
  /** Per repository id, the commit the session starts from. Absent: each default branch's head. */
  readonly baseShas?: Readonly<Record<string, string>>
  /** Setup commands and environment variable names, when the session has them. Never values. */
  readonly environment?: SessionEnvironment
  /** How the branches the session publishes are named, when its host chose. */
  readonly changeBranches?: { readonly prefix: string }
  /** True once the session's setup commands have been run and reported. */
  readonly setupReported?: boolean
  readonly lessons: readonly { id: string; text: string; scope?: string }[]
  readonly playbookVersion: number
  readonly playbookRunId: string | null
  /**
   * The name of the team of agents the session was started on. Absent or null: the host's
   * default team. A session on a pull request is on the review team whatever this says.
   */
  readonly team: string | null
  /** The team's lead: its thread, and what it starts with when it is started again. */
  readonly lead: LeadState
  /**
   * The reviewer of a session saved before a reviewer was its session's lead, until it is taken
   * for the lead; see `ledByItsReviewer`. Never set in a session started since.
   */
  readonly reviewerThreadId?: string
  /** What waited for a lead when that reviewer became it, which it is handed. */
  readonly heldForReviewer?: readonly PendingMessage[]
  readonly pendingMessages: readonly PendingMessage[]
  readonly pendingRoute: PendingRoute | null
  /** The threads answering a question beside the work, while each does. */
  readonly asides: readonly string[]
  /** The threads of the team's working members: every agent the lead handed work to. */
  readonly workerThreadIds: readonly string[]
  readonly processedMessageIds: readonly string[]
  /**
   * The latest messages people sent the work after its goal, as the agents were given them,
   * oldest first: what the aside is told was asked.
   */
  readonly said: readonly string[]
  /** Messages handed to an agent for its next step, newest last: they can still be withdrawn. */
  readonly steered: readonly SteeredMessage[]
  /** Messages a person took back, and what became of each, until that is recorded. */
  readonly withdrawals: readonly Withdrawal[]
  /** A message taken back while it was being handed on: settled once it is. */
  readonly withdrawOnRoute: string | null
  readonly reflectionLaunched: boolean
  /**
   * The latest message handed to the live lead that it has not replied to: its exchange is still
   * open.
   */
  readonly leadReplyTo: string | null
  /** True once the lead has answered a message it was handed after the session's goal. */
  readonly leadReplied: boolean
  /**
   * True while what the lead owes a reply to is only a helper's report: answering one is not
   * answering a person, so it does not count toward `leadReplied`.
   */
  readonly leadReplyReport: boolean
  /** Agents the session was asked to start and will, in the order they were asked for. */
  readonly pendingRecruits: readonly PendingRecruit[]
  /** Requests the session will not start, until it has answered each. */
  readonly refusedRecruits: readonly RefusedRecruit[]
  /** The agents the session started for another, by thread, while each works. */
  readonly helpers: Readonly<Record<string, HelperRecord>>
  /** What ended agents reported, until each is passed to whoever asked for it. */
  readonly pendingReports: readonly HelperReport[]
  /**
   * True from a stop that reached the lead until the next message: a request that was already
   * on its way when the lead was stopped is refused, so nothing starts behind the stop.
   */
  readonly recruitHold: boolean
  readonly sandboxBound: boolean
  readonly parked: boolean
  /** Bumped whenever the mailbox wait settles so Looms will re-arm it. */
  readonly mailboxEpoch: number
  readonly pull: SessionPullRef | null
  /** Pending PR publish waiting for approval or effect completion. */
  readonly pendingPrPublish: PendingPrPublish | null
  /** Per-repo stack of published layers (local branch ↔ remote PR). */
  readonly stacks: Readonly<Record<string, SessionRepoStack>>
  /**
   * The event the session last stopped working at, until its work as it stood then is saved or
   * could not be. Absent: nothing to save.
   */
  readonly saving?: number
  /** A save that failed for good, until `work.save_failed` is on the log. */
  readonly unsaved?: { readonly seq: number; readonly error: string }
  /** Rejected publish gate whose `pr.discarded` settles the proposing tool call. */
  readonly discardedPrApprovalId: string | null
  /** The latest proposal taken up, so its copy in the mailbox wake is not taken for a new one. */
  readonly proposedPrApprovalId?: string | null
  /**
   * A pull request asked for from the session's PR button, until its publish gate opens. Absent
   * in sessions from before the button.
   */
  readonly pendingPrRequest?: {
    readonly approvalId: string
    readonly title: string
    readonly body: string
    readonly draft: boolean
    readonly repo: string | null
  } | null
  readonly pendingReviewSubmit: {
    readonly approvalId: string
    readonly fullName: string
    readonly number: number
    readonly commitId: string
    readonly summary: string
    readonly verdict: 'approve' | 'request_changes' | 'comment'
    readonly comments: readonly {
      readonly path: string
      readonly line: number
      readonly side: 'LEFT' | 'RIGHT'
      readonly body: string
    }[]
    readonly status: 'awaiting_approval' | 'submitting'
  } | null
}

/** What a message carries besides its text, from one record of it to the next. */
type Carried = {
  author?: MessageAuthor
  attachments?: readonly AttachmentRef[]
  references?: readonly MessageReference[]
}

/** `author`, `attachments` and `references`, each only when there is one. */
function carried(source: Carried | undefined): Carried {
  const present: Carried = {}

  if (source?.author !== undefined) {
    present.author = source.author
  }

  if (source?.attachments !== undefined && source.attachments.length > 0) {
    present.attachments = source.attachments
  }

  if (source?.references !== undefined && source.references.length > 0) {
    present.references = source.references
  }

  return present
}

/** True for a string that is neither missing nor empty. */
function isPresent(value: string | undefined | null): value is string {
  return value !== undefined && value !== null && value !== ''
}

/** The first line of `text`, kept short enough for a pull request title. */
function firstLine(text: string): string {
  const line = text.trim().split('\n')[0]?.trim() ?? ''

  return line.length > 72 ? `${line.slice(0, 71).trimEnd()}…` : line
}

/** Once a requested pull request's gate is open, the request is done. */
function settlePrRequest(state: SessionState, approvalId: JsonValue | undefined): SessionState {
  const request = state.pendingPrRequest

  return request !== undefined && request !== null && request.approvalId === approvalId
    ? { ...state, pendingPrRequest: null }
    : state
}

/** A person's answer to a review gate: the review to send, as its form wrote it. */
const ReviewAnswerSchema = Schema.Struct({
  summary: Schema.optional(Schema.String),
  verdict: Schema.optional(Schema.Literals(['approve', 'request_changes', 'comment'])),
  comments: Schema.optional(
    Schema.Array(
      Schema.Struct({
        path: Schema.String,
        line: Schema.Finite,
        side: Schema.optional(Schema.Literals(['LEFT', 'RIGHT'])),
        body: Schema.String,
      }),
    ),
  ),
  fullName: Schema.optional(Schema.String),
  number: Schema.optional(Schema.Finite),
  commitId: Schema.optional(Schema.String),
})

type ReviewAnswer = Schema.Schema.Type<typeof ReviewAnswerSchema>

/** A review gate's answer, or an empty one for an answer that is not a review. */
function readReviewAnswer(value: JsonValue | undefined): ReviewAnswer {
  return Option.getOrElse(Schema.decodeUnknownOption(ReviewAnswerSchema)(value), () => ({}))
}

/**
 * A session on a pull request saved before its reviewer was its lead kept that reviewer beside a
 * lead that never started. The reviewer is still there, waiting for messages, so it becomes the
 * lead: starting another would review the pull request a second time. What people sent such a
 * session waited for the lead that never came, so the reviewer is handed it.
 */
function ledByItsReviewer(state: SessionState): SessionState {
  const { lead, reviewerThreadId } = state

  if (reviewerThreadId === undefined || lead.status !== 'starting') {
    return state
  }

  const latest = lead.queued.at(-1)

  return {
    ...state,
    reviewerThreadId: undefined,
    heldForReviewer: lead.queued,
    lead: markLeadLive(lead, reviewerThreadId),
    leadReplyTo: latest?.messageId ?? state.leadReplyTo,
    steered: [
      ...state.steered,
      ...lead.queued.map(({ messageId }) => ({ messageId, threadId: reviewerThreadId })),
    ].slice(-STEERED_KEPT),
  }
}

/** True for an event that ends a thread. */
function isThreadEnd(event: SessionEventInput | undefined): event is ThreadEnd {
  return (
    event?.type === 'runtime.thread.completed' ||
    event?.type === 'runtime.thread.failed' ||
    event?.type === 'runtime.thread.cancelled'
  )
}

/** How many of the latest messages to the work the session keeps for its aside. */
const SAID_KEPT = 12

/**
 * What a message is: the kind the person gave it, or a stop. Any other is passed on as it is, for
 * the lead to decide what it is.
 */
function kindOf(message: Pick<PendingMessage, 'forceKind' | 'text'>): InterjectionKind {
  if (message.forceKind !== undefined) {
    return message.forceKind
  }

  return isHardStop(message.text) ? 'stop' : 'task'
}

/** Drop a finished child from the workers and asides, and demote the lead if it was the lead. */
function applyChildTerminal(
  state: SessionState,
  threadId: string,
  reason: ReturnType<typeof leadEndReason>,
): SessionState {
  const lead = markLeadDown(state.lead, threadId, reason)
  const demoted = lead !== state.lead

  return {
    ...state,
    lead,
    reflectionLaunched: demoted ? false : state.reflectionLaunched,
    // A lead that is gone replies to nothing: what it was handed goes to the next one.
    leadReplyTo: demoted ? null : state.leadReplyTo,
    workerThreadIds: state.workerThreadIds.filter((id) => id !== threadId),
    asides: state.asides.filter((id) => id !== threadId),
  }
}

/** Why an agent's thread ended, from the event that says it did. */
/** The events that end a thread, as a wait's wake-up carries them. */
type ThreadEnd = Extract<
  SessionEventInput,
  { type: 'runtime.thread.completed' | 'runtime.thread.failed' | 'runtime.thread.cancelled' }
>

/** What a helper ended with: its output, or why it failed. */
function endedText(ended: ThreadEnd | undefined): string {
  if (ended?.type === 'runtime.thread.completed') {
    return outputText(ended.payload.output)
  }

  return ended?.type === 'runtime.thread.failed' ? ended.payload.error : ''
}

function endedAs(type: ThreadEnd['type'] | undefined): ReportStatus {
  if (type === 'runtime.thread.completed') {
    return 'completed'
  }

  return type === 'runtime.thread.cancelled' ? 'stopped' : 'failed'
}

/**
 * The session after a person stopped its lead's turn from outside the conversation. Every agent
 * the session started for the lead is cancelled and ends without a report, and nothing the lead
 * asked for and has not got is started or passed on behind the stop, so nothing wakes it. The
 * hold lasts until the lead is handed something new to work on.
 */
function withLeadStopped(state: SessionState): SessionState {
  return {
    ...state,
    helpers: Object.fromEntries(
      Object.entries(state.helpers).map(([threadId, record]) => [
        threadId,
        { ...record, silent: true, stray: true },
      ]),
    ),
    pendingRecruits: [],
    refusedRecruits: [],
    pendingReports: [],
    recruitHold: true,
  }
}

/**
 * An agent the session started for another has ended: its record goes, and what it ended with
 * is kept for whoever asked for it. One the session was stopped with says nothing, however it
 * ended, so nothing wakes a lead a person just stopped. Its end can be seen twice, by its own
 * wait and by the mailbox, and the second time finds no record.
 */
function settleHelper(
  state: SessionState,
  threadId: string,
  ended: ThreadEnd | undefined,
): SessionState {
  const record = state.helpers[threadId]

  if (record === undefined) {
    return state
  }

  const helpers = Object.fromEntries(
    Object.entries(state.helpers).filter(([id]) => id !== threadId),
  )

  if (record.silent === true) {
    return { ...state, helpers }
  }

  const status = endedAs(ended?.type)

  const report: HelperReport = {
    childThreadId: threadId,
    recruiter: record.recruiter,
    toolCallId: record.toolCallId,
    agent: record.agent,
    task: record.task,
    status,
    text: endedText(ended),
  }

  return { ...state, helpers, pendingReports: [...state.pendingReports, report] }
}

/** The wait on the lead's answer to `messageId`, which ends the exchange that message opened. */
function leadReplyWait(sessionThreadId: string, leadThreadId: string, messageId: string) {
  return wait({
    waitId: createWaitId(sessionThreadId, `lead_reply_${messageId}`),
    on: {
      type: 'shuttle.agent.replied',
      match: { threadId: leadThreadId, replyTo: messageId, status: 'answered' },
    },
    tag: { kind: 'shuttle-lead-reply', messageId },
  })
}

/**
 * The input a session was started with. Looms checks a launch against `SessionInputSchema`
 * before the session starts, so one that does not hold never gets here; a repository list that
 * names one directory twice fails the session here, loudly.
 */
/** A record with entries in it, or undefined for an empty or absent one. */
/** What of a recorded plan the session's own state follows. */
interface PlanUpdate {
  readonly items: readonly PlanItem[]
  readonly source: 'host' | 'agent'
  readonly revision: number
}

/**
 * The session's state after its plan changed. An agent's write moves the host's steps along; the
 * host's own replaces them, and its lead is owed word of it unless they are the steps the
 * session already had, as when the plan it started with is first recorded.
 */
function withPlanUpdate(state: SessionState, plan: PlanUpdate): SessionState {
  const given = state.givenPlan ?? []

  switch (plan.source) {
    case 'agent': {
      const ids = new Set(given.map((item) => item.id))

      return given.length === 0
        ? state
        : { ...state, givenPlan: plan.items.filter((item) => ids.has(item.id)) }
    }

    case 'host': {
      return samePlanItems(given, plan.items)
        ? state
        : {
            ...state,
            givenPlan: plan.items.length === 0 ? undefined : plan.items,
            planNotice: plan.revision,
          }
    }
  }
}

function nonEmpty(
  record: Readonly<Record<string, string>> | undefined,
): Readonly<Record<string, string>> | undefined {
  return record === undefined || Object.keys(record).length === 0 ? undefined : record
}

export function readSessionInput(value: JsonValue): SessionInput {
  const input = Schema.decodeUnknownSync(SessionInputSchema)(value)

  return { ...input, repos: decodeRepoRefsSync(input.repos ?? []) }
}

/**
 * The team a session runs on, from its own state: see `teamOfLaunch`.
 */
export function teamOfSession(
  teams: SessionTeams,
  state: Pick<SessionState, 'pull' | 'team'>,
): ShuttleTeam {
  return teamOfLaunch(teams, { team: state.team, review: state.pull !== null })
}

export function createSessionThread(
  teams: SessionTeams = SHUTTLE_TEAMS,
): ThreadDefinition<SessionState> {
  // Working members by team: the agents whose threads a session follows beside its lead's.
  const working = new Map(teams.offered.map((team) => [team.name, new Set(workingMembers(team))]))

  const isWorkingMember = (state: SessionState, definitionName: string | null): boolean =>
    definitionName !== null &&
    working.get(teamOfSession(teams, state).name)?.has(definitionName) === true

  return shuttleModule.thread<SessionState>({
    kind: 'shuttle-session',
    initialState: (ctx): SessionState => {
      const input = readSessionInput(ctx.input)
      const ownerId = input.ownerId ?? undefined

      return {
        speakerIds: isPresent(ownerId) ? [ownerId] : [],
        initialAttachments: input.attachments ?? [],
        goal: input.goal,
        repoUrl: input.repoUrl ?? null,
        folderId: input.folderId ?? null,
        hostMetadata: nonEmpty(input.hostMetadata),
        hostPlan: input.plan === undefined || input.plan.length === 0 ? undefined : input.plan,
        givenPlan: input.plan === undefined || input.plan.length === 0 ? undefined : input.plan,
        workspaceRunId: input.workspaceRunId ?? null,
        sandboxName: input.sandboxName ?? null,
        repos: input.repos ?? [],
        baseShas: nonEmpty(input.baseShas),
        environment: input.environment,
        changeBranches: input.changeBranches,
        lessons: input.lessons ?? [],
        playbookVersion: input.playbookVersion ?? 0,
        playbookRunId: input.playbookRunId ?? null,
        team: input.team ?? null,
        lead: initialLead(),
        pendingMessages: [],
        pendingRoute: null,
        asides: [],
        said: [],
        steered: [],
        withdrawals: [],
        withdrawOnRoute: null,
        leadReplyTo: null,
        leadReplied: false,
        leadReplyReport: false,
        pendingRecruits: [],
        refusedRecruits: [],
        helpers: {},
        pendingReports: [],
        recruitHold: false,
        workerThreadIds: [],
        processedMessageIds: [],
        reflectionLaunched: false,
        sandboxBound: false,
        pull: input.pull ?? null,
        pendingPrPublish: null,
        stacks: {},
        discardedPrApprovalId: null,
        pendingReviewSubmit: null,
        pendingPrRequest: null,
        parked: false,
        mailboxEpoch: 0,
      }
    },
    step(saved, event): SessionState {
      const state = ledByItsReviewer(saved)

      switch (event.type) {
        case 'runtime.thread.started': {
          return state
        }

        case 'shuttle.sandbox.bound': {
          return { ...state, sandboxBound: true }
        }

        case 'shuttle.setup.ran': {
          return { ...state, setupReported: true }
        }

        case 'shuttle.skills.placed': {
          return state
        }

        case 'shuttle.work.save_requested': {
          return { ...state, saving: event.payload.seq }
        }

        case 'shuttle.work.saved': {
          return state.saving === event.payload.seq ? { ...state, saving: undefined } : state
        }

        case 'shuttle.work.save_failed': {
          return state.unsaved?.seq === event.payload.seq ? { ...state, unsaved: undefined } : state
        }

        // A save that failed must not fail the session. Any other effect's failure does, as Looms
        // has it.
        case 'runtime.effect.failed': {
          const seq = savedStop(event.effectId)

          return seq === null
            ? state
            : {
                ...state,
                saving: state.saving === seq ? undefined : state.saving,
                unsaved: { seq, error: event.payload.error },
              }
        }

        case 'shuttle.plan.updated': {
          return withPlanUpdate(state, event.payload)
        }

        case 'shuttle.pr.proposed': {
          return settlePrRequest(
            withPrProposal(
              state,
              event.payload,
              event.payload.proposedBy ?? event.threadId ?? null,
            ),
            event.payload.approvalId,
          )
        }

        case 'shuttle.pr.requested': {
          // One publish at a time: while a gate is open or publishing, the button asks again later.
          if (state.pendingPrPublish !== null) {
            return state
          }

          return {
            ...state,
            pendingPrRequest: {
              approvalId: `pr_publish_${event.payload.requestId}`,
              title: event.payload.title,
              body: event.payload.body,
              draft: event.payload.draft,
              repo: event.payload.repo ?? null,
            },
          }
        }

        case 'approval.decided': {
          const approvalId = Predicate.isString(event.payload.approvalId)
            ? event.payload.approvalId
            : ''

          const prNext = withPrApprovalDecision(state, event.payload, {
            at: event.ts,
            approvedBy: actorOfEvent(event),
            byPolicy: decidedByPolicy(event),
          })

          if (prNext) {
            return prNext
          }

          if (approvalId.startsWith('pr_review_')) {
            if (event.payload.outcome !== 'approve') {
              return { ...state, pendingReviewSubmit: null }
            }

            const answer = readReviewAnswer(event.payload.payload)
            const verdict = answer.verdict ?? 'comment'

            const comments = (answer.comments ?? []).map((comment) => ({
              path: comment.path,
              line: comment.line,
              side: comment.side ?? 'RIGHT',
              body: comment.body,
            }))

            const pull = state.pull
            const gateFullName = answer.fullName ?? ''
            const gateNumber = answer.number ?? 0
            const gateCommitId = answer.commitId ?? ''

            return {
              ...state,
              pendingReviewSubmit: {
                approvalId,
                // The session knows which pull request it reviews; what the gate carries is only
                // a fallback for a session that was not started on one.
                fullName: pull !== null && pull.fullName !== '' ? pull.fullName : gateFullName,
                number: pull !== null && pull.number !== 0 ? pull.number : gateNumber,
                commitId: gateCommitId !== '' ? gateCommitId : (pull?.headSha ?? ''),
                summary: answer.summary ?? 'Shuttle review',
                verdict,
                comments,
                status: 'submitting',
              },
            }
          }

          return state
        }

        case 'shuttle.pr.published': {
          return withStackPublished(
            withPrPublishSettled(state, event.payload.approvalId),
            event.payload,
          )
        }

        case 'shuttle.pr.publish_failed': {
          return withPrPublishSettled(state, event.payload.approvalId)
        }

        case 'shuttle.review.submitted': {
          return { ...state, pendingReviewSubmit: null }
        }

        case 'shuttle.review.submit_failed': {
          return { ...state, pendingReviewSubmit: null }
        }

        case 'shuttle.playbook.loaded': {
          return {
            ...state,
            playbookVersion: event.payload.version,
            lessons: event.payload.lessons,
          }
        }

        case 'shuttle.agent.spawned': {
          const { childThreadId, role } = event.payload

          switch (role) {
            // A session on a pull request is led by its reviewer.
            case 'reviewer':

            case 'lead': {
              return { ...state, lead: markLeadLive(state.lead, childThreadId) }
            }

            case 'aside': {
              return { ...state, asides: [...state.asides, childThreadId] }
            }

            case 'helper':

            case 'member': {
              const { toolCallId, recruiter, agent } = event.payload

              const followed: SessionState = state.workerThreadIds.includes(childThreadId)
                ? state
                : { ...state, workerThreadIds: [...state.workerThreadIds, childThreadId] }

              // One the session started itself, for the agent that asked: it reports back.
              if (toolCallId === undefined || recruiter === undefined) {
                return followed
              }

              const asked = state.pendingRecruits.find(
                (recruit) => recruit.toolCallId === toolCallId && recruit.recruiter === recruiter,
              )

              // One nobody is waiting for any more started behind a stop that dropped the
              // request for it: it is stopped too, and says nothing.
              const stray = asked === undefined && state.recruitHold

              const record: HelperRecord = {
                recruiter,
                toolCallId,
                agent,
                role,
                task: asked === undefined ? '' : taskLine(asked.task),
                steered: isWorkingMember(state, agent),
                silent: stray,
                stray,
              }

              return {
                ...followed,
                pendingRecruits: state.pendingRecruits.filter((recruit) => recruit !== asked),
                helpers: { ...state.helpers, [childThreadId]: record },
              }
            }

            default: {
              const exhaustive: never = role

              return exhaustive
            }
          }
        }

        case 'shuttle.helper.requested': {
          const { toolCallId, recruiter, agent, task, input } = event.payload
          const pending = state.pendingRecruits
          const refused = state.refusedRecruits
          const atWork = Object.values(state.helpers)

          const sameCall = (known: { readonly toolCallId: string; readonly recruiter: string }) =>
            known.toolCallId === toolCallId && known.recruiter === recruiter

          // A request delivered again is the one already taken up.
          if (pending.some(sameCall) || refused.some(sameCall) || atWork.some(sameCall)) {
            return state
          }

          const role = recruitedRole(
            teamOfSession(teams, state),
            liveLeadThreadId(state.lead),
            recruiter,
            agent,
          )

          const refuse = (error: string): SessionState => ({
            ...state,
            refusedRecruits: [...refused, { toolCallId, recruiter, agent, error }],
          })

          if (state.recruitHold) {
            return refuse('The session was stopped, so nothing new is started. Wait for a message.')
          }

          if (role === null) {
            return refuse(`"${agent}" is not an agent you can start in this session.`)
          }

          if (atWork.length + pending.length >= MAX_HELPERS) {
            return refuse(
              `${MAX_HELPERS} agents you started are still working, which is the most a session runs at once. Wait for one to report before you start another.`,
            )
          }

          return {
            ...state,
            pendingRecruits: [
              ...pending,
              { toolCallId, recruiter, agent, role, task, input: asJson(input) },
            ],
          }
        }

        case 'shuttle.turn.stop.requested': {
          const lead = liveLeadThreadId(state.lead)

          const { threadId } = event.payload

          // Only a stop of the lead, or of the whole session, reaches what the session started
          // for it.
          return threadId === undefined || threadId === lead ? withLeadStopped(state) : state
        }

        case 'shuttle.helper.refused': {
          const { toolCallId, recruiter } = event.payload

          return {
            ...state,
            refusedRecruits: state.refusedRecruits.filter(
              (refused) => refused.toolCallId !== toolCallId || refused.recruiter !== recruiter,
            ),
          }
        }

        case 'shuttle.helper.reported': {
          const { childThreadId, messageId } = event.payload

          const pendingReports = state.pendingReports.filter(
            (report) => report.childThreadId !== childThreadId,
          )

          // The lead owes the report an answer, which holds reflection off until it has given
          // one. A person's message it still owes an answer to keeps counting as one.
          return {
            ...state,
            pendingReports,
            leadReplyTo: messageId,
            leadReplyReport: isPresent(state.leadReplyTo) ? state.leadReplyReport : true,
          }
        }

        case 'shuttle.user.said': {
          const payload = event.payload

          if (state.processedMessageIds.includes(payload.messageId)) {
            return state
          }

          const author = payload.author

          return {
            ...state,
            speakerIds:
              author !== undefined && !state.speakerIds.includes(author.id)
                ? [...state.speakerIds, author.id]
                : state.speakerIds,
            pendingMessages: [
              ...state.pendingMessages,
              {
                messageId: payload.messageId,
                text: payload.text,
                forceKind: payload.forceKind,
                targetThreadId: payload.targetThreadId,
                ...carried(payload),
              },
            ],
            processedMessageIds: [...state.processedMessageIds, payload.messageId],
            parked: false,
            // Signals can arrive with no armed mailbox; bump so idle wait can re-register.
            mailboxEpoch: state.mailboxEpoch + 1,
          }
        }

        case 'shuttle.user.withdrew':
          return withdrawMessage(state, event.payload.messageId)

        case 'shuttle.message.withdraw.handled':
          return {
            ...state,
            withdrawals: state.withdrawals.filter(
              (item) => item.messageId !== event.payload.messageId,
            ),
          }

        case 'shuttle.message.dequeued': {
          const payload = event.payload

          const bypassed = state.pendingMessages.find(
            (message) => message.messageId === payload.messageId,
          )

          return {
            ...state,
            pendingMessages: state.pendingMessages.filter(
              (message) => message.messageId !== payload.messageId,
            ),
            pendingRoute: {
              messageId: payload.messageId,
              kind: payload.kind,
              targetThreadId: payload.targetThreadId,
              text: payload.text,
              ...carried(bypassed),
            },
            mailboxEpoch: state.mailboxEpoch + 1,
          }
        }

        case 'runtime.wait.satisfied': {
          const tag = decodeSessionWaitTag(event.payload.tag)
          const embedded = decodeSessionEventInput(event.payload.event)
          const ended = isThreadEnd(embedded) ? embedded : undefined
          // Stable wait ids stay completed forever unless we bump the epoch.
          const base = { ...state, mailboxEpoch: state.mailboxEpoch + 1 }

          // The lead answered the latest message it was handed: its exchange is over.
          if (tag?.kind === 'shuttle-lead-reply') {
            if (!isPresent(base.leadReplyTo) || tag.messageId !== base.leadReplyTo) {
              return base
            }

            return {
              ...base,
              leadReplyTo: null,
              leadReplyReport: false,
              // Answering a helper's report is not answering a person.
              leadReplied: base.leadReplyReport ? base.leadReplied : true,
            }
          }

          if (tag?.kind === 'shuttle-aside' || tag?.kind === 'shuttle-worker') {
            const { childThreadId } = tag
            const settled = settleHelper(base, childThreadId, ended)

            return {
              ...settled,
              workerThreadIds: settled.workerThreadIds.filter((id) => id !== childThreadId),
              asides: settled.asides.filter((id) => id !== childThreadId),
            }
          }

          if (tag?.kind === 'shuttle-lead') {
            return applyChildTerminal(base, tag.childThreadId, leadEndReason(ended?.type))
          }

          // The lead's proposal reaches the root only through this mailbox wake, and the
          // embedded copy carries no threadId. Only the lead can propose PRs.
          if (embedded?.type === 'shuttle.pr.proposed') {
            return settlePrRequest(
              withPrProposal(
                base,
                embedded.payload,
                embedded.payload.proposedBy ?? liveLeadThreadId(base.lead),
              ),
              embedded.payload.approvalId,
            )
          }

          if (embedded?.type === 'agent.spawn.requested') {
            const { definitionName, childThreadId } = embedded.payload

            if (
              isWorkingMember(base, definitionName) &&
              isPresent(childThreadId) &&
              !base.workerThreadIds.includes(childThreadId)
            ) {
              return {
                ...base,
                workerThreadIds: [...base.workerThreadIds, childThreadId],
              }
            }
          }

          if (ended !== undefined) {
            const { threadId } = ended.payload

            return applyChildTerminal(
              settleHelper(base, threadId, ended),
              threadId,
              leadEndReason(ended.type),
            )
          }

          return base
        }

        case 'shuttle.routed': {
          const route = state.pendingRoute
          const queued = event.payload.queued === true
          // The lead owes this message a reply, so its exchange is open again.
          const handed = event.payload.lead === true

          // A stop that reached the lead stops what it started too: those agents end without a
          // report, and nothing it asked for and has not got is started behind the stop.
          const stopped =
            event.payload.kind === 'stop' && route !== null && stopReachesLead(state, route)

          const helpers = stopped
            ? Object.fromEntries(
                Object.entries(state.helpers).map(([threadId, record]) => [
                  threadId,
                  { ...record, silent: true },
                ]),
              )
            : state.helpers

          // A question is answered beside the work, so it is not something the work was asked.
          const said =
            route === null || route.kind === 'question'
              ? state.said
              : [...state.said, attributed(route, state.speakerIds)].slice(-SAID_KEPT)

          const routed: SessionState = {
            ...state,
            pendingRoute: null,
            withdrawOnRoute: null,
            mailboxEpoch: state.mailboxEpoch + 1,
            said,
            helpers,
            pendingRecruits: stopped ? [] : state.pendingRecruits,
            refusedRecruits: stopped ? [] : state.refusedRecruits,
            pendingReports: stopped ? [] : state.pendingReports,
            // The hold lasts until the lead is handed something new to work on.
            recruitHold: stopped || (!handed && state.recruitHold),
            steered:
              event.payload.steeredThreadId === undefined
                ? state.steered
                : [
                    ...state.steered,
                    { messageId: event.payload.messageId, threadId: event.payload.steeredThreadId },
                  ].slice(-STEERED_KEPT),
            leadReplyTo: handed ? event.payload.messageId : state.leadReplyTo,
            leadReplied: handed ? false : state.leadReplied,
            leadReplyReport: handed ? false : state.leadReplyReport,
            lead:
              queued && route !== null
                ? queueForLead(state.lead, {
                    messageId: route.messageId,
                    text: route.text,
                    ...carried(route),
                  })
                : state.lead,
          }

          // Taken back while it was handed on: now that it is, take it back from where it went.
          return state.withdrawOnRoute === event.payload.messageId
            ? withdrawMessage(routed, event.payload.messageId)
            : routed
        }

        case 'shuttle.reflection.launched': {
          return { ...state, reflectionLaunched: true }
        }

        // A vendor agent read the message while it worked: it is no longer the session's to take
        // back, and a withdraw of it is refused.
        case 'shuttle.steer.delivered': {
          const messageId = event.payload.messageId

          return state.steered.some((message) => message.messageId === messageId)
            ? {
                ...state,
                steered: state.steered.filter((message) => message.messageId !== messageId),
              }
            : state
        }

        case 'agent.context.compacted':
        case 'agent.effects.requested':
        case 'agent.lineage':
        case 'agent.message':
        case 'agent.message.received':
        case 'agent.reply':
        case 'agent.inbox.cancel.requested':
        case 'agent.inbox.message.submitted':
        case 'agent.inbox.steer.delivered':
        case 'agent.inbox.turn.closed':
        case 'agent.inbox.turn.started':
        case 'agent.spawn.requested':
        case 'agent.steered':
        case 'agent.tool.result':
        case 'agent.tool.progress':
        case 'agent.tool_call.requested':
        case 'agent.turn.retrying':
        case 'agent.steer.sent':
        case 'agent.steer.withdraw.requested':
        case 'agent.steer.withdrawn':
        case 'agent.steer.withdraw_refused':
        case 'agent.turn.cut_off':
        case 'agent.turn.settled':
        case 'agent.turn.started':
        case 'agent.turn.stopped':
        case 'agent.turn.text_delta':
        case 'agent.turn.thinking_delta':
        case 'agent.turn.usage':
        case 'approval.requested':
        case 'approval.timed_out':
        case 'evaluator.evaluated':
        case 'evaluator.requested':
        case 'runtime.child.close.requested':
        case 'runtime.child.settled':
        case 'runtime.effect.ambiguous':
        case 'runtime.effect.attempt.started':
        case 'runtime.effect.cancel.requested':
        case 'runtime.effect.cancelled':
        case 'runtime.effect.completed':
        case 'runtime.effect.dispatch.deferred':
        case 'runtime.effect.dispatched':
        case 'runtime.effect.heartbeat':
        case 'runtime.effect.queued':
        case 'runtime.effect.retry.scheduled':
        case 'runtime.effect.timed_out':
        case 'runtime.effect.worker.started':
        case 'runtime.fork.elided':
        case 'runtime.run.cancelled':
        case 'runtime.run.completed':
        case 'runtime.run.forked':
        case 'runtime.run.launched':
        case 'runtime.run.started':
        case 'runtime.signal.received':
        case 'runtime.snapshot.taken':
        case 'runtime.thread.cancel.requested':
        case 'runtime.thread.cancelled':
        case 'runtime.thread.completed':
        case 'runtime.thread.failed':
        case 'runtime.timer.fired':
        case 'runtime.timer.set':
        case 'runtime.wait.registered':
        case 'shuttle.agent.replied':
        case 'shuttle.browser.requested':
        case 'shuttle.command.left_running':
        case 'shuttle.plan.refused':
        case 'shuttle.pr.discarded':
        case 'shuttle.preview.opened':
        case 'shuttle.review.comment.drafted':
        case 'shuttle.sandbox.move_failed':
        case 'shuttle.sandbox.moved':
        case 'shuttle.team.changed':
        case 'shuttle.turn.billed':
        case 'shuttle.turn.thought':
        case 'shuttle.vendor.message':
        case 'shuttle.vendor.tool_finished':
        case 'shuttle.vendor.tool_started':
        case 'shuttle.vendor.turn_started':
          return state
      }
    },
    effects(saved, ctx) {
      const state = ledByItsReviewer(saved)
      const effects: RuntimeEffect[] = []
      const team = teamOfSession(teams, state)
      const leadThreadId = liveLeadThreadId(state.lead)

      if (!state.sandboxBound && isPresent(state.sandboxName)) {
        const bindInput: JsonObjectBuilder = {
          sandboxName: state.sandboxName,
          repos: state.repos.map(repoRefJson),
        }

        if (state.baseShas !== undefined) {
          bindInput.baseShas = { ...state.baseShas }
        }

        if (state.environment !== undefined) {
          bindInput.environment = environmentJson(state.environment)
        }

        if (state.changeBranches !== undefined) {
          bindInput.changeBranches = { prefix: state.changeBranches.prefix }
        }

        if (state.pull !== null) {
          const pull: JsonObjectBuilder = {
            fullName: state.pull.fullName,
            number: state.pull.number,
            headSha: state.pull.headSha,
            baseSha: state.pull.baseSha,
          }

          if (state.pull.repo !== undefined) {
            pull.repo = state.pull.repo
          }

          bindInput.pull = pull
        }

        if (state.hostMetadata !== undefined) {
          bindInput.hostMetadata = { ...state.hostMetadata }
        }

        effects.push(invoke('shuttle.bindSandbox', bindInput, 'bind_sandbox'))
      }

      // The plan the host laid out is written once, before anything works on it. The invoke key
      // makes this once a session, however often the session is decided.
      if (state.hostPlan !== undefined) {
        effects.push(
          invoke(
            'shuttle.updatePlan',
            { items: state.hostPlan.map(planItemJson), source: 'host', by: HOST_AUTHOR },
            'seed_plan',
          ),
        )
      }

      // Each repository's setup runs once the sandbox is bound, and is reported on the session.
      if (
        state.sandboxBound &&
        state.setupReported !== true &&
        (state.environment?.setup.length ?? 0) > 0
      ) {
        effects.push(invoke('shuttle.runSetup', {}, 'run_setup'))
      }

      // The session's skills go into its sandbox once it is bound, and are named on the session.
      // The invoke key makes this once a session, however often the session is decided.
      if (state.sandboxBound) {
        effects.push(invoke('shuttle.placeSkills', {}, 'place_skills'))
      }

      // Beside whatever else the session decides: saving never holds up a message.
      if (state.saving !== undefined) {
        effects.push(invoke('shuttle.saveWork', { seq: state.saving }, saveTag(state.saving)))
      }

      if (state.unsaved !== undefined) {
        effects.push(
          emit(
            shuttleModule.input('work.save_failed', state.unsaved),
            `save_failed_${state.unsaved.seq}`,
          ),
        )
      }

      appendPrPublishEffects(state, effects)

      // The PR button: open the publish gate on the lead's thread, so the card sits with the
      // agent's work. The gate's invoke key makes a repeat of this a no-op.
      if (
        state.pendingPrRequest !== undefined &&
        state.pendingPrRequest !== null &&
        state.pendingPrPublish === null
      ) {
        const request = state.pendingPrRequest

        const gateInput: JsonObjectBuilder = {
          approvalId: request.approvalId,
          title: request.title,
          body: request.body,
          draft: request.draft,
          repos: isPresent(request.repo) ? [request.repo] : [],
          fallbackTitle: firstLine(state.goal),
        }

        if (isPresent(request.repo)) {
          gateInput.repo = request.repo
        }

        if (isPresent(leadThreadId)) {
          gateInput.threadId = leadThreadId
        }

        effects.push(
          invoke('shuttle.preparePrPublishGate', gateInput, `prepare_pr_${request.approvalId}`),
        )
      }

      if (state.pendingReviewSubmit?.status === 'submitting') {
        const pending = state.pendingReviewSubmit

        effects.push(
          invoke(
            'shuttle.submitReview',
            {
              approvalId: pending.approvalId,
              threadId: leadThreadId,
              fullName: pending.fullName,
              number: pending.number,
              commitId: pending.commitId,
              summary: pending.summary,
              verdict: pending.verdict,
              comments: [...pending.comments],
            },
            `submit_review_${pending.approvalId}`,
          ),
        )
      }

      // A message a person took back: the agent it waits for is asked to drop it, and the
      // session records what became of it.
      for (const withdrawal of state.withdrawals) {
        if (withdrawal.outcome === 'forwarded' && withdrawal.threadId !== undefined) {
          effects.push(
            emit(
              {
                type: 'agent.steer.withdraw.requested',
                payload: { messageId: withdrawal.messageId },
                threadId: withdrawal.threadId,
              },
              `withdraw_${withdrawal.messageId}`,
            ),
          )
        }

        effects.push(
          emit(
            shuttleModule.input('message.withdraw.handled', withdrawal),
            `withdraw_handled_${withdrawal.messageId}`,
          ),
        )
      }

      // Route before spawning so task/idea/constraint can queue onto state, then the next
      // wake includes those messages in the lead's spawn input.
      if (state.pendingRoute !== null) {
        const route = state.pendingRoute

        const { summary, queued, lead, steeredThreadId } = routeForEffects(
          state,
          route,
          effects,
          ctx.ids,
          ctx.threadId,
          ctx.runId,
          team,
        )

        const handed = lead === true && leadThreadId !== null

        // Registered with the message itself, so the wait is there before the lead can answer.
        if (handed) {
          effects.push(leadReplyWait(ctx.threadId, leadThreadId, route.messageId))
        }

        const routed: RoutedPayload = {
          messageId: route.messageId,
          kind: route.kind,
          targetThreadId: route.targetThreadId,
          summary,
          queued,
          lead: handed,
        }

        if (steeredThreadId !== undefined) {
          routed.steeredThreadId = steeredThreadId
        }

        effects.push(emit(shuttleModule.input('routed', routed), `routed_${route.messageId}`))

        return effects
      }

      // A reviewer reads the pull request's own checkout, so it starts once that is there.
      if (shouldSpawnLead(state.lead) && (state.pull === null || state.sandboxBound)) {
        const { generation } = state.lead

        const childThreadId = leadChildThreadId(ctx.ids, ctx.threadId, generation, team.lead.name)

        const startingFiles = [
          ...(state.initialAttachments ?? []),
          ...queuedAttachments(state.lead),
        ]

        const leadInput: JsonObjectBuilder = {
          text: withAttachmentManifest(
            buildLeadInput({
              runId: ctx.runId,
              goal: state.goal,
              said: state.said,
              repoUrl: state.repoUrl,
              repos: state.repos,
              lessons: state.lessons,
              playbookVersion: state.playbookVersion,
              leadState: state.lead,
              speakerIds: state.speakerIds,
              lead: team.lead.name,
              reviews: state.pull !== null,
              givenPlan: state.givenPlan,
            }),
            ctx.runId,
            state.initialAttachments,
          ),
          repos: state.repos.map((repo) => repo.label),
          // Where the lead sends for the agents it recruits: the session starts them.
          sessionThreadId: ctx.threadId,
        }

        if (state.pull !== null) {
          leadInput.pull = {
            fullName: state.pull.fullName,
            number: state.pull.number,
            headSha: state.pull.headSha,
          }
        }

        if (startingFiles.length > 0) {
          leadInput.attachments = startingFiles
        }

        effects.push(
          emit(
            shuttleModule.input('playbook.loaded', {
              version: state.playbookVersion,
              lessons: state.lessons.map((lesson) => ({
                id: lesson.id,
                text: lesson.text,
                scope: lesson.scope,
              })),
            }),
            'playbook_loaded',
          ),
          emit(
            shuttleModule.input('agent.spawned', {
              childThreadId,
              agent: team.lead.name,
              role: state.pull === null ? 'lead' : 'reviewer',
              generation,
              reason: spawnReason(state.lead),
            }),
            `lead_spawned_${generation}`,
          ),
          spawn({
            childThreadId,
            kind: 'agent',
            definitionName: team.lead.name,
            input: leadInput,
          }),
        )
      }

      // Each once, however often the session is decided.
      if (leadThreadId !== null && state.lead.generation === 0) {
        for (const held of state.heldForReviewer ?? []) {
          effects.push(
            emit(
              steerEvent(
                leadThreadId,
                attributedWithFiles(held, state.speakerIds, ctx.runId),
                false,
                held.messageId,
                held.author?.id,
                held.attachments,
              ),
              `steer_held_${held.messageId}`,
            ),
          )
        }
      }

      // The host replaced the plan while the session runs: its lead is told the steps and their
      // ids as a message, once for each replacement however often the session is decided. With
      // no lead live it waits for one, which may then be told what it also started with.
      if (state.planNotice !== undefined && leadThreadId !== null) {
        const notice = `plan_notice_${state.planNotice}`

        effects.push(
          emit(reportEvent(leadThreadId, hostPlanBrief(state.givenPlan ?? []), notice), notice),
        )
      }

      const next = state.pendingMessages[0]

      if (next !== undefined) {
        effects.push(
          emit(
            shuttleModule.input('message.dequeued', {
              messageId: next.messageId,
              kind: kindOf(next),
              targetThreadId: next.targetThreadId ?? null,
              text: next.text,
            }),
            `message_dequeued_${next.messageId}`,
          ),
        )

        return effects
      }

      // Nothing is waiting to be routed, so a stop has had its say: what agents asked the session
      // to start is answered now, and what ended agents reported is passed on.
      for (const refused of state.refusedRecruits) {
        effects.push(
          emit(
            shuttleModule.input('helper.refused', {
              toolCallId: refused.toolCallId,
              recruiter: refused.recruiter,
              agent: refused.agent,
              error: refused.error,
            }),
            `helper_refused_${refused.recruiter}_${refused.toolCallId}`,
          ),
        )
      }

      for (const recruit of state.pendingRecruits) {
        // Named after who asked and the call that asked, so a decision made again starts the
        // same thread.
        const childThreadId = ctx.ids.derive('thread', [
          ctx.threadId,
          'helper',
          recruit.recruiter,
          recruit.toolCallId,
        ])

        effects.push(
          spawn({
            childThreadId,
            kind: 'agent',
            definitionName: recruit.agent,
            input: recruit.input,
          }),
          emit(
            shuttleModule.input('agent.spawned', {
              childThreadId,
              agent: recruit.agent,
              role: recruit.role,
              toolCallId: recruit.toolCallId,
              recruiter: recruit.recruiter,
              output: startedAnswer(childThreadId),
            }),
            `helper_spawned_${childThreadId}`,
          ),
        )
      }

      for (const [threadId, record] of Object.entries(state.helpers)) {
        if (record.stray === true) {
          effects.push(cancel(threadId, `stray_cancel_${threadId}`))
        }
      }

      for (const report of state.pendingReports) {
        // To the session's lead: the one that asked, or the one now in its place. With no lead
        // to read it, a report waits for the next one.
        if (leadThreadId === null) {
          continue
        }

        const messageId = reportMessageId(report.childThreadId)

        effects.push(
          emit(
            reportEvent(leadThreadId, reportText(labelOf(team, report.agent), report), messageId),
            `helper_report_${report.childThreadId}`,
          ),
        )

        // Registered with the report itself, so the wait is there before the lead can answer.
        effects.push(leadReplyWait(ctx.threadId, leadThreadId, messageId))

        effects.push(
          emit(
            shuttleModule.input('helper.reported', {
              childThreadId: report.childThreadId,
              recruiter: leadThreadId,
              agent: report.agent,
              toolCallId: report.toolCallId,
              status: report.status,
              messageId,
            }),
            `helper_reported_${report.childThreadId}`,
          ),
        )
      }

      for (const asideId of state.asides) {
        effects.push(
          wait({
            waitId: createWaitId(ctx.threadId, `aside_${asideId}`),
            on: {
              type: [
                'runtime.thread.completed',
                'runtime.thread.failed',
                'runtime.thread.cancelled',
              ],
              match: { threadId: asideId },
            },
            tag: { kind: 'shuttle-aside', childThreadId: asideId },
          }),
        )
      }

      // Dedicated waits so worker completion is tracked even if the mailbox is between arms.
      for (const workerId of state.workerThreadIds) {
        effects.push(
          wait({
            waitId: createWaitId(ctx.threadId, `worker_${workerId}`),
            on: {
              type: [
                'runtime.thread.completed',
                'runtime.thread.failed',
                'runtime.thread.cancelled',
              ],
              match: { threadId: workerId },
            },
            tag: { kind: 'shuttle-worker', childThreadId: workerId },
          }),
        )
      }

      if (leadThreadId !== null) {
        effects.push(
          wait({
            waitId: createWaitId(ctx.threadId, `lead_${leadThreadId}_${state.lead.generation}`),
            on: {
              type: [
                'runtime.thread.completed',
                'runtime.thread.failed',
                'runtime.thread.cancelled',
              ],
              match: { threadId: leadThreadId },
            },
            tag: {
              kind: 'shuttle-lead',
              childThreadId: leadThreadId,
              generation: state.lead.generation,
            },
          }),
        )
      }

      if (leadThreadId !== null && isPresent(state.leadReplyTo)) {
        effects.push(leadReplyWait(ctx.threadId, leadThreadId, state.leadReplyTo))
      }

      // Reflection runs once the session has gone quiet after a message beyond its goal: the lead
      // has answered the latest one it was handed, nobody it handed work to is still working,
      // and nothing is waiting to be routed (which returned above). A review is not reflected on.
      if (
        state.pull === null &&
        !state.reflectionLaunched &&
        leadThreadId !== null &&
        state.leadReplied &&
        !isPresent(state.leadReplyTo) &&
        state.workerThreadIds.length === 0 &&
        state.pendingRecruits.length === 0 &&
        state.pendingReports.length === 0 &&
        state.pendingMessages.length === 0
      ) {
        const reflectionRun = reflectionRunId(ctx.runId)

        effects.push(
          launch({
            runId: reflectionRun,
            kind: 'agent',
            definitionName: 'reflector',
            input: {
              text: `Reflect on session ${ctx.runId}. Propose one concrete lesson from friction (corrections, stops, tool failures).`,
              sessionRunId: ctx.runId,
              playbookRunId: state.playbookRunId,
            },
            close: 'wait',
          }),
          emit(
            shuttleModule.input('reflection.launched', { runId: reflectionRun }),
            'reflection_launched',
          ),
        )
      }

      effects.push(
        wait({
          waitId: createWaitId(ctx.threadId, `mailbox_${state.mailboxEpoch}`),
          on: {
            type: [
              'shuttle.user.said',
              'shuttle.pr.proposed',
              'shuttle.pr.requested',
              'shuttle.pr.published',
              'shuttle.pr.publish_failed',
              'shuttle.review.submitted',
              'shuttle.review.submit_failed',
              'approval.decided',
              'agent.spawn.requested',
              'runtime.thread.completed',
              'runtime.thread.failed',
              'runtime.thread.cancelled',
            ],
          },
          tag: { kind: 'shuttle-mailbox' },
        }),
      )

      return effects
    },
  })
}
