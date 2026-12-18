import { z } from 'zod'

import {
  ASK_USER_SCHEMA_KEY,
  AskUserAnswers,
  askUserAnswerText,
  AskUserGateQuestions,
  type AskUserInput,
} from '@shuttle/api'
import { readRepoRef, type RepoRef } from '@shuttle/core/repo-ref'
import {
  decodeSessionEvent,
  type SessionEvent as DecodedSessionEvent,
} from '@shuttle/core/session-events'
import {
  isJsonObject,
  type JsonObject,
  type JsonValue,
  type ProjectionDefinition,
} from '@swirls/looms/core'
import type { LiveFoldDefinition } from '@swirls/looms/react'

import { jsonFields, jsonNumber, jsonText } from '../../lib/json'
import { hasText } from '../../lib/text'
import type { SessionEvent } from '../events/event-catalog'
import { mediaAssetsOf, sharedAssetOf, type MediaAsset, type SessionMedia } from './media'
import { mentionReferencesOf, type MentionReference } from './mentions/tokens'

/** The fields of an event's payload, or no fields when the payload is not a JSON object. */
export function eventFields(event: SessionEvent): JsonObject {
  return isJsonObject(event.payload) ? event.payload : {}
}

export const interjectionKinds = [
  'question',
  'idea',
  'constraint',
  'correction',
  'task',
  'stop',
] as const

export type InterjectionKind = (typeof interjectionKinds)[number]

export function isInterjectionKind(value: string | undefined): value is InterjectionKind {
  return interjectionKinds.some((kind) => kind === value)
}

export interface RouteDelivery {
  readonly threadId: string
  readonly interrupt: boolean
}

export interface RouteInfo {
  readonly kind: InterjectionKind
  readonly summary: string
  readonly targetThreadId: string | null
  /** The agent the message waits for, while it can still be taken back from it. */
  readonly steeredThreadId?: string
  /** True while the session holds the message for its next lead. */
  readonly held?: boolean
}

/**
 * The agent a call that recruits had the session start. The call itself is answered as soon as
 * the agent has started, so how the agent is doing is kept here, apart from the call's status.
 */
export interface RecruitedAgent {
  readonly threadId: string
  /** The name the agent is declared under. */
  readonly agent: string
  /** `cancelled` is one that was stopped before it finished. */
  readonly state: 'working' | 'finished' | 'failed' | 'cancelled'
  /** When it ended. */
  readonly endedAt?: number
}

export interface ToolCallItem {
  readonly toolCallId: string
  readonly name: string
  readonly args: JsonValue
  readonly seq: number
  /**
   * `stopped` is a call whose result never came because its turn was stopped or its thread
   * ended first.
   */
  readonly status: 'running' | 'ok' | 'error' | 'stopped'
  readonly startedAt?: number
  /** When its result came back, or when it was stopped. */
  readonly finishedAt?: number
  readonly result?: JsonValue
  readonly error?: string
  /** For a call that recruits: the agent it started. Absent on one the session refused. */
  readonly helper?: RecruitedAgent
}

/**
 * How far along a call is. One that recruits is answered as soon as its agent has started, so
 * it goes by how that agent is doing: it is not done while the agent works.
 */
export function callProgress(call: ToolCallItem): ToolCallItem['status'] {
  if (call.helper === undefined || call.status !== 'ok') {
    return call.status
  }

  switch (call.helper.state) {
    case 'working':
      return 'running'
    case 'finished':
      return 'ok'
    case 'failed':
      return 'error'
    case 'cancelled':
      return 'stopped'

    default: {
      const exhaustive: never = call.helper.state
      return exhaustive
    }
  }
}

export interface ThoughtInfo {
  readonly id: string
  readonly text: string
  readonly durationMs?: number
  readonly seq: number
  readonly ts: number
  readonly turn: number
}

export type ActivityStep =
  | { readonly kind: 'thought'; readonly thought: ThoughtInfo }
  | { readonly kind: 'call'; readonly call: ToolCallItem }

export type FeedItem =
  | {
      readonly kind: 'user'
      readonly id: string
      readonly seq: number
      readonly ts: number
      readonly messageId: string
      readonly text: string
      readonly goal: boolean
      readonly forced?: InterjectionKind
      /** Who sent it. Absent on the goal and on messages from before people signed in. */
      readonly author?: MessageAuthor
      /** Files sent with the message. */
      readonly attachments?: readonly MediaAsset[]
      /** Files and sessions the message points at with `@`. */
      readonly references?: readonly MentionReference[]
    }
  | {
      /** Files an agent shared for the people in the session to see. */
      readonly kind: 'media'
      readonly id: string
      readonly seq: number
      readonly ts: number
      readonly threadId: string
      readonly assets: readonly MediaAsset[]
    }
  | {
      readonly kind: 'agent'
      readonly id: string
      readonly seq: number
      readonly ts: number
      readonly threadId: string
      readonly text: string
      readonly replyTo?: string
      readonly thought?: ThoughtInfo
    }
  | {
      readonly kind: 'thought'
      readonly id: string
      readonly seq: number
      readonly ts: number
      readonly threadId: string
      readonly turn: number
      readonly text: string
      readonly durationMs?: number
    }
  | {
      readonly kind: 'tools'
      readonly id: string
      readonly seq: number
      readonly ts: number
      readonly threadId: string
      readonly calls: readonly ToolCallItem[]
      readonly thoughts: readonly ThoughtInfo[]
      readonly steps: readonly ActivityStep[]
    }
  | {
      readonly kind: 'question'
      readonly id: string
      readonly seq: number
      readonly ts: number
      readonly threadId: string
      readonly approvalId: string
      readonly title: string
      /** The questions of an `ask_user` gate, each with the options to choose from. */
      readonly asks?: AskUserInput
      readonly thought?: ThoughtInfo
      readonly decision?: { readonly answer: string | null; readonly ts?: number }
      /** Values the agent proposed, from the approval schema's field defaults. */
      readonly defaults?: Readonly<Record<string, JsonValue>>
      /** What happened after a PR publish approval. */
      readonly publish?:
        | {
            readonly status: 'published'
            readonly pulls: readonly PublishedPull[]
            /** Branches published to a Git store (without a GitHub pull request). */
            readonly branches?: readonly PublishedBranch[]
          }
        | { readonly status: 'failed'; readonly error: string }
    }
  | {
      /** What an agent someone recruited ended with, as it was passed to whoever asked. */
      readonly kind: 'report'
      readonly id: string
      readonly seq: number
      readonly ts: number
      /** The thread the report went to. */
      readonly threadId: string
      /** The thread of the agent that reported. */
      readonly helperThreadId: string
      /** The name that agent is declared under. */
      readonly agent: string
      readonly toolCallId: string
      /** `stopped` is one a person stopped on its own. */
      readonly status: 'completed' | 'failed' | 'stopped'
      /** What it was asked to do, when the report says. */
      readonly task?: string
      /** What it ended with. */
      readonly text: string
    }
  | {
      readonly kind: 'notice'
      readonly id: string
      readonly seq: number
      readonly ts: number
      readonly tone: 'info' | 'success' | 'error'
      readonly text: string
      readonly threadId?: string
      readonly runId?: string
    }

export interface PublishedPull {
  readonly fullName: string
  readonly number: number
  readonly url: string
  readonly draft: boolean
  /** What publishing did to it. Absent in events from before it was recorded. */
  readonly outcome?: 'opened' | 'updated' | 'unchanged'
  /** The GitHub login that opened it, for one this publish opened. Absent in earlier events. */
  readonly openedBy?: string
  /** Agent thread that proposed the PR. */
  readonly threadId?: string
  /** Shuttle stack membership; absent when the PR can't be placed in a stack. */
  readonly stack?: PullStackPosition
}

