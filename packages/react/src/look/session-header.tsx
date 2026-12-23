import {
  ArrowLeft,
  Check,
  ChevronRight,
  Copy,
  Folder as FolderIcon,
  GitPullRequest,
  PanelBottom,
  Search,
} from 'lucide-react'
import { Fragment, type ReactNode } from 'react'

import { Header, useSessionPulls, useSteadySession, type TrailStep } from '../public'
import {
  Button,
  cn,
  Kbd,
  shortId,
  statusClass,
  StatusDot,
  statusLabel,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '../ui'
import { EVENTS_SHORTCUT, PALETTE_SHORTCUT, shortcutLabel, type PaneShortcut } from './shortcuts'

/** A header button that shows or hides one of the session's panes, with its shortcut on hover. */
export function PaneToggle({
  label,
  shortcut,
  open,
  onToggle,
  align = 'end',
  children,
}: {
  label: string
  /** The keys that do the same, shown beside what the button does. Left out, none are. */
  shortcut?: Pick<PaneShortcut, 'key' | 'shift'>
  open: boolean
  onToggle: () => void
  align?: 'start' | 'end'
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          aria-pressed={open}
          onClick={onToggle}
          className="aria-pressed:bg-accent aria-pressed:text-foreground"
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" align={align}>
        <span className="inline-flex items-center gap-1.5">
          {open ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          {shortcut ? <Kbd>{shortcutLabel(shortcut)}</Kbd> : null}
        </span>
      </TooltipContent>
    </Tooltip>
  )
}

/** What the session is doing, as a pill that opens the agents where there is room for them. */
function StatusPill({ onShowAgents }: { onShowAgents?: () => void }) {
  const { status } = useSteadySession()
  const label = statusLabel(status)

  const className = cn(
    'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2 text-[11.5px] font-medium whitespace-nowrap',
    statusClass(status),
    onShowAgents &&
      'ease-snappy transition-[background-color,transform] duration-150 outline-none hover:bg-current/10 focus-visible:bg-current/10 active:scale-[0.97]',
  )

  const body = (
    <>
      <StatusDot status={status} />
      <span className="hidden @md:inline">{label}</span>
    </>
  )

  return onShowAgents ? (
    <Header.Status
      render={<button type="button" onClick={onShowAgents} />}
      aria-label={`${label}. Show agents`}
      title={`${label}. Show agents`}
      className={className}
    >
      {body}
    </Header.Status>
  ) : (
    <Header.Status className={className}>{body}</Header.Status>
  )
}

/** Silent while live; only a degraded connection earns header space. */
function ConnectionNote() {
  const refused = useSteadySession().summary.connection === 'unauthorized'

  return (
    <Header.Connection
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 px-1 text-[11px]',
        refused ? 'text-status-failed' : 'text-status-waiting',
      )}
    >
      {({ label }) => (
        <>
          <span
            className={cn(
              'size-1.5 rounded-full',
              refused ? 'bg-status-failed' : 'bg-status-waiting animate-pulse',
            )}
          />
          <span className="hidden @md:inline">{label}</span>
        </>
      )}
    </Header.Connection>
  )
}

/** The way back out of an agent's timeline. The steps between go first as the bar narrows. */
function Trail({ steps }: { steps: readonly TrailStep[] }) {
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Header.Leave render={<Button variant="ghost" size="icon-sm" />}>
            <ArrowLeft />
          </Header.Leave>
        </TooltipTrigger>
        <TooltipContent side="bottom" align="start">
          <span className="inline-flex items-center gap-1.5">
            Back <Kbd>Esc</Kbd>
          </span>
        </TooltipContent>
      </Tooltip>
      {steps.map((step, index) => (
        <Fragment key={step.threadId ?? ''}>
          {index > 0 ? (
            <ChevronRight
              aria-hidden
              className={cn(
                'text-muted-foreground/60 size-3 shrink-0',
                // The first separator follows the title, which is hidden where space is short.
                index === 1 && 'hidden @lg:block',
                !step.current && index > 1 && 'hidden @2xl:block',
              )}
            />
          ) : null}
          {step.current ? (
            <h1 className="min-w-0 truncate text-[13px] font-medium">{step.label}</h1>
          ) : (
            <Header.Step
              step={step}
              title={index === 0 ? step.label : undefined}
              dir={index === 0 ? 'auto' : undefined}
              className={cn(
                'text-muted-foreground hover:text-foreground min-w-0 truncate text-[13px] transition-colors duration-100',
                index === 0 ? 'hidden max-w-48 shrink @lg:block' : 'hidden shrink-0 @2xl:block',
              )}
            />
          )}
        </Fragment>
      ))}
    </>
  )
}

