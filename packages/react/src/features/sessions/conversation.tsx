import { useMutation } from '@tanstack/react-query'
import {
  ArrowRight,
  Check,
  CircleStop,
  ChevronRight,
  CornerDownRight,
  FileCode2,
  FileDiff,
  GitPullRequest,
  Globe,
  LoaderCircle,
  MessageCircleQuestion,
  MessageSquareDashed,
  Sparkles,
  TriangleAlert,
  X,
} from 'lucide-react'
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'

import { askUserTextAnswers, type AgentTeam, type AskUserAnswers } from '@shuttle/api'
import type { ThreadNode } from '@swirls/looms/core'

import { FollowList } from '../../components/follow-list'
import { Markdown } from '../../components/markdown'
import { statusClass, statusLabel } from '../../components/status'
import { StatusDot } from '../../components/status-dot'
import { Button } from '../../components/ui/button'
import { EmptyState } from '../../components/ui/panel'
import { Textarea } from '../../components/ui/textarea'
import { cn, compactJson } from '../../lib/cn'
import { clockTime } from '../../lib/time'
import { useNow } from '../../lib/use-now'
import { Link, useApi, useShuttleHost, useTenant } from '../../shuttle'
import { changedPaths } from '../artifacts/artifact-links'
import type { AgentIdentity } from './agents'
import { agentRole } from './agents'
import { AskUserForm } from './ask-user-form'
import { MediaStrip } from './media-strip'
import { CopyMessageButton, MentionText } from './mentions/text'
import { PullPublishCard } from './pull-publish-card'
import {
  deriveRouteWaitFallback,
  resolveThreadActivityTone,
  type RouteWaitFallback,
  type SessionActivityState,
} from './session-activity'
import {
  callProgress,
  canWithdraw,
  type FeedItem,
  type InterjectionKind,
  type RecruitedAgent,
  type RouteDelivery,
  type RouteInfo,
  type SessionFeed,
  type StreamingTurn,
  type ThoughtInfo,
  type ToolCallItem,
} from './session-feed'
import {
  previewAddress,
  previewLinks,
  previewsByMessage,
  type PreviewTarget,
  type SessionPreview,
} from './session-progress'
import { answerQuestion, decideStructuredApproval } from './signals'
import { directRecipient } from './team-routing'
import {
  projectTimeline,
  repeatedMessages,
  threadParents,
  threadSpeaks,
  type DelegationRow,
  type TimelineRow,
} from './timeline'
import { shownToolArgs } from './tool-args'
import { runningSummary, toolSummary, toolsDuration } from './tool-summary'

type Row =
  | TimelineRow
  | {
      readonly kind: 'stream'
      readonly id: string
      readonly threadId: string
      readonly turn: number
      readonly text: string
      readonly thinking: string
      readonly thinkingStartedAt?: number
      readonly thinkingEndedAt?: number
    }

/**
 * Shows something in the artifacts pane, such as the workspace, one file of it (by its path in the
 * worktree) or a preview by port.
 */
export type OpenArtifact = (
  kind: 'files' | 'file' | 'browser' | 'terminal' | 'review' | 'media',
  target?: string,
) => void

/** The parts of the feed a row reads that stay as they are while agents work. */
type RowFeed = Pick<
  SessionFeed,
  | 'routes'
  | 'deliveries'
  | 'queued'
  | 'readMessages'
  | 'asideFor'
  | 'messageText'
  | 'draftReviewComments'
>

/**
 * Takes back one of the reader's messages no agent has read yet. With `edit`, its text goes back
 * into the message box to be changed and sent again.
 */
export type WithdrawMessage = (item: Extract<FeedItem, { kind: 'user' }>, edit: boolean) => void

/**
 * What every row is given. Nothing here changes with a word an agent writes or a step it takes,
 * so a row that has not changed itself is not drawn again for either. What does change that
 * often is in `LiveTurns` and `LiveState`, read by the few rows that show it.
 */
interface ConversationContext {
  readonly runId: string
  /** Whether questions and proposals are shown without the means to answer them. */
  readonly readOnly: boolean
  readonly feed: RowFeed
  /** Left out, the reader's waiting messages cannot be taken back. */
  readonly onWithdraw?: WithdrawMessage
  readonly identities: ReadonlyMap<string, AgentIdentity>
  /** The team of agents the session runs on. Null until it is read. */
  readonly team: AgentTeam | null
  readonly onInspect: (threadId: string, seq?: number) => void
  readonly onOpenArtifact?: OpenArtifact
  /** Whether a preview can be opened, so a message naming a port links to it. */
  readonly previews: boolean
  /** The pages agents opened for the person, by the `seq` of the message each belongs under. */
  readonly opened: ReadonlyMap<number, readonly PreviewTarget[]>
  /** Every page the session's agents opened, the latest last. */
  readonly pages: readonly SessionPreview[]
  /** Opens an agent's own timeline. */
  readonly onOpenThread: (threadId: string) => void
  readonly threadNodes: ReadonlyMap<string, ThreadNode>
  /** Agent messages that repeat an earlier one, which fold to a line. */
  readonly repeats: ReadonlySet<string>
  readonly foldOpen: ReadonlyMap<string, boolean>
  readonly setFoldOpen: (key: string, open: boolean) => void
  readonly inlineAsideByMessageId: ReadonlyMap<
    string,
    readonly Extract<FeedItem, { kind: 'agent' }>[]
  >
}

/** What agents are writing now. It changes with every word. */
interface LiveTurnsValue {
  readonly streaming: Readonly<Record<string, StreamingTurn>>
  /** Thinking between an agent's steps, by the card of the work it belongs to. */
  readonly byToolCard: ReadonlyMap<string, StreamingTurn>
}

const NO_TURNS: LiveTurnsValue = { streaming: {}, byToolCard: new Map() }
const LiveTurns = createContext<LiveTurnsValue>(NO_TURNS)

/** The whole feed and what each agent is doing. It changes with every step the session records. */
interface LiveStateValue {
  readonly feed: SessionFeed
  readonly activity: SessionActivityState
}

const LiveState = createContext<LiveStateValue | null>(null)

function useLiveState(): LiveStateValue {
  const value = useContext(LiveState)

  if (!value) {
    throw new Error('A conversation row was drawn outside its conversation')
  }

  return value
}

const NO_ROWS: readonly Row[] = []
const NO_PAGES: readonly SessionPreview[] = []

function thoughtKey(threadId: string, turn: number): string {
  return `${threadId}:${turn}`
}