/** A layer published directly as a branch in a Git store (such as a Swirls-hosted repository). */
export interface PublishedBranch {
  /** Repository label (or id when no label was recorded). */
  readonly label: string
  readonly branch: string
  readonly parentBranch: string
  readonly remoteSha: string
  /** What publishing did to it. Absent in events from before it was recorded. */
  readonly outcome?: 'opened' | 'updated' | 'unchanged'
  /** Agent thread that proposed the publish. */
  readonly threadId?: string
  /** Shuttle stack membership; absent when the branch can't be placed in a stack. */
  readonly stack?: PullStackPosition
}

/** The recorded outcome of publishing a pull request; anything else counts as not recorded. */
function publishOutcome(value: string | undefined): PublishedPull['outcome'] {
  return value === 'opened' || value === 'updated' || value === 'unchanged' ? value : undefined
}

export interface PullStackPosition {
  /** Independent stack within the repo; a one-layer stack is a standalone PR. */
  readonly id: number
  readonly layer: number
}

export type ReviewVerdict = 'approve' | 'request_changes' | 'comment'

function reviewVerdict(value: JsonValue | undefined): ReviewVerdict | undefined {
  return value === 'approve' || value === 'request_changes' || value === 'comment'
    ? value
    : undefined
}

export interface DraftReviewComment {
  readonly commentId: string
  readonly path: string
  readonly line: number
  readonly side: 'LEFT' | 'RIGHT'
  readonly severity: 'info' | 'warning' | 'error'
  readonly body: string
  readonly suggestion?: string
}

export interface SessionFeed {
  readonly items: readonly FeedItem[]
  readonly routes: Readonly<Record<string, RouteInfo>>
  /** Steers and asides land before `shuttle.routed`, so they key on message id alone. */
  readonly deliveries: Readonly<Record<string, readonly RouteDelivery[]>>
  /** The thread answering each message beside the work, by the message's id. */
  readonly asideFor: Readonly<Record<string, string>>
  readonly messageText: Readonly<Record<string, string>>
  /** What the session was started to do, and when. */
  readonly goal?: { readonly text: string; readonly ts: number }
  readonly playbook: { readonly version: number; readonly lessons: readonly PlaybookLessonRef[] }
  readonly reflectionRunId?: string
  readonly rootThreadId?: string
  /** The message each aside thread answers, by the thread's id. */
  readonly asides: Readonly<Record<string, string>>
  readonly toolIndex: Readonly<Record<string, number>>
  /** The call that asked for each agent the session started for another, by that agent's thread. */
  readonly recruits: Readonly<Record<string, string>>
  /**
   * The thread of the agent that asked for each of them. The session starts them itself, so the
   * run's own tree has them beside their recruiter; this is what puts them under it.
   */
  readonly recruiters: Readonly<Record<string, string>>
  /** Messages an agent was sent that no person wrote, by id, until what they are is known. */
  readonly unclaimedSteers: Readonly<Record<string, string>>
  readonly questionIndex: Readonly<Record<string, number>>
  /** Holds a turn's thought until its message, tool call, or approval arrives. */
  readonly pendingThoughts: Readonly<Record<string, ThoughtInfo>>
  /** Threads with a model turn in progress. */
  readonly openTurns: Readonly<Record<string, true>>
  /**
   * Messages, by id, that reached an agent in the middle of a turn, with the thread they wait
   * for. The agent reads them when that turn ends, so that is where they belong in the feed.
   */
  readonly queued: Readonly<Record<string, string>>
  /** People's messages, by id, an agent was asked to read: too late to take them back. */
  readonly readMessages: Readonly<Record<string, true>>
  /** People's messages, by id, that a stopped turn was answering and the feed has said so of. */
  readonly unanswered: Readonly<Record<string, true>>
  /** Every file in the session, oldest first: those people attached and those agents shared. */
  readonly media: readonly SessionMedia[]
  /**
   * The repositories the session started with: its folder's, as they were then. Linking or
   * unlinking on the folder since has not changed them.
   */
  readonly repos: readonly RepoRef[]
  /** PRs this session opened (from shuttle.pr.published). */
  readonly publishedPulls: readonly PublishedPull[]
  /** Branches this session published to a Git store (from shuttle.pr.published). */
  readonly publishedBranches: readonly PublishedBranch[]
  /** Inline review comments drafted during a review session. */
  readonly draftReviewComments: readonly DraftReviewComment[]
  /** Open submit-review approval, if any. */
  readonly pendingReviewApprovalId?: string
  /** The summary and verdict the reviewer proposed when it asked to submit. */
  readonly reviewProposal?: { readonly summary?: string; readonly verdict?: ReviewVerdict }
  /** What became of the last review that was sent to GitHub. */
  readonly reviewOutcome?:
    | {
        readonly status: 'submitted'
        readonly verdict: ReviewVerdict
        readonly commentCount: number
        /** Comments GitHub could not place on a line, sent in the review's body instead. */
        readonly unanchoredCount: number
      }
    | { readonly status: 'failed'; readonly error: string }
  /** Threads run by a vendor agent (Codex, Claude Code), keyed by thread id. */
  readonly vendorAgents: Readonly<Record<string, VendorAgent>>
}

export interface VendorAgent {
  readonly harness: string
  readonly label: string
  readonly model?: string
  /** The person whose subscription the agent is running on. */
  readonly billedTo?: string
}

export interface MessageAuthor {
  readonly id: string
  readonly name: string
}

const MessageAuthorSchema = z.object({ id: z.string(), name: z.string() })

/** Who sent a message, when the payload says. */
function messageAuthor(value: JsonValue | undefined): MessageAuthor | undefined {
  const author = MessageAuthorSchema.safeParse(value)

  return author.success ? { id: author.data.id, name: author.data.name } : undefined
}

export interface PlaybookLessonRef {
  readonly id: string
  readonly text: string
  readonly scope?: string
}

const initialFeed: SessionFeed = {
  media: [],
  repos: [],
  publishedPulls: [],
  publishedBranches: [],
  draftReviewComments: [],
  items: [],
  routes: {},
  deliveries: {},
  asideFor: {},
  messageText: {},
  playbook: { version: 0, lessons: [] },
  asides: {},
  toolIndex: {},
  recruits: {},
  recruiters: {},
  unclaimedSteers: {},
  questionIndex: {},
  pendingThoughts: {},
  openTurns: {},
  queued: {},
  readMessages: {},
  unanswered: {},
  vendorAgents: {},
}

function withoutKey<T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([entryKey]) => entryKey !== key))
}

type PublishOutcome = NonNullable<Extract<FeedItem, { kind: 'question' }>['publish']>

function schemaDefaults(schema: JsonValue | undefined): JsonObject {
  const properties = jsonFields(jsonFields(schema).properties)
  const defaults: Record<string, JsonValue> = {}

  for (const [key, property] of Object.entries(properties)) {
    const value = jsonFields(property).default

    if (value !== undefined) {
      defaults[key] = value
    }
  }

  return defaults
}

function withPublishOutcome(
  feed: SessionFeed,
  index: number | undefined,
  publish: PublishOutcome,
): SessionFeed {
  const question = index === undefined ? undefined : feed.items[index]

  if (index === undefined || question?.kind !== 'question') {
    return feed
  }

  const items = [...feed.items]
  const prior = question.publish
  let next: PublishOutcome = publish

  if (publish.status === 'published' && prior?.status === 'published') {
    const pulls = [...prior.pulls, ...publish.pulls]
    const branches = [...(prior.branches ?? []), ...(publish.branches ?? [])]

    next =
      branches.length > 0
        ? { status: 'published', pulls, branches }
        : { status: 'published', pulls }
  }

  items[index] = { ...question, publish: next }
  return { ...feed, items }
}

