import { useContext, useEffect, useState, type ReactNode } from 'react'

import type { LoomsConnectionStatus } from '@swirls/looms/react'

import { statusLabel } from '../components/status'
import { DropdownMenuItem } from '../components/ui/dropdown-menu'
import { OpenPullRequestButton } from '../features/sessions/open-pull-request'
import { useSteadySession } from '../features/sessions/session'
import { InSessionMenu, SessionMenu } from '../features/sessions/session-menu'
import { SessionPermissions } from '../features/sessions/session-permissions'
import { SessionPlace } from '../features/sessions/session-place'
import { SessionPrPills } from '../features/sessions/session-pr-pills'
import { useSessionPulls } from '../features/sessions/session-pulls'
import { SessionShare } from '../features/sessions/session-share'
import { SessionWorktree } from '../features/sessions/session-worktree'
import { Link, useNavigate } from '../shuttle'
import { drawChildren, type PartChildren } from './children'
import { mergeProps, useRender, type PartProps } from './part'
import type { TriggerProps } from './trigger'

function HeaderRoot({ render, ...props }: PartProps<'header'>) {
  return useRender({ defaultTagName: 'header', render, props })
}

/** A link to the folder the session is in. Nothing where the host keeps no folders. */
function HeaderFolder({ render, ...props }: PartProps<'a'>) {
  const { folder } = useSteadySession()
  const navigate = useNavigate()
  const to = { page: 'folder', folderId: folder?.folderId ?? '' } as const

  return useRender({
    enabled: folder !== undefined,
    render: render ?? <Link to={to} />,
    props: mergeProps<'a'>(
      {
        title: folder?.name,
        children: folder?.name,
        // The host's own element does not know where the folder is, so pressing it goes there.
        onClick: render === undefined ? undefined : () => navigate(to),
      },
      props,
    ),
  })
}

/** The session's name. Nothing inside an agent's timeline, where `Header.Trail` says it. */
function HeaderTitle({ render, ...props }: PartProps<'h1'>) {
  const { title, threadPath } = useSteadySession()

  return useRender({
    enabled: threadPath.length === 0,
    defaultTagName: 'h1',
    render,
    props: mergeProps<'h1'>({ dir: 'auto', title, children: title }, props),
  })
}

/** One level on the way from the session to the open timeline. */
export interface TrailStep {
  /** The agent whose timeline it is. Undefined for the session itself. */
  readonly threadId: string | undefined
  readonly label: string
  /** Whether it is the timeline that is open. It goes nowhere, so it is only a name. */
  readonly current: boolean
}

/**
 * Where the open timeline sits: the session, the agents above it, then the agent itself. Nothing
 * at the session's top level. Give it a function to draw the steps yourself.
 */
function HeaderTrail({
  render,
  children,
  ...props
}: Omit<PartProps<'nav'>, 'children'> & {
  children?: PartChildren<readonly TrailStep[]>
}) {
  const { title, threadPath, labelFor } = useSteadySession()

  const steps: readonly TrailStep[] = [
    { threadId: undefined, label: title, current: false },
    ...threadPath.map((threadId, index) => ({
      threadId,
      label: labelFor(threadId) ?? 'Agent',
      current: index === threadPath.length - 1,
    })),
  ]

  return useRender({
    enabled: threadPath.length > 0,
    defaultTagName: 'nav',
    render,
    props: mergeProps<'nav'>(
      {
        'aria-label': 'Open thread',
        children: drawChildren(children, steps, <PlainTrail steps={steps} />),
      },
      props,
    ),
  })
}

function PlainTrail({ steps }: { steps: readonly TrailStep[] }) {
  return (
    <>
      <HeaderLeave />
      {steps.map((step) =>
        step.current ? (
          <h1 key={step.threadId}>{step.label}</h1>
        ) : (
          <HeaderStep key={step.threadId ?? ''} step={step} />
        ),
      )}
    </>
  )
}

/** Goes back to one step of the trail. Nothing for the current one: draw its `label`. */
function HeaderStep({ step, render, ...props }: PartProps<'button'> & { step: TrailStep }) {
  const { openThread } = useSteadySession()

  return useRender({
    enabled: !step.current,
    defaultTagName: 'button',
    render,
    props: mergeProps<'button'>(
      { type: 'button', children: step.label, onClick: () => openThread(step.threadId) },
      props,
    ),
  })
}