function formatSeconds(durationMs: number): string {
  if (durationMs >= 60_000) {
    const minutes = Math.floor(durationMs / 60_000)
    const seconds = Math.round((durationMs % 60_000) / 1000)
    return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`
  }

  if (durationMs >= 10_000) {
    return `${Math.round(durationMs / 1000)}s`
  }

  const fixed = Math.max(0.1, durationMs / 1000).toFixed(1)
  return fixed.endsWith('.0') ? `${fixed.slice(0, -2)}s` : `${fixed}s`
}

function formatThoughtLabel(durationMs: number | undefined): string {
  return durationMs !== undefined ? `Thought for ${formatSeconds(durationMs)}` : 'Thought'
}

function cleanSnippet(line: string): string {
  return line
    .replace(/^[\s>#*-]+/, '')
    .replace(/[`*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function latestThoughtLine(text: string): string {
  const lines = text.split('\n')

  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const cleaned = cleanSnippet(lines[index] ?? '')

    if (cleaned !== '') {
      return cleaned
    }
  }

  return ''
}

function rowSpeakerThreadId(row: Row | undefined): string | undefined {
  if (!row) {
    return undefined
  }

  switch (row.kind) {
    case 'agent':
    case 'thought':
    case 'tools':
    case 'question':
    case 'media':
    case 'stream':
      return row.threadId
    // A report is the helper's word, not its reader's: whoever speaks next is named again.
    case 'report':
    case 'user':
    case 'notice':
    case 'delegation':
      return undefined

    default: {
      const exhaustive: never = row
      return exhaustive
    }
  }
}

export function Conversation({
  runId,
  feed,
  activity,
  streaming,
  identities,
  team = null,
  onInspect,
  onOpenArtifact,
  previews = true,
  opened: openedPages = NO_PAGES,
  root,
  openThreadId,
  onOpenThread,
  onWithdraw,
  readOnly = false,
}: {
  runId: string
  feed: SessionFeed
  activity: SessionActivityState
  streaming: Readonly<Record<string, StreamingTurn>>
  identities: ReadonlyMap<string, AgentIdentity>
  /** The team of agents the session runs on, which says who a sent message went to. */
  team?: AgentTeam | null
  onInspect: (threadId: string, seq?: number) => void
  /** Left out, messages carry no links into the artifacts pane. */
  onOpenArtifact?: OpenArtifact
  /**
   * Whether the session can show a preview. False where the backend serves none: a message
   * naming a port then carries no link to a preview that cannot open.
   */
  previews?: boolean
  /**
   * The pages the session's agents opened with `open_preview`, from its progress. A message
   * links to the ones its agent opened before writing it; a message with none still links to
   * the ports it names in words.
   */
  opened?: readonly SessionPreview[]
  /** The session's threads, which decide what the timeline folds away. */
  root: ThreadNode | null
  /** The agent whose own timeline is open. Left out, it is the session's top level. */
  openThreadId?: string
  onOpenThread: (threadId: string) => void
  /** Shows questions and proposals without the means to answer them. */
  readOnly?: boolean
  /** Takes back a message of the reader's no agent has read yet. Left out, none can be. */
  onWithdraw?: WithdrawMessage
}) {
  const { parents, threadNodes } = useMemo(() => {
    const nodes = new Map<string, ThreadNode>()

    function visit(node: ThreadNode) {
      nodes.set(node.threadId, node)
      node.children.forEach(visit)
    }

    if (root) {
      visit(root)
    }

    return { parents: threadParents(root), threadNodes: nodes }
  }, [root])

  // The settled part of the timeline is worked out when the session records something, and
  // not again for each word an agent writes after that.
  const timeline = useMemo(() => {
    let lastUserIndex = -1

    for (let index = feed.items.length - 1; index >= 0; index -= 1) {
      if (feed.items[index]?.kind === 'user') {
        lastUserIndex = index
        break
      }
    }

    const latestThreadItem = new Map<string, FeedItem>()

    for (let index = lastUserIndex + 1; index < feed.items.length; index += 1) {
      const item = feed.items[index]

      if (
        item &&
        (item.kind === 'agent' ||
          item.kind === 'tools' ||
          item.kind === 'question' ||
          item.kind === 'thought')
      ) {
        latestThreadItem.set(item.threadId, item)
      }
    }

    const asideRepliesByMessageId = new Map<string, Extract<FeedItem, { kind: 'agent' }>[]>()

    for (const item of feed.items) {
      if (item.kind === 'agent' && item.replyTo !== undefined) {
        const list = asideRepliesByMessageId.get(item.replyTo) ?? []
        list.push(item)
        asideRepliesByMessageId.set(item.replyTo, list)
      }
    }

    // At the top level an aside's reply sits under the message it answers. Inside the
    // aside's own thread there is no such message, so it shows in the timeline.
    const visibleItems =
      openThreadId === undefined
        ? feed.items.filter((item) => !(item.kind === 'agent' && item.replyTo !== undefined))
        : feed.items

    // A message waiting for an agent to finish its turn sits below that turn's live work.
    const waiting = (item: FeedItem) => item.kind === 'user' && item.messageId in feed.queued

    const settled: readonly Row[] = projectTimeline(
      visibleItems.filter((item) => !waiting(item)),
      parents,
      openThreadId,
    )

    const queued: readonly Row[] = openThreadId === undefined ? visibleItems.filter(waiting) : []

    return {
      latestThreadItem,
      settled,
      queued,
      inlineAsideByMessageId: asideRepliesByMessageId,
    }
  }, [feed.items, feed.queued, parents, openThreadId])

  const { inlineAsideByMessageId } = timeline

  const turns = useMemo(() => {
    const attached = new Map<string, StreamingTurn>()
    const liveRows: Row[] = []

    for (const [threadId, turn] of Object.entries(streaming)) {
      // A thread that is folded away or outside this view has no bubble of its own.
      if (feed.asides[threadId] !== undefined || !threadSpeaks(threadId, parents, openThreadId)) {
        continue
      }

      const hasThinking = turn.thinking.trim().length > 0
      const hasText = turn.text.trim().length > 0

      if (!hasThinking && !hasText) {
        continue
      }

      const latest = timeline.latestThreadItem.get(threadId)

      // Keep between-tool thinking inside the agent's active tool card instead of popping a temporary bubble.
      if (!hasText && latest?.kind === 'tools') {
        attached.set(latest.id, turn)
        continue
      }

      liveRows.push({
        kind: 'stream',
        id: `stream_${threadId}`,
        threadId,
        turn: turn.turn,
        text: turn.text,
        thinking: turn.thinking,
        thinkingStartedAt: turn.thinkingStartedAt,
        thinkingEndedAt: turn.thinkingEndedAt,
      })
    }

    return {
      rows: liveRows.length > 0 ? liveRows : NO_ROWS,
      live: { streaming, byToolCard: attached },
    }
  }, [streaming, feed.asides, parents, openThreadId, timeline.latestThreadItem])

  const rows = useMemo(
    () =>
      turns.rows.length === 0 && timeline.queued.length === 0
        ? timeline.settled
        : [...timeline.settled, ...turns.rows, ...timeline.queued],
    [timeline.settled, timeline.queued, turns.rows],
  )

  const liveState = useMemo(() => ({ feed, activity }), [feed, activity])

  // The reader's own latest message. Sending one brings the conversation back to its end,
  // however far up they had read: they will want to see it land and what comes of it.
  const me = useTenant().user.id

  const ownLatest = useMemo(
    () =>
      feed.items.findLast(
        (item) => item.kind === 'user' && (item.author === undefined || item.author.id === me),
      )?.id,
    [feed.items, me],
  )

  const repeats = useMemo(() => repeatedMessages(feed.items), [feed.items])

  // History replayed on load renders still; live arrivals settle in once, even if virtualization remounts them.
  const [mountedAt] = useState(() => Date.now())
  const animated = useRef(new Set<string>())
  const [foldOpen, setFoldOpenState] = useState(() => new Map<string, boolean>())

  const setFoldOpen = useCallback((key: string, open: boolean) => {
    setFoldOpenState((prev) => {
      if (prev.get(key) === open) {
        return prev
      }

      const next = new Map(prev)
      next.set(key, open)
      return next
    })
  }, [])

  const onSettled = useCallback((id: string) => {
    animated.current.add(id)
  }, [])

  // Each of these is the same object until the thing it holds changes, so the rows are told of
  // a new route or a new draft and of nothing else the session records.
  const { routes, deliveries, queued, readMessages, asideFor, messageText, draftReviewComments } =
    feed

  const rowFeed = useMemo<RowFeed>(
    () => ({
      routes,
      deliveries,
      queued,
      readMessages,
      asideFor,
      messageText,
      draftReviewComments,
    }),
    [routes, deliveries, queued, readMessages, asideFor, messageText, draftReviewComments],
  )

  const opened = useMemo(
    () => previewsByMessage(feed.items, openedPages),
    [feed.items, openedPages],
  )

  const context = useMemo<ConversationContext>(
    () => ({
      runId,
      readOnly,
      feed: rowFeed,
      onWithdraw: readOnly ? undefined : onWithdraw,
      identities,
      team,
      onInspect,
      onOpenArtifact,
      previews,
      opened,
      pages: openedPages,
      onOpenThread,
      threadNodes,
      repeats,
      foldOpen,
      setFoldOpen,
      inlineAsideByMessageId,
    }),
    [
      runId,
      readOnly,
      rowFeed,
      onWithdraw,
      identities,
      team,
      onInspect,
      onOpenArtifact,
      previews,
      opened,
      openedPages,
      onOpenThread,
      threadNodes,
      repeats,
      foldOpen,
      setFoldOpen,
      inlineAsideByMessageId,
    ],
  )

  return (
    <LiveState value={liveState}>
      <LiveTurns value={turns.live}>
        <FollowList
          // A different thread is a different timeline: start it at its latest, not mid-scroll.
          key={openThreadId ?? 'session'}
          resumeKey={ownLatest}
          items={rows}
          getKey={(row) => row.id}
          estimateSize={72}
          overscan={6}
          paddingStart={16}
          paddingEnd={28}
          viewportClassName="conversation-fade @container"
          // By the width of the pane, not the window's: the conversation can be a narrow column.
          itemClassName="px-4 @3xl:px-6"
          empty={
            openThreadId === undefined ? (
              <EmptyState icon={<MessageSquareDashed />} title="Connecting to the session">
                What the session says and does shows here as soon as it starts.
              </EmptyState>
            ) : (
              <EmptyState icon={<MessageSquareDashed />} title="Nothing here yet">
                This agent has not said or done anything so far.
              </EmptyState>
            )
          }
          renderItem={(row, index) => {
            const previousThreadId = rowSpeakerThreadId(index > 0 ? rows[index - 1] : undefined)

            return (
              <div className="message-row mx-auto w-full max-w-3xl py-1.5">
                <RowView
                  row={row}
                  previousThreadId={previousThreadId}
                  context={context}
                  animate={
                    ('ts' in row ? row.ts >= mountedAt : true) && !animated.current.has(row.id)
                  }
                  onSettled={onSettled}
                />
              </div>
            )
          }}
        />
      </LiveTurns>
    </LiveState>
  )
}

const RowView = memo(function RowView({
  row,
  previousThreadId,
  context,
  animate,
  onSettled,
}: {
  row: Row
  previousThreadId: string | undefined
  context: ConversationContext
  animate: boolean
  onSettled: (id: string) => void
}) {
  // Keep the first decision for this mount so a re-render never cuts the entrance short.
  const [entering] = useState(animate)

  useEffect(() => {
    onSettled(row.id)
  }, [onSettled, row.id])

  const className = entering ? 'rise-in' : undefined

  switch (row.kind) {
    case 'user':
      return (
        <UserMessage
          className={className}
          item={row}
          context={context}
          route={context.feed.routes[row.messageId]}
          deliveries={context.feed.deliveries[row.messageId] ?? []}
        />
      )
    case 'agent':
      return <AgentMessage className={className} item={row} context={context} />
    case 'thought':
      return (
        <ThoughtWhisper
          className={className}
          item={row}
          showIdentity={previousThreadId !== row.threadId}
          context={context}
        />
      )
    case 'tools':
      return (
        <ToolActivity
          className={className}
          item={row}
          showIdentity={previousThreadId !== row.threadId}
          context={context}
        />
      )
    case 'question':
      return <QuestionCard className={className} item={row} context={context} />
    case 'notice':
      return <Notice className={className} item={row} context={context} />
    case 'report':
      return <HelperReport className={className} item={row} context={context} />
    case 'media':
      return (
        <SharedMedia
          className={className}
          item={row}
          showIdentity={previousThreadId !== row.threadId}
          context={context}
        />
      )
    case 'delegation':
      return <DelegationCard className={className} row={row} context={context} />
    case 'stream':
      return (
        <AgentBubble
          className={className}
          identity={context.identities.get(row.threadId)}
          threadId={row.threadId}
          turn={row.turn}
          text={row.text}
          thinking={row.thinking}
          thinkingStartedAt={row.thinkingStartedAt}
          thinkingEndedAt={row.thinkingEndedAt}
          streaming
          context={context}
          onInspect={context.onInspect}
        />
      )

    default: {
      const exhaustive: never = row
      return exhaustive
    }
  }
})

function humanize(text: string, identities: ReadonlyMap<string, AgentIdentity>): string {
  let result = text

  for (const identity of identities.values()) {
    result = result.replaceAll(identity.threadId, identity.label)
  }

  return result
}

/** The brief's place among the folds the conversation remembers. A session has one brief. */
const BRIEF_FOLD = 'brief'

/**
 * What the session was asked to do, as its first two lines. A brief can be a page long, and
 * whoever comes back to a session comes back for what happened since. The rest is one press
 * away, where there is more.
 */
function Brief({
  open,
  onToggle,
  children,
}: {
  open: boolean
  onToggle: (open: boolean) => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [cut, setCut] = useState(false)

  // Whether two lines hold all of it depends on how wide the conversation is. Open, there is
  // nothing to measure, and what was last seen stands.
  useEffect(() => {
    const element = ref.current

    if (element === null || open) {
      return
    }

    const observer = new ResizeObserver(() => {
      setCut(element.scrollHeight > element.clientHeight + 1)
    })

    observer.observe(element)

    return () => observer.disconnect()
  }, [open])

  return (
    <>
      <div ref={ref} className={open ? undefined : 'line-clamp-2'}>
        {children}
      </div>
      {cut || open ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => onToggle(!open)}
          className="text-muted-foreground hover:text-foreground mt-1 block text-[12px] underline-offset-2 hover:underline"
        >
          {open ? 'Show less' : 'Show all'}
        </button>
      ) : null}
    </>
  )
}