function appendItem(feed: SessionFeed, item: FeedItem): SessionFeed {
  return { ...feed, items: [...feed.items, item] }
}

/** An agent's declared name as a line of the feed says it: `engineer` is "Engineer". */
function spokenName(agent: string | undefined): string {
  const words = (agent ?? '').replaceAll(/[-_]+/g, ' ').trim()

  return words === '' ? 'Lead' : `${words.charAt(0).toUpperCase()}${words.slice(1)}`
}

/** The line for a lead that was started again, and after what. */
function restartNotice(name: string, generation: number, reason: JsonValue | undefined): string {
  const why = jsonText(reason)
  const after = hasText(why) && why !== 'initial' ? ` after ${why}` : ''

  return `${name} restarted (generation ${generation})${after}.`
}

/** The text of a stopped turn's own notice, which its reply then says more about. */
const STOPPED = 'Stopped'

/** How much of a message a notice quotes. */
const QUOTED_CHARS = 80

/** `text` on one line, cut to `QUOTED_CHARS` with an ellipsis. */
function quoted(text: string): string {
  const line = text.replaceAll(/\s+/g, ' ').trim()

  return line.length > QUOTED_CHARS ? `${line.slice(0, QUOTED_CHARS - 1).trimEnd()}…` : line
}

/**
 * A stopped turn's reply: the people's messages it was answering are said to be unanswered, once
 * each, in the agent's own "Stopped" notice when it is there. The messages stay in the agent's
 * conversation, so its next turn takes them up.
 */
function onStoppedReply(feed: SessionFeed, event: SessionEvent): SessionFeed {
  const payload = eventFields(event)
  const answered = Array.isArray(payload.answered) ? payload.answered : []

  const waiting = answered.flatMap((entry) => {
    const messageId = jsonText(entry)

    return hasText(messageId) &&
      feed.messageText[messageId] !== undefined &&
      feed.unanswered[messageId] === undefined
      ? [messageId]
      : []
  })

  const [first] = waiting

  if (first === undefined) {
    return feed
  }

  const text =
    waiting.length === 1
      ? `Stopped before answering “${quoted(feed.messageText[first] ?? '')}”. It is taken up when the session goes on.`
      : `Stopped before answering ${waiting.length} messages. They are taken up when the session goes on.`

  const unanswered = {
    ...feed.unanswered,
    ...Object.fromEntries(waiting.map((messageId) => [messageId, true as const])),
  }

  const index = feed.items.findLastIndex(
    (item) => item.kind === 'notice' && item.text === STOPPED && item.threadId === event.threadId,
  )

  const stopped = feed.items[index]

  if (stopped?.kind !== 'notice') {
    return {
      ...appendItem(feed, {
        kind: 'notice',
        id: event.id,
        seq: event.seq,
        ts: event.ts,
        tone: 'info',
        text,
        threadId: event.threadId ?? undefined,
      }),
      unanswered,
    }
  }

  return { ...feed, items: feed.items.with(index, { ...stopped, text }), unanswered }
}

interface TakenThought {
  readonly feed: SessionFeed
  readonly thought?: ThoughtInfo
}

function takePendingThought(feed: SessionFeed, threadId: string, turn?: number): TakenThought {
  const pending = feed.pendingThoughts[threadId]

  if (!pending || (turn !== undefined && pending.turn !== turn)) {
    return { feed }
  }

  return {
    feed: { ...feed, pendingThoughts: withoutKey(feed.pendingThoughts, threadId) },
    thought: pending,
  }
}

/** Flush an unclaimed thought when a turn settles without messages, tools, or approvals. */
function flushPendingThought(feed: SessionFeed, threadId: string | null | undefined): SessionFeed {
  if (!hasText(threadId)) {
    return feed
  }

  const pending = feed.pendingThoughts[threadId]

  if (!pending) {
    return feed
  }

  const cleared: SessionFeed = {
    ...feed,
    pendingThoughts: withoutKey(feed.pendingThoughts, threadId),
  }

  const last = cleared.items.at(-1)

  if (last?.kind === 'tools' && last.threadId === threadId) {
    const items = [...cleared.items]

    items[items.length - 1] = {
      ...last,
      thoughts: [...last.thoughts, pending],
      steps: [...last.steps, { kind: 'thought', thought: pending }],
    }

    return { ...cleared, items }
  }

  return appendItem(cleared, {
    kind: 'thought',
    id: pending.id,
    seq: pending.seq,
    ts: pending.ts,
    threadId,
    turn: pending.turn,
    text: pending.text,
    durationMs: pending.durationMs,
  })
}

/** Looms runs each model turn of a thread as the effect `<threadId>:llm_turn_<n>`. */
const MODEL_TURN_EFFECT = /^(.+):llm_turn_\d+$/

function mapValues<T, U>(
  record: Readonly<Record<string, T>>,
  map: (value: T) => U,
): Record<string, U> {
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [key, map(value)]))
}

/**
 * Ends a thread's turn. A turn is recorded when it ends, so messages sent while it ran would sit
 * above what it did. The agent reads them next, so they move below it.
 */
function endTurn(feed: SessionFeed, threadId: string | null | undefined): SessionFeed {
  if (!hasText(threadId) || feed.openTurns[threadId] === undefined) {
    return feed
  }

  const ended: SessionFeed = { ...feed, openTurns: withoutKey(feed.openTurns, threadId) }

  const waiting = new Set(
    Object.entries(feed.queued).flatMap(([messageId, waitsFor]) =>
      waitsFor === threadId ? [messageId] : [],
    ),
  )

  if (waiting.size === 0) {
    return ended
  }

  const isWaiting = (item: FeedItem) => item.kind === 'user' && waiting.has(item.messageId)
  const items = [...feed.items.filter((item) => !isWaiting(item)), ...feed.items.filter(isWaiting)]
  const position = new Map(items.map((item, index) => [item, index]))

  const moved = (index: number) => {
    const item = feed.items[index]
    return (item && position.get(item)) ?? index
  }

  return {
    ...ended,
    items,
    queued: Object.fromEntries(
      Object.entries(feed.queued).filter(([messageId]) => !waiting.has(messageId)),
    ),
    toolIndex: mapValues(feed.toolIndex, moved),
    questionIndex: mapValues(feed.questionIndex, moved),
  }
}

/**
 * Closes the calls a thread still has out when its turn is stopped or the thread ends: no result
 * is coming for them, so they are not left looking as if they ran on. A result that does arrive
 * afterwards still replaces what is written here.
 */
function stopOpenCalls(
  feed: SessionFeed,
  threadId: string | null | undefined,
  ts: number,
): SessionFeed {
  if (!hasText(threadId)) {
    return feed
  }

  const hasOpenCall = (item: FeedItem) =>
    item.kind === 'tools' &&
    item.threadId === threadId &&
    item.calls.some((call) => call.status === 'running')

  // Most turns end with every call answered, and the feed is then left as it is.
  if (!feed.items.some(hasOpenCall)) {
    return feed
  }

  const stopCall = (call: ToolCallItem): ToolCallItem =>
    call.status === 'running' ? { ...call, status: 'stopped', finishedAt: ts } : call

  const items = feed.items.map((item): FeedItem => {
    if (item.kind !== 'tools' || !hasOpenCall(item)) {
      return item
    }

    return {
      ...item,
      calls: item.calls.map(stopCall),
      steps: item.steps.map((step) =>
        step.kind === 'call' ? { kind: 'call', call: stopCall(step.call) } : step,
      ),
    }
  })

  return { ...feed, items }
}