/** Goes up one level from the open timeline. Nothing at the top. */
function HeaderLeave({ render, ...props }: PartProps<'button'>) {
  const { threadPath, leaveThread } = useSteadySession()

  return useRender({
    enabled: threadPath.length > 0,
    defaultTagName: 'button',
    render,
    props: mergeProps<'button'>(
      { type: 'button', 'aria-label': 'Back', children: 'Back', onClick: leaveThread },
      props,
    ),
  })
}

/**
 * What the session is doing. Nothing while it is idle: that is the resting state, and there is
 * nothing to report.
 */
function HeaderStatus({ render, ...props }: PartProps<'span', { status: string }>) {
  const { status } = useSteadySession()

  return useRender({
    enabled: status !== 'idle',
    defaultTagName: 'span',
    render,
    state: { status },
    props: mergeProps<'span'>({ title: statusLabel(status), children: statusLabel(status) }, props),
  })
}

interface ConnectionWords {
  readonly label: string
  readonly detail: string
}

/** What to say of a connection that is not live, in a word and in a sentence. */
function connectionWords(connection: LoomsConnectionStatus): ConnectionWords {
  switch (connection) {
    case 'live':
      return { label: 'Live', detail: 'Live' }
    case 'connecting':
      return { label: 'Connecting', detail: 'Connecting' }
    case 'reconnecting':
      return { label: 'Reconnecting', detail: 'Reconnecting' }

    // The host refused this session's log, so the page stopped following it until it is opened again.
    case 'unauthorized':
      return {
        label: 'Signed out',
        detail: 'Signed out of this session. Reload to follow it again.',
      }

    default: {
      const exhaustive: never = connection
      return exhaustive
    }
  }
}

/** That the session is not being followed live. Nothing while it is. */
function HeaderConnection({
  render,
  children,
  ...props
}: Omit<PartProps<'span', { connection: LoomsConnectionStatus }>, 'children'> & {
  children?: PartChildren<{ readonly label: string }>
}) {
  const { connection } = useSteadySession().summary
  const { label, detail } = connectionWords(connection)

  return useRender({
    enabled: connection !== 'live',
    defaultTagName: 'span',
    render,
    state: { connection },
    props: mergeProps<'span'>(
      { title: detail, children: drawChildren(children, { label }, label) },
      props,
    ),
  })
}

/** A link to the pull request the session reviews. Nothing for a session that reviews none. */
function HeaderReviewed({ render, ...props }: PartProps<'a'>) {
  const { reviewed } = useSessionPulls()

  return useRender({
    enabled: reviewed !== undefined,
    defaultTagName: 'a',
    render,
    props: mergeProps<'a'>(
      reviewed === undefined
        ? {}
        : {
            href: reviewed.url,
            target: '_blank',
            rel: 'noreferrer',
            title: `Reviewing ${reviewed.fullName}#${reviewed.number}: ${reviewed.title}\n${reviewed.headRef} → ${reviewed.baseRef}`,
            children: `Reviewing #${reviewed.number}`,
          },
      props,
    ),
  })
}

/** The pull requests the session opened, in a menu. Nothing until it has opened one. */
function HeaderPulls(trigger: TriggerProps) {
  const { labelFor, inspect } = useSteadySession()
  const { opened } = useSessionPulls()

  return <SessionPrPills pulls={opened} labelFor={labelFor} onInspect={inspect} {...trigger} />
}

/** What the session's agents may do. Nothing on a backend without it, or while reviewing. */
function HeaderPermissions(trigger: TriggerProps) {
  const { workbench } = useSteadySession()
  const { reviewed } = useSessionPulls()

  return workbench === true && reviewed === undefined ? <SessionPermissions {...trigger} /> : null
}

/** The session's checkout. Nothing where the session has no files to show. */
function HeaderWorktree(trigger: TriggerProps) {
  const { artifactTypes } = useSteadySession()

  return artifactTypes.some((type) => type.kind === 'files') ? (
    <SessionWorktree {...trigger} />
  ) : null
}

/**
 * Opens a pull request of the session's work, or updates the one it has. Nothing while watching,
 * while reviewing, or without a repository to open one in.
 */