function UserMessage({
  item,
  route,
  deliveries,
  context,
  className,
}: {
  item: Extract<FeedItem, { kind: 'user' }>
  route: RouteInfo | undefined
  deliveries: readonly RouteDelivery[]
  context: ConversationContext
  className?: string
}) {
  const me = useTenant().user.id
  const { onWithdraw } = context

  // The reader's own message no agent has read yet can still be changed or taken back.
  const withdrawable =
    onWithdraw !== undefined &&
    (item.author === undefined || item.author.id === me) &&
    canWithdraw(context.feed, item)

  const words = (
    <MentionText
      text={item.text}
      references={item.references}
      onOpenFile={
        context.onOpenArtifact ? (path) => context.onOpenArtifact?.('file', path) : undefined
      }
    />
  )

  return (
    <div className={cn('group/user flex w-full flex-col gap-1.5', className)}>
      <div className="flex flex-col items-end gap-1.5">
        {/* Reversed: the name keeps to the message's edge, and what shows on hover has its room beside it. */}
        <div className="text-muted-foreground flex flex-row-reverse items-center gap-2 pr-1 text-[11px]">
          <span className="text-foreground/80 font-medium">
            {item.goal ? 'Goal' : item.author && item.author.id !== me ? item.author.name : 'You'}
          </span>
          <span className="message-time tabular-nums">{clockTime(item.ts)}</span>
          {item.text !== '' ? (
            <CopyMessageButton
              text={item.text}
              references={item.references}
              className="opacity-0 group-hover/user:opacity-100 [@media(hover:none)]:opacity-100"
            />
          ) : null}
        </div>
        {item.text !== '' ? (
          <div className="bg-secondary text-secondary-foreground max-w-[85%] rounded-2xl rounded-tr-md px-3.5 py-2.5 text-[13.5px] leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap">
            {item.goal ? (
              <Brief
                open={Boolean(context.foldOpen.get(BRIEF_FOLD))}
                onToggle={(open) => context.setFoldOpen(BRIEF_FOLD, open)}
              >
                {words}
              </Brief>
            ) : (
              words
            )}
          </div>
        ) : null}
        {item.attachments ? (
          <MediaStrip
            runId={context.runId}
            assets={item.attachments}
            align="end"
            className="max-w-[85%]"
          />
        ) : null}
        {withdrawable ? (
          <div className="text-muted-foreground flex items-center gap-1 pr-1 text-[11px]">
            <span title="No agent has read this yet. It is read at the agent's next step.">
              Not read yet
            </span>
            <span aria-hidden>·</span>
            <button
              type="button"
              className="hover:text-foreground underline-offset-2 hover:underline"
              onClick={() => onWithdraw(item, true)}
            >
              Edit
            </button>
            <span aria-hidden>·</span>
            <button
              type="button"
              className="hover:text-foreground underline-offset-2 hover:underline"
              onClick={() => onWithdraw(item, false)}
            >
              Withdraw
            </button>
          </div>
        ) : null}
        {item.goal ? null : (
          <RouteChip
            messageId={item.messageId}
            messageTs={item.ts}
            route={route}
            deliveries={deliveries}
            forcedKind={item.forced}
            context={context}
            onInspect={context.onInspect}
          />
        )}
      </div>
      {!item.goal ? <InlineAsideReplies messageId={item.messageId} context={context} /> : null}
    </div>
  )
}

function InlineAsideReplies({
  messageId,
  context,
}: {
  messageId: string
  context: ConversationContext
}) {
  const asideThreadId = context.feed.asideFor[messageId]
  const settled = context.inlineAsideByMessageId.get(messageId) ?? []
  const { streaming } = useContext(LiveTurns)
  const streamTurn = asideThreadId === undefined ? undefined : streaming[asideThreadId]

  const hasStream =
    streamTurn !== undefined &&
    (streamTurn.thinking.trim().length > 0 || streamTurn.text.trim().length > 0)

  if (settled.length === 0 && !hasStream) {
    return null
  }

  return (
    // No indent: every agent avatar in the conversation sits on the same left edge.
    <div className="mt-1 w-full space-y-2">
      {settled.map((item) => (
        <AgentBubble
          key={item.id}
          identity={context.identities.get(item.threadId)}
          threadId={item.threadId}
          turn={item.thought?.turn}
          text={item.text}
          thought={item.thought}
          ts={item.ts}
          seq={item.seq}
          repeat={context.repeats.has(item.id)}
          context={context}
          onInspect={context.onInspect}
        />
      ))}
      {hasStream && asideThreadId !== undefined ? (
        <AgentBubble
          identity={context.identities.get(asideThreadId)}
          threadId={asideThreadId}
          turn={streamTurn.turn}
          text={streamTurn.text}
          thinking={streamTurn.thinking}
          thinkingStartedAt={streamTurn.thinkingStartedAt}
          thinkingEndedAt={streamTurn.thinkingEndedAt}
          streaming
          context={context}
          onInspect={context.onInspect}
        />
      ) : null}
    </div>
  )
}