function onToolCall(feed: SessionFeed, event: SessionEvent): SessionFeed {
  const payload = eventFields(event)
  const call = jsonFields(payload.toolCall)
  const toolCallId = jsonText(call.id)
  const threadId = event.threadId

  const name = jsonText(call.name) ?? 'tool'

  // `ask_user` surfaces as a question card from its approval gate instead.
  if (
    !hasText(toolCallId) ||
    !hasText(threadId) ||
    name === 'ask_user' ||
    feed.toolIndex[toolCallId] !== undefined
  ) {
    return feed
  }

  const turn = jsonNumber(payload.turn)
  const taken = takePendingThought(feed, threadId, turn)
  const baseFeed = taken.feed
  const thought = taken.thought

  const item: ToolCallItem = {
    toolCallId,
    name,
    args: call.arguments ?? null,
    seq: event.seq,
    status: 'running',
    startedAt: event.ts,
  }

  const newSteps: ActivityStep[] = thought
    ? [
        { kind: 'thought', thought },
        { kind: 'call', call: item },
      ]
    : [{ kind: 'call', call: item }]

  const last = baseFeed.items.at(-1)

  // Consecutive silent work from one agent collapses into a single activity card.
  if (last?.kind === 'tools' && last.threadId === threadId) {
    const index = baseFeed.items.length - 1
    const items = [...baseFeed.items]

    items[index] = {
      ...last,
      calls: [...last.calls, item],
      thoughts: thought ? [...last.thoughts, thought] : last.thoughts,
      steps: [...last.steps, ...newSteps],
    }

    return { ...baseFeed, items, toolIndex: { ...baseFeed.toolIndex, [toolCallId]: index } }
  }

  return {
    ...appendItem(baseFeed, {
      kind: 'tools',
      id: event.id,
      seq: event.seq,
      ts: event.ts,
      threadId,
      calls: [item],
      thoughts: thought ? [thought] : [],
      steps: newSteps,
    }),
    toolIndex: { ...baseFeed.toolIndex, [toolCallId]: baseFeed.items.length },
  }
}

/** Changes one tool call wherever the feed shows it. A call the feed does not hold changes nothing. */
function withCall(
  feed: SessionFeed,
  toolCallId: string | null | undefined,
  change: (call: ToolCallItem) => ToolCallItem,
): SessionFeed {
  const index = hasText(toolCallId) ? feed.toolIndex[toolCallId] : undefined
  const group = index === undefined ? undefined : feed.items[index]

  if (index === undefined || group?.kind !== 'tools') {
    return feed
  }

  const updateCall = (call: ToolCallItem): ToolCallItem =>
    call.toolCallId === toolCallId ? change(call) : call

  const items = [...feed.items]

  items[index] = {
    ...group,
    calls: group.calls.map(updateCall),
    steps: group.steps.map((step) =>
      step.kind === 'call' ? { kind: 'call', call: updateCall(step.call) } : step,
    ),
  }

  return { ...feed, items }
}

/** How an agent someone recruited ended, from the event that says its thread did. */
function endedState(type: string): RecruitedAgent['state'] {
  switch (type) {
    case 'runtime.thread.completed':
      return 'finished'
    case 'runtime.thread.cancelled':
      return 'cancelled'
    default:
      return 'failed'
  }
}

/**
 * Records, on the call that asked for it, how an agent the session started for another ended.
 * The end of any other thread changes nothing here.
 */
function onRecruitEnded(feed: SessionFeed, event: SessionEvent): SessionFeed {
  const toolCallId = hasText(event.threadId) ? feed.recruits[event.threadId] : undefined

  return withCall(feed, toolCallId, (call) =>
    call.helper === undefined || call.helper.state !== 'working'
      ? call
      : { ...call, helper: { ...call.helper, state: endedState(event.type), endedAt: event.ts } },
  )
}

/** The line a report opens with, and the one that says what its agent was asked. */
const REPORT_HEADING = /^\[Report from [^\n]*\]\n/
const REPORT_TASK = /^Its task: ([^\n]*)\n/

/**
 * A report as the session passed it on, taken apart: the first line names it for the agent that
 * reads it, which the feed says in its own way, and the next may say what was asked.
 */
function readReport(text: string) {
  const told = text.replace(REPORT_HEADING, '')
  const task = REPORT_TASK.exec(told)?.[1]?.trim()

  return {
    task: hasText(task) ? task : undefined,
    body: told.replace(REPORT_TASK, '').trim(),
  }
}

function reportStatus(value: JsonValue | undefined): 'completed' | 'failed' | 'stopped' {
  return value === 'failed' || value === 'stopped' ? value : 'completed'
}

function onToolResult(feed: SessionFeed, event: SessionEvent): SessionFeed {
  const payload = eventFields(event)
  const toolCallId = jsonText(payload.toolCallId)
  const index = hasText(toolCallId) ? feed.toolIndex[toolCallId] : undefined
  const group = index === undefined ? undefined : feed.items[index]

  if (index === undefined || group?.kind !== 'tools') {
    return feed
  }

  const error = jsonText(payload.error) ?? undefined

  const { items } = withCall(feed, toolCallId, (answered) => ({
    ...answered,
    status: hasText(error) ? 'error' : 'ok',
    finishedAt: event.ts,
    result: payload.result ?? null,
    error,
  }))

  const call = group.calls.find((candidate) => candidate.toolCallId === toolCallId)

  const shared =
    call?.name === SHARE_FILE_TOOL && !hasText(error) ? sharedAssetOf(payload.result) : undefined

  return shared
    ? withSharedMedia({ ...feed, items }, event, group.threadId, shared)
    : { ...feed, items }
}

/** The tool an agent calls to show a file. Its result carries the file. */
const SHARE_FILE_TOOL = 'share_file'

/** Shows a file an agent shared. Files shared one after another by one agent share a row. */
function withSharedMedia(
  feed: SessionFeed,
  event: SessionEvent,
  threadId: string,
  asset: MediaAsset,
): SessionFeed {
  const media = [
    ...feed.media,
    { asset, source: 'agent' as const, seq: event.seq, ts: event.ts, threadId },
  ]

  // Each share is a tool call of its own, so the row for the previous file sits just behind the
  // calls that shared the later ones.
  const isShareCalls = (item: FeedItem) =>
    item.kind === 'tools' &&
    item.threadId === threadId &&
    item.calls.every((call) => call.name === SHARE_FILE_TOOL)

  const index = feed.items.findLastIndex((item) => !isShareCalls(item))
  const previous = feed.items[index]

  if (previous?.kind === 'media' && previous.threadId === threadId) {
    const items = [...feed.items]

    items[index] = { ...previous, assets: [...previous.assets, asset] }

    return { ...feed, media, items }
  }

  return {
    ...appendItem(feed, {
      kind: 'media',
      id: event.id,
      seq: event.seq,
      ts: event.ts,
      threadId,
      assets: [asset],
    }),
    media,
  }
}

/**
 * The repositories a session's start names, as `RepoRef`s: a start an earlier release recorded
 * names them in the shape it used. A start that names none, or one it cannot read, has none.
 */
function startingReposOf(value: JsonValue | undefined): readonly RepoRef[] {
  if (!Array.isArray(value)) {
    return []
  }

  const repos = value.map((entry) => readRepoRef(entry))

  return repos.every((repo) => repo !== null) ? repos : []
}

/** Marks people's messages read: an agent was asked to read them, so they stay. */
function markRead(feed: SessionFeed, messageIds: readonly string[]): SessionFeed {
  const unread = messageIds.filter((messageId) => feed.readMessages[messageId] === undefined)

  if (unread.length === 0) {
    return feed
  }

  return {
    ...feed,
    readMessages: {
      ...feed.readMessages,
      ...Object.fromEntries(unread.map((messageId) => [messageId, true as const])),
    },
  }
}

