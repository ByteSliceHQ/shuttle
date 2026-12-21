import { Option, Schema } from 'effect'

import type { JsonValue } from '@swirls/looms/core'

import {
  ChangeReviewSchema,
  decodeSessionInput,
  PlanItemSchema,
  PlanSourceSchema,
  PreviewTargetSchema,
  type PlanItem,
  type PlanSource,
  type PreviewTarget,
} from './session'
import {
  deriveSessionActivity,
  initialSessionActivityState,
  isThreadActivelyWorking,
  reduceSessionActivity,
  type ActivityEvent,
  type ActivityEventOf,
  type SessionActivityState,
} from './session-activity'
import { SessionActivitySchema } from './workspace'

/**
 * Where a session stands, as one typed snapshot folded from its run's events: whether it is
 * working, what it is asking a person, what it has published, the pages it has opened, its
 * agents and its plan. One fold for whoever reads it: the engine, which hands each change to
 * the host, and the React parts, which draw it.
 */

export {
  PlanItemSchema,
  PlanItemStatusSchema,
  PlanSourceSchema,
  PreviewTargetSchema,
  type PlanItem,
  type PlanItemStatus,
  type PlanSource,
  type PreviewTarget,
} from './session'

// --- The plan -------------------------------------------------------------------------------

/** What a plan may hold. A write past any of these is refused, not cut short. */
export const PLAN_LIMITS = {
  items: 50,
  id: 64,
  title: 200,
  detail: 1_000,
} as const

/** What an item's `id` may be made of: letters, digits, `.`, `_` and `-`. */
export const PLAN_ITEM_ID_PATTERN = /^[A-Za-z0-9._-]+$/

/**
 * The plan as the session's run keeps it between writes: the list, how many times it has been
 * written, and which of its items the host laid out.
 */
export const PlanRecordSchema = Schema.Struct({
  revision: Schema.Finite,
  items: Schema.Array(PlanItemSchema),
  /** The ids of the items the host laid out, which an agent cannot remove or rename. */
  seeded: Schema.Array(Schema.String),
})

export type PlanRecord = Schema.Schema.Type<typeof PlanRecordSchema>

export const emptyPlanRecord: PlanRecord = { revision: 0, items: [], seeded: [] }

/** A plan record read from storage, or undefined for a value that is not one. */
export const decodePlanRecord = (value: JsonValue | undefined): PlanRecord | undefined =>
  Option.getOrUndefined(Schema.decodeUnknownOption(PlanRecordSchema)(value))

/** Why a list of items cannot be a plan, or null when it can. */
export function planProblem(items: readonly PlanItem[]): string | null {
  if (items.length > PLAN_LIMITS.items) {
    return `A plan holds at most ${PLAN_LIMITS.items} items.`
  }

  const seen = new Set<string>()

  for (const item of items) {
    if (item.id.length > PLAN_LIMITS.id || !PLAN_ITEM_ID_PATTERN.test(item.id)) {
      return `"${item.id}" is not an item id: use up to ${PLAN_LIMITS.id} letters, digits, ".", "_" or "-".`
    }

    if (seen.has(item.id)) {
      return `Two items have the id "${item.id}".`
    }

    seen.add(item.id)

    if (item.title.trim() === '' || item.title.length > PLAN_LIMITS.title) {
      return `The title of "${item.id}" must be 1 to ${PLAN_LIMITS.title} characters.`
    }

    if (item.detail !== undefined && item.detail.length > PLAN_LIMITS.detail) {
      return `The detail of "${item.id}" is longer than ${PLAN_LIMITS.detail} characters.`
    }
  }

  return null
}

/** A plan item with nothing in it that is not part of one. */
function plainItem(item: PlanItem): PlanItem {
  const plain = { id: item.id, title: item.title, status: item.status }

  return item.detail === undefined || item.detail === '' ? plain : { ...plain, detail: item.detail }
}

/**
 * An agent's list laid over the plan: its own items as it wrote them, in its order. An item the
 * host laid out keeps the host's title and takes only the agent's status and detail, and one the
 * agent left out is put back after the host's item before it (or first), as it stood.
 */
