import { createContext, useContext } from 'react'

import type { AgentTeam } from '@shuttle/api'
import type { ThreadNode } from '@swirls/looms/core'

import type { SessionIdentities } from '../../features/sessions/agents'
import type { SteadySession } from '../../features/sessions/session'
import type { SessionFeed } from '../../features/sessions/session-feed'
import type { PreviewTarget, SessionPreview } from '../../features/sessions/session-progress'
import type {
  AgentMessage,
  ConversationRow,
  ConversationRows,
  LiveTurns,
  PersonMessage,
} from './rows'

/**
 * What a row of a conversation reads of it. Nothing here changes with a word an agent writes or
 * a step it takes, so a row that has not changed itself is not drawn again for either.
 */
export interface ConversationValue {
  readonly runId: string
  /** Whether questions and proposals are shown without the means to answer them. */
  readonly readOnly: boolean
  /** The team of agents the session runs on. Null until it is read. */
  readonly team: AgentTeam | null
  /** The agent whose own timeline is shown. Undefined at the session's top level. */
  readonly openThreadId: string | undefined
  /**
   * Who a thread is: its agent's name and how it is drawn. Undefined for one not yet known. Give
   * it the row as well for who did what the row shows, which stays the same when the session is
   * switched to another agent.
   */
  readonly identity: SessionIdentities['of']
  /** A text of the session's with its agents' names where it has their thread ids. */
  readonly withNames: (text: string) => string
  /** Shows an agent's events, or one of them. */
  readonly inspect: SteadySession['inspect']
  /** Shows an agent's own timeline in place of this one. */
  readonly openThread: (threadId: string) => void
  /** Shows something in the artifacts pane: a file by its path, a page by its address. */
  readonly open: SteadySession['openArtifact']
  /** Whether a page an agent is serving can be shown, so a link to one is worth offering. */
  readonly previews: boolean
  /** What the reader has folded open. It outlives a row, which scrolling takes away. */
  readonly folds: ConversationFolds
}

export interface ConversationFolds {
  readonly isOpen: (key: string) => boolean
  readonly setOpen: (key: string, open: boolean) => void
}

/** Takes back a message no agent has read. With `edit`, its text goes back to the message box. */
export type WithdrawMessage = (item: PersonMessage, edit: boolean) => void

/** What the parts read of the session to say the facts of a row. As steady as `ConversationValue`. */
export interface RowFacts {
  readonly feed: Pick<
    SessionFeed,
    | 'routes'
    | 'deliveries'
    | 'queued'
    | 'readMessages'
    | 'asideFor'
    | 'messageText'
    | 'draftReviewComments'
  >
  /** The pages agents opened for the person, by the `seq` of the message each belongs under. */
  readonly opened: ReadonlyMap<number, readonly PreviewTarget[]>
  /** Every page the session's agents opened, the latest last. */
  readonly pages: readonly SessionPreview[]
  readonly threads: ReadonlyMap<string, ThreadNode>
  /** Agent messages that repeat an earlier one. */
  readonly repeats: ReadonlySet<string>
  readonly replies: ReadonlyMap<string, readonly AgentMessage[]>
  /** Undefined where nothing can be taken back. */
  readonly withdraw: WithdrawMessage | undefined
}

/** The rows themselves, which change with every word. Only what lists them reads it. */
export interface RowList {
  readonly rows: readonly ConversationRow[]
  /** The reader's own latest message. */
  readonly ownLatest: string | undefined
}

export const ConversationContext = createContext<ConversationValue | null>(null)
export const RowFactsContext = createContext<RowFacts | null>(null)
export const RowListContext = createContext<RowList | null>(null)

/** What agents are writing now, for the few rows that show it. It changes with every word. */
export const LiveTurnsContext = createContext<LiveTurns>({ streaming: {}, byTools: new Map() })

/** What the list around a row draws each kind of row with. */
export const ConversationRowsContext = createContext<ConversationRows | null>(null)

function inside<Value>(value: Value | null): Value {
  if (value === null) {
    throw new Error('Conversation parts must be used inside <Conversation.Root>')
  }

  return value
}

/**
 * The conversation the nearest `<Conversation.Root>` holds, for a row of the host's own: whose a
 * thread is, whether it can be answered, what opens things, and what is folded open.
 */
export function useConversation(): ConversationValue {
  return inside(useContext(ConversationContext))
}

export function useRowFacts(): RowFacts {
  return inside(useContext(RowFactsContext))
}

export function useRowList(): RowList {
  return inside(useContext(RowListContext))
}

export function useLiveTurns(): LiveTurns {
  return useContext(LiveTurnsContext)
}