/** Takes a person's message out of the feed: they took it back before any agent read it. */
function removeMessage(feed: SessionFeed, messageId: string): SessionFeed {
  const index = feed.items.findIndex(
    (item) => item.kind === 'user' && !item.goal && item.messageId === messageId,
  )

  if (index === -1) {
    return feed
  }

  const moved = (at: number) => (at > index ? at - 1 : at)

  return {
    ...feed,
    items: feed.items.filter((_, at) => at !== index),
    toolIndex: mapValues(feed.toolIndex, moved),
    questionIndex: mapValues(feed.questionIndex, moved),
    routes: withoutKey(feed.routes, messageId),
    deliveries: withoutKey(feed.deliveries, messageId),
    queued: withoutKey(feed.queued, messageId),
    messageText: withoutKey(feed.messageText, messageId),
  }
}

/**
 * The events the feed reads typed, decoded by their catalogs. Undefined for any other: the
 * untyped reducer below takes those, until each moves here.
 */
function reduceDecoded(feed: SessionFeed, event: DecodedSessionEvent): SessionFeed | undefined {
  if (event.type === 'agent.steer.sent') {
    return markRead(feed, event.payload.messageIds)
  }

  if (event.type === 'agent.steer.withdraw_refused') {
    return markRead(feed, [event.payload.messageId])
  }

  // A vendor agent took the message while it worked, before Looms counts it sent at the turn's end.
  if (event.type === 'shuttle.steer.delivered') {
    return markRead(feed, [event.payload.messageId])
  }

  if (event.type === 'agent.steer.withdrawn') {
    return removeMessage(feed, event.payload.messageId)
  }

  if (event.type === 'shuttle.message.withdraw.handled') {
    switch (event.payload.outcome) {
      case 'withdrawn':
        return removeMessage(feed, event.payload.messageId)
      case 'refused':
        return markRead(feed, [event.payload.messageId])
      case 'forwarded':
        return feed

      default: {
        const exhaustive: never = event.payload.outcome

        return exhaustive
      }
    }
  }

  return undefined
}

/** Messages the session held for its next lead: a lead that starts is given them to read. */
function heldMessages(feed: SessionFeed): string[] {
  return Object.entries(feed.routes).flatMap(([messageId, route]) =>
    route.held === true ? [messageId] : [],
  )
}