function agentPlan(record: PlanRecord, items: readonly PlanItem[]): PlanItem[] {
  const seeded = new Set(record.seeded)
  const current = new Map(record.items.map((item) => [item.id, item]))

  const merged = items.map((item) => {
    const hosted = seeded.has(item.id) ? current.get(item.id) : undefined

    return plainItem(hosted === undefined ? item : { ...item, title: hosted.title })
  })

  const written = new Set(items.map((item) => item.id))
  let before: string | null = null

  for (const id of record.seeded) {
    const hosted = current.get(id)

    if (hosted !== undefined && !written.has(id)) {
      const at = before === null ? -1 : merged.findIndex((item) => item.id === before)

      merged.splice(at + 1, 0, hosted)
    }

    before = id
  }

  return merged
}

/** One write to a session's plan: the whole list, and who wrote it. */
export interface PlanWrite {
  readonly source: PlanSource
  readonly items: readonly PlanItem[]
}

/**
 * The plan after a write. The host's list replaces the plan and says which items are the host's;
 * an agent's is laid over it (see {@link agentPlan}). Either way the revision goes up by one.
 */
export function advancePlan(record: PlanRecord, write: PlanWrite): PlanRecord {
  const revision = record.revision + 1

  switch (write.source) {
    case 'host':
      return {
        revision,
        items: write.items.map(plainItem),
        seeded: write.items.map((item) => item.id),
      }

    case 'agent':
      return { revision, items: agentPlan(record, write.items), seeded: record.seeded }

    default: {
      const exhaustive: never = write.source
      return exhaustive
    }
  }
}

/** What a write to a plan came to: the plan as it now stands, or why it was refused. */
export type PlanWritten =
  | { readonly ok: true; readonly record: PlanRecord }
  | { readonly ok: false; readonly problem: string }

/**
 * A write applied to a plan, or refused. The rules of a list ({@link planProblem}) are checked
 * on what was written, and the limit on how many steps a plan holds on the plan the write would
 * leave: an agent's list is laid over the host's steps, which stay, so a list within the limit
 * can still leave a plan past it.
 */
export function writePlan(record: PlanRecord, write: PlanWrite): PlanWritten {
  const problem = planProblem(write.items)

  if (problem !== null) {
    return { ok: false, problem }
  }

  const next = advancePlan(record, write)

  if (next.items.length > PLAN_LIMITS.items) {
    const putBack = next.items.length - write.items.length

    return {
      ok: false,
      problem: `A plan holds at most ${PLAN_LIMITS.items} items, and this one would hold ${next.items.length}: your ${write.items.length} and ${putBack} of the steps the session was given, which stay in the plan. Send fewer steps of your own.`,
    }
  }

  return { ok: true, record: next }
}

/** A plan's steps as an agent is told them: each with its id, how far it has got and its title. */
export function describePlan(items: readonly PlanItem[]): string {
  return items.map((item) => `- ${item.id} (${item.status}): ${item.title}`).join('\n')
}

/** How a message that tells a lead the plan its session was given opens. */
export const HOST_PLAN_OPENING = '[Plan from the host]'

/**
 * What a session's lead is told of the steps its host gave it: each with the id it is moved
 * along under, so the lead writes to those steps and not to copies of its own. Said when the
 * lead starts and again whenever the host replaces the plan.
 */
export function hostPlanBrief(given: readonly PlanItem[]): string {
  return given.length === 0
    ? `${HOST_PLAN_OPENING} Whoever runs this session took back the steps it had given. The plan is yours now: keep it current with update_plan.`
    : `${HOST_PLAN_OPENING} Whoever runs this session gave it these steps (id, status, title). Move each along with update_plan under the id it has here. You cannot rename or remove them, and you may add steps of your own.\n${describePlan(given)}`
}

/** Whether two lists of steps say the same thing, in the same order. */
export function samePlanItems(left: readonly PlanItem[], right: readonly PlanItem[]): boolean {
  return (
    left.length === right.length &&
    left.every((item, index) => {
      const other = right[index]

      return (
        other !== undefined &&
        other.id === item.id &&
        other.title === item.title &&
        other.status === item.status &&
        other.detail === item.detail
      )
    })
  )
}

// --- The questions an agent asks ------------------------------------------------------------

/** One choice for a question an agent asked with `ask_user`. */
export const AskedOptionSchema = Schema.Struct({
  label: Schema.String,
  description: Schema.String,
})