/** The rest of what a session offers. An arrangement leaves out what it has no pane or keys for. */
export function MoreActions({
  events = true,
  shortcuts = true,
}: {
  /** Whether the arrangement has event history to show. */
  events?: boolean
  /** Whether it answers to the keys, and so shows them. */
  shortcuts?: boolean
}) {
  const { runId, panes } = useSteadySession()

  const keys = (shortcut: Pick<PaneShortcut, 'key' | 'shift'>) =>
    shortcuts ? <Kbd className="ml-auto">{shortcutLabel(shortcut)}</Kbd> : null

  return (
    <Header.Menu>
      <Header.OpenCommands>
        <Search />
        Commands
        {keys(PALETTE_SHORTCUT)}
      </Header.OpenCommands>
      {events ? (
        <Header.ToggleEvents>
          <PanelBottom />
          {panes.events ? 'Hide event history' : 'Show event history'}
          {keys(EVENTS_SHORTCUT)}
        </Header.ToggleEvents>
      ) : null}
      <Header.CopyId>
        {({ copied }) => (
          <>
            {copied ? <Check className="text-status-completed" /> : <Copy />}
            {copied ? 'Copied' : 'Copy run ID'}
            <span className="text-muted-foreground ml-auto font-mono text-[10px]">
              {shortId(runId)}
            </span>
          </>
        )}
      </Header.CopyId>
    </Header.Menu>
  )
}

/**
 * The session's name and what it produced, at the top of the conversation. It has no border
 * and shares the panel header height (and the app sidebar's top bar), so it reads as part of
 * the conversation and lines up with the panes beside it.
 */
export function SessionHeader({
  leading,
  trailing,
  menu = <MoreActions />,
  onShowAgents,
}: {
  /** Sits before the title, such as the control that brings back a closed agents pane. */
  leading?: ReactNode
  /** Sits at the far end, such as the control that shows or hides the artifacts pane. */
  trailing?: ReactNode
  /** Stands in the place of Shuttle's own menu: a `Header.Menu` with other items, or `null`. */
  menu?: ReactNode
  /** Makes the status a button that shows the agents, where the arrangement has room for them. */
  onShowAgents?: () => void
}) {
  const { folder } = useSteadySession()
  const { reviewed } = useSessionPulls()

  // The title only ever truncates, so its length never moves the controls. As the bar narrows
  // the folder goes first, then the status and connection labels, then all but one avatar. The
  // title, the menu and the artifacts toggle stay to the end.
  return (
    <Header.Root className="@container grid h-12 shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-2">
      <div className="flex min-w-0 items-center gap-1.5">
        {leading}
        <div className="flex min-w-0 items-center gap-1.5 pl-1">
          <Header.Folder className="text-muted-foreground hover:text-foreground hidden max-w-24 shrink-0 items-center gap-1.5 text-[12px] transition-colors duration-100 @xl:inline-flex @4xl:max-w-40">
            <FolderIcon className="size-3.5 shrink-0" />
            <span className="truncate" dir="auto">
              {folder?.name}
            </span>
          </Header.Folder>
          {folder ? (
            <span aria-hidden className="text-muted-foreground/50 hidden text-[12px] @xl:inline">
              /
            </span>
          ) : null}
          <Header.Title className="min-w-0 truncate text-[13px] font-medium" />
          <Header.Trail className="flex min-w-0 items-center gap-1">
            {(steps) => <Trail steps={steps} />}
          </Header.Trail>
        </div>
      </div>
      <div className="flex items-center gap-0.5">
        <Header.Reviewed className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 inline-flex max-w-52 shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] transition-colors duration-100 outline-none focus-visible:ring-2">
          <GitPullRequest className="size-3 shrink-0" />
          <span className="min-w-0 truncate">
            Reviewing <span className="font-mono">#{reviewed?.number}</span>
          </span>
        </Header.Reviewed>
        <Header.Pulls />
        <Header.Permissions />
        <Header.Worktree />
        <Header.Publish />
        <ConnectionNote />
        <StatusPill onShowAgents={onShowAgents} />
        <Header.Place />
        <Header.Share />
        {menu}
        {trailing}
      </div>
    </Header.Root>
  )
}
