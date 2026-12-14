import { Predicate } from 'effect'

import { reflectionRunId } from '@shuttle/api'
import {
  decodeRepoRefsSync,
  readRepoRef,
  RepoRefInvalid,
  type RepoRef,
} from '@shuttle/core/repo-ref'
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
  type EventEnvelope,
  type JsonValue,
  type RuntimeEffect,
  type ThreadDefinition,
  isJsonObject,
} from '@swirls/looms/core'

import { AttachmentInputSchema } from '../agents/attachment-input'
import { intake, isHardStop } from '../agents/intake'
import { withAttachmentManifest } from '../assets/sandbox'
import { SHUTTLE_TEAMS } from '../team/conducted'
import { teamOfLaunch } from '../team/describe'
import { startedAnswer } from '../team/recruit'
import { workingMembers, type SessionTeams, type ShuttleTeam } from '../team/team'
import {
  buildConductorInput,
  conductorChildThreadId,
  conductorEndReason,
  initialConductor,
  liveConductorThreadId,
  markConductorDown,
  markConductorLive,
  queueForConductor,
  shouldSpawnConductor,
  spawnReason,
  type ConductorState,
  queuedAttachments,
} from './conductor'
import { ChangeBranchesZ, SessionEnvironmentZ } from './definitions'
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
import { environmentJson, repoRefJson, type JsonObjectBuilder } from './json-object'
import {
  actorOfEvent,
  appendPrPublishEffects,
  decidedByPolicy,
  withPrApprovalDecision,
} from './publish-effects'
import { routeForEffects, steerEvent, stopReachesLead } from './route-effects'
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

export interface PendingMessage {
  readonly messageId: string
  readonly text: string
  readonly forceKind?: InterjectionKind
  readonly targetThreadId?: string
  readonly author?: MessageAuthor
  readonly attachments?: readonly AttachmentRef[]
  readonly references?: readonly MessageReference[]
}