export const AskedQuestionSchema = Schema.Struct({
  /** A very short label for the question. */
  header: Schema.String,
  question: Schema.String,
  options: Schema.Array(AskedOptionSchema),
  /** Whether the person may pick more than one option. */
  multiSelect: Schema.Boolean,
})

/** What an agent asked with `ask_user`: its questions, each with the options to choose from. */
export const AskedQuestionsSchema = Schema.Struct({
  questions: Schema.Array(AskedQuestionSchema),
})

export type AskedQuestions = Schema.Schema.Type<typeof AskedQuestionsSchema>

/** The key on an approval gate's form schema that carries the questions as they were asked. */
const ASKED_SCHEMA_KEY = 'x-shuttle-ask-user'

const AskedGateSchema = Schema.Struct({ [ASKED_SCHEMA_KEY]: AskedQuestionsSchema })

/** The questions a gate's form schema carries, or null for a gate that is not `ask_user`'s. */
function askedOf(schema: JsonValue | undefined): AskedQuestions | null {
  const gate = Option.getOrUndefined(Schema.decodeUnknownOption(AskedGateSchema)(schema))

  return gate === undefined ? null : gate[ASKED_SCHEMA_KEY]
}

// --- The outcome ----------------------------------------------------------------------------

/**
 * What a question asks. A `question` is answered in words, or left to the agent's judgment. A
 * `publish-pull-request` is a proposal, and a `submit-review` a pull request review an agent has
 * drafted: each is approved or rejected.
 */
export const QuestionKindSchema = Schema.Union([
  Schema.Literal('question'),
  Schema.Literal('publish-pull-request'),
  Schema.Literal('submit-review'),
])

export type QuestionKind = Schema.Schema.Type<typeof QuestionKindSchema>

/** A question the session has put to a person and cannot go on without. */
export const SessionQuestionSchema = Schema.Struct({
  /**
   * What an answer names. Null when the run is waiting on a person and does not say for which
   * approval, so there is nothing to answer by id.
   */
  approvalId: Schema.NullOr(Schema.String),
  title: Schema.String,
  description: Schema.NullOr(Schema.String),
  kind: QuestionKindSchema,
  /**
   * For a `question` an agent asked with `ask_user`: its questions, each with the options to
   * choose from. Null for other kinds, and when the run does not show what was asked.
   */
  asks: Schema.NullOr(AskedQuestionsSchema),
  /** When a decision stops being accepted, as epoch milliseconds. Null: it waits for as long as it takes. */
  expiresAt: Schema.NullOr(Schema.Finite),
})

export type SessionQuestion = Schema.Schema.Type<typeof SessionQuestionSchema>

/** One branch the session published: a layer of one of its stacks in one repository. */
export const SessionChangeSchema = Schema.Struct({
  /** The `RepoRef` id of the repository. */
  repo: Schema.String,
  dir: Schema.String,
  branch: Schema.String,
  /** The commit the change was made on: the session's base for a first layer, the layer below's head otherwise. */
  baseSha: Schema.String,
  headSha: Schema.String,
  review: ChangeReviewSchema,
  /** The stack, for a repository's second stack and after; null for its first. */
  stack: Schema.NullOr(Schema.String),
  layer: Schema.Finite,
})

export type SessionChange = Schema.Schema.Type<typeof SessionChangeSchema>

/**
 * Where a headless session stands, in the terms a host cares about:
 *
 * - `working`: it has more to do, and nothing for the host to act on yet.
 * - `completed`: it has finished what it was asked, with the changes it published (possibly
 *   none, when the brief did not call for changes).
 * - `blocked`: it cannot go on until `question` is answered.
 * - `failed`: it stopped on an error.
 *
 * `completed` and `blocked` are states of an open session, not endings: a blocked session goes on
 * once answered, and a completed one takes another brief as a message.
 */
export const SessionOutcomeSchema = Schema.Union([
  Schema.Struct({ state: Schema.Literal('working') }),
  Schema.Struct({
    state: Schema.Literal('completed'),
    changes: Schema.Array(SessionChangeSchema),
  }),
  Schema.Struct({
    state: Schema.Literal('blocked'),
    question: SessionQuestionSchema,
    changes: Schema.Array(SessionChangeSchema),
  }),
  Schema.Struct({
    state: Schema.Literal('failed'),
    error: Schema.NullOr(Schema.String),
    changes: Schema.Array(SessionChangeSchema),
  }),
])