function RouteWaitFallbackRow({
  runId,
  wait,
  identities,
  onInspect,
}: {
  runId: string
  wait: RouteWaitFallback
  identities: ReadonlyMap<string, AgentIdentity>
  onInspect: (threadId: string, seq?: number) => void
}) {
  const api = useApi()
  const stop = useMutation(api.sessions.stop.mutationOptions())
  const pending = stop.isPending
  const label = identities.get(wait.threadId)?.label ?? 'agent'

  return (
    <span className="text-muted-foreground inline-flex max-w-full flex-wrap items-center justify-end gap-2 pr-1 text-[11px]">
      <button
        type="button"
        onClick={() => onInspect(wait.threadId)}
        className="hover:text-foreground text-left"
      >
        Waiting for {label} to finish{' '}
        <span className="text-foreground/90 font-mono">{wait.toolName}</span>
        <span className="tabular-nums"> · {formatSeconds(wait.elapsedMs)}</span>
      </button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={pending}
        className="h-6 gap-1 px-2 text-[11px]"
        onClick={() => stop.mutate({ id: runId, threadId: wait.threadId })}
      >
        {pending ? (
          <LoaderCircle className="size-3 animate-spin" />
        ) : (
          <CircleStop className="size-3" />
        )}
        Stop
      </Button>
    </span>
  )
}

/** Owns the 1s clock so only a message nobody has taken yet re-renders while it waits. */
function RouteWait({
  messageTs,
  context,
  onInspect,
}: {
  messageTs: number
  context: ConversationContext
  onInspect: (threadId: string, seq?: number) => void
}) {
  const now = useNow(1_000)
  const { activity, feed } = useLiveState()
  const wait = deriveRouteWaitFallback({ messageTs, hasRoute: false, now, activity, feed })

  return wait === null ? null : (
    <RouteWaitFallbackRow
      runId={context.runId}
      wait={wait}
      identities={context.identities}
      onInspect={onInspect}
    />
  )
}

/**
 * Who a sent message went to: the lead, the member it addressed, or the aside for one asked
 * beside the work. Until the session takes it, it says the work it is waiting behind.
 */
