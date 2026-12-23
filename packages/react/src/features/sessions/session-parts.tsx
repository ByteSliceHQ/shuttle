import { Copy, Users, X } from 'lucide-react'
import { useCallback } from 'react'

import { useProjection, useRunStore } from '@swirls/looms/react'

import { CommandPalette, type Command } from '../../components/command-palette'
import { Button } from '../../components/ui/button'
import { PanelHeader, PanelTitle } from '../../components/ui/panel'
import { ArtifactPane } from '../artifacts/artifact-pane'
import { launchableArtifactTypes } from '../artifacts/artifact-types'
import { worktreeRevision } from '../artifacts/worktree-revision'
import { EventStream } from '../events/event-stream'
import type { PreviewSend } from '../preview/preview-context'
import { AgentTree } from './agent-tree'
import { useSession, useSteadySession } from './session'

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
