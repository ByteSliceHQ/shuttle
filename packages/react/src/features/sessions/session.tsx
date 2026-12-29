import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'

import type { AgentTeam } from '@shuttle/api'
import type { ThreadNode } from '@swirls/looms/core'
import {
  useEventCounts,
  useLiveFold,
  useProjection,
  useRunEvents,
  useRunStore,
  useRunSummary,
  useThreadTree,
  type RunSummary,
} from '@swirls/looms/react'

import {
  capabilitiesQuery,
  possessive,
  useOrgPeople,
  useShuttleHost,
  useTenant,
} from '../../shuttle'
import {
  artifactTypeFor,
  defaultArtifactTypes,
  servedArtifactTypes,
  type ArtifactType,
} from '../artifacts/artifact-types'
import type { SessionEvent } from '../events/event-catalog'
import { pullInbox, reviewedPullForSession, usePullsRunId } from '../pulls/pulls'
import type { ArtifactTabKind, WorkspaceFolder } from '../workspace/workspace'
import { useOptionalWorkspace, useReportLiveSession } from '../workspace/workspace-context'
import {
  agentIdentities,
  nestRecruits,
  sessionIdentities,
  type AgentIdentity,
  type SessionIdentities,
} from './agents'
import { followPreview, readFollowed, writeFollowed } from './preview-tab'
import { rememberSession } from './recent-sessions'
import {
  sessionActivity,
  type SessionActivity,
  type SessionActivityState,
} from './session-activity'
import {
  sessionFeed,
  streamingTurns,
  vendorLiveFeed,
  withLiveVendorSteps,
  type SessionFeed,
  type StreamingTurn,
} from './session-feed'
import { useAgentsOpen, useArtifactsChoice, useEventsOpen } from './session-panes'
import { sessionProgress, type OpenedPreview, type SessionProgress } from './session-progress'
import { sessionQueries } from './session-queries'
import { threadParents, threadPath } from './timeline'
import type { AppendDraft } from './use-session-composer'
import { useSessionTabs, type SessionTabsController } from './use-session-tabs'

/**
 * One session, as everything that shows a part of it reads it. `<Shuttle.Session>` follows the
 * run and folds it once; the parts under it (conversation, composer, agents, artifacts, event
 * history, header) each take what they need from here, so they can be put anywhere, left out,
 * or replaced with something that reads the same thing.
 */
export interface SessionValue {
  readonly runId: string
  /** The session's name: the one it was given, else what it was asked to do. */
  readonly title: string
  readonly workbench?: boolean
  readonly draftRef?: RefObject<AppendDraft | null>
  /** What the session was first asked to do. */
  readonly goal: string | undefined
  /** How the run ended, or what it is doing now. */
  readonly status: string
  readonly summary: RunSummary
  /** The folder the session is in, where what hosts it keeps folders. */
  readonly folder: WorkspaceFolder | undefined

  /** The conversation, folded from the run's events. */
  readonly feed: SessionFeed
  readonly activity: SessionActivityState
  /**
   * Where the session stands, as the one typed snapshot a host's `progress` port is given: its
   * activity, open question, pull requests and changes, opened pages, agents and plan.
   */
  readonly progress: SessionProgress
  /** The turns agents are writing right now, by thread. */
  readonly streaming: Readonly<Record<string, StreamingTurn>>
  readonly events: readonly SessionEvent[]
  readonly eventCounts: ReadonlyMap<string, number>
  /** The session's agents, as a tree of threads. */
  readonly root: ThreadNode | null
  readonly identities: ReadonlyMap<string, AgentIdentity>
  /** Who did a piece of a thread's work, which may not be who the thread is on now. */
  readonly identityOf: SessionIdentities['of']
  /**
   * The team of agents the session runs on, as the backend declares it. Null until it is read,
   * and for a backend from before teams, where the parts go by Shuttle's own agent names.
   */
  readonly team: AgentTeam | null
  readonly labelFor: (threadId: string | null) => string | undefined

