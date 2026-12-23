import { ChevronRight, Cog, Layers, LoaderCircle, Square, Users, X } from 'lucide-react'

import { Agents, useAgent, useAgents, useSteadySession, type AgentRowProps } from '../public'
import { Button, cn, PanelHeader, PanelTitle, ScrollArea, StatusDot } from '../ui'

/** How far each level is set in from the one above it, in pixels. */
const INDENT = 14

/**
 * The session's agents, as a tree. Picking one opens its timeline; event history, when it is
 * open, follows along.
 */
export function AgentsPanel({
  onClose,
  onPick,
}: {
  /** Lets a compact layout close its agent picker when a timeline opens. */
  onPick?: () => void
  /** Adds a close button to the header. */
  onClose?: () => void
}) {
  return (
    <Agents.Root onPick={onPick} className="bg-sidebar flex h-full min-h-0 flex-col">
      <PanelHeader className="pr-2">
        <Users className="text-muted-foreground size-3.5" />
        <Title />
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
      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col gap-px p-2">
          <Everyone />
          <Agents.Rows
            row={AgentRow}
            empty={<p className="text-muted-foreground px-2 py-3 text-xs">Waiting for threads…</p>}
          />
          <Agents.System
            className="text-muted-foreground hover:bg-accent/50 hover:text-foreground relative flex h-8 w-full items-center rounded-md pr-2 text-left text-xs transition-colors duration-100"
            style={{ paddingLeft: 4 + INDENT }}
          >
            {({ count, open }) => (
              <>
                <Guides depth={1} />
                <span className="flex size-4 shrink-0 items-center justify-center">
                  <Chevron open={open} />
                </span>
                <span className="flex min-w-0 items-center gap-2 pl-1">
                  <Cog className="size-3.5 shrink-0" />
                  <span className="truncate font-medium">System</span>
                </span>
                <span className="ml-auto shrink-0 font-mono text-[10px] tabular-nums">{count}</span>
              </>
            )}
          </Agents.System>
          <Agents.Rows system row={AgentRow} />
        </div>
      </ScrollArea>
    </Agents.Root>
  )
}

function Title() {
  const { count } = useAgents()

  return <PanelTitle meta={count > 0 ? count : undefined}>Agents</PanelTitle>
}

/** How many events each thread has is only useful beside the event history. */
function useCountsShown(): boolean {
  return useSteadySession().panes.events
}

function Everyone() {
  const { selectedThreadId } = useAgents()

  return (
    <Agents.All
      className={cn(
        'flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs transition-colors duration-100',
        selectedThreadId === undefined
          ? 'bg-accent text-foreground'
          : 'text-muted-foreground hover:bg-accent/50',
      )}
    >
      <Layers className="size-3.5 shrink-0" />
      <span>All threads</span>
      {useCountsShown() ? (
        <Agents.EventCount className="text-muted-foreground ml-auto font-mono text-[10px] tabular-nums" />
      ) : null}
    </Agents.All>
  )
}

/** The lines that lead down to a row from those it is under. */
function Guides({ depth }: { depth: number }) {
  return Array.from({ length: depth }, (_, level) => (
    <span
      key={level}
      aria-hidden
      className="bg-border absolute inset-y-0 w-px"
      style={{ left: 12 + level * INDENT }}
    />
  ))
}

function Chevron({ open }: { open: boolean }) {
  return (
    <ChevronRight
      className={cn('ease-snappy size-3 transition-transform duration-150', open && 'rotate-90')}
    />
  )
}

function AgentRow({ agent }: AgentRowProps) {
  const depth = agent.level - 1

  return (
    <Agents.Row
      agent={agent}
      className={cn(
        'group/row relative flex h-8 items-center rounded-md pr-2 text-xs transition-colors duration-100',
        agent.selected ? 'bg-accent text-foreground' : 'hover:bg-accent/50',
      )}
      style={{ paddingLeft: 4 + depth * INDENT }}
    >
      <Guides depth={depth} />
      {agent.expandable ? (
        <Agents.Toggle className="text-muted-foreground hover:text-foreground hover:bg-background/40 flex size-4 shrink-0 items-center justify-center rounded-sm">
          <Chevron open={agent.expanded} />
        </Agents.Toggle>
      ) : (
        <span className="size-4 shrink-0" />
      )}
      <Agents.Item className="flex h-full min-w-0 flex-1 items-center gap-2 pl-1 text-left">
        <Agents.Icon className={cn('size-3.5 shrink-0', agent.role.tone)} />
        <Agents.Name className="min-w-0 truncate font-medium" />
        <StatusDot status={agent.activity} className="ml-0.5" />
        <EventCount />
      </Agents.Item>
      <Stop />
    </Agents.Row>
  )
}

function EventCount() {
  const { stoppable, stopping } = useAgent()

  return useCountsShown() ? (
    <Agents.EventCount
      className={cn(
        'text-muted-foreground ml-auto shrink-0 font-mono text-[10px] tabular-nums',
        // The stop button takes the count's place while the row is hovered or focused.
        stoppable && 'group-focus-within/row:invisible group-hover/row:invisible',
        stopping && 'invisible',
      )}
    />
  ) : null
}

function Stop() {
  const { stopping, stopError } = useAgent()

  return (
    <Agents.Stop
      className={cn(
        'hover:bg-destructive/15 hover:text-destructive focus-visible:ring-ring/50 absolute right-1.5 flex size-5 items-center justify-center rounded-sm outline-none focus-visible:ring-2',
        stopError === undefined ? 'text-muted-foreground' : 'text-destructive',
        stopping
          ? 'opacity-100'
          : 'opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100',
      )}
    >
      {stopping ? (
        <LoaderCircle className="size-3 animate-spin" />
      ) : (
        <Square className="size-2.5 fill-current" />
      )}
    </Agents.Stop>
  )
}