function reduceFeed(before: SessionFeed, event: SessionEvent): SessionFeed {
  const decoded = decodeSessionEvent(event)

  const feed =
    decoded?.type === 'shuttle.agent.spawned' && decoded.payload.role === 'lead'
      ? markRead(before, heldMessages(before))
      : before

  const typed = decoded === undefined ? undefined : reduceDecoded(feed, decoded)

  if (typed !== undefined) {
    return typed
  }

  const payload = eventFields(event)

  switch (event.type) {
    case 'runtime.thread.started': {
      if (hasText(feed.rootThreadId) || hasText(event.parentThreadId)) {
        return feed
      }

      const goal = jsonText(jsonFields(payload.input).goal)
      const attachments = mediaAssetsOf(jsonFields(payload.input).attachments)
      const repos = startingReposOf(jsonFields(payload.input).repos)

      if (!hasText(goal) || !hasText(event.threadId)) {
        return { ...feed, repos, rootThreadId: event.threadId ?? undefined }
      }

      return {
        ...appendItem(feed, {
          kind: 'user',
          id: event.id,
          seq: event.seq,
          ts: event.ts,
          messageId: `goal_${event.id}`,
          text: goal,
          goal: true,
          attachments: attachments.length > 0 ? attachments : undefined,
        }),
        media: [
          ...feed.media,
          ...attachments.map((asset) => ({
            asset,
            source: 'upload' as const,
            seq: event.seq,
            ts: event.ts,
          })),
        ],
        repos,
        rootThreadId: event.threadId,
        goal: { text: goal, ts: event.ts },
      }
    }

    case 'shuttle.user.said': {
      const messageId = jsonText(payload.messageId)
      const text = jsonText(payload.text) ?? ''
      const attachments = mediaAssetsOf(payload.attachments)
      const references = mentionReferencesOf(payload.references)

      // A message may be files alone.
      if (!hasText(messageId) || (!hasText(text) && attachments.length === 0)) {
        return feed
      }

      const forced = jsonText(payload.forceKind)
      const author = messageAuthor(payload.author)

      return {
        ...appendItem(feed, {
          kind: 'user',
          id: event.id,
          seq: event.seq,
          ts: event.ts,
          messageId,
          text,
          goal: false,
          forced: isInterjectionKind(forced) ? forced : undefined,
          author,
          attachments: attachments.length > 0 ? attachments : undefined,
          references: references.length > 0 ? references : undefined,
        }),
        messageText: { ...feed.messageText, [messageId]: text },
        media: [
          ...feed.media,
          ...attachments.map((asset) => ({
            asset,
            source: 'upload' as const,
            seq: event.seq,
            ts: event.ts,
            authorName: author?.name,
          })),
        ],
      }
    }

    case 'shuttle.routed': {
      const messageId = jsonText(payload.messageId)
      const kind = jsonText(payload.kind)

      if (!hasText(messageId) || !isInterjectionKind(kind)) {
        return feed
      }

      const steeredThreadId = jsonText(payload.steeredThreadId)

      const route: RouteInfo = {
        kind,
        summary: jsonText(payload.summary) ?? '',
        targetThreadId: jsonText(payload.targetThreadId) ?? null,
        steeredThreadId: hasText(steeredThreadId) ? steeredThreadId : undefined,
        held: payload.queued === true,
      }

      return { ...feed, routes: { ...feed.routes, [messageId]: route } }
    }

    case 'shuttle.agent.spawned': {
      const childThreadId = jsonText(payload.childThreadId)
      const role = jsonText(payload.role)

      // Whoever answers a question beside the work is tied to the message it answers.
      if (role === 'aside') {
        const messageId = jsonText(payload.messageId)

        if (!hasText(messageId) || !hasText(childThreadId)) {
          return feed
        }

        return {
          ...feed,
          asides: { ...feed.asides, [childThreadId]: messageId },
          asideFor: { ...feed.asideFor, [messageId]: childThreadId },
        }
      }

      // One the session started for an agent that asked: the call that asked shows how it does.
      if (role === 'helper' || role === 'member') {
        const toolCallId = jsonText(payload.toolCallId)
        const recruiter = jsonText(payload.recruiter)

        if (!hasText(childThreadId) || !hasText(toolCallId) || !hasText(recruiter)) {
          return feed
        }

        const helper: RecruitedAgent = {
          threadId: childThreadId,
          agent: jsonText(payload.agent) ?? '',
          state: 'working',
        }

        return withCall(
          {
            ...feed,
            recruits: { ...feed.recruits, [childThreadId]: toolCallId },
            recruiters: { ...feed.recruiters, [childThreadId]: recruiter },
          },
          toolCallId,
          (call) => ({ ...call, helper }),
        )
      }

      const generation = jsonNumber(payload.generation) ?? 0

      // A lead started again is worth a line; its first start, and anyone else's, is not.
      if (role !== 'lead' || generation <= 0) {
        return feed
      }

      return appendItem(feed, {
        kind: 'notice',
        id: event.id,
        seq: event.seq,
        ts: event.ts,
        tone: 'info',
        text: restartNotice(spokenName(jsonText(payload.agent)), generation, payload.reason),
      })
    }

    case 'shuttle.playbook.loaded': {
      const lessons = Array.isArray(payload.lessons) ? payload.lessons : []
      return {
        ...feed,
        playbook: {
          version: jsonNumber(payload.version) ?? 0,
          lessons: lessons.flatMap((lesson) => {
            const fields = jsonFields(lesson)
            const id = jsonText(fields.id)
            const text = jsonText(fields.text)
            return hasText(id) && hasText(text) ? [{ id, text, scope: jsonText(fields.scope) }] : []
          }),
        },
      }
    }

    case 'shuttle.reflection.launched': {
      const runId = jsonText(payload.runId)

      if (!hasText(runId)) {
        return feed
      }

      return {
        ...appendItem(feed, {
          kind: 'notice',
          id: event.id,
          seq: event.seq,
          ts: event.ts,
          tone: 'info',
          text: 'Session idle. Reflection run launched to mine lessons from this history.',
          runId,
        }),
        reflectionRunId: runId,
      }
    }

    case 'agent.steered': {
      const messageId = jsonText(payload.messageId)

      if (!hasText(messageId) || !hasText(event.threadId)) {
        return feed
      }

      // A message no person wrote is the session's own: a report, as the event after it says.
      if (feed.messageText[messageId] === undefined) {
        const content = jsonText(jsonFields(payload.message).content)

        return hasText(content)
          ? { ...feed, unclaimedSteers: { ...feed.unclaimedSteers, [messageId]: content } }
          : feed
      }

      const delivery: RouteDelivery = {
        threadId: event.threadId,
        interrupt: payload.interrupt === true,
      }

      const waits = !delivery.interrupt && feed.openTurns[event.threadId] === true

      // An interruption abandons the turn: the calls it had out are not waited for.
      const current = delivery.interrupt ? stopOpenCalls(feed, event.threadId, event.ts) : feed

      return {
        ...current,
        deliveries: {
          ...feed.deliveries,
          [messageId]: [...(feed.deliveries[messageId] ?? []), delivery],
        },
        queued:
          waits && feed.queued[messageId] === undefined
            ? { ...feed.queued, [messageId]: event.threadId }
            : feed.queued,
      }
    }

    case 'runtime.effect.attempt.started': {
      const threadId = MODEL_TURN_EFFECT.exec(jsonText(payload.effectId) ?? '')?.[1]

      return hasText(threadId) && feed.openTurns[threadId] === undefined
        ? { ...feed, openTurns: { ...feed.openTurns, [threadId]: true } }
        : feed
    }

    case 'shuttle.turn.thought': {
      const text = jsonText(payload.text)?.trim()
      const turn = jsonNumber(payload.turn)

      if (!hasText(text) || turn === undefined || !hasText(event.threadId)) {
        return feed
      }

      const flushed = flushPendingThought(feed, event.threadId)

      return {
        ...flushed,
        pendingThoughts: {
          ...flushed.pendingThoughts,
          [event.threadId]: {
            id: event.id,
            text,
            durationMs: jsonNumber(payload.durationMs),
            seq: event.seq,
            ts: event.ts,
            turn,
          },
        },
      }
    }

    case 'shuttle.sandbox.moved': {
      const machine = jsonText(payload.device) ?? 'a local machine'
      const place = (end: JsonValue | undefined) => (end === 'local' ? machine : 'the cloud')

      return appendItem(feed, {
        kind: 'notice',
        id: event.id,
        seq: event.seq,
        ts: event.ts,
        tone: 'info',
        text:
          payload.fromSave === true
            ? `Moved from ${place(payload.from)} to ${place(payload.to)} using its last save, because ${machine} was not connected. Anything changed there since is still on it.`
            : `Moved from ${place(payload.from)} to ${place(payload.to)}, with its branches and uncommitted files.`,
      })
    }

    case 'shuttle.team.changed': {
      const members = [
        payload.codex === true ? 'Codex' : null,
        payload.claudeCode === true ? 'Claude Code' : null,
        payload.cursor === true ? 'Cursor' : null,
        payload.antigravity === true ? 'Antigravity' : null,
      ].filter(Boolean)

      return appendItem(feed, {
        kind: 'notice',
        id: event.id,
        seq: event.seq,
        ts: event.ts,
        tone: 'info',
        text:
          members.length > 0
            ? `Team is now ${members.join(', ')}. This applies from the lead's next turn.`
            : `No vendor agents on the team now. This applies from the lead's next turn.`,
      })
    }

    case 'shuttle.vendor.turn_started': {
      const label = jsonText(payload.label)
      const harness = jsonText(payload.harness)

      if (!hasText(label) || !hasText(harness) || !hasText(event.threadId)) {
        return feed
      }

      const model = jsonText(payload.model)
      const billedTo = jsonText(payload.billedTo)

      return {
        ...feed,
        vendorAgents: {
          ...feed.vendorAgents,
          [event.threadId]: {
            harness,
            label,
            model: hasText(model) ? model : undefined,
            billedTo: hasText(billedTo) ? billedTo : undefined,
          },
        },
      }
    }

    // A vendor agent says several things in one turn. Each is its own message in the feed.
    case 'shuttle.vendor.message': {
      const text = jsonText(payload.text)?.trim()

      if (!hasText(text) || !hasText(event.threadId)) {
        return feed
      }

      const taken = takePendingThought(feed, event.threadId, jsonNumber(payload.turn))

      return appendItem(taken.feed, {
        kind: 'agent',
        id: event.id,
        seq: event.seq,
        ts: event.ts,
        threadId: event.threadId,
        text,
        replyTo: taken.feed.asides[event.threadId],
        thought: taken.thought,
      })
    }

    case 'agent.message': {
      const message = jsonFields(payload.message)
      const text = jsonText(message.content)?.trim()

      if (message.role !== 'assistant' || !hasText(text) || !hasText(event.threadId)) {
        return feed
      }

      const turn = jsonNumber(payload.turn)
      const taken = takePendingThought(feed, event.threadId, turn)

      return appendItem(taken.feed, {
        kind: 'agent',
        id: event.id,
        seq: event.seq,
        ts: event.ts,
        threadId: event.threadId,
        text,
        replyTo: taken.feed.asides[event.threadId],
        thought: taken.thought,
      })
    }

    case 'agent.tool_call.requested':
    // A vendor agent's own tools are recorded in the same shape as Shuttle's.
    case 'shuttle.vendor.tool_started':
      return onToolCall(feed, event)

    case 'approval.requested': {
      const approvalId = jsonText(payload.approvalId)

      if (
        !hasText(approvalId) ||
        !hasText(event.threadId) ||
        feed.questionIndex[approvalId] !== undefined
      ) {
        return feed
      }

      const taken = takePendingThought(feed, event.threadId)
      const defaults = schemaDefaults(payload.schema)
      const asks = AskUserGateQuestions.safeParse(payload.schema)

      const asked: SessionFeed = {
        ...appendItem(taken.feed, {
          kind: 'question',
          id: event.id,
          seq: event.seq,
          ts: event.ts,
          threadId: event.threadId,
          approvalId,
          title: jsonText(payload.title) ?? 'The agent needs your input',
          asks: asks.success ? asks.data[ASK_USER_SCHEMA_KEY] : undefined,
          defaults: Object.keys(defaults).length > 0 ? defaults : undefined,
          thought: taken.thought,
        }),
        questionIndex: { ...taken.feed.questionIndex, [approvalId]: taken.feed.items.length },
      }

      if (!approvalId.startsWith('pr_review_')) {
        return asked
      }

      const summary = jsonText(defaults.summary)

      return {
        ...asked,
        pendingReviewApprovalId: approvalId,
        reviewOutcome: undefined,
        reviewProposal: {
          summary: hasText(summary) ? summary : undefined,
          verdict: reviewVerdict(defaults.verdict),
        },
      }
    }

    case 'shuttle.review.submitted': {
      return {
        ...feed,
        reviewOutcome: {
          status: 'submitted',
          verdict: reviewVerdict(payload.verdict) ?? 'comment',
          commentCount: jsonNumber(payload.commentCount) ?? 0,
          unanchoredCount: jsonNumber(payload.unanchoredCount) ?? 0,
        },
      }
    }

    case 'shuttle.review.submit_failed': {
      return {
        ...feed,
        reviewOutcome: {
          status: 'failed',
          error: jsonText(payload.error) ?? 'The review could not be sent.',
        },
      }
    }

    case 'approval.decided': {
      const approvalId = jsonText(payload.approvalId)
      const index = hasText(approvalId) ? feed.questionIndex[approvalId] : undefined
      const question = index === undefined ? undefined : feed.items[index]

      if (index === undefined || question?.kind !== 'question') {
        return feed
      }

      const answers = AskUserAnswers.safeParse(payload.payload)

      const answer =
        payload.outcome !== 'approve'
          ? null
          : answers.success
            ? askUserAnswerText(answers.data)
            : (jsonText(jsonFields(payload.payload).answer) ?? 'Approved')

      const items = [...feed.items]
      items[index] = { ...question, decision: { answer, ts: event.ts } }

      return {
        ...feed,
        items,
        pendingReviewApprovalId:
          hasText(approvalId) && approvalId === feed.pendingReviewApprovalId
            ? undefined
            : feed.pendingReviewApprovalId,
      }
    }

    case 'shuttle.pr.published': {
      const pullsRaw = Array.isArray(payload.pulls) ? payload.pulls : []
      const layersRaw = Array.isArray(payload.layers) ? payload.layers : []
      const approvalId = jsonText(payload.approvalId)
      const index = hasText(approvalId) ? feed.questionIndex[approvalId] : undefined
      const question = index === undefined ? undefined : feed.items[index]
      const proposedBy = question?.kind === 'question' ? question.threadId : undefined
      const threadId = jsonText(payload.threadId) ?? proposedBy
      const stackId = jsonNumber(payload.stackId) ?? 1
      const repoId = jsonText(payload.repo)

      const repoLabel =
        jsonText(payload.repoLabel) ??
        (hasText(repoId)
          ? (feed.repos.find((repo) => repo.id === repoId || repo.dir === repoId)?.label ?? repoId)
          : undefined)

      const published = pullsRaw.flatMap((entry) => {
        const pull = jsonFields(entry)
        const fullName = jsonText(pull.fullName)
        const number = jsonNumber(pull.number)
        const url = jsonText(pull.url)
        const layer = jsonNumber(pull.layer)
        const outcome = jsonText(pull.outcome)
        const openedBy = jsonText(pull.openedBy)

        if (!hasText(fullName) || number === undefined || !hasText(url)) {
          return []
        }

        return [
          {
            fullName,
            number,
            url,
            draft: pull.draft === true,
            outcome: publishOutcome(outcome),
            openedBy: hasText(openedBy) ? openedBy : undefined,
            threadId: hasText(threadId) ? threadId : undefined,
            stack: layer === undefined ? undefined : { id: stackId, layer },
          } satisfies PublishedPull,
        ]
      })

      const publishedBranches = layersRaw.flatMap((entry) => {
        const layerObj = jsonFields(entry)
        const review = jsonFields(layerObj.review)
        const branch = jsonText(layerObj.branch)
        const parentBranch = jsonText(layerObj.parentBranch) ?? ''
        const remoteSha = jsonText(layerObj.remoteSha) ?? ''
        const layer = jsonNumber(layerObj.layer)
        const outcome = jsonText(layerObj.outcome)

        if (jsonText(review.kind) !== 'branch' || !hasText(branch)) {
          return []
        }

        return [
          {
            label: hasText(repoLabel) ? repoLabel : branch,
            branch,
            parentBranch,
            remoteSha,
            outcome: publishOutcome(outcome),
            threadId: hasText(threadId) ? threadId : undefined,
            stack: layer === undefined ? undefined : { id: stackId, layer },
          } satisfies PublishedBranch,
        ]
      })

      if (published.length === 0 && publishedBranches.length === 0) {
        return feed
      }

      return {
        ...withPublishOutcome(
          feed,
          index,
          publishedBranches.length > 0
            ? { status: 'published', pulls: published, branches: publishedBranches }
            : { status: 'published', pulls: published },
        ),
        publishedPulls: [...feed.publishedPulls, ...published],
        publishedBranches: [...feed.publishedBranches, ...publishedBranches],
      }
    }

    case 'shuttle.pr.publish_failed': {
      const approvalId = jsonText(payload.approvalId)
      const index = hasText(approvalId) ? feed.questionIndex[approvalId] : undefined

      return withPublishOutcome(feed, index, {
        status: 'failed',
        error: jsonText(payload.error) ?? 'Publishing failed',
      })
    }

    case 'shuttle.review.comment.drafted': {
      const commentId = jsonText(payload.commentId)
      const path = jsonText(payload.path)
      const line = jsonNumber(payload.line)
      const body = jsonText(payload.body)

      if (!hasText(commentId) || !hasText(path) || line === undefined || !hasText(body)) {
        return feed
      }

      const severityRaw = jsonText(payload.severity)

      const severity =
        severityRaw === 'warning' || severityRaw === 'error' ? severityRaw : ('info' as const)

      const side = payload.side === 'LEFT' ? ('LEFT' as const) : ('RIGHT' as const)
      const suggestion = jsonText(payload.suggestion)

      return {
        ...feed,
        draftReviewComments: [
          ...feed.draftReviewComments.filter((comment) => comment.commentId !== commentId),
          {
            commentId,
            path,
            line,
            side,
            severity,
            body,
            suggestion: hasText(suggestion) ? suggestion : undefined,
          },
        ],
      }
    }

    case 'agent.tool.result':
    case 'shuttle.vendor.tool_finished':
      return onToolResult(feed, event)

    // The session would not start what a call asked for. The call's own result says so too.
    case 'shuttle.helper.refused': {
      const error = jsonText(payload.error) ?? 'The session did not start it'

      return withCall(feed, jsonText(payload.toolCallId), (call) => ({
        ...call,
        status: 'error',
        finishedAt: event.ts,
        error,
      }))
    }

    case 'shuttle.helper.reported': {
      const messageId = jsonText(payload.messageId)
      const helperThreadId = jsonText(payload.childThreadId)
      const threadId = jsonText(payload.recruiter)

      if (!hasText(messageId) || !hasText(helperThreadId) || !hasText(threadId)) {
        return feed
      }

      const report = readReport(feed.unclaimedSteers[messageId] ?? '')

      return appendItem(
        { ...feed, unclaimedSteers: withoutKey(feed.unclaimedSteers, messageId) },
        {
          kind: 'report',
          id: event.id,
          seq: event.seq,
          ts: event.ts,
          threadId,
          helperThreadId,
          agent: jsonText(payload.agent) ?? '',
          toolCallId: jsonText(payload.toolCallId) ?? '',
          status: reportStatus(payload.status),
          task: report.task,
          text: report.body,
        },
      )
    }

    case 'agent.turn.settled':
      return endTurn(flushPendingThought(feed, event.threadId), event.threadId)

    case 'runtime.thread.completed':
    case 'runtime.thread.cancelled':
      return endTurn(
        stopOpenCalls(
          flushPendingThought(onRecruitEnded(feed, event), event.threadId),
          event.threadId,
          event.ts,
        ),
        event.threadId,
      )

    case 'runtime.thread.failed':
      return endTurn(
        appendItem(
          stopOpenCalls(
            flushPendingThought(onRecruitEnded(feed, event), event.threadId),
            event.threadId,
            event.ts,
          ),
          {
            kind: 'notice',
            id: event.id,
            seq: event.seq,
            ts: event.ts,
            tone: 'error',
            text: jsonText(payload.error) ?? 'Thread failed',
            threadId: event.threadId ?? undefined,
          },
        ),
        event.threadId,
      )

    case 'agent.reply':
      return payload.status === 'stopped' ? onStoppedReply(feed, event) : feed

    case 'agent.turn.stopped':
      return endTurn(
        appendItem(
          stopOpenCalls(flushPendingThought(feed, event.threadId), event.threadId, event.ts),
          {
            kind: 'notice',
            id: event.id,
            seq: event.seq,
            ts: event.ts,
            tone: 'info',
            text: STOPPED,
            threadId: event.threadId ?? undefined,
          },
        ),
        event.threadId,
      )

    default:
      return feed
  }
}

