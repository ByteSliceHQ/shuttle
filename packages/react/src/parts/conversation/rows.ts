import type { ComponentType } from 'react'

import type { ThreadNode } from '@swirls/looms/core'

import type { FeedItem, SessionFeed, StreamingTurn } from '../../features/sessions/session-feed'
import {
  projectTimeline,
  threadParents,
  threadSpeaks,
  type DelegationRow,
} from '../../features/sessions/timeline'

type Item<Kind extends FeedItem['kind']> = Extract<FeedItem, { kind: Kind }>

/** A message a person sent, or what the session was asked to do (`goal`). */
export type PersonMessage = Item<'user'>

/** A message an agent has finished. */
export type AgentMessage = Item<'agent'>

/** A message an agent is writing: its words so far, and its thinking before them. */
export interface WritingMessage extends StreamingTurn {
  readonly kind: 'writing'
  readonly id: string
  readonly threadId: string
}

export type MessageItem = PersonMessage | AgentMessage | WritingMessage

/**
 * What a conversation is made of, by the kind of row each is. A message an agent is writing and
 * one it has finished are the same kind, so a host that draws one draws both.
 */
export interface ConversationItems {
  readonly user: PersonMessage
  readonly agent: AgentMessage | WritingMessage
  /** A turn that came to a thought and nothing else. */
  readonly thought: Item<'thought'>
  /** Tool calls an agent made one after another. */
  readonly tools: Item<'tools'>
  /** Something an agent asks: a question, or a proposal to publish or review. See `questionKind`. */
  readonly question: Item<'question'>
  /** What an agent someone recruited ended with. */
  readonly report: Item<'report'>
  /** Files an agent shared. */
  readonly media: Item<'media'>
  /** A line about the session itself. */
  readonly notice: Item<'notice'>
  /** Work an agent handed to another, which has a timeline of its own. */
  readonly delegation: DelegationRow
}

/** What draws a row of a conversation is given. */
export interface ConversationRowProps<Kind extends keyof ConversationItems> {
  readonly item: ConversationItems[Kind]
  /** Whether someone else spoke before it, so a row that names its agent only once does so here. */
  readonly first: boolean
  /** For the element the row draws. It brings a row in that arrives while the reader watches. */
  readonly className?: string
}

/**
 * What draws each kind of row. It is complete, so a kind added to the conversation is missed by
 * the types and not by the reader. Start from `Shuttle.rows` to replace only some.
 */
export type ConversationRows = {
  readonly [Kind in keyof ConversationItems]: ComponentType<ConversationRowProps<Kind>>
}

export type ConversationRow = ConversationItems[keyof ConversationItems]

const NO_ROWS: readonly ConversationRow[] = []

/** Whether an agent has written or thought anything in the turn it is in. */
function hasBegun(turn: StreamingTurn): boolean {
  return turn.thinking.trim() !== '' || turn.text.trim() !== ''
}

/** The message a turn is writing, or undefined before its first word. */
export function writingMessage(
  threadId: string,
  turn: StreamingTurn | undefined,
): WritingMessage | undefined {
  return turn !== undefined && hasBegun(turn)
    ? { ...turn, kind: 'writing', id: `stream_${threadId}`, threadId }
    : undefined
}

/** The rows that are an agent's own, which name it. */
function spoken(row: ConversationRow | undefined) {
  switch (row?.kind) {
    case 'agent':
    case 'thought':
    case 'tools':
    case 'question':
    case 'media':
    case 'writing':
      return row
    // A report is the helper's word, not its reader's: whoever speaks next is named again.
    case 'report':
    case 'user':
    case 'notice':
    case 'delegation':
    case undefined:
      return undefined

    default: {
      const exhaustive: never = row
      return exhaustive
    }
  }
}

/**
 * Whether a row is by someone other than the row before it, so that it says whose it is. A thread
 * the session has put on another agent is someone else from there on. A row that is nobody's is
 * always first, and so is the one after it.
 */
export function speaksFirst(row: ConversationRow, before: ConversationRow | undefined): boolean {
  const now = spoken(row)
  const last = spoken(before)

  if (now === undefined || last === undefined || now.threadId !== last.threadId) {
    return true
  }

  const by = now.kind === 'writing' ? undefined : now.ranBy
  const was = last.kind === 'writing' ? undefined : last.ranBy

  // Work that does not say yet what ran it is taken to be the same agent's.
  return by !== undefined && was !== undefined && by?.harness !== was?.harness
}

