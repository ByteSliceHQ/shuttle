import { useMutation } from '@tanstack/react-query'
import { Copy, Users, X } from 'lucide-react'
import { useCallback, useMemo, type ReactNode } from 'react'

import { useProjection, useRunStore } from '@swirls/looms/react'

import { CommandPalette, type Command } from '../../components/command-palette'
import { Button } from '../../components/ui/button'
import { PanelHeader, PanelTitle } from '../../components/ui/panel'
import { useApi, useTenant } from '../../shuttle'
import { ArtifactPane } from '../artifacts/artifact-pane'
import { launchableArtifactTypes, servesPreviews } from '../artifacts/artifact-types'
import { worktreeRevision } from '../artifacts/worktree-revision'
import { EventStream } from '../events/event-stream'
import type { PreviewSend } from '../preview/preview-context'
import { AgentTree } from './agent-tree'
import { Composer, type ComposerMessage } from './composer'
import { Conversation, type WithdrawMessage } from './conversation'
import { useSession, useSteadySession, useStreamingTurns } from './session'
import { SessionContextButtons } from './session-context'
import { SessionRepos } from './session-repos'

/**
 * The session's agents, as a tree. Picking one opens its timeline; event history, when it is
 * open, follows along.
 */
export function SessionAgents({
  onClose,
  onPick,
}: {
  /** Lets a compact layout close its agent picker when a timeline opens. */
  onPick?: () => void
  /** Adds a close button to the header. */
  onClose?: () => void
}) {
  const session = useSession()

  return (
    <aside aria-label="Agents" className="bg-sidebar flex h-full min-h-0 flex-col">
      <PanelHeader className="pr-2">
        <Users className="text-muted-foreground size-3.5" />
        <PanelTitle meta={session.identities.size > 0 ? session.identities.size : undefined}>
          Agents
        </PanelTitle>
        {onClose ? (
          <Button
            variant="ghost"
            size="icon-sm"
            className="ml-auto"
            aria-label="Close agents"
            onClick={onClose}
          >
            <X />
          </Button>
        ) : null}
      </PanelHeader>
      <AgentTree
        root={session.root}
        activityState={session.activity}
        identities={session.identities}
        eventCounts={session.eventCounts}
        totalEventCount={session.events.length}
        selectedThreadId={session.openThreadId ?? session.inspected.threadId}
        showCounts={session.panes.events}
        onSelect={(threadId) => {
          session.selectThread(threadId)
          session.selectEvent(undefined)
          session.openThread(threadId)
          onPick?.()
        }}
        stopIn={session.readOnly ? undefined : session.runId}
      />
    </aside>
  )
}

/** The conversation: the session's top level, or the open agent's own timeline. */
export function SessionConversation() {
  const session = useSteadySession()
  const streaming = useStreamingTurns()
  const api = useApi()
  const { mutate: withdraw } = useMutation(api.sessions.withdraw.mutationOptions())
  const { runId, draftRef } = session

  // Edit puts the message back in the box at once, to be changed while it is taken back.
  const onWithdraw = useCallback<WithdrawMessage>(
    (item, edit) => {
      withdraw({ id: runId, messageId: item.messageId })

      if (edit) {
        draftRef?.current?.(item.text)
      }
    },
    [draftRef, runId, withdraw],
  )

  return (
    <Conversation
      runId={session.runId}
      feed={session.feed}
      activity={session.activity}
      streaming={streaming}
      identities={session.identities}
      team={session.team}
      onInspect={session.inspect}
      onOpenArtifact={session.openArtifact}
      previews={servesPreviews(session.artifactTypes, session.previews)}
      opened={session.progress.previews}
      root={session.root}
      openThreadId={session.openThreadId}
      onOpenThread={session.openThread}
      onWithdraw={onWithdraw}
      readOnly={session.readOnly}
    />
  )
}