  /** The agent whose own timeline is open. Undefined at the session's top level. */
  readonly openThreadId: string | undefined
  /** The agents above the open thread, top down, ending with it. Empty at the top level. */
  readonly threadPath: readonly string[]
  readonly openThread: (threadId: string | undefined) => void
  /** Goes up one level from the open thread. */
  readonly leaveThread: () => void

  /** What event history is looking at: one agent's events, and one event among them. */
  readonly inspected: { readonly threadId: string | undefined; readonly seq: number | undefined }
  readonly selectThread: (threadId: string | undefined) => void
  readonly selectEvent: (seq: number | undefined) => void
  /** Opens event history on an agent, or on one of its steps. A host with `onOpen` is asked to. */
  readonly inspect: (threadId: string, seq?: number) => void

  /** The kinds of tab the artifacts pane can show: the ones given, less what the backend cannot serve. */
  readonly artifactTypes: readonly ArtifactType[]
  /** Whether the backend serves a server's pages from the sandbox, so a Browser tab can open ports. */
  readonly previews: boolean
  /** Whether the session is only being watched: nothing in it sends, decides or answers. */
  readonly readOnly: boolean
  readonly tabs: SessionTabsController
  /**
   * Shows something in the artifacts pane, bringing the pane out if it is away. A host with
   * `onOpen` is asked to show it instead.
   */
  readonly openArtifact: (kind: ArtifactTabKind, target?: string) => void

  /**
   * Which panes the reader wants out. These are wishes, not layout: an arrangement decides
   * what it does with each, and one that has no such pane ignores it.
   */
  readonly panes: {
    readonly agents: boolean
    readonly setAgents: (open: boolean) => void
    readonly events: boolean
    readonly setEvents: (open: boolean) => void
    /** Beside the conversation. Follows whether anything is open in it until the reader says. */
    readonly artifacts: boolean
    readonly setArtifacts: (open: boolean) => void
    /** Over the conversation, where there is no room beside it. */
    readonly artifactsOverlay: boolean
    readonly setArtifactsOverlay: (open: boolean) => void
    /** Brings the artifacts pane out, wherever the arrangement shows it. */
    readonly revealArtifacts: () => void
    readonly palette: boolean
    readonly setPalette: (open: boolean) => void
  }
}

/** What changes with every word an agent writes: the turns being written, and the raw log. */
type LiveSession = Pick<SessionValue, 'streaming' | 'events' | 'eventCounts'>

/**
 * The session without what changes with every word an agent writes. It changes when the
 * session records something, a pane opens or an agent's timeline does, which is a few times a
 * second at most.
 */
export type SteadySession = Omit<SessionValue, keyof LiveSession>

const SteadyContext = createContext<SteadySession | null>(null)
const LiveContext = createContext<LiveSession | null>(null)

const OUTSIDE = 'Session parts must be used inside <Shuttle.Session>'

/**
 * The session the nearest `<Shuttle.Session>` is following, whole. A part that reads it draws
 * again with every word an agent writes; one that needs neither the turns being written nor the
 * raw log reads `useSteadySession()` and does not.
 */
export function useSession(): SessionValue {
  const steady = useContext(SteadyContext)
  const live = useContext(LiveContext)
  const value = useMemo(() => (steady && live ? { ...steady, ...live } : null), [steady, live])

  if (!value) {
    throw new Error(OUTSIDE)
  }

  return value
}

/**
 * The session without the turns agents are writing and without its raw log, for a part that
 * shows neither: a header, a status, a message box. It draws again when the session records
 * something, not with every word.
 */
export function useSteadySession(): SteadySession {
  const value = useContext(SteadyContext)

  if (!value) {
    throw new Error(OUTSIDE)
  }

  return value
}

/**
 * Where the session the nearest `<Shuttle.Session>` follows stands, as one typed snapshot: its
 * activity, its open question, its pull requests and changes, the pages its agents opened, its
 * agents and its plan. Outside a session view, `useRunProgress(runId)` reads the same.
 */
export function useSessionProgress(): SessionProgress {
  return useSteadySession().progress
}