export const sessionFeed: ProjectionDefinition<SessionFeed> = {
  name: 'shuttleSessionFeed',
  initialState: initialFeed,
  // Live copies of a vendor agent's steps are folded by `vendorLiveFeed`; the durable copies
  // that arrive with the turn's result are the ones that belong here.
  reduce: (feed, event): SessionFeed => (event.ephemeral === true ? feed : reduceFeed(feed, event)),
}

const VENDOR_STEP_TYPES = new Set([
  'shuttle.vendor.turn_started',
  'shuttle.vendor.message',
  'shuttle.vendor.tool_started',
  'shuttle.vendor.tool_finished',
  'shuttle.turn.thought',
])

const TURN_ENDED_TYPES = new Set([
  'agent.message',
  'agent.turn.settled',
  'agent.turn.stopped',
  'runtime.thread.completed',
  'runtime.thread.failed',
  'runtime.thread.cancelled',
])

/**
 * What each vendor agent has done so far in a turn that is still running, as a small feed per
 * thread. A vendor turn's steps only become durable when the turn ends, so this is what shows
 * the agent working in the meantime. It empties for a thread once that turn's result lands.
 */
/** The live feed of each vendor agent's run in progress, by thread. */
export type VendorLiveFeeds = Readonly<Record<string, SessionFeed>>

