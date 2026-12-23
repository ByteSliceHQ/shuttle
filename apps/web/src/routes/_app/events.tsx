import { createFileRoute } from '@tanstack/react-router'
import {
  ArrowDownToLine,
  Columns3,
  LoaderCircle,
  Pause,
  Play,
  Radio,
  Search,
  SlidersHorizontal,
} from 'lucide-react'
import {
  createContext,
  type Dispatch,
  type SetStateAction,
  useCallback,
  useContext,
  useMemo,
  useState,
} from 'react'

import {
  type EventRowColumns,
  type EventRowProps,
  Events,
  familyColor,
  type GlobalEventFrame,
  type GlobalRunKind,
  latestEventsQuery,
  type SessionEvent,
  Shuttle,
  useEventFilter,
  useEvents,
  useGlobalEvents,
  useWorkspace,
} from '@shuttle/react'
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
  shortId,
  ToggleGroup,
  ToggleGroupItem,
  useWidthBucket,
} from '@shuttle/react/ui'

export const Route = createFileRoute('/_app/events')({
  // The log opens on the most recent events, read before the page shows. The socket that
  // follows them is opened by the page and continues from the last one.
  loader: ({ context: { queryClient } }) => queryClient.query(latestEventsQuery),
  component: GlobalEventsPage,
})

const RUN_KIND_OPTIONS: readonly { readonly id: GlobalRunKind; readonly label: string }[] = [
  { id: 'session', label: 'Sessions' },
  { id: 'workspace', label: 'Workspace' },
  { id: 'playbook', label: 'Playbook' },
  { id: 'pulls', label: 'Pulls' },
]

/** Below this width the log gets a column toolbar, since every column no longer fits. */
const COMPACT_BREAKPOINTS = [640] as const

const COLUMN_OPTIONS: readonly { readonly id: keyof EventRowColumns; readonly label: string }[] = [
  { id: 'seq', label: 'Seq' },
  { id: 'time', label: 'Time' },
  { id: 'session', label: 'Session' },
  { id: 'detail', label: 'Detail' },
]

/** The session name is the widest column, so a narrow log starts without it. */
const COMPACT_COLUMNS: EventRowColumns = { seq: true, time: false, session: false, detail: true }

/** What a session is called in the log: its title, else its goal, else a short run id. */
function sessionLabel(session: { title: string; goal: string; runId: string }): string {
  if (session.title !== '') {
    return session.title
  }

  return session.goal !== '' ? session.goal : shortId(session.runId)
}

/** What a row of the log says beside its event. */
interface LogRows {
  readonly columns: EventRowColumns | undefined
  readonly frameOf: ReadonlyMap<SessionEvent, GlobalEventFrame>
  readonly sessionLabels: ReadonlyMap<string, string>
}

const LogRowsContext = createContext<LogRows>({
  columns: undefined,
  frameOf: new Map(),
  sessionLabels: new Map(),
})

function LogRow({ event }: EventRowProps) {
  const { columns, frameOf, sessionLabels } = useContext(LogRowsContext)
  const frame = frameOf.get(event)
  const runId = frame?.runKind === 'session' ? frame.runId : undefined

  return (
    <Shuttle.EventRow
      event={event}
      runId={runId}
      runLabel={runId === undefined ? frame?.runKind : (sessionLabels.get(runId) ?? shortId(runId))}
      columns={columns}
    />
  )
}

function GlobalEventsPage() {
  return <GlobalEventLog />
}