/** The message box. Messages go to the open agent while one is, unless the sender picks. */
export function SessionComposer({
  context,
  send,
  disabled,
  stop: offersStop = true,
}: {
  /**
   * What the session works from, shown under the box on the left. Left out, it is the
   * repositories the session started with and the brief. `null` shows nothing there.
   */
  context?: ReactNode
  /**
   * Sends a message in place of the session's own `say`, for a host whose messages reach the
   * session through something of its own (a thread that carries a stopped session on, say). The
   * box, its files and its `@` picks stay Shuttle's. See `ComposerMessage`.
   */
  send?: (message: ComposerMessage) => Promise<void>
  /**
   * Whether the box takes a message. Left out, it does until the session's run has ended. A
   * host that carries an ended session on through `send` says `false`.
   */
  disabled?: boolean
  /**
   * Whether the box shows a stop button while an agent is in the middle of a turn. Left out, it
   * does. `false` is for a page that stops the session some other way.
   */
  stop?: boolean
}) {
  const session = useSteadySession()
  const { folder, runId } = session
  const api = useApi()
  const me = useTenant().user.id
  const { mutateAsync: stopTurn } = useMutation(api.sessions.stop.mutationOptions())

  // What the reader sent here before, for bringing one back with the arrow keys.
  const history = useMemo(
    () =>
      session.feed.items.flatMap((item) =>
        item.kind === 'user' &&
        item.text !== '' &&
        (item.author === undefined || item.author.id === me)
          ? [item.text]
          : [],
      ),
    [session.feed.items, me],
  )

  // The agent whose turn a stop ends: the one whose timeline is open, else the one the
  // session's messages go to.
  const stopThreadId = session.openThreadId ?? session.activity.leadThreadId ?? undefined

  const stop = useCallback(async () => {
    if (stopThreadId !== undefined) {
      await stopTurn({ id: runId, threadId: stopThreadId })
    }
  }, [runId, stopThreadId, stopTurn])

  // A session that is only watched has nothing to say to it. The box also tells the session
  // which model this browser prefers when it shows, which a watcher must not.
  if (session.readOnly) {
    return null
  }

  return (
    <Composer
      draftRef={session.draftRef}
      runId={session.runId}
      identities={session.identities}
      team={session.team}
      disabled={disabled ?? session.summary.finished}
      send={send}
      targetThreadId={session.openThreadId}
      history={history}
      working={session.activity.activity === 'working' && stopThreadId !== undefined}
      onStop={offersStop ? stop : undefined}
      context={
        context === undefined ? (
          <>
            <SessionRepos repos={session.feed.repos} folder={folder} align="start" />
            <SessionContextButtons feed={session.feed} />
          </>
        ) : (
          context
        )
      }
    />
  )
}

/** The artifacts pane: a tab for each thing open beside the session, drawn by its type. */
export function SessionArtifacts() {
  const session = useSteadySession()
  const revision = useProjection(useRunStore(session.runId), worktreeRevision)
  const { draftRef } = session
  const { setArtifactsOverlay } = session.panes

  // What is marked on a page goes to the message box, which the overlay would be covering.
  const send = useCallback<PreviewSend>(
    (text, image) => {
      if (draftRef?.current?.(text, { image }) !== true) {
        return false
      }

      setArtifactsOverlay(false)
      return true
    },
    [draftRef, setArtifactsOverlay],
  )

  return (
    <ArtifactPane
      runId={session.runId}
      folderId={session.folder?.folderId}
      revision={revision}
      media={session.feed.media}
      identities={session.identities}
      controller={session.tabs}
      readOnly={session.readOnly}
      onReveal={session.panes.revealArtifacts}
      types={session.artifactTypes}
      send={send}
      open={session.openArtifact}
    />
  )
}

/** Every event of the session, or of the agent being inspected. */
export function SessionEvents({
  onClose,
}: {
  /** Adds a close button to the header. */
  onClose?: () => void
}) {
  const session = useSession()
  const { threadId, seq } = session.inspected

  return (
    <EventStream
      events={session.events}
      startedAt={session.summary.startedAt}
      threadId={threadId}
      threadLabel={session.labelFor(threadId ?? null)}
      labelFor={session.labelFor}
      onClearThread={() => session.selectThread(undefined)}
      selectedSeq={seq}
      onSelectSeq={session.selectEvent}
      title="Event history"
      split
      onClose={onClose}
    />
  )
}

/**
 * The session's command palette: everything the default view keeps out of sight, findable by
 * name. It lists a command for each artifact type that can be opened by hand, after any the
 * arrangement adds for its own panes.
 */
export function SessionPalette({ commands = [] }: { commands?: readonly Command[] }) {
  const session = useSteadySession()

  const all: Command[] = [
    ...commands,
    ...launchableArtifactTypes(session.artifactTypes).map((type) => ({
      id: type.kind,
      label: `Open ${type.label.toLowerCase()}`,
      icon: type.icon,
      keywords: type.launcher?.keywords,
      run: () => session.openArtifact(type.kind),
    })),
    {
      id: 'copy-run-id',
      label: 'Copy run ID',
      icon: <Copy />,
      keywords: 'session identifier',
      run: () => void navigator.clipboard.writeText(session.runId),
    },
  ]

  return (
    <CommandPalette
      open={session.panes.palette}
      onOpenChange={session.panes.setPalette}
      commands={all}
    />
  )
}