export interface ActiveIntake {
  readonly messageId: string
  readonly childThreadId: string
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

/** The evaluator an intake router labels each message with. */
const INTAKE = intake.name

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
  readonly team?: string | null
  /** The team's lead: its thread, and what it starts with when it is started again. */
  readonly conductor: ConductorState
  readonly briefVersion: number
  readonly briefText: string
  readonly pendingMessages: readonly PendingMessage[]
  readonly activeIntake: ActiveIntake | null
  readonly pendingRoute: PendingRoute | null
  readonly activeNarrators: readonly string[]
  /** The threads of the team's working members: every agent the lead handed work to. */
  readonly workerThreadIds: readonly string[]
  readonly processedMessageIds: readonly string[]
  readonly reflectionLaunched: boolean
  /**
   * The latest message handed to the live lead that it has not replied to: its exchange is still
   * open. Absent in sessions from before the session followed its lead's replies.
   */
  readonly leadReplyTo?: string | null
  /** True once the lead has answered a message it was handed after the session's goal. */
  readonly leadReplied?: boolean
  /**
   * True while what the lead owes a reply to is only a helper's report: answering one is not
   * answering a person, so it does not count toward `leadReplied`.
   */
  readonly leadReplyReport?: boolean
  /** Agents the session was asked to start and will, in the order they were asked for. */
  readonly pendingRecruits?: readonly PendingRecruit[]
  /** Requests the session will not start, until it has answered each. */
  readonly refusedRecruits?: readonly RefusedRecruit[]
  /** The agents the session started for another, by thread, while each works. */
  readonly helpers?: Readonly<Record<string, HelperRecord>>
  /** What ended agents reported, until each is passed to whoever asked for it. */
  readonly pendingReports?: readonly HelperReport[]
  /**
   * True from a stop that reached the lead until the next message: a request that was already
   * on its way when the lead was stopped is refused, so nothing starts behind the stop.
   */
  readonly recruitHold?: boolean
  /** The thread of the lead of a session on a pull request, once it has started. */
  readonly reviewerThreadId?: string
  readonly sandboxBound: boolean
  readonly parked: boolean
  /** Bumped whenever the mailbox wait settles so Looms will re-arm it. */
  readonly mailboxEpoch: number
  readonly pull: SessionPullRef | null
  readonly reviewerSpawned: boolean
  /** Pending PR publish waiting for approval or effect completion. */
  readonly pendingPrPublish: PendingPrPublish | null
  /** Per-repo stack of published layers (local branch ↔ remote PR). */
  readonly stacks: Readonly<Record<string, SessionRepoStack>>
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

function asObject(value: JsonValue | undefined): { [key: string]: JsonValue } {
  return isJsonObject(value) ? value : {}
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

function objectPayload(event: EventEnvelope): { [key: string]: JsonValue } {
  return asObject(event.payload)
}

function asString(value: JsonValue | undefined): string | null {
  return Predicate.isString(value) ? value : null
}

type EventLike = {
  readonly type: string | undefined
  readonly payload: JsonValue | undefined
  readonly threadId: string | undefined
}

/** The checked fields of an event embedded in a wait wake-up, or null when it is not an object. */
function asEventLike(value: JsonValue | undefined): EventLike | null {
  if (!isJsonObject(value)) {
    return null
  }

  const { type, payload, threadId } = value

  return {
    type: Predicate.isString(type) ? type : undefined,
    payload,
    threadId: Predicate.isString(threadId) ? threadId : undefined,
  }
}

function readKind(value: JsonValue | undefined): InterjectionKind | null {
  return value === 'question' ||
    value === 'idea' ||
    value === 'constraint' ||
    value === 'correction' ||
    value === 'task' ||
    value === 'stop'
    ? value
    : null
}

function kindFromEvaluator(event: EventEnvelope, fallback?: InterjectionKind): InterjectionKind {
  const payload = objectPayload(event)
  const embedded = asEventLike(payload.event)
  const embeddedPayload = asObject(embedded?.payload)

  const output = Predicate.isObject(embeddedPayload.output)
    ? asObject(embeddedPayload.output)
    : embeddedPayload

  const route = readKind(output.route)

  if (route !== null) {
    return route
  }

  const answers = asObject(output.answers)
  const kindAnswer = asObject(answers.kind)
  const fromAnswer = readKind(kindAnswer.value)

  if (fromAnswer !== null) {
    return fromAnswer
  }

  return fallback ?? 'task'
}

/**
 * What a message is without asking intake: the kind the person gave it, or a stop. Where the
 * team's lead takes every message itself (`direct`), any other is passed on as it is, for the
 * lead to decide what it is.
 */
function bypassIntakeKind(message: PendingMessage, team: ShuttleTeam): InterjectionKind | null {
  if (message.forceKind !== undefined) {
    return message.forceKind
  }

  if (isHardStop(message.text)) {
    return 'stop'
  }

  return team.router.kind === 'direct' ? 'task' : null
}

/** Drop a finished child from workers/narrators, and demote the conductor if it matches. */
function applyChildTerminal(
  state: SessionState,
  threadId: string,
  reason: ReturnType<typeof conductorEndReason>,
): SessionState {
  const conductor = markConductorDown(state.conductor, threadId, reason)
  const demoted = conductor !== state.conductor

  return {
    ...state,
    conductor,
    reflectionLaunched: demoted ? false : state.reflectionLaunched,
    // A lead that is gone replies to nothing: what it was handed goes to the next one.
    leadReplyTo: demoted ? null : (state.leadReplyTo ?? null),
    workerThreadIds: state.workerThreadIds.filter((id) => id !== threadId),
    activeNarrators: state.activeNarrators.filter((id) => id !== threadId),
  }
}

/** Why an agent's thread ended, from the event that says it did. */
function endedAs(type: string | undefined): ReportStatus {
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
      Object.entries(state.helpers ?? {}).map(([threadId, record]) => [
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
  ended: EventLike | null,
): SessionState {
  const record = state.helpers?.[threadId]

  if (record === undefined) {
    return state
  }

  const helpers = Object.fromEntries(
    Object.entries(state.helpers ?? {}).filter(([id]) => id !== threadId),
  )

  if (record.silent === true) {
    return { ...state, helpers }
  }

  const status = endedAs(ended?.type)

  const payload = asObject(ended?.payload)

  const report: HelperReport = {
    childThreadId: threadId,
    recruiter: record.recruiter,
    toolCallId: record.toolCallId,
    agent: record.agent,
    task: record.task,
    status,
    text: status === 'completed' ? outputText(payload.output) : (asString(payload.error) ?? ''),
  }

  return { ...state, helpers, pendingReports: [...(state.pendingReports ?? []), report] }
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

function readHostMetadata(
  value: JsonValue | undefined,
): Readonly<Record<string, string>> | undefined {
  if (!isJsonObject(value)) {
    return undefined
  }

  const entries = Object.entries(value).flatMap(([key, entry]) =>
    Predicate.isString(entry) ? [[key, entry] as const] : [],
  )

  return entries.length === 0 ? undefined : Object.fromEntries(entries)
}

/** A launch input's environment, when it has one that can be read. */
function readEnvironment(value: JsonValue | undefined): SessionEnvironment | undefined {
  const parsed = SessionEnvironmentZ.safeParse(value)

  return parsed.success ? parsed.data : undefined
}

/** A launch input's branch naming, when it has one that can be read. */
function readChangeBranches(value: JsonValue | undefined): { prefix: string } | undefined {
  const parsed = ChangeBranchesZ.safeParse(value)

  return parsed.success ? parsed.data : undefined
}

/**
 * The repositories a launch input names, each a `RepoRef` or the record an earlier release wrote.
 * Throws when one cannot be read or two share an id or a directory.
 */
export function readLaunchRepos(value: JsonValue | undefined): readonly RepoRef[] {
  if (value === undefined || value === null) {
    return []
  }

  if (!Array.isArray(value)) {
    throw new RepoRefInvalid({ reason: "the session's repositories are not a list" })
  }

  return decodeRepoRefsSync(
    value.map((entry, index) => {
      const repo = readRepoRef(entry)

      if (repo === null) {
        throw new RepoRefInvalid({
          reason: `the session's repository ${index + 1} is not a repository`,
        })
      }

      return repo
    }),
  )
}

/**
 * The team a session runs on, from its own state: see `teamOfLaunch`.
 */
export function teamOfSession(
  teams: SessionTeams,
  state: Pick<SessionState, 'pull' | 'team'>,
): ShuttleTeam {
  return teamOfLaunch(teams, { team: state.team ?? null, review: state.pull !== null })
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
    initialState: (ctx) => {
      const input = asObject(ctx.input)
      const lessonsRaw = Array.isArray(input.lessons) ? input.lessons : []

      const lessons = lessonsRaw.flatMap((lesson) => {
        const item = asObject(lesson)

        if (!Predicate.isString(item.id) || !Predicate.isString(item.text)) {
          return []
        }

        return [
          {
            id: item.id,
            text: item.text,
            scope: Predicate.isString(item.scope) ? item.scope : undefined,
          },
        ]
      })

      // A repository that cannot be read fails the session here, loudly: it never quietly works
      // in the demo repository instead.
      const repos = readLaunchRepos(input.repos)
      const baseShas = readHostMetadata(input.baseShas)
      const environment = readEnvironment(input.environment)
      const changeBranches = readChangeBranches(input.changeBranches)

      const pullRaw = asObject(input.pull)

      const pull =
        Predicate.isString(pullRaw.fullName) &&
        Predicate.isNumber(pullRaw.number) &&
        Predicate.isString(pullRaw.headSha) &&
        Predicate.isString(pullRaw.baseSha)
          ? {
              repo: Predicate.isString(pullRaw.repo) ? pullRaw.repo : undefined,
              fullName: pullRaw.fullName,
              number: pullRaw.number,
              headSha: pullRaw.headSha,
              baseSha: pullRaw.baseSha,
            }
          : null

      const ownerId = asString(input.ownerId)

      return {
        speakerIds: isPresent(ownerId) ? [ownerId] : [],
        initialAttachments: AttachmentInputSchema.array().parse(input.attachments ?? []),
        goal: asString(input.goal) ?? 'Improve the repository',
        repoUrl: asString(input.repoUrl),
        folderId: asString(input.folderId),
        hostMetadata: readHostMetadata(input.hostMetadata),
        workspaceRunId: asString(input.workspaceRunId),
        sandboxName: asString(input.sandboxName),
        repos,
        baseShas,
        environment,
        changeBranches,
        lessons,
        playbookVersion: Predicate.isNumber(input.playbookVersion) ? input.playbookVersion : 0,
        playbookRunId: asString(input.playbookRunId),
        team: asString(input.team),
        conductor: initialConductor(),
        briefVersion: 1,
        briefText: asString(input.goal) ?? 'Improve the repository',
        pendingMessages: [],
        activeIntake: null,
        pendingRoute: null,
        activeNarrators: [],
        workerThreadIds: [],
        processedMessageIds: [],
        reflectionLaunched: false,
        sandboxBound: false,
        pull,
        reviewerSpawned: false,
        pendingPrPublish: null,
        stacks: {},
        discardedPrApprovalId: null,
        pendingReviewSubmit: null,
        pendingPrRequest: null,
        parked: false,
        mailboxEpoch: 0,
      }
    },
    step(state, event) {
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

        case 'shuttle.pr.proposed': {
          return settlePrRequest(
            withPrProposal(
              state,
              asObject(asJson(event.payload)),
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

            const payload = asObject(event.payload.payload)
            const verdictRaw = Predicate.isString(payload.verdict) ? payload.verdict : 'comment'

            const verdict =
              verdictRaw === 'approve' ||
              verdictRaw === 'request_changes' ||
              verdictRaw === 'comment'
                ? verdictRaw
                : 'comment'

            const commentsRaw = Array.isArray(payload.comments) ? payload.comments : []

            const comments = commentsRaw.flatMap((item) => {
              const comment = asObject(item)

              if (
                !Predicate.isString(comment.path) ||
                !Predicate.isNumber(comment.line) ||
                !Predicate.isString(comment.body)
              ) {
                return []
              }

              const side = comment.side === 'LEFT' ? ('LEFT' as const) : ('RIGHT' as const)
              return [
                {
                  path: comment.path,
                  line: comment.line,
                  side,
                  body: comment.body,
                },
              ]
            })

            const pull = state.pull
            const gateFullName = Predicate.isString(payload.fullName) ? payload.fullName : ''
            const gateNumber = Predicate.isNumber(payload.number) ? payload.number : 0
            const gateCommitId = Predicate.isString(payload.commitId) ? payload.commitId : ''

            return {
              ...state,
              pendingReviewSubmit: {
                approvalId,
                // The session knows which pull request it reviews; what the gate carries is only
                // a fallback for a session that was not started on one.
                fullName: pull !== null && pull.fullName !== '' ? pull.fullName : gateFullName,
                number: pull !== null && pull.number !== 0 ? pull.number : gateNumber,
                commitId: gateCommitId !== '' ? gateCommitId : (pull?.headSha ?? ''),
                summary: Predicate.isString(payload.summary) ? payload.summary : 'Shuttle review',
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
            asObject(asJson(event.payload)),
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
            case 'reviewer': {
              return { ...state, reviewerSpawned: true, reviewerThreadId: childThreadId }
            }

            case 'lead': {
              return { ...state, conductor: markConductorLive(state.conductor, childThreadId) }
            }

            case 'aside': {
              return { ...state, activeNarrators: [...state.activeNarrators, childThreadId] }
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

              const asked = (state.pendingRecruits ?? []).find(
                (recruit) => recruit.toolCallId === toolCallId && recruit.recruiter === recruiter,
              )

              // One nobody is waiting for any more started behind a stop that dropped the
              // request for it: it is stopped too, and says nothing.
              const stray = asked === undefined && state.recruitHold === true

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
                pendingRecruits: (state.pendingRecruits ?? []).filter(
                  (recruit) => recruit !== asked,
                ),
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
          const pending = state.pendingRecruits ?? []
          const refused = state.refusedRecruits ?? []
          const atWork = Object.values(state.helpers ?? {})

          const sameCall = (known: { readonly toolCallId: string; readonly recruiter: string }) =>
            known.toolCallId === toolCallId && known.recruiter === recruiter

          // A request delivered again is the one already taken up.
          if (pending.some(sameCall) || refused.some(sameCall) || atWork.some(sameCall)) {
            return state
          }

          // A session on a pull request is led by its review's lead.
          const role = recruitedRole(
            teamOfSession(teams, state),
            liveConductorThreadId(state.conductor) ?? state.reviewerThreadId ?? null,
            recruiter,
            agent,
          )

          const refuse = (error: string): SessionState => ({
            ...state,
            refusedRecruits: [...refused, { toolCallId, recruiter, agent, error }],
          })

          if (state.recruitHold === true) {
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
          const lead = liveConductorThreadId(state.conductor) ?? state.reviewerThreadId ?? null

          const { threadId } = event.payload

          // Only a stop of the lead, or of the whole session, reaches what the session started
          // for it.
          return threadId === undefined || threadId === lead ? withLeadStopped(state) : state
        }

        case 'shuttle.helper.refused': {
          const { toolCallId, recruiter } = event.payload

          return {
            ...state,
            refusedRecruits: (state.refusedRecruits ?? []).filter(
              (refused) => refused.toolCallId !== toolCallId || refused.recruiter !== recruiter,
            ),
          }
        }

        case 'shuttle.helper.reported': {
          const { childThreadId, messageId } = event.payload

          const pendingReports = (state.pendingReports ?? []).filter(
            (report) => report.childThreadId !== childThreadId,
          )

          if (event.payload.lead !== true) {
            return { ...state, pendingReports }
          }

          // The lead owes the report an answer, which holds reflection off until it has given
          // one. A person's message it still owes an answer to keeps counting as one.
          return {
            ...state,
            pendingReports,
            leadReplyTo: messageId,
            leadReplyReport: isPresent(state.leadReplyTo) ? state.leadReplyReport === true : true,
          }
        }

        // What a session recorded before `agent.spawned`, for its lead or its review's lead.
        case 'shuttle.conductor.spawned': {
          if (state.pull && !state.reviewerSpawned) {
            return { ...state, reviewerSpawned: true }
          }

          return {
            ...state,
            conductor: markConductorLive(state.conductor, event.payload.childThreadId),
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

        case 'shuttle.reroute': {
          return {
            ...state,
            pendingRoute: {
              messageId: event.payload.messageId,
              kind: event.payload.kind,
              targetThreadId: event.payload.targetThreadId ?? null,
              text: `Reroute of ${event.payload.messageId}`,
            },
          }
        }

        case 'shuttle.intake.started': {
          const pending = state.pendingMessages.find(
            (message) => message.messageId === event.payload.messageId,
          )

          if (!pending) {
            return state
          }

          return {
            ...state,
            pendingMessages: state.pendingMessages.filter(
              (message) => message.messageId !== event.payload.messageId,
            ),
            activeIntake: {
              messageId: pending.messageId,
              childThreadId: event.payload.childThreadId,
              text: pending.text,
              forceKind: pending.forceKind,
              targetThreadId: pending.targetThreadId,
              ...carried(pending),
            },
          }
        }

        case 'shuttle.intake.bypassed': {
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
          const payload = objectPayload(event)
          const tag = asObject(payload.tag)
          const embedded = asEventLike(payload.event)
          const embeddedPayload = asObject(embedded?.payload)
          // Stable wait ids stay completed forever unless we bump the epoch.
          const base = { ...state, mailboxEpoch: state.mailboxEpoch + 1 }

          if (tag.kind === 'shuttle-intake' && base.activeIntake !== null) {
            const kind = base.activeIntake.forceKind ?? kindFromEvaluator(event, 'task')
            return {
              ...base,
              activeIntake: null,
              pendingRoute: {
                messageId: base.activeIntake.messageId,
                kind,
                targetThreadId: base.activeIntake.targetThreadId ?? null,
                text: base.activeIntake.text,
                ...carried(base.activeIntake),
              },
            }
          }

          // The lead answered the latest message it was handed: its exchange is over.
          if (tag.kind === 'shuttle-lead-reply') {
            if (!isPresent(base.leadReplyTo) || tag.messageId !== base.leadReplyTo) {
              return base
            }

            return {
              ...base,
              leadReplyTo: null,
              leadReplyReport: false,
              // Answering a helper's report is not answering a person.
              leadReplied: base.leadReplyReport === true ? base.leadReplied === true : true,
            }
          }

          if (tag.kind === 'shuttle-narrator' || tag.kind === 'shuttle-worker') {
            const childThreadId = asString(tag.childThreadId)

            const ended = isPresent(childThreadId)
              ? settleHelper(base, childThreadId, embedded)
              : base

            return {
              ...ended,
              workerThreadIds: ended.workerThreadIds.filter((id) => id !== childThreadId),
              activeNarrators: ended.activeNarrators.filter((id) => id !== childThreadId),
            }
          }

          if (tag.kind === 'shuttle-conductor') {
            const childThreadId = asString(tag.childThreadId)

            if (!isPresent(childThreadId)) {
              return base
            }

            return applyChildTerminal(base, childThreadId, conductorEndReason(embedded?.type))
          }

          // The conductor's proposal reaches the root only through this mailbox wake, and the
          // embedded copy carries no threadId. Only the conductor can propose PRs.
          if (embedded?.type === 'shuttle.pr.proposed') {
            return settlePrRequest(
              withPrProposal(
                base,
                embeddedPayload,
                embedded.threadId ?? liveConductorThreadId(base.conductor),
              ),
              embeddedPayload.approvalId,
            )
          }

          if (embedded?.type === 'agent.spawn.requested') {
            const definitionName = asString(embeddedPayload.definitionName)
            const childThreadId = asString(embeddedPayload.childThreadId)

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

          if (
            embedded?.type === 'runtime.thread.completed' ||
            embedded?.type === 'runtime.thread.failed' ||
            embedded?.type === 'runtime.thread.cancelled'
          ) {
            const threadId = asString(embeddedPayload.threadId) ?? embedded.threadId

            if (!isPresent(threadId)) {
              return base
            }

            return applyChildTerminal(
              settleHelper(base, threadId, embedded),
              threadId,
              conductorEndReason(embedded.type),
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
            event.payload.kind === 'stop' &&
            route !== null &&
            stopReachesLead(state, route, teamOfSession(teams, state))

          const helpers = stopped
            ? Object.fromEntries(
                Object.entries(state.helpers ?? {}).map(([threadId, record]) => [
                  threadId,
                  { ...record, silent: true },
                ]),
              )
            : (state.helpers ?? {})

          return {
            ...state,
            pendingRoute: null,
            mailboxEpoch: state.mailboxEpoch + 1,
            helpers,
            pendingRecruits: stopped ? [] : (state.pendingRecruits ?? []),
            refusedRecruits: stopped ? [] : (state.refusedRecruits ?? []),
            pendingReports: stopped ? [] : (state.pendingReports ?? []),
            // The hold lasts until the lead is handed something new to work on.
            recruitHold: stopped || (!handed && state.recruitHold === true),
            leadReplyTo: handed ? event.payload.messageId : (state.leadReplyTo ?? null),
            leadReplied: handed ? false : state.leadReplied === true,
            leadReplyReport: handed ? false : state.leadReplyReport === true,
            conductor:
              queued && route !== null
                ? queueForConductor(state.conductor, {
                    messageId: route.messageId,
                    text: route.text,
                    ...carried(route),
                  })
                : state.conductor,
          }
        }

        case 'shuttle.brief.amended': {
          return {
            ...state,
            briefVersion: event.payload.version,
            briefText: event.payload.text,
          }
        }

        // What a session recorded before `agent.spawned`, for whoever answered a question.
        case 'shuttle.narrator.spawned': {
          return {
            ...state,
            activeNarrators: [...state.activeNarrators, event.payload.childThreadId],
          }
        }

        case 'shuttle.reflection.launched': {
          return { ...state, reflectionLaunched: true }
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
        case 'agent.turn.settled':
        case 'agent.turn.started':
        case 'agent.turn.stopped':
        case 'agent.turn.text_delta':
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
        case 'runtime.effect.failed':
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
        case 'shuttle.pr.discarded':
        case 'shuttle.review.comment.drafted':
        case 'shuttle.sandbox.moved':
        case 'shuttle.team.changed':
        case 'shuttle.turn.billed':
        case 'shuttle.turn.thinking_delta':
        case 'shuttle.turn.thought':
        case 'shuttle.vendor.message':
        case 'shuttle.vendor.tool_finished':
        case 'shuttle.vendor.tool_started':
        case 'shuttle.vendor.turn_started':
          return state
      }
    },
    effects(state, ctx) {
      const effects: RuntimeEffect[] = []
      const team = teamOfSession(teams, state)
      const conductorThreadId = liveConductorThreadId(state.conductor)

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

      appendPrPublishEffects(state, effects)

      // The PR button: open the publish gate on the conductor's thread, so the card sits with the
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

        if (isPresent(conductorThreadId)) {
          gateInput.threadId = conductorThreadId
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
              threadId: ctx.ids.derive('thread', [ctx.threadId, team.lead.name, 'main']),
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

      if (state.pull !== null && state.sandboxBound && !state.reviewerSpawned) {
        // A session on a pull request is led by its review team's lead, started once.
        const childThreadId = ctx.ids.derive('thread', [ctx.threadId, team.lead.name, 'main'])

        effects.push(
          spawn({
            childThreadId,
            kind: 'agent',
            definitionName: team.lead.name,
            input: {
              text: state.goal,
              pull: {
                fullName: state.pull.fullName,
                number: state.pull.number,
                headSha: state.pull.headSha,
              },
              // Where the lead sends for the agents it recruits: the session starts them.
              sessionThreadId: ctx.threadId,
            },
          }),
          emit(
            shuttleModule.input('agent.spawned', {
              childThreadId,
              agent: team.lead.name,
              role: 'reviewer',
              generation: 0,
              reason: 'initial',
            }),
            'reviewer_spawned',
          ),
        )
      }

      // Route before spawning so task/idea/constraint can queue onto state, then the next
      // wake includes those messages in the conductor's spawn input.
      if (state.pendingRoute !== null) {
        const route = state.pendingRoute

        const { summary, queued, lead } = routeForEffects(
          state,
          route,
          effects,
          ctx.ids,
          ctx.threadId,
          ctx.runId,
          team,
        )

        const handed = lead === true && conductorThreadId !== null

        // Registered with the message itself, so the wait is there before the lead can answer.
        if (handed) {
          effects.push(leadReplyWait(ctx.threadId, conductorThreadId, route.messageId))
        }

        effects.push(
          emit(
            shuttleModule.input('routed', {
              messageId: route.messageId,
              kind: route.kind,
              targetThreadId: route.targetThreadId,
              summary,
              briefVersion: state.briefVersion,
              queued,
              lead: handed,
            }),
            `routed_${route.messageId}`,
          ),
        )

        return effects
      }

      if (!state.pull && shouldSpawnConductor(state.conductor)) {
        const { generation } = state.conductor

        const childThreadId = conductorChildThreadId(
          ctx.ids,
          ctx.threadId,
          generation,
          team.lead.name,
        )

        const startingFiles = [
          ...(state.initialAttachments ?? []),
          ...queuedAttachments(state.conductor),
        ]

        const conductorInput: JsonObjectBuilder = {
          text: withAttachmentManifest(
            buildConductorInput({
              runId: ctx.runId,
              goal: state.goal,
              briefText: state.briefText,
              briefVersion: state.briefVersion,
              repoUrl: state.repoUrl,
              repos: state.repos,
              lessons: state.lessons,
              playbookVersion: state.playbookVersion,
              conductor: state.conductor,
              speakerIds: state.speakerIds,
              lead: team.lead.name,
            }),
            ctx.runId,
            state.initialAttachments,
          ),
          repos: state.repos.map((repo) => repo.label),
          // Where the lead sends for the agents it recruits: the session starts them.
          sessionThreadId: ctx.threadId,
        }

        if (startingFiles.length > 0) {
          conductorInput.attachments = startingFiles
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
              role: 'lead',
              generation,
              reason: spawnReason(state.conductor),
            }),
            `conductor_spawned_${generation}`,
          ),
          spawn({
            childThreadId,
            kind: 'agent',
            definitionName: team.lead.name,
            input: conductorInput,
          }),
        )
      }

      if (state.activeIntake !== null) {
        effects.push(
          spawn({
            childThreadId: state.activeIntake.childThreadId,
            kind: 'evaluator',
            definitionName: INTAKE,
            input: {
              text: state.activeIntake.text,
              activeWorkers: state.workerThreadIds,
              hasConductor: conductorThreadId !== null,
            },
          }),
          wait({
            waitId: createWaitId(ctx.threadId, `intake_${state.activeIntake.messageId}`),
            on: {
              type: [
                'runtime.thread.completed',
                'runtime.thread.failed',
                'runtime.thread.cancelled',
              ],
              match: { threadId: state.activeIntake.childThreadId },
            },
            tag: { kind: 'shuttle-intake', messageId: state.activeIntake.messageId },
          }),
        )

        return effects
      }

      const next = state.pendingMessages[0]

      if (next !== undefined) {
        const bypassKind = bypassIntakeKind(next, team)

        if (bypassKind !== null) {
          effects.push(
            emit(
              shuttleModule.input('intake.bypassed', {
                messageId: next.messageId,
                kind: bypassKind,
                targetThreadId: next.targetThreadId ?? null,
                text: next.text,
              }),
              `intake_bypass_${next.messageId}`,
            ),
          )

          return effects
        }

        const childThreadId = ctx.ids.derive('thread', [ctx.threadId, 'intake', next.messageId])

        effects.push(
          emit(
            shuttleModule.input('intake.started', {
              messageId: next.messageId,
              childThreadId,
            }),
            `intake_start_${next.messageId}`,
          ),
        )

        return effects
      }

      // Nothing is waiting to be routed, so a stop has had its say: what agents asked the session
      // to start is answered now, and what ended agents reported is passed on.
      for (const refused of state.refusedRecruits ?? []) {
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

      for (const recruit of state.pendingRecruits ?? []) {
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

      for (const [threadId, record] of Object.entries(state.helpers ?? {})) {
        if (record.stray === true) {
          effects.push(cancel(threadId, `stray_cancel_${threadId}`))
        }
      }

      for (const report of state.pendingReports ?? []) {
        // To the session's lead: the one that asked, or the one now in its place. With no lead
        // to read it, a report waits for the next one.
        const reader = conductorThreadId ?? state.reviewerThreadId ?? null

        if (reader === null) {
          continue
        }

        const messageId = reportMessageId(report.childThreadId)
        const toLead = reader === conductorThreadId

        effects.push(
          emit(
            steerEvent(reader, reportText(labelOf(team, report.agent), report), false, messageId),
            `helper_report_${report.childThreadId}`,
          ),
        )

        // Registered with the report itself, so the wait is there before the lead can answer.
        if (toLead) {
          effects.push(leadReplyWait(ctx.threadId, reader, messageId))
        }

        effects.push(
          emit(
            shuttleModule.input('helper.reported', {
              childThreadId: report.childThreadId,
              recruiter: reader,
              agent: report.agent,
              toolCallId: report.toolCallId,
              status: report.status,
              messageId,
              lead: toLead,
            }),
            `helper_reported_${report.childThreadId}`,
          ),
        )
      }

      for (const narratorId of state.activeNarrators) {
        effects.push(
          wait({
            waitId: createWaitId(ctx.threadId, `narrator_${narratorId}`),
            on: {
              type: [
                'runtime.thread.completed',
                'runtime.thread.failed',
                'runtime.thread.cancelled',
              ],
              match: { threadId: narratorId },
            },
            tag: { kind: 'shuttle-narrator', childThreadId: narratorId },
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

      if (conductorThreadId !== null) {
        effects.push(
          wait({
            waitId: createWaitId(
              ctx.threadId,
              `conductor_${conductorThreadId}_${state.conductor.generation}`,
            ),
            on: {
              type: [
                'runtime.thread.completed',
                'runtime.thread.failed',
                'runtime.thread.cancelled',
              ],
              match: { threadId: conductorThreadId },
            },
            tag: {
              kind: 'shuttle-conductor',
              childThreadId: conductorThreadId,
              generation: state.conductor.generation,
            },
          }),
        )
      }

      if (conductorThreadId !== null && isPresent(state.leadReplyTo)) {
        effects.push(leadReplyWait(ctx.threadId, conductorThreadId, state.leadReplyTo))
      }

      // Reflection runs once the session has gone quiet after a message beyond its goal: the lead
      // has answered the latest one it was handed, nobody it handed work to is still working,
      // and nothing is waiting to be routed (which returned above).
      if (
        !state.reflectionLaunched &&
        conductorThreadId !== null &&
        state.leadReplied === true &&
        !isPresent(state.leadReplyTo) &&
        state.workerThreadIds.length === 0 &&
        (state.pendingRecruits ?? []).length === 0 &&
        (state.pendingReports ?? []).length === 0 &&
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
              'shuttle.reroute',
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