/** The turns agents are writing right now, by thread. */
export function useStreamingTurns(): Readonly<Record<string, StreamingTurn>> {
  const value = useContext(LiveContext)

  if (!value) {
    throw new Error(OUTSIDE)
  }

  return value.streaming
}

/**
 * The session's raw log, and how many events each thread has in it. It changes with every word an
 * agent writes, so only what shows events or counts them reads it.
 */
export function useSessionLog(): Pick<SessionValue, 'events' | 'eventCounts'> {
  const value = useContext(LiveContext)

  if (!value) {
    throw new Error(OUTSIDE)
  }

  return value
}

/**
 * Follows what changes with every word, apart from the rest of the session, so that the parts
 * that do not show it are not drawn again for it.
 */
function SessionLive({ runId, children }: { runId: string; children: ReactNode }) {
  const store = useRunStore(runId)
  const streaming = useLiveFold(store, streamingTurns)
  const events = useRunEvents(store)
  const eventCounts = useEventCounts(store)

  const live = useMemo(() => ({ streaming, events, eventCounts }), [streaming, events, eventCounts])

  return <LiveContext value={live}>{children}</LiveContext>
}

/** An artifact a host asks a session to bring forward. */
export interface ArtifactFocus {
  readonly kind: ArtifactTabKind
  readonly target?: string
}

/** Something a person asked to see: one of the session's artifacts, or the events of an agent. */
export type SessionOpening =
  | {
      readonly kind: 'artifact'
      readonly artifact: ArtifactTabKind
      /** What the artifact is to show: a file, a page's address. Left out, the artifact as it is. */
      readonly target?: string
    }
  | {
      readonly kind: 'events'
      readonly threadId: string
      /** The step that was pressed. Left out, all of the agent's events. */
      readonly seq?: number
    }

export interface SessionProps {
  /** The session's run. */
  readonly id: string
  /**
   * The agent whose own timeline is open. Pass it with `onThreadChange` to keep it somewhere
   * of the host's, such as the address, so a timeline can be linked to and Back leaves it.
   * Without `onThreadChange` the session keeps it itself.
   */
  readonly thread?: string | undefined
  readonly onThreadChange?: (threadId: string | undefined) => void
  /** An agent to open event history on when the session first shows, such as a link's. */
  readonly focusThread?: string | undefined
  /**
   * An artifact to bring forward, such as the page a link named: its kind, and what it is on. Each
   * new object asks again, so a button of the host's own can open a tab the person has closed.
   * It is about Shuttle's own tabs, so a host with `onOpen` has no use for it.
   */
  readonly focusArtifact?: ArtifactFocus | undefined
  /**
   * Decides where things open. A press in any part (a file in a message, a link to a page, an
   * agent's name, a step) is told to it, and the session opens none of its own tabs or panes, not
   * for a press and not by itself: a host that follows the pages agents open reads
   * `useSessionProgress().previews`. The thread and event that were pressed are still the ones
   * `Shuttle.Events` shows. Left out, things open in Shuttle's artifacts pane and event history.
   * It need not be the same function from one render to the next.
   */
  readonly onOpen?: ((opening: SessionOpening) => void) | undefined
  /** The kinds of tab the artifacts pane can show. Shuttle's own, unless given others. */
  readonly artifactTypes?: readonly ArtifactType[]
  /**
   * Shows the session without the means to change it: no message box, and its questions and
   * proposals cannot be answered here. For a page that watches a session someone else, or
   * something else, is driving.
   */
  readonly readOnly?: boolean
  /**
   * Told what the session is doing once its log has been read, and again whenever that changes:
   * working, waiting on an answer, idle, or failed. For a page that shows the session inside
   * something of its own and says there where it stands. It need not be the same function from
   * one render to the next.
   */
  readonly onActivity?: (activity: SessionActivity) => void
  readonly children: ReactNode
}

/**
 * Follows one session and gives it to the parts inside. The session's run should already be
 * synced and its queries read (see the session page's loader) for it to arrive whole.
 */
export function Session(props: SessionProps) {
  // Everything kept here is about one session, so another session starts afresh.
  return <SessionRoot key={props.id} {...props} />
}