export type SessionOutcome = Schema.Schema.Type<typeof SessionOutcomeSchema>

/** A session outcome read from JSON, or undefined for a value that is not one. */
export const decodeSessionOutcome = (value: JsonValue | undefined): SessionOutcome | undefined =>
  Option.getOrUndefined(Schema.decodeUnknownOption(SessionOutcomeSchema)(value))

// --- The snapshot ---------------------------------------------------------------------------

/** A pull request the session opened or updated. */
export const SessionPullRequestSchema = Schema.Struct({
  /** The `RepoRef` id of its repository, when the publish named it. */
  repo: Schema.NullOr(Schema.String),
  /** `owner/name` on GitHub. */
  fullName: Schema.String,
  number: Schema.Finite,
  url: Schema.String,
  draft: Schema.Boolean,
})

export type SessionPullRequest = Schema.Schema.Type<typeof SessionPullRequestSchema>

/**
 * A page an agent opened for the person: a port or a file, with where in the run's log it was
 * last opened. `seq` changes when an agent opens the same page again.
 */
export const SessionPreviewSchema = Schema.Struct({
  target: PreviewTargetSchema,
  /** The thread of the agent that opened it. */
  by: Schema.String,
  seq: Schema.Finite,
})

export type SessionPreview = Schema.Schema.Type<typeof SessionPreviewSchema>

/**
 * What an agent of the session is doing: at work, waiting on a person, at rest between turns, or
 * ended (`completed`, `failed` or `cancelled`).
 */
export const SessionAgentStateSchema = Schema.Union([
  Schema.Literal('working'),
  Schema.Literal('needs_input'),
  Schema.Literal('idle'),
  Schema.Literal('completed'),
  Schema.Literal('failed'),
  Schema.Literal('cancelled'),
])

export type SessionAgentState = Schema.Schema.Type<typeof SessionAgentStateSchema>

/** One agent the session started, in the order they started. */
export const SessionAgentSchema = Schema.Struct({
  threadId: Schema.String,
  /** The name the agent is declared under. */
  name: Schema.String,
  /** What it is to the session: its `lead`, a `reviewer`, an `aside`, a `helper` or a `member`. */
  role: Schema.Union([
    Schema.Literal('lead'),
    Schema.Literal('reviewer'),
    Schema.Literal('aside'),
    Schema.Literal('helper'),
    Schema.Literal('member'),
  ]),
  state: SessionAgentStateSchema,
})

export type SessionAgent = Schema.Schema.Type<typeof SessionAgentSchema>

/** The session's plan as it stands: the list, and how many times it has been written. */
export const SessionPlanSchema = Schema.Struct({
  /** Zero until someone writes a plan. */
  revision: Schema.Finite,
  items: Schema.Array(PlanItemSchema),
  /** Who wrote it last. Null until someone does. */
  source: Schema.NullOr(PlanSourceSchema),
})

export type SessionPlan = Schema.Schema.Type<typeof SessionPlanSchema>

/** The version of {@link SessionProgressSchema}. A change a reader could not take raises it. */
export const SESSION_PROGRESS_VERSION = 1

export const SessionProgressSchema = Schema.Struct({
  version: Schema.Literal(SESSION_PROGRESS_VERSION),
  activity: SessionActivitySchema,
  /**
   * What the session is waiting on a person for: a pull request proposal first, else the question
   * asked first. Null when it is waiting on nobody.
   */
  question: Schema.NullOr(SessionQuestionSchema),
  /** The pull requests the session opened or updated, in the order it first published each. */
  pullRequests: Schema.Array(SessionPullRequestSchema),
  /** Every branch the session has published, a pull request or not. */
  changes: Schema.Array(SessionChangeSchema),
  /** The pages its agents opened, the latest last. */
  previews: Schema.Array(SessionPreviewSchema),
  agents: Schema.Array(SessionAgentSchema),
  plan: SessionPlanSchema,
})

export type SessionProgress = Schema.Schema.Type<typeof SessionProgressSchema>

/** A part of the snapshot that can change on its own. */
export type SessionProgressKey = Exclude<keyof SessionProgress, 'version'>

export const SESSION_PROGRESS_KEYS = [
  'activity',
  'question',
  'pullRequests',
  'changes',
  'previews',
  'agents',
  'plan',
] as const satisfies readonly SessionProgressKey[]

