import { useMutation } from '@tanstack/react-query'
import { createContext, useContext, useMemo } from 'react'

import type { AgentIdentity } from '../../features/sessions/agents'
import { mediaUrl, type MediaAsset } from '../../features/sessions/media'
import type { MentionReference } from '../../features/sessions/mentions/tokens'
import { useSteadySession } from '../../features/sessions/session'
import { deriveRouteWaitFallback } from '../../features/sessions/session-activity'
import { canWithdraw } from '../../features/sessions/session-feed'
import {
  previewAddress,
  previewLinks,
  type PreviewTarget,
} from '../../features/sessions/session-progress'
import { directRecipient } from '../../features/sessions/team-routing'
import { BRIEF_THOUGHT_MS } from '../../features/sessions/timeline'
import { hasText } from '../../lib/text'
import { useNow } from '../../lib/use-now'
import { useApi, useShuttleHost, useTenant } from '../../shuttle'
import { useConversation, useRowFacts } from './context'
import type { MessageItem } from './rows'
import { useThought, type Thinking } from './thinking'

/** An agent a person's message is for, and how far it has got. */
export interface MessageRecipient {
  /** The agent's thread. Undefined until an agent has been given the message. */
  readonly threadId: string | undefined
  readonly label: string
  /**
   * - `sending`: the session has not taken it yet.
   * - `sent`: the session has taken it, and no agent has been given it.
   * - `given`: the agent reads it before its next step.
   * - `waiting`: the agent reads it when it finishes the turn it is in.
   * - `interrupted`: it ended the turn the agent was in.
   */
  readonly state: 'sending' | 'sent' | 'given' | 'waiting' | 'interrupted'
  /** Whether it is answered beside the work, which goes on. */
  readonly beside: boolean
  /** What the session says it did with the message, before an agent is given it. */
  readonly summary: string | undefined
  /** Shows the agent's events. Undefined until there is an agent. */
  readonly inspect: (() => void) | undefined
}

/** A page a message has to show. */
export interface MessageLink {
  /** The page as the Browser tab's address names it. */
  readonly address: string
  /** A port and a path on it, or a file of the workspace. */
  readonly target: PreviewTarget
  /** Shows it in the artifacts pane. */
  readonly open: () => void
}

/** A file sent with a message, and where it is served from. */
export interface MessageAttachment {
  readonly asset: MediaAsset
  readonly url: string
}

/** The facts of one message, which the `Message` parts draw and a host may draw its own way. */
export interface MessageValue {
  readonly item: MessageItem
  readonly from: 'person' | 'agent'
  /** Whether the reader sent it. */
  readonly own: boolean
  /** Whether it is what the session was asked to do. */
  readonly goal: boolean
  /** Who the message is signed by: "You", another person's name, "Goal", or the agent's name. */
  readonly author: string
  /** The agent that said it. */
  readonly identity: AgentIdentity | undefined
  /** When it was said. Undefined while it is being written. */
  readonly ts: number | undefined
  /** Whether an agent is writing its words now. */
  readonly writing: boolean
  /** Whether it says, word for word, what an earlier message of an agent's already said. */
  readonly repeat: boolean
  /** The message it answers, when it is not shown under that message. */
  readonly answers: string | undefined
  /** What the agent thought before it. Null for no thought, or one too brief to be worth showing. */
  readonly thinking: Thinking | null
  /** Whether no agent has read it and the reader can still take it back. */
  readonly unread: boolean
  /** Takes it back while it is unread. With `edit`, its text goes back to the message box. */
  readonly withdraw: (edit: boolean) => void
  readonly references: readonly MentionReference[]
  readonly attachments: readonly MessageAttachment[]
  /** Who a person's message is for. None for the goal, which is the whole session's. */
  readonly recipients: readonly MessageRecipient[]
  readonly links: readonly MessageLink[]
}

const NO_REFERENCES: readonly MentionReference[] = []

export const MessageContext = createContext<MessageValue | null>(null)

/** The message the nearest `<Message.Root>` is of. */
export function useMessage(): MessageValue {
  const value = useContext(MessageContext)

  if (!value) {
    throw new Error('Message parts must be used inside <Message.Root>')
  }

  return value
}

/** Who a person's message went to: the lead, the member it addressed, or the aside for a question. */
function useRecipients(item: MessageItem): readonly MessageRecipient[] {
  const { team, identity, withNames, inspect } = useConversation()
  const { routes, deliveries, queued } = useRowFacts().feed

  if (item.kind !== 'user' || item.goal) {
    return []
  }

  const { messageId } = item
  const route = routes[messageId]
  const recipient = directRecipient(team, item.forced ?? route?.kind)
  const beside = recipient?.role === 'aside'

  const given = new Map((deliveries[messageId] ?? []).map((entry) => [entry.threadId, entry]))

  if (given.size === 0) {
    return [
      {
        threadId: undefined,
        label: recipient?.label ?? 'agent',
        state: route === undefined ? 'sending' : 'sent',
        beside,
        summary: route === undefined ? undefined : withNames(route.summary),
        inspect: undefined,
      },
    ]
  }

  return [...given.values()].map(({ threadId, interrupt }) => ({
    threadId,
    label: identity(threadId)?.label ?? recipient?.label ?? 'agent',
    state: interrupt ? 'interrupted' : queued[messageId] === threadId ? 'waiting' : 'given',
    beside,
    summary: undefined,
    inspect: () => inspect(threadId),
  }))
}

