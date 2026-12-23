import { ArrowDownToLine, Search, SlidersHorizontal, X } from 'lucide-react'
import type { ComponentProps, ReactNode } from 'react'

import {
  Events,
  familyColor,
  Link,
  useEvent,
  useEventFilter,
  useEvents,
  type EventRowProps,
} from '../public'
import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
  Input,
  JumpToLatest,
  PanelHeader,
  PanelTitle,
  ScrollArea,
  shortId,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '../ui'

/** Every event of the session, or of the agent being inspected. */
export function EventsPanel({
  onClose,
}: {
  /** Adds a close button to the header. */
  onClose?: () => void
}) {
  return (
    <Events.Root className="event-stream flex h-full min-h-0 flex-col">
      <PanelHeader className="gap-1.5 pr-2">
        <Title />
        <div className="relative ml-auto min-w-0 flex-1 basis-24">
          <Search
            aria-hidden
            className="text-muted-foreground pointer-events-none absolute top-1/2 left-2 size-3 -translate-y-1/2"
          />
          <Events.Search render={<Input className="h-7 w-full rounded-md pl-7 text-xs" />} />
        </div>
        <FilterMenu />
        <Events.Follow
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              className="aria-pressed:bg-accent aria-pressed:text-foreground"
            />
          }
        >
          <ArrowDownToLine />
        </Events.Follow>
        {onClose ? (
          <Button variant="ghost" size="icon-sm" aria-label="Close Event history" onClick={onClose}>
            <X />
          </Button>
        ) : null}
      </PanelHeader>
      <Events.Scope className="flex h-8 shrink-0 items-center gap-2 border-b px-3 text-[11px]">
        {({ threadId, label }) => (
          <>
            <span className="text-muted-foreground">Thread</span>
            <span className="bg-accent text-foreground inline-flex h-5 min-w-0 items-center gap-1 rounded-sm pr-0.5 pl-1.5">
              <span className="truncate" title={threadId}>
                {label}
              </span>
              <Events.Everyone className="text-muted-foreground hover:text-foreground hover:bg-background/60 flex size-4 items-center justify-center rounded-sm transition-colors">
                <X className="size-3" />
              </Events.Everyone>
            </span>
          </>
        )}
      </Events.Scope>
      <div className="flex min-h-0 flex-1 flex-row">
        <Events.Rows row={EventRow} className="min-h-24" itemClassName="px-1.5" empty={drawEmpty}>
          <Events.Latest
            render={(props, { arrived }) => <JumpToLatest {...props} arrived={arrived} />}
          />
        </Events.Rows>
        <EventDetail className="h-full w-[46%] min-w-72 border-t-0 border-l" />
      </div>
    </Events.Root>
  )
}

function drawEmpty({ filtered }: { readonly filtered: boolean }) {
  return (
    <p className="text-muted-foreground p-6 text-center text-xs">
      {filtered ? 'No events match these filters.' : 'Waiting for events…'}
    </p>
  )
}

function Title() {
  const { events, total } = useEvents()

  return (
    <PanelTitle meta={events.length === total ? total : `${events.length}/${total}`}>
      Event history
    </PanelTitle>
  )
}