export interface ThreadIndex {
  readonly parents: ReadonlyMap<string, string | null>
  readonly nodes: ReadonlyMap<string, ThreadNode>
}

/** The session's threads by id, and whose each is. */
export function indexThreads(root: ThreadNode | null): ThreadIndex {
  const nodes = new Map<string, ThreadNode>()

  function visit(node: ThreadNode) {
    nodes.set(node.threadId, node)
    node.children.forEach(visit)
  }

  if (root) {
    visit(root)
  }

  return { parents: threadParents(root), nodes }
}

export interface SettledTimeline {
  readonly settled: readonly ConversationRow[]
  /** Messages waiting for an agent to finish its turn, which sit below that turn's live work. */
  readonly queued: readonly ConversationRow[]
  /** The latest thing each agent did since a person last said something. */
  readonly latest: ReadonlyMap<string, FeedItem>
  /** Answers given beside the work, by the id of the message each answers. */
  readonly replies: ReadonlyMap<string, readonly AgentMessage[]>
}

/** The settled part of a timeline: everything the session has recorded, and nothing being written. */
export function settleTimeline(
  { items, queued }: Pick<SessionFeed, 'items' | 'queued'>,
  parents: ThreadIndex['parents'],
  openThreadId: string | undefined,
): SettledTimeline {
  const lastUserIndex = items.findLastIndex((item) => item.kind === 'user')
  const latest = new Map<string, FeedItem>()

  for (const item of items.slice(lastUserIndex + 1)) {
    if (
      item.kind === 'agent' ||
      item.kind === 'tools' ||
      item.kind === 'question' ||
      item.kind === 'thought'
    ) {
      latest.set(item.threadId, item)
    }
  }

  const replies = new Map<string, AgentMessage[]>()

  for (const item of items) {
    if (item.kind === 'agent' && item.replyTo !== undefined) {
      const list = replies.get(item.replyTo) ?? []
      list.push(item)
      replies.set(item.replyTo, list)
    }
  }

  // At the top level an aside's reply sits under the message it answers. Inside the
  // aside's own thread there is no such message, so it shows in the timeline.
  const visible =
    openThreadId === undefined
      ? items.filter((item) => !(item.kind === 'agent' && item.replyTo !== undefined))
      : items

  const waiting = (item: FeedItem) => item.kind === 'user' && item.messageId in queued

  return {
    settled: projectTimeline(
      visible.filter((item) => !waiting(item)),
      parents,
      openThreadId,
    ),
    queued: openThreadId === undefined ? visible.filter(waiting) : [],
    latest,
    replies,
  }
}

/** What agents are writing now. It changes with every word. */
export interface LiveTurns {
  readonly streaming: Readonly<Record<string, StreamingTurn>>
  /** Thinking between an agent's steps, by the id of the tools row it belongs to. */
  readonly byTools: ReadonlyMap<string, StreamingTurn>
}

export interface WritingRows {
  readonly rows: readonly ConversationRow[]
  readonly live: LiveTurns
}

/** The messages being written that have a row of their own, and where the rest show. */
export function liveTurns(
  streaming: LiveTurns['streaming'],
  asides: SessionFeed['asides'],
  { latest }: Pick<SettledTimeline, 'latest'>,
  parents: ThreadIndex['parents'],
  openThreadId: string | undefined,
): WritingRows {
  const byTools = new Map<string, StreamingTurn>()
  const rows: ConversationRow[] = []

  for (const [threadId, turn] of Object.entries(streaming)) {
    // A thread that is folded away or outside this view has no message of its own.
    if (asides[threadId] !== undefined || !threadSpeaks(threadId, parents, openThreadId)) {
      continue
    }

    const message = writingMessage(threadId, turn)

    if (message === undefined) {
      continue
    }

    const before = latest.get(threadId)

    // Keep between-tool thinking inside the agent's active tools row instead of popping a temporary message.
    if (turn.text.trim() === '' && before?.kind === 'tools') {
      byTools.set(before.id, turn)
      continue
    }

    rows.push(message)
  }

  return { rows: rows.length > 0 ? rows : NO_ROWS, live: { streaming, byTools } }
}
