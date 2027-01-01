import { z } from 'zod'

import {
  ASK_USER_SCHEMA_KEY,
  AskUserAnswers,
  askUserAnswerText,
  AskUserGateQuestions,
  type AskUserInput,
} from '@shuttle/api'
import type { RepoRef } from '@shuttle/core/repo-ref'
import { decodeSessionInput, leadsSession } from '@shuttle/core/session'
import {
  decodeSessionEvent,
  type SessionEvent as DecodedSessionEvent,
  type SessionEventOf,
} from '@shuttle/core/session-events'
import { type JsonValue, type ProjectionDefinition } from '@swirls/looms/core'
import type { LiveFoldDefinition } from '@swirls/looms/react'

import { hasText } from '../../lib/text'
import type { SessionEvent } from '../events/event-catalog'
import { mediaAssetsOf, sharedAssetOf, type MediaAsset, type SessionMedia } from './media'
import type { MentionReference } from './mentions/tokens'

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
  readonly ranBy?: RanBy
}

export type ActivityStep =
  | { readonly kind: 'thought'; readonly thought: ThoughtInfo }
  | { readonly kind: 'call'; readonly call: ToolCallItem }

/**
 * What ran an agent's work: the vendor agent that did, or null for Shuttle's own loop. Undefined
 * where the log does not say yet, as for a step seen live by someone who came in the middle of a
 * turn. It is kept on the work itself, since a session can be switched to another agent.
 */
export type RanBy = VendorAgent | null | undefined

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
      readonly ranBy?: RanBy
      readonly assets: readonly MediaAsset[]
    }
  | {
      readonly kind: 'agent'
      readonly id: string
      readonly seq: number
      readonly ts: number
      readonly threadId: string
      readonly ranBy?: RanBy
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
      readonly ranBy?: RanBy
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
      readonly ranBy?: RanBy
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
      readonly ranBy?: RanBy
      readonly approvalId: string
      readonly title: string
      /** The questions of an `ask_user` gate, each with the options to choose from. */
      readonly asks?: AskUserInput
      readonly thought?: ThoughtInfo
      /** How it ended. `closed` when the agent stopped waiting before anyone answered it. */
      readonly decision?: {
        readonly answer: string | null
        readonly ts?: number
        readonly closed?: true
      }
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

export interface PullStackPosition {
  /** Independent stack within the repo; a one-layer stack is a standalone PR. */
  readonly id: number
  readonly layer: number
}

export type ReviewVerdict = 'approve' | 'request_changes' | 'comment'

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
  /** Why the session's work was last not saved, until it is. */
  readonly unsaved?: string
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
  /**
   * What ran each thread's latest turn, by thread id: a vendor agent (Codex, Claude Code), or null
   * once Shuttle's own loop has. Not there for a thread that has yet to run one.
   */
  readonly vendorAgents: Readonly<Record<string, VendorAgent | null>>
}