function GlobalEventLog() {
  const workspace = useWorkspace()
  const [widthRef, widthBucket] = useWidthBucket(COMPACT_BREAKPOINTS)
  const compact = widthBucket === 0
  const [compactColumns, setCompactColumns] = useState(COMPACT_COLUMNS)
  const columns = compact ? compactColumns : undefined

  const [runKinds, setRunKinds] = useState<ReadonlySet<GlobalRunKind>>(
    () => new Set(RUN_KIND_OPTIONS.map((option) => option.id)),
  )

  const [runIds, setRunIds] = useState<ReadonlySet<string>>(() => new Set())

  const serverFilter = useMemo(
    () => ({
      runKinds: [...runKinds],
      runIds: runIds.size > 0 ? [...runIds] : undefined,
    }),
    [runKinds, runIds],
  )

  // What the loader read, for the filter the page opens with. Read once: after that the log
  // is the socket's.
  const loaded = Route.useLoaderData()
  const [seed] = useState(loaded)
  const stream = useGlobalEvents(serverFilter, seed)

  const sessionLabels = useMemo(() => {
    const labels = new Map<string, string>()

    for (const session of Object.values(workspace.tree.sessions)) {
      labels.set(session.runId, sessionLabel(session))
    }

    return labels
  }, [workspace])

  const { frames } = stream
  const events = useMemo(() => frames.map((frame) => frame.event), [frames])

  const rows = useMemo<LogRows>(
    () => ({
      columns,
      frameOf: new Map(frames.map((frame) => [frame.event, frame])),
      sessionLabels,
    }),
    [columns, frames, sessionLabels],
  )

  const { frameOf } = rows

  // An event is also found by its run: the run's id, its kind, and what its session is called.
  const searchText = useCallback(
    (event: SessionEvent) => {
      const frame = frameOf.get(event)

      return frame === undefined
        ? ''
        : `${frame.runId} ${frame.runKind} ${sessionLabels.get(frame.runId) ?? ''}`
    },
    [frameOf, sessionLabels],
  )

  const statusLabel = (() => {
    switch (stream.status) {
      case 'connecting':
        return 'Connecting'
      case 'reconnecting':
        return 'Reconnecting'
      case 'paused':
        return `Paused${stream.pendingCount > 0 ? ` · ${stream.pendingCount} pending` : ''}`
      case 'error':
        return stream.error ?? 'Error'
      case 'live':
        return 'Live'

      default: {
        const exhaustive: never = stream.status
        return exhaustive
      }
    }
  })()

  const searchField = (
    <div className={cn('relative min-w-0 flex-1 basis-24', !compact && 'ml-auto')}>
      <Search
        aria-hidden
        className="text-muted-foreground pointer-events-none absolute top-1/2 left-2 size-3 -translate-y-1/2"
      />
      <Events.Search render={<Input className="h-7 w-full rounded-md pl-7 text-xs" />} />
    </div>
  )

  return (
    <Events.Root
      events={events}
      searchText={searchText}
      render={<div ref={widthRef} />}
      className="flex h-full min-h-0 flex-col"
    >
      <PanelHeader className="gap-1.5 pr-2">
        <LogTitle />
        <span className="text-muted-foreground inline-flex items-center gap-1 font-mono text-[11px]">
          {stream.status === 'connecting' || stream.status === 'reconnecting' ? (
            <LoaderCircle className="size-3 animate-spin" />
          ) : (
            <Radio className="size-3" />
          )}
          {statusLabel}
        </span>
        {/* A narrow header keeps the title, count and controls; search drops to the row below. */}
        {compact ? <span aria-hidden className="flex-1" /> : searchField}
        <LogFilter
          runKinds={runKinds}
          setRunKinds={setRunKinds}
          runIds={runIds}
          setRunIds={setRunIds}
        />
        <Button
          variant="ghost"
          size="icon-sm"
          aria-pressed={stream.paused}
          aria-label={stream.paused ? 'Resume live tail' : 'Pause live tail'}
          title={stream.paused ? 'Resume live tail' : 'Pause live tail'}
          onClick={() => (stream.paused ? stream.resume() : stream.pause())}
          className="aria-pressed:bg-accent aria-pressed:text-foreground"
        >
          {stream.paused ? <Play /> : <Pause />}
        </Button>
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
      </PanelHeader>
      {compact ? (
        <div className="flex h-10 shrink-0 items-center gap-1 border-b px-2">
          {searchField}
          <ToggleGroup
            type="multiple"
            aria-label="Columns"
            title="Columns"
            value={COLUMN_OPTIONS.filter((option) => compactColumns[option.id]).map(
              (option) => option.id,
            )}
            onValueChange={(shown) =>
              setCompactColumns((prev) => ({
                ...prev,
                ...Object.fromEntries(
                  COLUMN_OPTIONS.map((option) => [option.id, shown.includes(option.id)]),
                ),
              }))
            }
            className="flex shrink-0 items-center gap-0.5 pl-1"
          >
            <Columns3 aria-hidden className="text-muted-foreground mr-0.5 size-3.5 shrink-0" />
            {COLUMN_OPTIONS.map((option) => (
              <ToggleGroupItem key={option.id} value={option.id} asChild>
                <Button
                  variant="ghost"
                  size="xs"
                  className="aria-pressed:bg-accent aria-pressed:text-foreground px-1.5"
                >
                  {option.label}
                </Button>
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      ) : null}
      {stream.hasMoreOlder && stream.oldestCursor !== null ? (
        <div className="flex h-8 shrink-0 items-center justify-center border-b">
          <Button
            variant="ghost"
            size="sm"
            className="h-6 text-[11px]"
            onClick={() => void stream.loadOlder()}
          >
            Load older
          </Button>
        </div>
      ) : null}
      <LogRowsContext value={rows}>
        <Events.Rows
          row={LogRow}
          className="min-h-24"
          itemClassName="px-1.5"
          empty={
            <NothingListed
              connecting={stream.status === 'connecting' || stream.status === 'reconnecting'}
            />
          }
        >
          <Events.Latest
            render={(props, { arrived }) => <JumpToLatest {...props} arrived={arrived} />}
          />
        </Events.Rows>
      </LogRowsContext>
      <Shuttle.EventDetail />
    </Events.Root>
  )
}

function NothingListed({ connecting }: { connecting: boolean }) {
  const waiting = connecting ? 'Connecting to firehose…' : 'Waiting for events…'

  return (
    <p className="text-muted-foreground p-6 text-center text-xs">
      {useEvents().total === 0 ? waiting : 'No events match these filters.'}
    </p>
  )
}

function LogTitle() {
  const { events, total } = useEvents()

  return (
    <PanelTitle meta={events.length === total ? total : `${events.length}/${total}`}>
      Events
    </PanelTitle>
  )
}

/** The set with `value` in it, or without it if it was. */
function toggled<Value>(values: ReadonlySet<Value>, value: Value): ReadonlySet<Value> {
  const next = new Set(values)

  if (!next.delete(value)) {
    next.add(value)
  }

  return next
}

/** Which runs the log is of, which the server filters by, and which families of events it lists. */
function LogFilter({
  runKinds,
  setRunKinds,
  runIds,
  setRunIds,
}: {
  runKinds: ReadonlySet<GlobalRunKind>
  setRunKinds: Dispatch<SetStateAction<ReadonlySet<GlobalRunKind>>>
  /** The sessions chosen. Empty means all of them. */
  runIds: ReadonlySet<string>
  setRunIds: Dispatch<SetStateAction<ReadonlySet<string>>>
}) {
  const workspace = useWorkspace()
  const { families, toggleFamily } = useEventFilter()

  const sessionOptions = useMemo(
    () =>
      Object.values(workspace.tree.sessions)
        .map((session) => ({ runId: session.runId, label: sessionLabel(session) }))
        .toSorted((left, right) => left.label.localeCompare(right.label)),
    [workspace],
  )

  const hiddenCount =
    families.filter((family) => !family.shown).length +
    (RUN_KIND_OPTIONS.length - runKinds.size) +
    (runIds.size > 0 ? 1 : 0)

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className="relative"
          aria-label="Filter runs and families"
        >
          <SlidersHorizontal />
          {hiddenCount > 0 ? (
            <span className="bg-foreground text-background absolute top-0.5 right-0.5 flex size-3.5 items-center justify-center rounded-full font-mono text-[8px]">
              {hiddenCount}
            </span>
          ) : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-80 overflow-y-auto">
        <DropdownMenuLabel>Run kinds</DropdownMenuLabel>
        {RUN_KIND_OPTIONS.map((option) => (
          <DropdownMenuCheckboxItem
            key={option.id}
            checked={runKinds.has(option.id)}
            onCheckedChange={() => setRunKinds((prev) => toggled(prev, option.id))}
            onSelect={(event) => event.preventDefault()}
          >
            {option.label}
          </DropdownMenuCheckboxItem>
        ))}
        {sessionOptions.length > 0 ? (
          <>
            <DropdownMenuLabel>Sessions</DropdownMenuLabel>
            {runIds.size > 0 ? (
              <DropdownMenuCheckboxItem
                checked={false}
                onCheckedChange={() => setRunIds(new Set())}
                onSelect={(event) => event.preventDefault()}
              >
                All sessions
              </DropdownMenuCheckboxItem>
            ) : null}
            {sessionOptions.map((session) => (
              <DropdownMenuCheckboxItem
                key={session.runId}
                checked={runIds.size === 0 || runIds.has(session.runId)}
                // The first one chosen starts a selection, from all of them to it alone.
                onCheckedChange={() => setRunIds((prev) => toggled(prev, session.runId))}
                onSelect={(event) => event.preventDefault()}
              >
                <span className="truncate" title={session.runId}>
                  {session.label}
                </span>
              </DropdownMenuCheckboxItem>
            ))}
          </>
        ) : null}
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
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