/** A progress snapshot read from JSON, or undefined for a value that is not one. */
export const decodeSessionProgress = (value: JsonValue | undefined): SessionProgress | undefined =>
  Option.getOrUndefined(Schema.decodeUnknownOption(SessionProgressSchema)(value))

export const initialSessionProgress: SessionProgress = {
  version: SESSION_PROGRESS_VERSION,
  activity: 'idle',
  question: null,
  pullRequests: [],
  changes: [],
  previews: [],
  agents: [],
  plan: { revision: 0, items: [], source: null },
}

/** The parts of the snapshot that differ between two of them, in the snapshot's own order. */
export function sessionProgressChanges(
  before: SessionProgress,
  after: SessionProgress,
): SessionProgressKey[] {
  return before === after
    ? []
    : SESSION_PROGRESS_KEYS.filter(
        (key) =>
          before[key] !== after[key] && JSON.stringify(before[key]) !== JSON.stringify(after[key]),
      )
}

// --- The fold -------------------------------------------------------------------------------

/** A question with the approval that answers it. */
type OpenQuestion = SessionQuestion & { readonly approvalId: string }

/** An agent the session started, and how its thread ended if it has. */
interface StartedAgent {
  readonly threadId: string
  readonly name: string
  readonly role: SessionAgent['role']
  readonly ended: 'completed' | 'failed' | 'cancelled' | null
}

/** One published layer, keyed by the repository and stack it belongs to. */
interface PublishedStack {
  readonly repo: string
  readonly stackId: number
  readonly changes: readonly SessionChange[]
}

/**
 * What the fold carries from one event to the next: the snapshot, and what it is derived from
 * that the snapshot does not show.
 */
export interface SessionProgressState {
  readonly progress: SessionProgress
  readonly activity: SessionActivityState
  /** Every question open, in the order asked. */
  readonly questions: readonly OpenQuestion[]
  /** When each pull request proposal stops taking a decision, by approval id. */
  readonly expiries: Readonly<Record<string, number>>
  /** The checkout directory of each of the session's repositories, by `RepoRef` id. */
  readonly dirs: Readonly<Record<string, string>>
  readonly stacks: readonly PublishedStack[]
  readonly started: readonly StartedAgent[]
}

export const initialSessionProgressState: SessionProgressState = {
  progress: initialSessionProgress,
  activity: initialSessionActivityState,
  questions: [],
  expiries: {},
  dirs: {},
  stacks: [],
  started: [],
}

const PUBLISH_APPROVAL = 'pr_publish_'
const REVIEW_APPROVAL = 'pr_review_'

function kindOfApproval(approvalId: string): QuestionKind {
  if (approvalId.startsWith(PUBLISH_APPROVAL)) {
    return 'publish-pull-request'
  }

  return approvalId.startsWith(REVIEW_APPROVAL) ? 'submit-review' : 'question'
}

function onApprovalRequested(
  state: SessionProgressState,
  event: ActivityEventOf<'approval.requested'>,
): SessionProgressState {
  const { title, description, schema } = event.payload

  // The same id the activity fold files the approval under.
  const approvalId =
    event.payload.approvalId === '' ? `approval_${event.seq}` : event.payload.approvalId

  const kind = kindOfApproval(approvalId)

  const question: OpenQuestion = {
    approvalId,
    title,
    description: description === undefined || description === '' ? null : description,
    kind,
    asks: kind === 'question' ? askedOf(schema) : null,
    expiresAt: state.expiries[approvalId] ?? null,
  }

  return {
    ...state,
    questions: [...state.questions.filter((entry) => entry.approvalId !== approvalId), question],
  }
}

function onPullProposed(
  state: SessionProgressState,
  event: ActivityEventOf<'shuttle.pr.proposed'>,
): SessionProgressState {
  const { approvalId, expiresAt } = event.payload

  if (expiresAt === undefined || expiresAt === null) {
    return state
  }

  return {
    ...state,
    expiries: { ...state.expiries, [approvalId]: expiresAt },
    questions: state.questions.map((question) =>
      question.approvalId === approvalId ? { ...question, expiresAt } : question,
    ),
  }
}

type Published = ActivityEventOf<'shuttle.pr.published'>['payload']

/** The stack a publish names: its number, where an absent one is the repository's first. */
function stackIdOf(payload: Published): number {
  return payload.stackId === undefined || payload.stackId < 1 ? 1 : payload.stackId
}