export interface VendorAgent {
  /** The turn of its thread it last ran. */
  readonly turn: number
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

/** An approval's form, as JSON Schema: the defaults its fields start with. */
const FormDefaults = z.object({
  properties: z.record(z.string(), z.looseObject({ default: z.json().optional() })),
})

/** The summary and verdict a review was proposed with, among a gate's defaults. */
export const ReviewDefaults = z.object({
  summary: z.string().optional().catch(undefined),
  verdict: z.enum(['approve', 'request_changes', 'comment']).optional().catch(undefined),
})

interface SchemaDefaults {
  readonly values: Readonly<Record<string, JsonValue>>
  /** A review's proposed summary and verdict, for the gate a reviewer opens. */
  readonly summary?: string
  readonly verdict?: ReviewVerdict
}

/** The defaults an approval's form starts with. A form with none, or no form, has none. */
function schemaDefaults(schema: JsonValue | undefined): SchemaDefaults {
  const form = FormDefaults.safeParse(schema)

  const values = form.success
    ? Object.fromEntries(
        Object.entries(form.data.properties).flatMap(([key, property]) =>
          property.default === undefined ? [] : [[key, property.default] as const],
        ),
      )
    : {}

  const review = ReviewDefaults.safeParse(values)

  return review.success ? { values, ...review.data } : { values }
}

/** A plain approval's answer: the text it was given, when it was given one. */
const PlainAnswer = z.object({ answer: z.string() })

/** What a person answered an approved gate with, in words. */
function approvalAnswerText(payload: JsonValue | undefined): string {
  const asked = AskUserAnswers.safeParse(payload)

  if (asked.success) {
    return askUserAnswerText(asked.data)
  }

  const plain = PlainAnswer.safeParse(payload)

  return plain.success ? plain.data.answer : 'Approved'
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
function restartNotice(
  name: string,
  generation: number,
  reason: SessionEventOf<'shuttle.agent.spawned'>['payload']['reason'],
): string {
  const after = reason === undefined || reason === 'initial' ? '' : ` after ${reason}`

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
function onStoppedReply(feed: SessionFeed, event: SessionEventOf<'agent.reply'>): SessionFeed {
  const waiting = event.payload.answered.filter(
    (messageId) =>
      feed.messageText[messageId] !== undefined && feed.unanswered[messageId] === undefined,
  )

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

/**
 * What ran the turn an event belongs to. A vendor agent says it has started before anything else
 * of its turn, so a turn with a record of its own is that agent's and any other is Shuttle's. Only
 * a step seen live, or one only a vendor agent takes, can be without a record that is still coming.
 */
function ranBy(
  feed: SessionFeed,
  event: Pick<DecodedSessionEvent, 'type' | 'threadId' | 'ephemeral'>,
  turn: number,
): RanBy {
  const agent = hasText(event.threadId) ? feed.vendorAgents[event.threadId] : undefined

  if (agent !== undefined && agent !== null && agent.turn === turn) {
    return agent
  }

  return event.ephemeral === true || event.type.startsWith('shuttle.vendor.') ? undefined : null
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
    ranBy: pending.ranBy,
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

function onToolCall(
  feed: SessionFeed,
  event: SessionEventOf<'agent.tool_call.requested' | 'shuttle.vendor.tool_started'>,
): SessionFeed {
  const call = event.payload.toolCall
  const toolCallId = call.id
  const threadId = event.threadId
  const name = hasText(call.name) ? call.name : 'tool'

  // `ask_user` surfaces as a question card from its approval gate instead.
  if (
    !hasText(toolCallId) ||
    !hasText(threadId) ||
    name === 'ask_user' ||
    feed.toolIndex[toolCallId] !== undefined
  ) {
    return feed
  }

  const taken = takePendingThought(feed, threadId, event.payload.turn)
  const baseFeed = taken.feed
  const thought = taken.thought

  const item: ToolCallItem = {
    toolCallId,
    name,
    args: call.arguments,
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
  const by = ranBy(feed, event, event.payload.turn)

  // Consecutive silent work from one agent collapses into a single activity card.
  if (last?.kind === 'tools' && last.threadId === threadId && last.ranBy?.harness === by?.harness) {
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
      ranBy: by,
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

/** The events that say a thread ended. */
type ThreadEnded = SessionEventOf<
  'runtime.thread.completed' | 'runtime.thread.cancelled' | 'runtime.thread.failed'
>

/** How an agent someone recruited ended, from the event that says its thread did. */
function endedState(type: ThreadEnded['type']): RecruitedAgent['state'] {
  switch (type) {
    case 'runtime.thread.completed':
      return 'finished'
    case 'runtime.thread.cancelled':
      return 'cancelled'
    case 'runtime.thread.failed':
      return 'failed'

    default: {
      const exhaustive: never = type

      return exhaustive
    }
  }
}

/**
 * Records, on the call that asked for it, how an agent the session started for another ended.
 * The end of any other thread changes nothing here.
 */
function onRecruitEnded(feed: SessionFeed, event: ThreadEnded): SessionFeed {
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

function onToolResult(
  feed: SessionFeed,
  event: SessionEventOf<'agent.tool.result' | 'shuttle.vendor.tool_finished'>,
): SessionFeed {
  const { payload } = event
  const { toolCallId } = payload
  const index = feed.toolIndex[toolCallId]
  const group = index === undefined ? undefined : feed.items[index]

  if (index === undefined || group?.kind !== 'tools') {
    return feed
  }

  const error = payload.error ?? undefined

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

  return shared ? withSharedMedia({ ...feed, items }, event, group, shared) : { ...feed, items }
}

/** The tool an agent calls to show a file. Its result carries the file. */
const SHARE_FILE_TOOL = 'share_file'

/** Shows a file an agent shared. Files shared one after another by one agent share a row. */
function withSharedMedia(
  feed: SessionFeed,
  event: Pick<DecodedSessionEvent, 'id' | 'seq' | 'ts'>,
  /** The calls that shared it. */
  { threadId, ranBy: by }: Pick<Extract<FeedItem, { kind: 'tools' }>, 'threadId' | 'ranBy'>,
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
      ranBy: by,
      assets: [asset],
    }),
    media,
  }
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

/** What became of a message a person took back, as the session says. */
function onWithdrawHandled(
  feed: SessionFeed,
  event: SessionEventOf<'shuttle.message.withdraw.handled'>,
): SessionFeed {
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

/** Messages the session held for its next lead: a lead that starts is given them to read. */
function heldMessages(feed: SessionFeed): string[] {
  return Object.entries(feed.routes).flatMap(([messageId, route]) =>
    route.held === true ? [messageId] : [],
  )
}

type FeedEvent<TType extends DecodedSessionEvent['type']> = SessionEventOf<TType>

function onSessionStarted(
  feed: SessionFeed,
  event: FeedEvent<'runtime.thread.started'>,
): SessionFeed {
  if (hasText(feed.rootThreadId) || hasText(event.parentThreadId)) {
    return feed
  }

  const input = decodeSessionInput(event.payload.input)
  const repos = input?.repos ?? []
  const goal = input?.goal

  if (!hasText(goal) || !hasText(event.threadId)) {
    return { ...feed, repos, rootThreadId: event.threadId ?? undefined }
  }

  const attachments = mediaAssetsOf(input?.attachments ?? [])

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

function onUserSaid(feed: SessionFeed, event: FeedEvent<'shuttle.user.said'>): SessionFeed {
  const { messageId, text, forceKind, author } = event.payload
  const attachments = mediaAssetsOf(event.payload.attachments ?? [])
  const references = event.payload.references ?? []

  // A message may be files alone.
  if (!hasText(messageId) || (!hasText(text) && attachments.length === 0)) {
    return feed
  }

  return {
    ...appendItem(feed, {
      kind: 'user',
      id: event.id,
      seq: event.seq,
      ts: event.ts,
      messageId,
      text,
      goal: false,
      forced: forceKind,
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

function onRouted(feed: SessionFeed, event: FeedEvent<'shuttle.routed'>): SessionFeed {
  const { messageId, kind, summary, targetThreadId, steeredThreadId, queued } = event.payload

  const route: RouteInfo = {
    kind,
    summary,
    targetThreadId,
    steeredThreadId: hasText(steeredThreadId) ? steeredThreadId : undefined,
    held: queued === true,
  }

  return { ...feed, routes: { ...feed.routes, [messageId]: route } }
}

function onAgentSpawned(feed: SessionFeed, event: FeedEvent<'shuttle.agent.spawned'>): SessionFeed {
  const { childThreadId, role, agent, messageId, toolCallId, recruiter } = event.payload

  // Whoever answers a question beside the work is tied to the message it answers.
  if (role === 'aside') {
    if (!hasText(messageId)) {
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
    if (!hasText(toolCallId) || !hasText(recruiter)) {
      return feed
    }

    const helper: RecruitedAgent = { threadId: childThreadId, agent, state: 'working' }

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

  const generation = event.payload.generation ?? 0

  // A lead started again is worth a line; its first start, and anyone else's, is not.
  if (!leadsSession(role) || generation <= 0) {
    return feed
  }

  return appendItem(feed, {
    kind: 'notice',
    id: event.id,
    seq: event.seq,
    ts: event.ts,
    tone: 'info',
    text: restartNotice(spokenName(agent), generation, event.payload.reason),
  })
}

function onPlaybookLoaded(
  feed: SessionFeed,
  event: FeedEvent<'shuttle.playbook.loaded'>,
): SessionFeed {
  return {
    ...feed,
    playbook: {
      version: event.payload.version,
      lessons: event.payload.lessons.flatMap(({ id, text, scope }) =>
        hasText(id) && hasText(text) ? [{ id, text, scope }] : [],
      ),
    },
  }
}

function onReflectionLaunched(
  feed: SessionFeed,
  event: FeedEvent<'shuttle.reflection.launched'>,
): SessionFeed {
  const { runId } = event.payload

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

function onSteered(feed: SessionFeed, event: FeedEvent<'agent.steered'>): SessionFeed {
  const { messageId } = event.payload

  if (!hasText(messageId) || !hasText(event.threadId)) {
    return feed
  }

  // A message no person wrote is the session's own: a report, as the event after it says.
  if (feed.messageText[messageId] === undefined) {
    const { content } = event.payload.message

    return hasText(content)
      ? { ...feed, unclaimedSteers: { ...feed.unclaimedSteers, [messageId]: content } }
      : feed
  }

  const delivery: RouteDelivery = {
    threadId: event.threadId,
    interrupt: event.payload.interrupt === true,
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

function onAttemptStarted(
  feed: SessionFeed,
  event: FeedEvent<'runtime.effect.attempt.started'>,
): SessionFeed {
  const threadId = MODEL_TURN_EFFECT.exec(event.payload.effectId)?.[1]

  return hasText(threadId) && feed.openTurns[threadId] === undefined
    ? { ...feed, openTurns: { ...feed.openTurns, [threadId]: true } }
    : feed
}

function onThought(feed: SessionFeed, event: FeedEvent<'shuttle.turn.thought'>): SessionFeed {
  const text = event.payload.text.trim()

  if (!hasText(text) || !hasText(event.threadId)) {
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
        durationMs: event.payload.durationMs,
        seq: event.seq,
        ts: event.ts,
        turn: event.payload.turn,
        ranBy: ranBy(feed, event, event.payload.turn),
      },
    },
  }
}

function onSandboxMoved(feed: SessionFeed, event: FeedEvent<'shuttle.sandbox.moved'>): SessionFeed {
  const { from, to, fromSave } = event.payload
  const machine = event.payload.device ?? 'a local machine'
  const place = (end: 'local' | 'cloud') => (end === 'local' ? machine : 'the cloud')

  return appendItem(feed, {
    kind: 'notice',
    id: event.id,
    seq: event.seq,
    ts: event.ts,
    tone: 'info',
    text: fromSave
      ? `Moved from ${place(from)} to ${place(to)} using its last save, because ${machine} was not connected. Anything changed there since is still on it.`
      : `Moved from ${place(from)} to ${place(to)}, with its branches and uncommitted files.`,
  })
}

/** Said once for each reason, not at every stop while it lasts. */
function onSaveFailed(
  feed: SessionFeed,
  event: FeedEvent<'shuttle.work.save_failed'>,
): SessionFeed {
  const { error } = event.payload

  if (feed.unsaved === error) {
    return feed
  }

  return {
    ...appendItem(feed, {
      kind: 'notice',
      id: event.id,
      seq: event.seq,
      ts: event.ts,
      tone: 'error',
      text: `Could not save this session's work, so its only copy is in its sandbox: ${error}`,
    }),
    unsaved: error,
  }
}

function onTeamChanged(feed: SessionFeed, event: FeedEvent<'shuttle.team.changed'>): SessionFeed {
  const { codex, claudeCode, cursor, antigravity } = event.payload

  const members = [
    codex ? 'Codex' : null,
    claudeCode ? 'Claude Code' : null,
    cursor ? 'Cursor' : null,
    antigravity ? 'Antigravity' : null,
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

function onVendorTurnStarted(
  feed: SessionFeed,
  event: FeedEvent<'shuttle.vendor.turn_started'>,
): SessionFeed {
  const { turn, label, harness, model, billedTo } = event.payload

  if (!hasText(label) || !hasText(harness) || !hasText(event.threadId)) {
    return feed
  }

  return {
    ...feed,
    vendorAgents: {
      ...feed.vendorAgents,
      [event.threadId]: {
        turn,
        harness,
        label,
        model: hasText(model) ? model : undefined,
        billedTo: hasText(billedTo) ? billedTo : undefined,
      },
    },
  }
}

/** An agent's reply. One in a turn no vendor agent ran is Shuttle's own, which the thread is then on. */
function onAgentMessage(feed: SessionFeed, event: FeedEvent<'agent.message'>): SessionFeed {
  const { message, turn } = event.payload

  if (message.role !== 'assistant' || !hasText(event.threadId)) {
    return feed
  }

  const settled =
    ranBy(feed, event, turn) === null
      ? { ...feed, vendorAgents: { ...feed.vendorAgents, [event.threadId]: null } }
      : feed

  return onAgentSaid(settled, event, message.content)
}

/** What an agent said, as its own message in the feed. */
function onAgentSaid(
  feed: SessionFeed,
  event: FeedEvent<'shuttle.vendor.message' | 'agent.message'>,
  said: string,
): SessionFeed {
  const text = said.trim()

  if (!hasText(text) || !hasText(event.threadId)) {
    return feed
  }

  const taken = takePendingThought(feed, event.threadId, event.payload.turn)

  return appendItem(taken.feed, {
    kind: 'agent',
    id: event.id,
    seq: event.seq,
    ts: event.ts,
    threadId: event.threadId,
    ranBy: ranBy(feed, event, event.payload.turn),
    text,
    replyTo: taken.feed.asides[event.threadId],
    thought: taken.thought,
  })
}

function onApprovalRequested(
  feed: SessionFeed,
  event: FeedEvent<'approval.requested'>,
): SessionFeed {
  const { approvalId, title, schema } = event.payload

  if (
    !hasText(approvalId) ||
    !hasText(event.threadId) ||
    feed.questionIndex[approvalId] !== undefined
  ) {
    return feed
  }

  const taken = takePendingThought(feed, event.threadId)
  const defaults = schemaDefaults(schema)
  const asks = AskUserGateQuestions.safeParse(schema)

  const asked: SessionFeed = {
    ...appendItem(taken.feed, {
      kind: 'question',
      id: event.id,
      seq: event.seq,
      ts: event.ts,
      threadId: event.threadId,
      // A vendor agent asks in the middle of its turn, before the log says whose turn it is.
      ranBy: feed.openTurns[event.threadId] ? undefined : feed.vendorAgents[event.threadId],
      approvalId,
      title: hasText(title) ? title : 'The agent needs your input',
      asks: asks.success ? asks.data[ASK_USER_SCHEMA_KEY] : undefined,
      defaults: Object.keys(defaults.values).length > 0 ? defaults.values : undefined,
      thought: taken.thought,
    }),
    questionIndex: { ...taken.feed.questionIndex, [approvalId]: taken.feed.items.length },
  }

  if (!approvalId.startsWith('pr_review_')) {
    return asked
  }

  return {
    ...asked,
    pendingReviewApprovalId: approvalId,
    reviewOutcome: undefined,
    reviewProposal: {
      summary: hasText(defaults.summary) ? defaults.summary : undefined,
      verdict: defaults.verdict,
    },
  }
}

function onApprovalDecided(feed: SessionFeed, event: FeedEvent<'approval.decided'>): SessionFeed {
  const { approvalId, outcome, payload } = event.payload
  const index = feed.questionIndex[approvalId]
  const question = index === undefined ? undefined : feed.items[index]

  // An answer to a question the agent had stopped waiting on reached no one.
  if (
    index === undefined ||
    question?.kind !== 'question' ||
    question.decision?.closed !== undefined
  ) {
    return feed
  }

  const answer = outcome === 'approve' ? approvalAnswerText(payload) : null

  return withDecision(feed, index, { ...question, decision: { answer, ts: event.ts } })
}

/** A question its agent no longer waits on, because its turn ended first: no answer is taken. */
function onApprovalTimedOut(
  feed: SessionFeed,
  event: FeedEvent<'approval.timed_out'>,
): SessionFeed {
  const index = feed.questionIndex[event.payload.approvalId]
  const question = index === undefined ? undefined : feed.items[index]

  if (index === undefined || question?.kind !== 'question' || question.decision !== undefined) {
    return feed
  }

  return withDecision(feed, index, {
    ...question,
    decision: { answer: null, ts: event.ts, closed: true },
  })
}

/** The feed with a question ended, which no longer waits as the review to approve. */
function withDecision(
  feed: SessionFeed,
  index: number,
  question: Extract<FeedItem, { kind: 'question' }>,
): SessionFeed {
  const items = [...feed.items]

  items[index] = question

  return {
    ...feed,
    items,
    pendingReviewApprovalId:
      question.approvalId === feed.pendingReviewApprovalId
        ? undefined
        : feed.pendingReviewApprovalId,
  }
}

function onPullsPublished(
  feed: SessionFeed,
  event: FeedEvent<'shuttle.pr.published'>,
): SessionFeed {
  const { approvalId, pulls, layers, repo: repoId } = event.payload
  const index = feed.questionIndex[approvalId]
  const question = index === undefined ? undefined : feed.items[index]
  const proposedBy = question?.kind === 'question' ? question.threadId : undefined
  const threadId = event.payload.threadId ?? proposedBy
  const stackId = event.payload.stackId ?? 1

  const repoLabel =
    event.payload.repoLabel ??
    (hasText(repoId)
      ? (feed.repos.find((repo) => repo.id === repoId || repo.dir === repoId)?.label ?? repoId)
      : undefined)

  const published = pulls.flatMap((pull): PublishedPull[] =>
    hasText(pull.fullName) && hasText(pull.url)
      ? [
          {
            fullName: pull.fullName,
            number: pull.number,
            url: pull.url,
            draft: pull.draft,
            outcome: pull.outcome,
            openedBy: hasText(pull.openedBy) ? pull.openedBy : undefined,
            threadId: hasText(threadId) ? threadId : undefined,
            stack: pull.layer === undefined ? undefined : { id: stackId, layer: pull.layer },
          },
        ]
      : [],
  )

  const publishedBranches = (layers ?? []).flatMap((layer): PublishedBranch[] =>
    layer.review?.kind === 'branch' && hasText(layer.branch)
      ? [
          {
            label: hasText(repoLabel) ? repoLabel : layer.branch,
            branch: layer.branch,
            parentBranch: layer.parentBranch,
            remoteSha: layer.remoteSha,
            outcome: layer.outcome,
            threadId: hasText(threadId) ? threadId : undefined,
            stack: { id: stackId, layer: layer.layer },
          },
        ]
      : [],
  )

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

function onCommentDrafted(
  feed: SessionFeed,
  event: FeedEvent<'shuttle.review.comment.drafted'>,
): SessionFeed {
  const { commentId, path, line, body, side, severity, suggestion } = event.payload

  if (!hasText(commentId) || !hasText(path) || !hasText(body)) {
    return feed
  }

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

function onHelperReported(
  feed: SessionFeed,
  event: FeedEvent<'shuttle.helper.reported'>,
): SessionFeed {
  const { messageId, childThreadId, recruiter, agent, toolCallId, status } = event.payload
  const report = readReport(feed.unclaimedSteers[messageId] ?? '')

  return appendItem(
    { ...feed, unclaimedSteers: withoutKey(feed.unclaimedSteers, messageId) },
    {
      kind: 'report',
      id: event.id,
      seq: event.seq,
      ts: event.ts,
      threadId: recruiter,
      helperThreadId: childThreadId,
      agent,
      toolCallId,
      status,
      task: report.task,
      text: report.body,
    },
  )
}

/** A thread that ended: its turn ends, and the calls it had out with it. */
function onThreadEnded(
  feed: SessionFeed,
  event: FeedEvent<
    'runtime.thread.completed' | 'runtime.thread.cancelled' | 'runtime.thread.failed'
  >,
): SessionFeed {
  const stopped = stopOpenCalls(
    flushPendingThought(onRecruitEnded(feed, event), event.threadId),
    event.threadId,
    event.ts,
  )

  if (event.type !== 'runtime.thread.failed') {
    return endTurn(stopped, event.threadId)
  }

  return endTurn(
    appendItem(stopped, {
      kind: 'notice',
      id: event.id,
      seq: event.seq,
      ts: event.ts,
      tone: 'error',
      text: hasText(event.payload.error) ? event.payload.error : 'Thread failed',
      threadId: event.threadId ?? undefined,
    }),
    event.threadId,
  )
}

function onLeftRunning(
  feed: SessionFeed,
  event: FeedEvent<'shuttle.command.left_running'>,
): SessionFeed {
  const [first = '', ...more] = event.payload.command.trim().split('\n')
  const command = more.length > 0 || first.length > 120 ? `${first.slice(0, 120)} …` : first

  return appendItem(feed, {
    kind: 'notice',
    id: event.id,
    seq: event.seq,
    ts: event.ts,
    tone: 'error',
    text: `A command may still be running in the sandbox, because it could not be stopped (${event.payload.reason}): ${command}`,
  })
}

function onTurnStopped(feed: SessionFeed, event: FeedEvent<'agent.turn.stopped'>): SessionFeed {
  return endTurn(
    appendItem(stopOpenCalls(flushPendingThought(feed, event.threadId), event.threadId, event.ts), {
      kind: 'notice',
      id: event.id,
      seq: event.seq,
      ts: event.ts,
      tone: 'info',
      text: STOPPED,
      threadId: event.threadId ?? undefined,
    }),
    event.threadId,
  )
}

/**
 * The feed after one typed event. An if-chain rather than a switch: the union holds every event
 * of the session's catalogs, and the feed reads a few dozen of them.
 */
function reduceTyped(feed: SessionFeed, event: DecodedSessionEvent): SessionFeed {
  if (event.type === 'runtime.thread.started') {
    return onSessionStarted(feed, event)
  }

  if (event.type === 'shuttle.user.said') {
    return onUserSaid(feed, event)
  }

  if (event.type === 'shuttle.routed') {
    return onRouted(feed, event)
  }

  if (event.type === 'shuttle.agent.spawned') {
    return onAgentSpawned(feed, event)
  }

  if (event.type === 'shuttle.playbook.loaded') {
    return onPlaybookLoaded(feed, event)
  }

  if (event.type === 'shuttle.reflection.launched') {
    return onReflectionLaunched(feed, event)
  }

  if (event.type === 'agent.steered') {
    return onSteered(feed, event)
  }

  if (event.type === 'agent.steer.sent') {
    return markRead(feed, event.payload.messageIds)
  }

  // A vendor agent took the message while it worked, before Looms counts it sent at the turn's end.
  if (event.type === 'agent.steer.withdraw_refused' || event.type === 'shuttle.steer.delivered') {
    return markRead(feed, [event.payload.messageId])
  }

  if (event.type === 'agent.steer.withdrawn') {
    return removeMessage(feed, event.payload.messageId)
  }

  if (event.type === 'shuttle.message.withdraw.handled') {
    return onWithdrawHandled(feed, event)
  }

  if (event.type === 'runtime.effect.attempt.started') {
    return onAttemptStarted(feed, event)
  }

  if (event.type === 'shuttle.turn.thought') {
    return onThought(feed, event)
  }

  if (event.type === 'shuttle.sandbox.moved') {
    return onSandboxMoved(feed, event)
  }

  if (event.type === 'shuttle.work.saved') {
    return feed.unsaved === undefined ? feed : { ...feed, unsaved: undefined }
  }

  if (event.type === 'shuttle.work.save_failed') {
    return onSaveFailed(feed, event)
  }

  if (event.type === 'shuttle.sandbox.move_failed') {
    return appendItem(feed, {
      kind: 'notice',
      id: event.id,
      seq: event.seq,
      ts: event.ts,
      tone: 'error',
      text: `Could not move, so the session stays where it was: ${event.payload.error}`,
    })
  }

  if (event.type === 'shuttle.team.changed') {
    return onTeamChanged(feed, event)
  }

  if (event.type === 'shuttle.vendor.turn_started') {
    return onVendorTurnStarted(feed, event)
  }

  // A vendor agent says several things in one turn. Each is its own message in the feed.
  if (event.type === 'shuttle.vendor.message') {
    return onAgentSaid(feed, event, event.payload.text)
  }

  if (event.type === 'agent.message') {
    return onAgentMessage(feed, event)
  }

  // A vendor agent's own tools are recorded in the same shape as Shuttle's.
  if (event.type === 'agent.tool_call.requested' || event.type === 'shuttle.vendor.tool_started') {
    return onToolCall(feed, event)
  }

  if (event.type === 'agent.tool.result' || event.type === 'shuttle.vendor.tool_finished') {
    return onToolResult(feed, event)
  }

  if (event.type === 'approval.requested') {
    return onApprovalRequested(feed, event)
  }

  if (event.type === 'approval.decided') {
    return onApprovalDecided(feed, event)
  }

  if (event.type === 'approval.timed_out') {
    return onApprovalTimedOut(feed, event)
  }

  if (event.type === 'shuttle.review.submitted') {
    return {
      ...feed,
      reviewOutcome: {
        status: 'submitted',
        verdict: event.payload.verdict,
        commentCount: event.payload.commentCount,
        unanchoredCount: event.payload.unanchoredCount ?? 0,
      },
    }
  }

  if (event.type === 'shuttle.review.submit_failed') {
    return {
      ...feed,
      reviewOutcome: {
        status: 'failed',
        error: hasText(event.payload.error) ? event.payload.error : 'The review could not be sent.',
      },
    }
  }

  if (event.type === 'shuttle.pr.published') {
    return onPullsPublished(feed, event)
  }

  if (event.type === 'shuttle.pr.publish_failed') {
    return withPublishOutcome(feed, feed.questionIndex[event.payload.approvalId], {
      status: 'failed',
      error: hasText(event.payload.error) ? event.payload.error : 'Publishing failed',
    })
  }

  if (event.type === 'shuttle.review.comment.drafted') {
    return onCommentDrafted(feed, event)
  }

  // The session would not start what a call asked for. The call's own result says so too.
  if (event.type === 'shuttle.helper.refused') {
    const error = hasText(event.payload.error)
      ? event.payload.error
      : 'The session did not start it'

    return withCall(feed, event.payload.toolCallId, (call) => ({
      ...call,
      status: 'error',
      finishedAt: event.ts,
      error,
    }))
  }

  if (event.type === 'shuttle.helper.reported') {
    return onHelperReported(feed, event)
  }

  if (event.type === 'agent.turn.settled') {
    return endTurn(flushPendingThought(feed, event.threadId), event.threadId)
  }

  if (
    event.type === 'runtime.thread.completed' ||
    event.type === 'runtime.thread.cancelled' ||
    event.type === 'runtime.thread.failed'
  ) {
    return onThreadEnded(feed, event)
  }

  if (event.type === 'agent.reply') {
    return event.payload.status === 'stopped' ? onStoppedReply(feed, event) : feed
  }

  if (event.type === 'shuttle.command.left_running') {
    return onLeftRunning(feed, event)
  }

  if (event.type === 'agent.turn.stopped') {
    return onTurnStopped(feed, event)
  }

  return feed
}

function reduceFeed(before: SessionFeed, event: SessionEvent): SessionFeed {
  const decoded = decodeSessionEvent(event)

  if (decoded === undefined) {
    return before
  }

  const feed =
    decoded.type === 'shuttle.agent.spawned' && leadsSession(decoded.payload.role)
      ? markRead(before, heldMessages(before))
      : before

  return reduceTyped(feed, decoded)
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
  reduce(state, envelope): StreamingTurns {
    const event = decodeSessionEvent(envelope)
    const threadId = event?.threadId

    if (event === undefined || !hasText(threadId)) {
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

    const current = state[threadId]

    // A vendor agent's turn has several messages and thoughts. Once one is recorded as a step,
    // it stops being streamed text and the next one starts from empty.
    if (current && event.ephemeral === true && event.type === 'shuttle.vendor.message') {
      return { ...state, [threadId]: { ...current, text: '' } }
    }

    if (current && event.ephemeral === true && event.type === 'shuttle.turn.thought') {
      return { ...state, [threadId]: { turn: current.turn, thinking: '', text: current.text } }
    }

    if (event.type === 'agent.turn.thinking_delta') {
      const { turn, delta } = event.payload

      if (!hasText(delta)) {
        return state
      }

      const nextTurn: StreamingTurn =
        current === undefined || current.turn !== turn
          ? { turn, thinking: '', text: '', thinkingStartedAt: event.ts }
          : current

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
      const { turn, delta } = event.payload

      if (!hasText(delta)) {
        return state
      }

      const nextTurn: StreamingTurn =
        current === undefined || current.turn !== turn ? { turn, thinking: '', text: '' } : current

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