/** Which events are listed, in a menu that stays open while they are chosen. */
function FilterMenu() {
  const { families, toggleFamily, deltas, setDeltas, hidden } = useEventFilter()

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className="relative"
          aria-label="Filter event families"
        >
          <SlidersHorizontal />
          {hidden > 0 ? (
            <span className="bg-foreground text-background absolute top-0.5 right-0.5 flex size-3.5 items-center justify-center rounded-full font-mono text-[8px]">
              {hidden}
            </span>
          ) : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Event families</DropdownMenuLabel>
        {families.map(({ family, shown }) => (
          <DropdownMenuCheckboxItem
            key={family}
            checked={shown}
            onCheckedChange={() => toggleFamily(family)}
            onSelect={(event) => event.preventDefault()}
            className="font-mono"
          >
            <span
              aria-hidden
              className="size-1.5 rounded-full"
              style={{ backgroundColor: familyColor(family) }}
            />
            {family}
          </DropdownMenuCheckboxItem>
        ))}
        <DropdownMenuLabel>Live</DropdownMenuLabel>
        <DropdownMenuCheckboxItem
          checked={deltas}
          onCheckedChange={(checked) => setDeltas(checked)}
          onSelect={(event) => event.preventDefault()}
        >
          Ephemeral text deltas
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Which optional columns a row shows. Leave it out for the default set. */
export interface EventRowColumns {
  readonly seq: boolean
  readonly time: boolean
  readonly session: boolean
  readonly detail: boolean
}

/** An event as a line of `Events.Rows`, in a session or in a log of many. */
export function EventRow({
  event,
  runLabel,
  runId,
  columns,
}: EventRowProps & {
  /** What the event's session or run is called, for a log of many. */
  runLabel?: string
  /** The session to open from there. Left out, its name is only a name. */
  runId?: string
  /** Explicit column choices. Without them the time column follows the container's width. */
  columns?: EventRowColumns
}) {
  const shows = columns ?? { seq: true, time: true, session: true, detail: true }

  return (
    <Events.Row event={event} render={<EventLine />}>
      <FamilyDot />
      {shows.seq ? (
        <Events.Seq className="text-muted-foreground w-7 shrink-0 text-right tabular-nums" />
      ) : null}
      {shows.time ? (
        <Events.Time
          className={cn(
            'text-muted-foreground/60 w-14 shrink-0 text-right tabular-nums',
            columns === undefined && 'event-offset',
          )}
        />
      ) : null}
      {shows.session ? <RunName event={event} runId={runId} label={runLabel} /> : null}
      <Events.Summary className="min-w-0 flex-1 truncate whitespace-nowrap">
        {({ title, detail }) => (
          <>
            <span className="text-foreground">{title}</span>
            {shows.detail && detail !== undefined ? (
              <span className="text-muted-foreground ml-1.5">{detail}</span>
            ) : null}
          </>
        )}
      </Events.Summary>
      <Events.Agent className="event-thread text-muted-foreground/70 max-w-24 shrink-0 truncate font-sans" />
    </Events.Row>
  )
}

/** The whole line is the button that opens the event. */
function EventLine(props: ComponentProps<typeof Events.Item>) {
  const { event, selected } = useEvent()

  return (
    <Events.Item
      {...props}
      className={cn(
        'flex h-[26px] w-full items-center gap-2 rounded-sm px-1.5 text-left font-mono text-[11px] transition-colors duration-100',
        selected ? 'bg-accent' : 'hover:bg-accent/40',
        event.ephemeral === true && 'opacity-50',
      )}
    />
  )
}

function FamilyDot({ hidden }: { hidden?: boolean }) {
  return (
    <Events.Family
      aria-hidden={hidden}
      className="size-1.5 shrink-0 rounded-full"
      style={{ backgroundColor: familyColor(useEvent().family) }}
    >
      {null}
    </Events.Family>
  )
}

function RunName({
  event,
  runId,
  label,
}: EventRowProps & { runId: string | undefined; label: string | undefined }) {
  if (runId === undefined) {
    return label === undefined ? null : (
      <span className="text-muted-foreground/70 max-w-28 shrink-0 truncate font-sans">{label}</span>
    )
  }

  return (
    <Link
      to={{ page: 'session', sessionId: runId, thread: event.threadId ?? undefined }}
      onClick={(click) => click.stopPropagation()}
      className="text-muted-foreground hover:text-foreground max-w-28 shrink-0 truncate font-sans underline-offset-2 hover:underline"
      title={runId}
    >
      {label ?? shortId(runId)}
    </Link>
  )
}

/** The picked event's details, under the list or, given the `className` for it, beside it. */
export function EventDetail({ className }: { className?: string }) {
  return (
    <Events.Detail
      className={cn('bg-sidebar flex h-[46%] min-h-44 shrink-0 flex-col border-t', className)}
    >
      <Tabs defaultValue="payload" className="min-h-0 flex-1 gap-0">
        <div className="flex h-10 shrink-0 items-center gap-2 pr-2 pl-3">
          <FamilyDot hidden />
          <EventNumber />
          <Events.Type className="min-w-0 flex-1 truncate font-mono text-xs" />
          <TabsList>
            <TabsTrigger value="payload">Payload</TabsTrigger>
            <TabsTrigger value="envelope">Envelope</TabsTrigger>
          </TabsList>
          <Events.CloseDetail render={<Button variant="ghost" size="icon-sm" />}>
            <X />
          </Events.CloseDetail>
        </div>
        <Whose />
        <Pane value="payload">
          <Events.Payload />
        </Pane>
        <Pane value="envelope">
          <Events.Envelope />
        </Pane>
      </Tabs>
    </Events.Detail>
  )
}

function EventNumber() {
  return (
    <Events.Seq className="text-muted-foreground font-mono text-[11px] tabular-nums">
      #{useEvent().event.seq}
    </Events.Seq>
  )
}

function Whose() {
  return useEvent().agent === undefined ? null : (
    <p className="text-muted-foreground -mt-1 truncate px-3 pb-1.5 text-[11px]">
      on <Events.Agent className="text-foreground" />
    </p>
  )
}

function Pane({ value, children }: { value: string; children: ReactNode }) {
  return (
    <TabsContent value={value} className="min-h-0">
      <ScrollArea className="h-full">
        <div className="px-3 pt-1 pb-3">{children}</div>
      </ScrollArea>
    </TabsContent>
  )
}