export const vendorLiveFeed: LiveFoldDefinition<VendorLiveFeeds, SessionEvent> = {
  kind: 'liveFold',
  name: 'shuttleVendorLiveFeed',
  initialState: {},
  reduce(state, event): VendorLiveFeeds {
    const threadId = event.threadId

    if (!hasText(threadId)) {
      return state
    }

    if (event.ephemeral === true && VENDOR_STEP_TYPES.has(event.type)) {
      return { ...state, [threadId]: reduceFeed(state[threadId] ?? initialFeed, event) }
    }

    const durableStep = event.ephemeral !== true && VENDOR_STEP_TYPES.has(event.type)

    if ((durableStep || TURN_ENDED_TYPES.has(event.type)) && threadId in state) {
      return withoutKey(state, threadId)
    }

    return state
  },
}

/** The durable feed with every running vendor turn's steps so far appended. */
export function withLiveVendorSteps(
  feed: SessionFeed,
  live: Readonly<Record<string, SessionFeed>>,
): SessionFeed {
  const threads = Object.entries(live)

  if (threads.length === 0) {
    return feed
  }

  let items = feed.items
  let vendorAgents = feed.vendorAgents

  for (const [threadId, steps] of threads) {
    // A thought with nothing after it yet still shows, as its own row.
    items = [...items, ...flushPendingThought(steps, threadId).items]
    vendorAgents = { ...vendorAgents, ...steps.vendorAgents }
  }

  return { ...feed, items, vendorAgents }
}

export interface StreamingTurn {
  readonly turn: number
  readonly thinking: string
  readonly text: string
  readonly thinkingStartedAt?: number
  readonly thinkingEndedAt?: number
}

function clearStreamingTurn(
  state: Readonly<Record<string, StreamingTurn>>,
  threadId: string,
): Readonly<Record<string, StreamingTurn>> {
  return threadId in state ? withoutKey(state, threadId) : state
}

/** Live thinking + reply text each agent has streamed since its last durable message. */
/** The reply each agent is streaming, by thread. */
export type StreamingTurns = Readonly<Record<string, StreamingTurn>>

export const streamingTurns: LiveFoldDefinition<StreamingTurns, SessionEvent> = {
  kind: 'liveFold',
  name: 'shuttleStreamingTurns',
  initialState: {},
  reduce(state, event): StreamingTurns {
    const threadId = event.threadId

    if (!hasText(threadId)) {
      return state
    }

    if (
      event.type === 'agent.message' ||
      event.type === 'agent.turn.settled' ||
      event.type === 'agent.turn.stopped' ||
      event.type === 'runtime.thread.completed' ||
      event.type === 'runtime.thread.failed' ||
      event.type === 'runtime.thread.cancelled'
    ) {
      return clearStreamingTurn(state, threadId)
    }

    const payload = eventFields(event)
    const turn = jsonNumber(payload.turn) ?? state[threadId]?.turn ?? 0
    const current = state[threadId]

    // A vendor agent's turn has several messages and thoughts. Once one is recorded as a step,
    // it stops being streamed text and the next one starts from empty.
    if (current && event.ephemeral === true && event.type === 'shuttle.vendor.message') {
      return { ...state, [threadId]: { ...current, text: '' } }
    }

    if (current && event.ephemeral === true && event.type === 'shuttle.turn.thought') {
      return { ...state, [threadId]: { turn: current.turn, thinking: '', text: current.text } }
    }

    const base: StreamingTurn = current ?? {
      turn,
      thinking: '',
      text: '',
    }

    if (event.type === 'shuttle.turn.thinking_delta') {
      const delta = jsonText(payload.delta)

      if (!hasText(delta)) {
        return state
      }

      const nextTurn =
        current && current.turn !== turn
          ? { turn, thinking: '', text: '', thinkingStartedAt: event.ts }
          : base

      return {
        ...state,
        [threadId]: {
          ...nextTurn,
          turn,
          thinking: `${nextTurn.thinking}${delta}`,
          thinkingStartedAt: nextTurn.thinkingStartedAt ?? event.ts,
          thinkingEndedAt: event.ts,
        },
      }
    }

    if (event.type === 'agent.turn.text_delta') {
      const delta = jsonText(payload.delta)

      if (!hasText(delta)) {
        return state
      }

      const nextTurn = current && current.turn !== turn ? { turn, thinking: '', text: '' } : base

      return {
        ...state,
        [threadId]: {
          ...nextTurn,
          turn,
          text: `${nextTurn.text}${delta}`,
          thinkingEndedAt:
            nextTurn.thinking !== '' ? (nextTurn.thinkingEndedAt ?? event.ts) : undefined,
        },
      }
    }

    return state
  },
}

/**
 * Whether a person's message can still be taken back, to drop it or send it again changed: no
 * agent has been asked to read it, and it went to one that reads it at its next step, or waits
 * in the session. A question, an interruption or a stop is acted on at once.
 */
export function canWithdraw(
  feed: Pick<SessionFeed, 'readMessages' | 'routes'>,
  item: Extract<FeedItem, { kind: 'user' }>,
): boolean {
  if (item.goal || feed.readMessages[item.messageId] !== undefined) {
    return false
  }

  if (item.forced === 'question' || item.forced === 'correction' || item.forced === 'stop') {
    return false
  }

  const route = feed.routes[item.messageId]

  return route === undefined || route.held === true || route.steeredThreadId !== undefined
}