/** The published layers of one publish, as changes, lowest layer first. */
function changesOfPublish(
  payload: Published,
  repo: string,
  dirs: Readonly<Record<string, string>>,
): SessionChange[] {
  const stackId = stackIdOf(payload)
  const layers = (payload.layers ?? []).toSorted((a, b) => a.layer - b.layer)

  return layers.flatMap((layer, index) => {
    const review =
      layer.review ?? (layer.pull == null ? null : { kind: 'pull_request' as const, ...layer.pull })

    return review === null
      ? []
      : [
          {
            repo,
            dir: dirs[repo] ?? repo,
            branch: layer.branch,
            // A layer an earlier release published did not record its base: the layer below's head.
            baseSha: layer.baseSha ?? layers[index - 1]?.remoteSha ?? '',
            headSha: layer.remoteSha,
            review,
            stack: stackId === 1 ? null : String(stackId),
            layer: layer.layer,
          },
        ]
  })
}

function onPullPublished(
  state: SessionProgressState,
  event: ActivityEventOf<'shuttle.pr.published'>,
): SessionProgressState {
  const { payload } = event
  const repo = payload.repo === undefined || payload.repo === '' ? null : payload.repo

  const known = new Set(
    state.progress.pullRequests.map((pull) => `${pull.fullName}#${pull.number}`),
  )

  const published = payload.pulls.map((pull) => ({
    repo,
    fullName: pull.fullName,
    number: pull.number,
    url: pull.url,
    draft: pull.draft,
  }))

  const pullRequests = [
    ...state.progress.pullRequests.map(
      (pull) =>
        published.find(
          (entry) => entry.fullName === pull.fullName && entry.number === pull.number,
        ) ?? pull,
    ),
    ...published.filter((pull) => !known.has(`${pull.fullName}#${pull.number}`)),
  ]

  const changes = repo === null ? [] : changesOfPublish(payload, repo, state.dirs)
  const stackId = stackIdOf(payload)

  // A publish says all of its stack's layers, so they replace what the stack had.
  const stacks =
    repo === null || changes.length === 0
      ? state.stacks
      : [
          ...state.stacks.filter((stack) => stack.repo !== repo || stack.stackId !== stackId),
          { repo, stackId, changes },
        ]

  return {
    ...state,
    stacks,
    progress: {
      ...state.progress,
      pullRequests,
      changes: stacks.flatMap((stack) => stack.changes),
    },
  }
}

function onAgentSpawned(
  state: SessionProgressState,
  event: ActivityEventOf<'shuttle.agent.spawned'>,
): SessionProgressState {
  const { childThreadId, agent, role } = event.payload

  if (state.started.some((entry) => entry.threadId === childThreadId)) {
    return state
  }

  return {
    ...state,
    started: [...state.started, { threadId: childThreadId, name: agent, role, ended: null }],
  }
}

function onThreadStarted(
  state: SessionProgressState,
  event: ActivityEventOf<'runtime.thread.started'>,
): SessionProgressState {
  if (event.payload.kind !== 'shuttle-session') {
    return state
  }

  const repos = decodeSessionInput(event.payload.input)?.repos ?? []

  return { ...state, dirs: Object.fromEntries(repos.map((repo) => [repo.id, repo.dir])) }
}

function onThreadEnded(
  state: SessionProgressState,
  event: ActivityEventOf<
    'runtime.thread.completed' | 'runtime.thread.failed' | 'runtime.thread.cancelled'
  >,
): SessionProgressState {
  const threadId = event.payload.threadId === '' ? event.threadId : event.payload.threadId

  const ended =
    event.type === 'runtime.thread.completed'
      ? 'completed'
      : event.type === 'runtime.thread.failed'
        ? 'failed'
        : 'cancelled'

  if (!state.started.some((entry) => entry.threadId === threadId && entry.ended === null)) {
    return state
  }

  return {
    ...state,
    started: state.started.map((entry) =>
      entry.threadId === threadId ? { ...entry, ended } : entry,
    ),
  }
}

function onPlanUpdated(
  state: SessionProgressState,
  event: ActivityEventOf<'shuttle.plan.updated'>,
): SessionProgressState {
  const { items, revision, source } = event.payload

  // The highest revision is the plan: an update read again, or one that lost a race, changes nothing.
  if (revision <= state.progress.plan.revision) {
    return state
  }

  return { ...state, progress: { ...state.progress, plan: { revision, items, source } } }
}