function HeaderPublish(trigger: TriggerProps) {
  const { runId, feed, status, readOnly, folder } = useSteadySession()
  const { opened, reviewed } = useSessionPulls()

  if (readOnly || reviewed !== undefined || folder === undefined || folder.repos.length === 0) {
    return null
  }

  return (
    <OpenPullRequestButton
      runId={runId}
      feed={feed}
      hasPulls={opened.length > 0 || feed.publishedBranches.length > 0}
      working={isWorking(status)}
      {...trigger}
    />
  )
}

/** Where the session runs, and a way to move it. Nothing while watching, or where it cannot move. */
function HeaderPlace(trigger: TriggerProps) {
  const { runId, status, readOnly } = useSteadySession()

  return readOnly ? null : <SessionPlace runId={runId} working={isWorking(status)} {...trigger} />
}

/** Who can open the session, and a way to change it. Nothing while watching. */
function HeaderShare(trigger: TriggerProps) {
  const { runId, readOnly } = useSteadySession()

  return readOnly ? null : <SessionShare runId={runId} {...trigger} />
}

function isWorking(status: string): boolean {
  return status === 'working' || status === 'running'
}

/** Opens the command palette (`Shuttle.Palette`). */
function HeaderOpenCommands({ render, ...props }: PartProps<'button'>) {
  const { panes } = useSteadySession()
  const inMenu = useContext(InSessionMenu)

  return useRender({
    render: render ?? (inMenu ? <DropdownMenuItem /> : <button type="button" />),
    props: mergeProps<'button'>(
      { children: 'Commands', onClick: () => panes.setPalette(true) },
      props,
    ),
  })
}

/** Shows or hides event history, for an arrangement that has it. */
function HeaderToggleEvents({ render, ...props }: PartProps<'button', { open: boolean }>) {
  const { panes } = useSteadySession()
  const inMenu = useContext(InSessionMenu)

  return useRender({
    render: render ?? (inMenu ? <DropdownMenuItem /> : <button type="button" />),
    state: { open: panes.events },
    props: mergeProps<'button'>(
      {
        children: panes.events ? 'Hide event history' : 'Show event history',
        onClick: () => panes.setEvents(!panes.events),
      },
      props,
    ),
  })
}

/** How long a button that copied says so. In the menu it says so until the menu closes. */
const COPIED_MS = 2000

/** Copies the session's id. */
function HeaderCopyId({
  render,
  children,
  ...props
}: Omit<PartProps<'button', { copied: boolean }>, 'children'> & {
  children?: PartChildren<{ readonly copied: boolean }>
}) {
  const { runId } = useSteadySession()
  const inMenu = useContext(InSessionMenu)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (copied && !inMenu) {
      const timer = setTimeout(() => setCopied(false), COPIED_MS)

      return () => clearTimeout(timer)
    }
  }, [copied, inMenu])

  return useRender({
    render: render ?? (inMenu ? <CopyItem /> : <button type="button" />),
    state: { copied },
    props: mergeProps<'button'>(
      {
        children: drawChildren(children, { copied }, copied ? 'Copied' : 'Copy run ID'),
        onClick: () => void navigator.clipboard.writeText(runId).then(() => setCopied(true)),
      },
      props,
    ),
  })
}

/** An item that leaves the menu open, long enough to show that it copied. */
function CopyItem(props: { children?: ReactNode }) {
  return <DropdownMenuItem onSelect={(event) => event.preventDefault()} {...props} />
}

/**
 * What stands over a session. Each part reads the session itself and draws nothing when it does
 * not apply, so a header is the ones it wants, in the order it wants them.
 */
export const Header = {
  Root: HeaderRoot,
  Folder: HeaderFolder,
  Title: HeaderTitle,
  Trail: HeaderTrail,
  Step: HeaderStep,
  Leave: HeaderLeave,
  Status: HeaderStatus,
  Connection: HeaderConnection,
  Reviewed: HeaderReviewed,
  Pulls: HeaderPulls,
  Permissions: HeaderPermissions,
  Worktree: HeaderWorktree,
  Publish: HeaderPublish,
  Place: HeaderPlace,
  Share: HeaderShare,
  Menu: SessionMenu,
  OpenCommands: HeaderOpenCommands,
  ToggleEvents: HeaderToggleEvents,
  CopyId: HeaderCopyId,
}