function RouteChip({
  messageId,
  messageTs,
  route,
  deliveries,
  forcedKind,
  context,
  onInspect,
}: {
  messageId: string
  messageTs: number
  route: RouteInfo | undefined
  deliveries: readonly RouteDelivery[]
  forcedKind?: InterjectionKind
  context: ConversationContext
  onInspect: (threadId: string, seq?: number) => void
}) {
  const targets = [...new Map(deliveries.map((entry) => [entry.threadId, entry])).values()]
  const recipient = directRecipient(context.team, forcedKind ?? route?.kind)
  const asked = recipient?.role === 'aside'

  if (targets.length === 0) {
    return (
      <div className="flex max-w-[85%] flex-col items-end gap-1.5">
        <span
          className={cn(
            'inline-flex h-6 max-w-[85%] items-center gap-1 rounded-full border px-2 text-[11px]',
            asked ? 'text-route-question' : 'text-muted-foreground',
          )}
          title={
            asked
              ? 'Answered beside the work, which goes on'
              : route === undefined
                ? undefined
                : humanize(route.summary, context.identities)
          }
        >
          {route === undefined ? (
            <LoaderCircle className="size-3 animate-spin" />
          ) : (
            <ArrowRight className="size-3" />
          )}
          {recipient?.label ?? 'agent'}
          {asked ? <span className="opacity-70">· not interrupting</span> : null}
        </span>
        {route === undefined ? (
          <RouteWait messageTs={messageTs} context={context} onInspect={onInspect} />
        ) : null}
      </div>
    )
  }

  return (
    <div className="flex max-w-[85%] flex-wrap items-center justify-end gap-1.5 text-[11px]">
      {targets.map((delivery) => {
        const label =
          context.identities.get(delivery.threadId)?.label ?? recipient?.label ?? 'agent'

        const waiting = context.feed.queued[messageId] === delivery.threadId

        return (
          <button
            key={delivery.threadId}
            type="button"
            onClick={() => onInspect(delivery.threadId)}
            className="text-muted-foreground hover:text-foreground hover:bg-accent inline-flex h-6 items-center gap-1 rounded-full border px-2 transition-colors duration-100"
            title={
              delivery.interrupt
                ? 'Interrupted the current turn'
                : waiting
                  ? `${label} reads this when it finishes its current turn`
                  : `${label} reads this before its next step`
            }
          >
            <ArrowRight className="size-3" />
            {label}
            {delivery.interrupt ? (
              <span className="text-route-correction font-medium">interrupt</span>
            ) : waiting ? (
              <span className="opacity-70">· after this turn</span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}

function RunningElapsed({ startedAt }: { startedAt: number }) {
  const now = useNow(1_000)

  return (
    <span className="text-status-running ml-auto shrink-0 tabular-nums">
      {formatSeconds(Math.max(0, now - startedAt))}
    </span>
  )
}

function AgentAvatar({ identity, threadId }: { identity?: AgentIdentity; threadId: string }) {
  const role = identity?.role ?? agentRole(undefined)
  const Icon = role.icon

  return (
    <span
      className={cn(
        'mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-current/10 ring-1 ring-current/15 ring-inset',
        role.tone,
      )}
      title={threadId}
    >
      <Icon className="size-3.5" />
    </span>
  )
}

function ThinkingTrace({
  text,
  durationMs,
  activelyThinking,
  open,
  onToggle,
}: {
  text: string
  durationMs?: number
  activelyThinking: boolean
  open: boolean
  onToggle: () => void
}) {
  const label = activelyThinking ? 'Thinking…' : formatThoughtLabel(durationMs)
  const liveSnippet = activelyThinking && !open ? latestThoughtLine(text) : ''

  return (
    <div className="mt-1 min-w-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="text-muted-foreground/80 hover:text-foreground inline-flex max-w-full min-w-0 items-center gap-1 text-left text-[11.5px] transition-colors duration-100"
      >
        <ChevronRight
          className={cn(
            'ease-snappy size-3 shrink-0 transition-transform duration-150',
            open && 'rotate-90',
          )}
        />
        <span
          className={cn(
            'shrink-0 whitespace-nowrap tabular-nums',
            activelyThinking && 'text-status-running breathe',
          )}
        >
          {label}
        </span>
        {liveSnippet !== '' ? (
          <span className="text-muted-foreground/65 min-w-0 truncate pl-1">{liveSnippet}</span>
        ) : null}
      </button>
      {open ? (
        <div className="thinking-trace-body border-border/80 mt-1.5 mb-1 max-h-52 overflow-y-auto border-l py-0.5 pl-3">
          <Markdown
            text={text}
            streaming={activelyThinking}
            className="text-muted-foreground text-[12.5px] leading-relaxed"
          />
        </div>
      ) : null}
    </div>
  )
}

function AgentBubble({
  identity,
  threadId,
  turn,
  text,
  thinking,
  thought,
  thinkingStartedAt,
  thinkingEndedAt,
  ts,
  seq,
  replyTo,
  streaming = false,
  repeat = false,
  context,
  onInspect,
  className,
}: {
  identity?: AgentIdentity
  threadId: string
  turn?: number
  text: string
  thinking?: string
  thought?: ThoughtInfo
  thinkingStartedAt?: number
  thinkingEndedAt?: number
  ts?: number
  seq?: number
  replyTo?: string
  streaming?: boolean
  /** Says what an earlier message already said, so it starts folded to one line. */
  repeat?: boolean
  context?: ConversationContext
  onInspect: (threadId: string, seq?: number) => void
  className?: string
}) {
  const thinkingText = (thinking ?? thought?.text ?? '').trim()
  const replyText = text.trim()
  const activelyThinking = streaming && thinkingText.length > 0 && replyText.length === 0
  const status = streaming && replyText.length > 0 ? 'typing' : null

  const durationMs =
    thought?.durationMs ??
    (thinkingStartedAt !== undefined && thinkingEndedAt !== undefined
      ? Math.max(0, thinkingEndedAt - thinkingStartedAt)
      : undefined)

  const key =
    turn !== undefined
      ? thoughtKey(threadId, turn)
      : thought
        ? thoughtKey(threadId, thought.turn)
        : null

  const open = key !== null && context ? Boolean(context.foldOpen.get(key)) : false
  // A finished thought of a second or so is routine, and is left out.
  const [repeatShown, setRepeatShown] = useState(false)
  const folded = repeat && !repeatShown
  const briefThought = !activelyThinking && durationMs !== undefined && durationMs < 2000

  return (
    <div className={cn('flex gap-3', className)}>
      <AgentAvatar identity={identity} threadId={threadId} />
      <div className="min-w-0 flex-1">
        <div className="text-muted-foreground flex items-center gap-2 text-[11px]">
          <button
            type="button"
            onClick={() => onInspect(threadId, seq)}
            className="text-foreground/90 hover:text-foreground shrink-0 font-medium whitespace-nowrap hover:underline"
          >
            {identity?.label ?? 'Agent'}
          </button>
          {ts !== undefined ? (
            <span className="message-time shrink-0 whitespace-nowrap tabular-nums">
              {clockTime(ts)}
            </span>
          ) : null}
          {status !== null ? (
            <span className="text-status-running shrink-0 whitespace-nowrap">{status}</span>
          ) : null}
        </div>
        {folded ? (
          <button
            type="button"
            onClick={() => setRepeatShown(true)}
            aria-expanded={false}
            className="text-muted-foreground/80 hover:text-foreground mt-1 inline-flex max-w-full items-center gap-1 text-left text-[12.5px] transition-colors duration-100"
          >
            <ChevronRight className="size-3 shrink-0" />
            <span className="truncate">Same reply as before</span>
          </button>
        ) : null}
        {replyTo !== undefined && replyTo !== '' && !folded ? (
          <p className="text-muted-foreground mt-1 flex items-center gap-1 truncate text-[11px]">
            <CornerDownRight className="size-3 shrink-0" />
            <span className="truncate italic">{replyTo}</span>
          </p>
        ) : null}
        {thinkingText !== '' && key !== null && context && !folded && !briefThought ? (
          <ThinkingTrace
            text={thinkingText}
            durationMs={activelyThinking ? undefined : durationMs}
            activelyThinking={activelyThinking}
            open={open}
            onToggle={() => context.setFoldOpen(key, !open)}
          />
        ) : null}
        {replyText !== '' && !folded ? (
          <Markdown
            text={text}
            streaming={streaming}
            className="text-foreground/95 mt-1 text-[13.5px] leading-relaxed"
          />
        ) : null}
        {replyText !== '' && !streaming && !folded && context?.onOpenArtifact ? (
          <PreviewLinks
            text={text}
            opened={seq === undefined ? undefined : context.opened.get(seq)}
            pages={context.pages}
            ports={context.previews}
            onOpen={context.onOpenArtifact}
          />
        ) : null}
      </div>
    </div>
  )
}

/** A quiet button under a message that opens what the message is about in the artifacts pane. */
function ArtifactLink({
  icon,
  onOpen,
  children,
}: {
  icon: ReactNode
  onOpen: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="text-muted-foreground hover:text-foreground hover:bg-accent/60 bg-card/60 ease-snappy inline-flex h-7 max-w-full items-center gap-1.5 rounded-lg border px-2.5 text-[12px] transition-[background-color,color,transform] duration-150 active:scale-[0.97] [&_svg]:size-3.5 [&_svg]:shrink-0"
    >
      {icon}
      <span className="min-w-0 truncate">{children}</span>
      <ArrowRight className="opacity-60" />
    </button>
  )
}

/**
 * Links to what a message has to show. The pages its agent opened with `open_preview` are
 * the fact; a message with none is read for the ports it names, as agents without the tool say
 * where their app is running in words. A port links only where the backend serves ports
 * (`ports`); an HTML file needs no server, so it always does.
 */
function PreviewLinks({
  text,
  opened,
  pages,
  ports,
  onOpen,
}: {
  text: string
  opened: readonly PreviewTarget[] | undefined
  pages: readonly SessionPreview[]
  ports: boolean
  onOpen: OpenArtifact
}) {
  const links = useMemo(
    () => previewLinks(text, opened, pages).filter((target) => ports || !('port' in target)),
    [text, opened, pages, ports],
  )

  if (links.length === 0) {
    return null
  }

  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {links.map((target) => (
        <ArtifactLink
          key={previewAddress(target)}
          icon={'port' in target ? <Globe /> : <FileCode2 />}
          onOpen={() => onOpen('browser', previewAddress(target))}
        >
          {'port' in target ? (
            <>
              Open preview on port <span className="tabular-nums">{target.port}</span>
              {target.path ?? ''}
            </>
          ) : (
            <>Open {target.file}</>
          )}
        </ArtifactLink>
      ))}
    </div>
  )
}

function AgentMessage({
  item,
  context,
  className,
}: {
  item: Extract<FeedItem, { kind: 'agent' }>
  context: ConversationContext
  className?: string
}) {
  const replyTo = item.replyTo === undefined ? undefined : context.feed.messageText[item.replyTo]

  return (
    <AgentBubble
      className={className}
      identity={context.identities.get(item.threadId)}
      threadId={item.threadId}
      turn={item.thought?.turn}
      text={item.text}
      thought={item.thought}
      ts={item.ts}
      seq={item.seq}
      replyTo={replyTo}
      repeat={context.repeats.has(item.id)}
      context={context}
      onInspect={context.onInspect}
    />
  )
}

/** Files an agent shared, shown in the conversation under the agent's name. */
function SharedMedia({
  item,
  showIdentity,
  context,
  className,
}: {
  item: Extract<FeedItem, { kind: 'media' }>
  showIdentity: boolean
  context: ConversationContext
  className?: string
}) {
  const identity = context.identities.get(item.threadId)
  const count = item.assets.length

  return (
    <div className={cn('flex flex-col gap-1.5 pl-10', className)}>
      <div className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-[11.5px]">
        {showIdentity ? (
          <button
            type="button"
            onClick={() => context.onInspect(item.threadId, item.seq)}
            className={cn(
              'shrink-0 font-medium whitespace-nowrap hover:underline',
              identity?.role.tone,
            )}
          >
            {identity?.label ?? 'Agent'}
          </button>
        ) : null}
        <span>shared {count === 1 ? 'a file' : `${count} files`}</span>
        <span className="message-time tabular-nums">{clockTime(item.ts)}</span>
        {context.onOpenArtifact ? (
          <button
            type="button"
            onClick={() => context.onOpenArtifact?.('media')}
            className="hover:text-foreground ml-auto shrink-0 hover:underline"
          >
            All media
          </button>
        ) : null}
      </div>
      <MediaStrip runId={context.runId} assets={item.assets} />
    </div>
  )
}

/** Borderless fallback for the rare case where a turn settles with only a thought. */
function ThoughtWhisper({
  item,
  showIdentity,
  context,
  className,
}: {
  item: Extract<FeedItem, { kind: 'thought' }>
  showIdentity: boolean
  context: ConversationContext
  className?: string
}) {
  const identity = context.identities.get(item.threadId)
  const key = thoughtKey(item.threadId, item.turn)
  const open = Boolean(context.foldOpen.get(key))
  const label = formatThoughtLabel(item.durationMs)
  return (
    <div className={cn('pl-10', className)}>
      <div className="flex min-w-0 items-center gap-1.5 py-0.5 text-[11.5px]">
        {showIdentity ? (
          <>
            <button
              type="button"
              onClick={() => context.onInspect(item.threadId, item.seq)}
              className={cn(
                'shrink-0 font-medium whitespace-nowrap hover:underline',
                identity?.role.tone,
              )}
            >
              {identity?.label ?? 'Agent'}
            </button>
            <span className="text-muted-foreground/40 shrink-0 select-none">·</span>
          </>
        ) : null}
        <button
          type="button"
          aria-expanded={open}
          onClick={() => context.setFoldOpen(key, !open)}
          className="text-muted-foreground/80 hover:text-foreground inline-flex min-w-0 items-center gap-1 text-left transition-colors duration-100"
        >
          <ChevronRight
            className={cn(
              'ease-snappy size-3 shrink-0 transition-transform duration-150',
              open && 'rotate-90',
            )}
          />
          <span className="shrink-0 whitespace-nowrap tabular-nums">{label}</span>
        </button>
      </div>
      {open ? (
        <div className="thinking-trace-body border-border/80 mt-1 ml-1 max-h-52 overflow-y-auto border-l py-0.5 pl-3">
          <Markdown
            text={item.text}
            className="text-muted-foreground text-[12.5px] leading-relaxed"
          />
        </div>
      ) : null}
    </div>
  )
}

function toolArgsPreview(call: ToolCallItem): string {
  const shown = shownToolArgs(call.args)

  return (
    shown.path ??
    shown.command ??
    shown.pattern ??
    shown.text ??
    shown.goal ??
    shown.task ??
    compactJson(call.args, 80)
  )
}

function ToolStatusIcon({ status }: { status: ToolCallItem['status'] }) {
  switch (status) {
    case 'running':
      return <LoaderCircle className="text-status-running size-3 shrink-0 animate-spin" />
    case 'ok':
      return <Check className="text-status-completed size-3 shrink-0" />
    case 'error':
      return <X className="text-status-failed size-3 shrink-0" />
    case 'stopped':
      return <CircleStop className="text-muted-foreground size-3 shrink-0" />

    default: {
      const exhaustive: never = status
      return exhaustive
    }
  }
}

/** How an agent someone recruited is doing, in a word. */
const RECRUITED_STATES = {
  working: 'working',
  finished: 'finished',
  failed: 'failed',
  cancelled: 'stopped',
} satisfies Record<RecruitedAgent['state'], string>

/** Who a call recruited and how it is doing: "Engineer helper · working". */
function recruitedLine(
  helper: RecruitedAgent,
  context: Pick<ConversationContext, 'identities' | 'team'>,
): string {
  return `${recruitedLabel(helper.threadId, helper.agent, context)} · ${RECRUITED_STATES[helper.state]}`
}

/** What an agent someone recruited is called: as its thread is, or as its team declares it. */
function recruitedLabel(
  threadId: string,
  agent: string,
  context: Pick<ConversationContext, 'identities' | 'team'>,
): string {
  return context.identities.get(threadId)?.label ?? agentRole(agent, context.team).label
}

const REPORT_VERBS = {
  completed: 'reported back',
  failed: 'failed',
  stopped: 'was stopped',
} satisfies Record<Extract<FeedItem, { kind: 'report' }>['status'], string>

/**
 * What an agent someone recruited ended with, as the agent that asked was told it. It shows as
 * one line, who reported and how it went, until the reader opens it.
 */
function HelperReport({
  item,
  context,
  className,
}: {
  item: Extract<FeedItem, { kind: 'report' }>
  context: ConversationContext
  className?: string
}) {
  const identity = context.identities.get(item.helperThreadId)
  const label = recruitedLabel(item.helperThreadId, item.agent, context)
  const [open, setOpen] = useState(false)
  const preview = cleanSnippet(item.text.split('\n').find((line) => line.trim() !== '') ?? '')

  return (
    <div className={cn('pl-10', className)}>
      <div className="bg-card/60 rounded-lg border text-xs">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={cn(
            'hover:bg-accent/40 flex h-8 w-full min-w-0 items-center gap-2 px-2.5 text-left transition-colors duration-100',
            open ? 'rounded-t-lg' : 'rounded-lg',
          )}
        >
          <ChevronRight
            className={cn(
              'text-muted-foreground ease-snappy size-3 shrink-0 transition-transform duration-150',
              open && 'rotate-90',
            )}
          />
          <CornerDownRight className="text-muted-foreground size-3 shrink-0" />
          <span className={cn('shrink-0 font-medium whitespace-nowrap', identity?.role.tone)}>
            {label}
          </span>
          <span
            className={cn(
              'shrink-0 whitespace-nowrap',
              item.status === 'failed' ? 'text-status-failed' : 'text-muted-foreground',
            )}
          >
            {REPORT_VERBS[item.status]}
          </span>
          {!open && preview !== '' ? (
            <span className="text-muted-foreground/60 min-w-0 truncate" dir="auto">
              {preview}
            </span>
          ) : null}
        </button>
        {open ? (
          <div className="space-y-2 border-t px-3 py-2">
            {item.task !== undefined ? (
              <p className="text-muted-foreground text-[11.5px]" dir="auto">
                Asked to: {item.task}
              </p>
            ) : null}
            {item.text !== '' ? (
              <Markdown text={item.text} className="text-[12.5px] leading-relaxed" />
            ) : null}
            <button
              type="button"
              onClick={() => context.onOpenThread(item.helperThreadId)}
              className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-[11.5px] transition-colors duration-100"
            >
              Open {label}&rsquo;s work
              <ArrowRight className="size-3" />
            </button>
          </div>
        ) : null}
      </div>
    </div>
  )
}

function sumThoughtDuration(thoughts: readonly ThoughtInfo[]): number | undefined {
  let total = 0
  let any = false

  for (const thought of thoughts) {
    if (thought.durationMs !== undefined) {
      total += thought.durationMs
      any = true
    }
  }

  return any ? total : undefined
}

function ToolActivity({
  item,
  showIdentity,
  context,
  className,
}: {
  item: Extract<FeedItem, { kind: 'tools' }>
  showIdentity: boolean
  context: ConversationContext
  className?: string
}) {
  const identity = context.identities.get(item.threadId)
  const liveTurn = useContext(LiveTurns).byToolCard.get(item.id)
  const liveThinking = liveTurn?.thinking.trim() ?? ''
  const hasThoughts = item.thoughts.length > 0
  const showThoughtHeader = hasThoughts || liveThinking.length > 0
  const showIdentityInCard = showIdentity && !showThoughtHeader
  const thoughtToggleKey = `tools_thought:${item.id}`
  const thoughtExpanded = Boolean(context.foldOpen.get(thoughtToggleKey))
  const totalThoughtDurationMs = sumThoughtDuration(item.thoughts)

  const changed = useMemo(() => changedPaths(item.calls), [item.calls])
  const runningCalls = item.calls.filter((call) => call.status === 'running')
  const running = runningCalls.length
  const lastRunningCall = runningCalls.at(-1)
  // A call that recruits has failed when the agent it started did.
  const failed = item.calls.filter((call) => callProgress(call) === 'error').length
  // A burst shows as its one-line summary until the reader opens it.
  const [open, setOpen] = useState(false)

  // What the burst did, and how long it took, are worked out when a call changes and not again
  // for each word of thinking shown above the card.
  const done = useMemo(
    () => ({ summary: toolSummary(item.calls), durationMs: toolsDuration(item.calls) }),
    [item.calls],
  )

  const summary = running > 0 ? runningSummary(lastRunningCall) : done.summary

  const collapsedDetail = !open && lastRunningCall ? toolArgsPreview(lastRunningCall) : ''

  return (
    <div className={cn('pl-10', className)}>
      {showThoughtHeader ? (
        <div className="mb-1.5 flex min-w-0 items-center gap-1.5 text-[11.5px]">
          {showIdentity ? (
            <>
              <button
                type="button"
                onClick={() => context.onInspect(item.threadId, item.seq)}
                className={cn(
                  'shrink-0 font-medium whitespace-nowrap hover:underline',
                  identity?.role.tone,
                )}
              >
                {identity?.label ?? 'Agent'}
              </button>
              <span className="text-muted-foreground/40 shrink-0 select-none">·</span>
            </>
          ) : null}
          <button
            type="button"
            aria-expanded={thoughtExpanded}
            onClick={() => context.setFoldOpen(thoughtToggleKey, !thoughtExpanded)}
            className="text-muted-foreground/80 hover:text-foreground inline-flex min-w-0 items-center gap-1 text-left transition-colors duration-100"
          >
            <ChevronRight
              className={cn(
                'ease-snappy size-3 shrink-0 transition-transform duration-150',
                thoughtExpanded && 'rotate-90',
              )}
            />
            <span
              className={cn(
                'shrink-0 whitespace-nowrap tabular-nums',
                liveThinking !== '' ? 'text-status-running breathe' : undefined,
              )}
            >
              {liveThinking !== '' ? 'Thinking…' : formatThoughtLabel(totalThoughtDurationMs)}
            </span>
            {liveThinking !== '' && !thoughtExpanded ? (
              <span className="text-muted-foreground/60 min-w-0 truncate pl-1">
                {latestThoughtLine(liveThinking)}
              </span>
            ) : null}
          </button>
        </div>
      ) : null}
      {thoughtExpanded && showThoughtHeader ? (
        <div className="thinking-trace-body border-border/80 mb-2 ml-1 max-h-56 space-y-2.5 overflow-y-auto border-l py-0.5 pl-3">
          {item.thoughts.map((thought) => (
            <Markdown
              key={thought.id}
              text={thought.text}
              className="text-muted-foreground text-[12.5px] leading-relaxed"
            />
          ))}
          {liveThinking !== '' ? (
            <Markdown
              text={liveThinking}
              streaming
              className="text-muted-foreground text-[12.5px] leading-relaxed"
            />
          ) : null}
        </div>
      ) : null}
      <div className="bg-card/60 rounded-lg border text-xs">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={cn(
            'hover:bg-accent/40 flex h-8 w-full min-w-0 items-center gap-2 px-2.5 text-left transition-colors duration-100',
            open ? 'rounded-t-lg' : 'rounded-lg',
          )}
        >
          <ChevronRight
            className={cn(
              'text-muted-foreground ease-snappy size-3 shrink-0 transition-transform duration-150',
              open && 'rotate-90',
            )}
          />
          {showIdentityInCard ? (
            <span className={cn('shrink-0 font-medium whitespace-nowrap', identity?.role.tone)}>
              {identity?.label ?? 'Agent'}
            </span>
          ) : null}
          <span className="text-muted-foreground min-w-0 truncate">{summary}</span>
          {running === 0 && done.durationMs !== undefined && done.durationMs >= 1_000 ? (
            <span className="text-muted-foreground/60 shrink-0 whitespace-nowrap tabular-nums">
              {formatSeconds(done.durationMs)}
            </span>
          ) : null}
          {collapsedDetail !== '' ? (
            <span className="text-muted-foreground/60 min-w-0 truncate font-mono text-[11px]">
              {collapsedDetail}
            </span>
          ) : null}
          {failed > 0 ? (
            <span className="text-status-failed ml-auto inline-flex shrink-0 items-center gap-1 whitespace-nowrap">
              <TriangleAlert className="size-3 shrink-0" />
              {failed} failed
            </span>
          ) : null}
        </button>
        {open ? (
          <ul className="border-t px-1 py-1">
            {item.calls.map((call) => (
              <li key={call.toolCallId}>
                <button
                  type="button"
                  onClick={() => context.onInspect(item.threadId, call.seq)}
                  className="hover:bg-accent/50 flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left transition-colors duration-100"
                  title={call.error ?? compactJson(call.args, 400)}
                >
                  <ToolStatusIcon status={callProgress(call)} />
                  <span className="text-foreground shrink-0 font-mono text-[11px] whitespace-nowrap">
                    {call.name}
                  </span>
                  {call.helper !== undefined ? (
                    <span className="text-muted-foreground shrink-0 text-[11px] whitespace-nowrap">
                      {recruitedLine(call.helper, context)}
                    </span>
                  ) : null}
                  <span className="text-muted-foreground min-w-0 truncate font-mono text-[11px]">
                    {call.error ?? toolArgsPreview(call)}
                  </span>
                  {callProgress(call) === 'running' && call.startedAt !== undefined ? (
                    <RunningElapsed startedAt={call.startedAt} />
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {changed.length > 0 && context.onOpenArtifact ? (
        <div className="mt-1.5">
          <ArtifactLink icon={<FileDiff />} onOpen={() => context.onOpenArtifact?.('files')}>
            {changed.length === 1
              ? `Changed ${changed[0]?.split('/').pop() ?? '1 file'}`
              : `Changed ${changed.length.toLocaleString()} files`}
          </ArtifactLink>
        </div>
      ) : null}
    </div>
  )
}

/**
 * An agent's delegated work as one row: who did it, what it came to, and whether it is still
 * going. Opening it shows that agent's own timeline.
 */
function DelegationCard({
  row,
  context,
  className,
}: {
  row: DelegationRow
  context: ConversationContext
  className?: string
}) {
  const identity = context.identities.get(row.threadId)
  const node = context.threadNodes.get(row.threadId)
  const { activity } = useLiveState()
  const tone = node ? resolveThreadActivityTone(activity, node) : 'idle'
  const label = identity?.label ?? 'Agent'

  const facts = [
    row.agents > 1 ? `${row.agents.toLocaleString()} agents` : null,
    row.toolCalls > 0
      ? `${row.toolCalls.toLocaleString()} ${row.toolCalls === 1 ? 'step' : 'steps'}`
      : null,
    row.changedFiles > 0
      ? `${row.changedFiles.toLocaleString()} ${row.changedFiles === 1 ? 'file' : 'files'} changed`
      : null,
  ].filter((fact) => fact !== null)

  return (
    <div className={cn('pl-10', className)}>
      <button
        type="button"
        onClick={() => context.onOpenThread(row.threadId)}
        aria-label={`Open ${label}'s work`}
        className="group/delegation bg-card/60 hover:bg-accent/50 ease-snappy flex w-full min-w-0 items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition-[background-color,transform] duration-150 active:scale-[0.995]"
      >
        <AgentAvatar identity={identity} threadId={row.threadId} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-2 text-[12px]">
            <span className="text-foreground/90 shrink-0 font-medium">{label}</span>
            <StatusDot status={tone} />
            {tone === 'idle' || tone === 'completed' ? null : (
              <span className={cn('shrink-0 text-[11px]', statusClass(tone))}>
                {statusLabel(tone)}
              </span>
            )}
            <span className="text-muted-foreground min-w-0 truncate text-[11.5px] tabular-nums">
              {facts.join(' · ')}
            </span>
            {row.failed > 0 ? (
              <span className="text-status-failed inline-flex shrink-0 items-center gap-1 text-[11.5px] tabular-nums">
                <TriangleAlert className="size-3" />
                {row.failed.toLocaleString()} failed
              </span>
            ) : null}
          </span>
          {row.lastText !== undefined && row.lastText !== '' ? (
            <span className="text-muted-foreground truncate text-[12px]" dir="auto">
              {cleanSnippet(row.lastText.split('\n').find((line) => line.trim() !== '') ?? '')}
            </span>
          ) : null}
        </span>
        <ChevronRight className="text-muted-foreground group-hover/delegation:text-foreground size-3.5 shrink-0 transition-colors duration-100" />
      </button>
    </div>
  )
}

/** A proposal to publish reads the whole feed, to know whether it is the session's latest. */
function PublishCard({
  item,
  context,
  className,
}: {
  item: Extract<FeedItem, { kind: 'question' }>
  context: ConversationContext
  className?: string
}) {
  const { feed } = useLiveState()

  return (
    <PullPublishCard
      item={item}
      context={{
        runId: context.runId,
        readOnly: context.readOnly,
        identities: context.identities,
        onInspect: context.onInspect,
        feed,
      }}
      className={className}
    />
  )
}

function QuestionCard({
  item,
  context,
  className,
}: {
  item: Extract<FeedItem, { kind: 'question' }>
  context: ConversationContext
  className?: string
}) {
  if (item.approvalId.startsWith('pr_publish_')) {
    return <PublishCard item={item} context={context} className={className} />
  }

  if (item.approvalId.startsWith('pr_review_')) {
    return <PullReviewCard item={item} context={context} className={className} />
  }

  return <AskUserCard item={item} context={context} className={className} />
}

function AskUserCard({
  item,
  context,
  className,
}: {
  item: Extract<FeedItem, { kind: 'question' }>
  context: ConversationContext
  className?: string
}) {
  const host = useShuttleHost()
  const identity = context.identities.get(item.threadId)
  const [draft, setDraft] = useState('')

  // `null` leaves the question to the agent's judgment.
  const answer = useMutation({
    mutationFn: (answers: AskUserAnswers | null) =>
      answerQuestion(host, context.runId, item.approvalId, answers),
  })

  // Once the session has the answer the card stays locked: the feed replaces it with the outcome.
  const pending =
    answer.isPending || answer.isSuccess ? (answer.variables === null ? 'defer' : 'answer') : null

  const error = answer.error?.message
  const key = item.thought ? thoughtKey(item.threadId, item.thought.turn) : null
  const thoughtExpanded = key !== null ? Boolean(context.foldOpen.get(key)) : false

  return (
    <div className={cn('flex gap-3', className)}>
      <AgentAvatar identity={identity} threadId={item.threadId} />
      <div
        className={cn(
          'min-w-0 flex-1 rounded-xl border p-3',
          item.decision ? 'bg-card/40' : 'bg-brand/6 border-brand/30',
        )}
      >
        <div className="text-muted-foreground flex items-center gap-2 text-[11px]">
          <MessageCircleQuestion
            className={cn('size-3.5 shrink-0', item.decision ? undefined : 'text-brand')}
          />
          <button
            type="button"
            onClick={() => context.onInspect(item.threadId, item.seq)}
            className="text-foreground/90 hover:text-foreground shrink-0 font-medium whitespace-nowrap hover:underline"
          >
            {identity?.label ?? 'Agent'} asks
          </button>
          <span className="message-time shrink-0 whitespace-nowrap tabular-nums">
            {clockTime(item.ts)}
          </span>
          {item.decision ? null : (
            <span className="text-brand ml-auto shrink-0 whitespace-nowrap">Waiting on you</span>
          )}
        </div>
        {item.thought && key !== null ? (
          <ThinkingTrace
            text={item.thought.text}
            durationMs={item.thought.durationMs}
            activelyThinking={false}
            open={thoughtExpanded}
            onToggle={() => context.setFoldOpen(key, !thoughtExpanded)}
          />
        ) : null}
        {item.asks !== undefined && item.asks.questions.length > 1 ? null : (
          <p className="text-foreground/95 mt-1.5 text-[13.5px] leading-relaxed whitespace-pre-wrap">
            {humanize(item.title, context.identities)}
          </p>
        )}
        {item.decision ? (
          <p className="text-muted-foreground mt-2.5 flex items-start gap-1.5 border-t pt-2.5 text-xs">
            <CornerDownRight className="mt-0.5 size-3 shrink-0" />
            {item.decision.answer === null ? (
              <span className="italic">Left to the agent's judgment</span>
            ) : (
              <span className="text-foreground/90 whitespace-pre-wrap">{item.decision.answer}</span>
            )}
          </p>
        ) : item.asks !== undefined ? (
          <AskUserForm
            asks={item.asks}
            disabled={context.readOnly}
            pending={pending}
            error={error}
            onAnswer={(answers) => answer.mutate(answers)}
            onDefer={() => answer.mutate(null)}
          />
        ) : (
          <form
            className="mt-3 flex flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault()

              if (draft.trim() !== '') {
                answer.mutate(askUserTextAnswers([{ question: item.title }], draft.trim()))
              }
            }}
          >
            <Textarea
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  event.currentTarget.form?.requestSubmit()
                }
              }}
              placeholder="Type your answer…"
              disabled={context.readOnly || pending !== null}
              className="max-h-40 min-h-10 resize-none"
            />
            <div className="flex items-center justify-end gap-2">
              {error !== undefined && error !== '' ? (
                <span className="text-status-failed mr-auto text-xs">{error}</span>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={context.readOnly || pending !== null}
                onClick={() => answer.mutate(null)}
              >
                {pending === 'defer' ? <LoaderCircle className="animate-spin" /> : null}
                Use your judgment
              </Button>
              <Button
                type="submit"
                variant="brand"
                size="sm"
                disabled={context.readOnly || pending !== null || draft.trim() === ''}
              >
                {pending === 'answer' ? <LoaderCircle className="animate-spin" /> : null}
                Answer
              </Button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}

function PullReviewCard({
  item,
  context,
  className,
}: {
  item: Extract<FeedItem, { kind: 'question' }>
  context: ConversationContext
  className?: string
}) {
  const host = useShuttleHost()
  const identity = context.identities.get(item.threadId)
  const drafts = context.feed.draftReviewComments

  const [summary, setSummary] = useState(() => {
    const stripped = item.title.replace(/^Submit pull request review\?\s*/i, '')

    return stripped === '' ? item.title : stripped
  })

  const [verdict, setVerdict] = useState<'approve' | 'request_changes' | 'comment'>('comment')

  const [enabled, setEnabled] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(drafts.map((comment) => [comment.commentId, true])),
  )

  const decide = useMutation({
    mutationFn: (actionId: 'submit' | 'discard') =>
      actionId === 'discard'
        ? decideStructuredApproval(host, context.runId, item.approvalId, {
            actionId: 'discard',
            outcome: 'reject',
          })
        : decideStructuredApproval(host, context.runId, item.approvalId, {
            actionId: 'submit',
            outcome: 'approve',
            payload: {
              summary,
              verdict,
              comments: drafts
                .filter((comment) => enabled[comment.commentId] !== false)
                .map((comment) => ({
                  path: comment.path,
                  line: comment.line,
                  side: comment.side,
                  body: comment.body,
                })),
            },
          }),
  })

  // Once the session has the decision the card stays locked: the feed replaces it with the outcome.
  const pending = decide.isPending || decide.isSuccess
  const error = decide.error?.message

  return (
    <div className={cn('flex gap-3', className)}>
      <AgentAvatar identity={identity} threadId={item.threadId} />
      <div
        className={cn(
          'min-w-0 flex-1 rounded-xl border p-3',
          item.decision ? 'bg-card/40' : 'border-brand/30 bg-brand/6',
        )}
      >
        <div className="text-muted-foreground flex items-center gap-2 text-[11px]">
          <GitPullRequest
            className={cn('size-3.5 shrink-0', item.decision ? undefined : 'text-brand')}
          />
          <span className="text-foreground/90 font-medium">Submit review</span>
          <span className="message-time shrink-0 whitespace-nowrap tabular-nums">
            {clockTime(item.ts)}
          </span>
          {item.decision ? null : (
            <span className="text-brand ml-auto shrink-0">Needs approval</span>
          )}
        </div>
        {item.decision ? (
          <p className="text-muted-foreground mt-2 text-xs">
            {item.decision.answer ?? 'Discarded'}
          </p>
        ) : (
          <div className="mt-3 flex flex-col gap-2">
            <Textarea
              value={summary}
              onChange={(event) => setSummary(event.target.value)}
              disabled={context.readOnly || pending}
              className="min-h-20 resize-none text-[13px]"
            />
            {drafts.length > 0 ? (
              <ul className="flex flex-col gap-1.5">
                {drafts.map((comment) => (
                  <li
                    key={comment.commentId}
                    className="bg-background/60 flex items-start gap-2 rounded-md border px-2 py-1.5 text-[11px]"
                  >
                    <input
                      type="checkbox"
                      checked={enabled[comment.commentId] !== false}
                      disabled={context.readOnly || pending}
                      onChange={(event) =>
                        setEnabled((prev) => ({
                          ...prev,
                          [comment.commentId]: event.target.checked,
                        }))
                      }
                      className="mt-0.5 size-3"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-muted-foreground font-mono">
                        {comment.path}:{comment.line} · {comment.severity}
                      </p>
                      <p className="text-foreground/90 mt-0.5 whitespace-pre-wrap">
                        {comment.body}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {(['comment', 'approve', 'request_changes'] as const).map((option) => (
                <Button
                  key={option}
                  type="button"
                  size="sm"
                  variant={verdict === option ? 'brand' : 'outline'}
                  disabled={context.readOnly || pending}
                  onClick={() => setVerdict(option)}
                >
                  {option === 'request_changes'
                    ? 'Request changes'
                    : option === 'approve'
                      ? 'Approve'
                      : 'Comment'}
                </Button>
              ))}
            </div>
            <div className="flex items-center justify-end gap-2">
              {error !== undefined && error !== '' ? (
                <span className="text-status-failed mr-auto text-xs">{error}</span>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={context.readOnly || pending}
                onClick={() => decide.mutate('discard')}
              >
                Discard
              </Button>
              <Button
                type="button"
                variant="brand"
                size="sm"
                disabled={context.readOnly || pending}
                onClick={() => decide.mutate('submit')}
              >
                Submit review
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function Notice({
  item,
  context,
  className,
}: {
  item: Extract<FeedItem, { kind: 'notice' }>
  context: ConversationContext
  className?: string
}) {
  const identity = item.threadId === undefined ? undefined : context.identities.get(item.threadId)

  return (
    <div className={cn('flex items-center gap-3 py-1 text-[11px]', className)}>
      <span className="bg-border h-px flex-1" />
      <span
        className={cn(
          'inline-flex max-w-[80%] items-center gap-1.5 text-center',
          item.tone === 'error' ? 'text-status-failed' : 'text-muted-foreground',
        )}
      >
        {item.runId !== undefined ? (
          <Sparkles className="text-route-constraint size-3 shrink-0" />
        ) : null}
        {item.tone === 'error' ? <TriangleAlert className="size-3 shrink-0" /> : null}
        <span className="truncate">
          {identity ? `${identity.label}: ` : ''}
          {humanize(item.text, context.identities)}
        </span>
        {item.runId !== undefined ? (
          <Link
            to={{ page: 'playbook' }}
            className="text-foreground shrink-0 font-medium hover:underline"
          >
            Open playbook
          </Link>
        ) : null}
      </span>
      <span className="bg-border h-px flex-1" />
    </div>
  )
}