function previewKey(target: PreviewTarget): string {
  return 'port' in target ? `port:${target.port}:${target.path ?? ''}` : `file:${target.file}`
}

function onPreviewOpened(
  state: SessionProgressState,
  event: ActivityEventOf<'shuttle.preview.opened'>,
): SessionProgressState {
  const { payload } = event

  const target: PreviewTarget =
    'port' in payload
      ? payload.path === undefined || payload.path === ''
        ? { port: payload.port }
        : { port: payload.port, path: payload.path }
      : { file: payload.file }

  const key = previewKey(target)

  return {
    ...state,
    progress: {
      ...state.progress,
      previews: [
        ...state.progress.previews.filter((preview) => previewKey(preview.target) !== key),
        { target, by: payload.by, seq: event.seq },
      ],
    },
  }
}

/** What the events this fold reads on its own account do to it. */
function reduceOwn(state: SessionProgressState, event: ActivityEvent): SessionProgressState {
  if (event.type === 'approval.requested') {
    return onApprovalRequested(state, event)
  }

  if (event.type === 'shuttle.pr.proposed') {
    return onPullProposed(state, event)
  }

  if (event.type === 'shuttle.pr.published') {
    return onPullPublished(state, event)
  }

  if (event.type === 'shuttle.agent.spawned') {
    return onAgentSpawned(state, event)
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

  if (event.type === 'shuttle.plan.updated') {
    return onPlanUpdated(state, event)
  }

  if (event.type === 'shuttle.preview.opened') {
    return onPreviewOpened(state, event)
  }

  return state
}

function agentState(activity: SessionActivityState, agent: StartedAgent): SessionAgentState {
  if (agent.ended !== null) {
    return agent.ended
  }

  const thread = activity.threads[agent.threadId]

  if (thread !== undefined && isThreadActivelyWorking(activity, agent.threadId, thread)) {
    return 'working'
  }

  return Object.values(activity.pendingApprovals).includes(agent.threadId) ? 'needs_input' : 'idle'
}

/** The value, or the one before it when they say the same: so an unchanged part keeps its identity. */
function kept<T>(before: T, after: T): T {
  return before === after || JSON.stringify(before) === JSON.stringify(after) ? before : after
}

/** The snapshot's derived parts brought up to date, each keeping its identity when unchanged. */
function settle(before: SessionProgressState, state: SessionProgressState): SessionProgressState {
  // An approval the activity fold has let go of (decided, timed out, or its thread ended) is no
  // longer a question.
  const questions = kept(
    state.questions,
    state.questions.filter((question) => question.approvalId in state.activity.pendingApprovals),
  )

  const question =
    questions.find((entry) => entry.kind === 'publish-pull-request') ?? questions[0] ?? null

  const settled = state.progress

  const progress: SessionProgress = {
    version: SESSION_PROGRESS_VERSION,
    activity: deriveSessionActivity(state.activity),
    question: kept(settled.question, question),
    pullRequests: kept(before.progress.pullRequests, settled.pullRequests),
    changes: kept(before.progress.changes, settled.changes),
    previews: kept(before.progress.previews, settled.previews),
    agents: kept(
      settled.agents,
      state.started.map((agent) => ({
        threadId: agent.threadId,
        name: agent.name,
        role: agent.role,
        state: agentState(state.activity, agent),
      })),
    ),
    plan: kept(before.progress.plan, settled.plan),
  }

  const unchanged =
    progress.activity === before.progress.activity &&
    SESSION_PROGRESS_KEYS.every((key) => progress[key] === before.progress[key])

  return { ...state, questions, progress: unchanged ? before.progress : progress }
}

/**
 * Folds one event of a session's run into its progress. It returns the state it was given when
 * the event changes nothing, and `progress` keeps its identity (and each part of it its own)
 * until what it says changes, so a reader can tell a change by comparing references.
 */
export function reduceSessionProgress(
  state: SessionProgressState,
  event: ActivityEvent,
): SessionProgressState {
  const activity = reduceSessionActivity(state.activity, event)
  const own = reduceOwn(state, event)

  if (activity === state.activity && own === state) {
    return state
  }

  return settle(state, activity === own.activity ? own : { ...own, activity })
}