function SessionRoot({
  id: runId,
  thread,
  onThreadChange,
  focusThread,
  focusArtifact,
  onOpen,
  artifactTypes: givenArtifactTypes = defaultArtifactTypes,
  readOnly = false,
  onActivity,
  children,
}: SessionProps) {
  const host = useShuttleHost()

  // What the backend serves is asked once. Until it answers, nothing is left out.
  const { data: capabilities = null } = useQuery(capabilitiesQuery(host))

  const artifactTypes = useMemo(
    () => servedArtifactTypes(givenArtifactTypes, capabilities, readOnly),
    [givenArtifactTypes, capabilities, readOnly],
  )

  const store = useRunStore(runId)
  const summary = useRunSummary(store)
  const tree = useThreadTree(store)
  const durableFeed = useProjection(store, sessionFeed)
  const liveVendorSteps = useLiveFold(store, vendorLiveFeed)

  const feed = useMemo(
    () => withLiveVendorSteps(durableFeed, liveVendorSteps),
    [durableFeed, liveVendorSteps],
  )

  // An agent the session started for its lead belongs under the lead, wherever the run has it.
  const root = useMemo(() => nestRecruits(tree.root, feed.recruiters), [tree.root, feed.recruiters])

  const activity = useProjection(store, sessionActivity)
  const { progress } = useProjection(store, sessionProgress)
  const reportLiveSession = useReportLiveSession()

  const [selectedThreadId, setSelectedThreadId] = useState<string | undefined>()
  const [selectedSeq, setSelectedSeq] = useState<number | undefined>()

  // The default view is the conversation alone. Agents and event history stay closed until
  // asked for; artifacts show once the session has something open in them, unless the reader
  // has opened or closed the pane themself.
  const tabs = useSessionTabs(runId, artifactTypes)
  const [agentsOpen, setAgentsOpen] = useAgentsOpen()
  const [eventsOpen, setEventsOpen] = useEventsOpen()
  const [artifactsChoice, setArtifactsChoice] = useArtifactsChoice(runId)
  const artifactsDocked = artifactsChoice ?? tabs.tabs.order.length > 0
  const [artifactsOverlay, setArtifactsOverlay] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)

  const revealArtifacts = useCallback(() => {
    setArtifactsOverlay(true)
    setArtifactsChoice(true)
  }, [setArtifactsChoice])

  // Opens what a message points at. A preview that is already open comes forward instead of
  // opening a second time.
  const { tabs: tabSet, openTab, setActiveTabId } = tabs

  // The host is asked with the function it gave last, and a new one redraws nothing.
  const hostOpens = onOpen !== undefined
  const askHost = useRef(onOpen)

  useEffect(() => {
    askHost.current = onOpen
  }, [onOpen])

  const openArtifact = useCallback(
    (kind: ArtifactTabKind, target?: string) => {
      if (hostOpens) {
        askHost.current?.({ kind: 'artifact', artifact: kind, target })
        return
      }

      revealArtifacts()

      const existing =
        kind === 'browser'
          ? Object.values(tabSet.tabs).find(
              (tab) => tab.kind === 'browser' && tab.target === target,
            )
          : undefined

      if (existing) {
        setActiveTabId(existing.tabId)
      } else {
        void openTab({ kind, target }).catch(() => {})
      }
    },
    [hostOpens, revealArtifacts, tabSet, openTab, setActiveTabId],
  )

  // The page an agent opens is the session's preview, and the Browser tab is where it shows. It
  // opens by itself, once for each page opened: a tab the person closes stays closed until then.
  const workspace = useOptionalWorkspace()
  const { retargetTab } = tabs
  const latestPreview = progress.previews.at(-1)
  // A watcher may not change tabs the workspace keeps for everyone, and where the host decides
  // what opens, nothing does by itself.
  const follows = summary.synced && !hostOpens && !(readOnly && workspace !== null)

  const focus = useEffectEvent((asked: ArtifactFocus) => openArtifact(asked.kind, asked.target))

  useEffect(() => {
    if (focusArtifact === undefined || hostOpens) {
      return
    }

    // After the session has drawn, so the tabs it already had are there to be brought forward.
    const asked = setTimeout(() => focus(focusArtifact))

    return () => clearTimeout(asked)
  }, [focusArtifact, hostOpens])

  const caughtUp = useRef(false)

  const follow = useEffectEvent((preview: OpenedPreview) => {
    // Someone who came for one artifact is not moved off it by a page opened before they came.
    const arriving = !caughtUp.current && focusArtifact !== undefined

    caughtUp.current = true

    if (arriving || artifactTypeFor(artifactTypes, 'browser') === undefined) {
      return
    }

    const step = followPreview(tabSet, preview.target)

    switch (step.kind) {
      case 'show':
        setActiveTabId(step.tabId)
        break
      case 'retarget':
        void retargetTab(step.tabId, step.title, step.target).catch(() => {})
        setActiveTabId(step.tabId)
        break
      case 'open':
        void openTab({ kind: 'browser', ...step.tab }).catch(() => {})
        break
    }
  })

  useEffect(() => {
    if (!follows || latestPreview === undefined || latestPreview.seq <= readFollowed(runId)) {
      caughtUp.current ||= follows
      return
    }

    writeFollowed(runId, latestPreview.seq)
    follow(latestPreview)
  }, [follows, latestPreview, runId])

  // A review session is about its review, so that tab is open when the session first is. Once
  // per session and browser: closing the tab afterwards keeps it closed.
  const reviewing = Boolean(
    reviewedPullForSession(useProjection(useRunStore(usePullsRunId()), pullInbox), runId),
  )

  const reviewTabOffered = useRef<string | null>(null)

  useEffect(() => {
    if (!reviewing || hostOpens || reviewTabOffered.current === runId) {
      return
    }

    reviewTabOffered.current = runId

    const key = `shuttle:review-tab-opened:${runId}`

    try {
      if (window.localStorage.getItem(key) !== null) {
        return
      }

      window.localStorage.setItem(key, '1')
    } catch {
      // Storage is unavailable; opening the tab once per visit is the best that can be done.
    }

    // The pane shows itself once it has a tab, unless it was deliberately hidden.
    void openTab({ kind: 'review' }).catch(() => {})
  }, [reviewing, hostOpens, runId, openTab])

  // The open timeline is the host's to keep when it asks to hear of changes, and otherwise ours.
  const [ownThread, setOwnThread] = useState<string | undefined>()
  const wantedThread = onThreadChange ? thread : ownThread
  const openThread = onThreadChange ?? setOwnThread

  // The conversation shows one timeline at a time: the session's top level, or one agent's.
  // The session's own thread is the top level.
  const openThreadId =
    wantedThread !== undefined && wantedThread !== root?.threadId ? wantedThread : undefined

  const path = useMemo(
    () => (openThreadId !== undefined ? threadPath(openThreadId, threadParents(root)) : []),
    [openThreadId, root],
  )

  const leaveThread = useCallback(() => {
    // One level up. From an agent the top level delegated to, that is the session itself,
    // which already shows the delegating agent's side of the work.
    openThread(path.length > 2 ? path.at(-2) : undefined)
  }, [openThread, path])

  useEffect(() => {
    if (openThreadId === undefined) {
      return
    }

    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target

      // Escape belongs first to whatever is open or being typed into.
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        (target instanceof HTMLElement &&
          (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) ||
        document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]')
      ) {
        return
      }

      leaveThread()
    }

    window.addEventListener('keydown', onKeyDown)

    return () => window.removeEventListener('keydown', onKeyDown)
  }, [openThreadId, leaveThread])

  // Which agent runs the session is known before its first step, so the thread carries the
  // agent's name from the start and never shows as another agent first. The composer's
  // agent picker writes to the same query, so a change there renames the thread at once.
  const { harness } = useSuspenseQuery(sessionQueries(host, runId).harness).data

  const me = useTenant().user.id
  const people = useOrgPeople()

  // A session's team is settled when it starts, so it is read once its first thread has.
  const { data: team = null } = useQuery({
    ...sessionQueries(host, runId).agents,
    enabled: tree.root !== null,
  })

  const { current: identities, of: identityOf } = useMemo(
    () =>
      sessionIdentities(
        agentIdentities(root, team, host.agents),
        feed.vendorAgents,
        harness,
        (userId) => possessive(userId, me, people),
        team,
      ),
    [root, team, host.agents, feed.vendorAgents, harness, me, people],
  )

  const firstMessage = feed.items.find((item) => item.kind === 'user' && item.goal)
  const goal = firstMessage?.kind === 'user' ? firstMessage.text : undefined

  const workspaceTree = workspace?.tree
  const listed = workspaceTree?.sessions[runId]

  const folder =
    listed?.folderId === undefined ? undefined : workspaceTree?.folders[listed.folderId]

  const title = listed?.title ?? goal ?? 'Coding session'

  // A finished run says how it ended; a live one says what it is doing now.
  const status =
    summary.status === 'completed' || summary.status === 'failed' || summary.status === 'cancelled'
      ? summary.status
      : summary.startedAt !== undefined
        ? activity.activity
        : 'working'

  useEffect(() => {
    if (goal !== undefined && goal !== '') {
      rememberSession({ runId, goal })
    }
  }, [runId, goal])

  useEffect(() => {
    if (summary.startedAt !== undefined) {
      reportLiveSession(runId, { status: summary.status, activity: activity.activity })
    }
  }, [runId, summary.startedAt, summary.status, activity.activity, reportLiveSession])

  // The host hears of a change in what the session is doing, not of a new function to tell.
  const tellActivity = useRef(onActivity)

  useEffect(() => {
    tellActivity.current = onActivity
  }, [onActivity])

  // Before the log has been read the session only looks idle, so nothing is said until it has.
  useEffect(() => {
    if (summary.synced) {
      tellActivity.current?.(activity.activity)
    }
  }, [summary.synced, activity.activity])

  const labelFor = useCallback(
    (threadId: string | null) => (threadId !== null ? identities.get(threadId)?.label : undefined),
    [identities],
  )

  const inspect = useCallback(
    (threadId: string, seq?: number) => {
      setSelectedThreadId(threadId)
      setSelectedSeq(seq)

      if (hostOpens) {
        askHost.current?.({ kind: 'events', threadId, seq })
      } else {
        setEventsOpen(true)
      }
    },
    [hostOpens, setEventsOpen],
  )

  const focusThreadKnown = focusThread !== undefined && identities.has(focusThread)
  const [focusedThreadId, setFocusedThreadId] = useState<string | undefined>()

  if (focusThreadKnown && focusedThreadId !== focusThread) {
    setFocusedThreadId(focusThread)
    setSelectedThreadId(focusThread)
    setSelectedSeq(undefined)

    if (!hostOpens) {
      setEventsOpen(true)
    }
  }

  const draftRef = useRef<AppendDraft | null>(null)

  const value: SteadySession = {
    draftRef,
    workbench: capabilities?.workbench === true,
    runId,
    title,
    goal,
    status,
    summary,
    folder,
    feed,
    activity,
    progress,
    root,
    identities,
    identityOf,
    team,
    labelFor,
    openThreadId,
    threadPath: path,
    openThread,
    leaveThread,
    inspected: { threadId: selectedThreadId, seq: selectedSeq },
    selectThread: setSelectedThreadId,
    selectEvent: setSelectedSeq,
    inspect,
    artifactTypes,
    previews: capabilities?.previews ?? true,
    readOnly,
    tabs,
    openArtifact,
    panes: {
      agents: agentsOpen,
      setAgents: setAgentsOpen,
      events: eventsOpen,
      setEvents: setEventsOpen,
      artifacts: artifactsDocked,
      setArtifacts: setArtifactsChoice,
      artifactsOverlay,
      setArtifactsOverlay,
      revealArtifacts,
      palette: paletteOpen,
      setPalette: setPaletteOpen,
    },
  }

  return (
    <SteadyContext value={value}>
      <SessionLive runId={runId}>{children}</SessionLive>
    </SteadyContext>
  )
}