/**
 * What a finished message has to show. The pages its agent opened with `open_preview` are the
 * fact; a message with none is read for the ports it names, as agents without the tool say where
 * their app is running in words. A port links only where the backend serves ports; an HTML file
 * needs no server, so it always does.
 */
function useLinks(item: MessageItem): readonly MessageLink[] {
  const { open, previews } = useConversation()
  const { opened, pages } = useRowFacts()
  const text = item.kind === 'agent' ? item.text : ''
  const shown = item.kind === 'agent' ? opened.get(item.seq) : undefined

  return useMemo(
    () =>
      text.trim() === ''
        ? []
        : previewLinks(text, shown, pages)
            .filter((target) => previews || !('port' in target))
            .map((target) => {
              const address = previewAddress(target)

              return { address, target, open: () => open('browser', address) }
            }),
    [text, shown, pages, previews, open],
  )
}

/** The thought before a message, whether it is finished or still going on. */
function thoughtOf(item: MessageItem) {
  if (item.kind !== 'writing') {
    const thought = item.kind === 'agent' ? item.thought : undefined

    return thought && { ...thought, active: false }
  }

  const { turn, thinking: text, thinkingStartedAt: from, thinkingEndedAt: to } = item
  const active = item.text.trim() === ''

  return {
    turn,
    text,
    active,
    durationMs: active || from === undefined || to === undefined ? undefined : to - from,
  }
}

/** What the agent thought before a message, as far as it is worth showing. */
function useMessageThinking(item: MessageItem): Thinking | null {
  const thought = thoughtOf(item)
  const threadId = item.kind === 'user' ? '' : item.threadId
  const thinking = useThought(threadId, thought)

  // A finished thought of a second or so is routine, and is left out.
  const brief = thinking?.durationMs !== undefined && thinking.durationMs < BRIEF_THOUGHT_MS

  return thinking === null || thinking.text === '' || brief ? null : thinking
}

/** Works out the facts of a message. `Message.Root` does, for the parts inside it. */
export function useMessageFacts(item: MessageItem): MessageValue {
  const host = useShuttleHost()
  const me = useTenant().user.id
  const { runId, identity } = useConversation()
  const { feed, repeats, withdraw } = useRowFacts()
  // Inside another message, it is an answer shown under what it answers.
  const nested = useContext(MessageContext) !== null
  const recipients = useRecipients(item)
  const links = useLinks(item)
  const thinking = useMessageThinking(item)

  if (item.kind === 'user') {
    const own = item.author === undefined || item.author.id === me
    const unread = withdraw !== undefined && own && canWithdraw(feed, item)

    return {
      item,
      from: 'person',
      own,
      goal: item.goal,
      author: item.goal ? 'Goal' : item.author === undefined || own ? 'You' : item.author.name,
      identity: undefined,
      ts: item.ts,
      writing: false,
      repeat: false,
      answers: undefined,
      thinking,
      unread,
      withdraw: (edit) => {
        if (unread) {
          withdraw(item, edit)
        }
      },
      references: item.references ?? NO_REFERENCES,
      attachments: (item.attachments ?? []).map((asset) => ({
        asset,
        url: mediaUrl(host, runId, asset.id),
      })),
      recipients,
      links,
    }
  }

  const agent = identity(item.threadId, item)
  const settled = item.kind === 'agent' ? item : undefined
  const asked = settled?.replyTo === undefined ? undefined : feed.messageText[settled.replyTo]

  return {
    item,
    from: 'agent',
    own: false,
    goal: false,
    author: agent?.label ?? 'Agent',
    identity: agent,
    ts: settled?.ts,
    writing: settled === undefined && item.text.trim() !== '',
    repeat: repeats.has(item.id),
    answers: !nested && hasText(asked) ? asked : undefined,
    thinking,
    unread: false,
    withdraw: () => {},
    references: NO_REFERENCES,
    attachments: [],
    recipients,
    links,
  }
}

/** The work a message is waiting behind, and the means to stop it. */
export interface MessageWait {
  /** The agent doing the work. */
  readonly label: string
  readonly toolName: string
  readonly elapsedMs: number
  /** Shows that agent's events. */
  readonly inspect: () => void
  readonly stop: () => void
  readonly stopping: boolean
}

/**
 * What a message nobody has taken yet is waiting behind, once it has waited a while. Null
 * otherwise. It looks again every second, so read it in a component of its own, drawn only while
 * a recipient is `sending`.
 */
export function useMessageWait(): MessageWait | null {
  const { ts, recipients } = useMessage()
  const { runId, identity, inspect } = useConversation()
  const { activity, feed } = useSteadySession()
  const now = useNow(1_000)
  const { mutate, isPending } = useMutation(useApi().sessions.stop.mutationOptions())
  const sending = recipients.some((recipient) => recipient.state === 'sending')

  const wait =
    ts === undefined || !sending
      ? null
      : deriveRouteWaitFallback({ messageTs: ts, hasRoute: false, now, activity, feed })

  if (wait === null) {
    return null
  }

  const { threadId, toolName, elapsedMs } = wait

  return {
    label: identity(threadId)?.label ?? 'agent',
    toolName,
    elapsedMs,
    inspect: () => inspect(threadId),
    stop: () => mutate({ id: runId, threadId }),
    stopping: isPending,
  }
}
