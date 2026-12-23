import { useCallback, useDeferredValue, useMemo, useState, type ReactNode } from 'react'

import { eventFamilies, type SessionEvent } from '../../features/events/event-catalog'
import { useSessionLog, useSteadySession } from '../../features/sessions/session'
import { useRender, type PartProps } from '../part'
import {
  EventFilterContext,
  EventsStateContext,
  ListedEventsContext,
  sameEvent,
  type EventFilter,
  type EventsState,
} from './context'
import { listEvents, type SearchText } from './filter'

/** The bookkeeping of effects drowns out the story, so it starts hidden. */
const STARTS_HIDDEN: ReadonlySet<string> = new Set(['effect'])

const noLabel = () => undefined

/** The events to show, and where what is looked at in them is kept. */
interface EventSource extends Pick<
  EventsState,
  'startedAt' | 'labelFor' | 'threadId' | 'showThread' | 'selected' | 'select'
> {
  readonly events: readonly SessionEvent[]
}

export type EventsRootProps = PartProps<'div'> & {
  /**
   * The events to show, the newest last, such as a log of many sessions. Left out, they are the
   * events of the session around it, which also keeps the agent and the event that are looked at.
   */
  readonly events?: readonly SessionEvent[]
  /** For `events`: when they began. Left out, each has the time of day it happened at. */
  readonly startedAt?: number
  /** For `events`: what an agent is called, by its thread. Give the same function each time. */
  readonly labelFor?: (threadId: string | null) => string | undefined
  /**
   * More words to find an event by, such as the name of its session. Give the same function each
   * time: the events are gone through again for a new one.
   */
  readonly searchText?: SearchText
}

/**
 * Holds the events for the parts inside: which are listed, whose they are, and the one whose details
 * show. In a session they are the session's. Given `events`, it needs no session.
 */
export function Root({
  events,
  startedAt,
  labelFor = noLabel,
  searchText,
  render,
  ...props
}: EventsRootProps) {
  const element = useRender({ defaultTagName: 'div', render, props })

  return events === undefined ? (
    <OfSession searchText={searchText}>{element}</OfSession>
  ) : (
    <OfHost events={events} startedAt={startedAt} labelFor={labelFor} searchText={searchText}>
      {element}
    </OfHost>
  )
}

interface OwnerProps {
  readonly searchText: SearchText | undefined
  readonly children: ReactNode
}

function OfSession({ searchText, children }: OwnerProps) {
  const { events } = useSessionLog()
  const { summary, labelFor, inspected, selectThread, selectEvent } = useSteadySession()
  const { threadId, seq } = inspected

  const selected = useMemo(
    () => (seq === undefined ? undefined : events.find((event) => event.seq === seq)),
    [events, seq],
  )

  const select = useCallback(
    (event: SessionEvent | undefined) => selectEvent(event?.seq),
    [selectEvent],
  )

  return (
    <Provider
      events={events}
      startedAt={summary.startedAt}
      labelFor={labelFor}
      threadId={threadId === '' ? undefined : threadId}
      showThread={selectThread}
      selected={selected}
      select={select}
      searchText={searchText}
    >
      {children}
    </Provider>
  )
}

function OfHost({
  events,
  children,
  ...given
}: OwnerProps & Pick<EventSource, 'events' | 'startedAt' | 'labelFor'>) {
  const [threadId, showThread] = useState<string | undefined>()
  const [picked, select] = useState<SessionEvent | undefined>()

  // One that has dropped out of the log has no details to show.
  const selected = useMemo(
    () => (picked === undefined ? undefined : events.find((event) => sameEvent(event, picked))),
    [events, picked],
  )

  return (
    <Provider
      {...given}
      events={events}
      threadId={threadId}
      showThread={showThread}
      selected={selected}
      select={select}
    >
      {children}
    </Provider>
  )
}

function useFilter(): EventFilter {
  const [query, setQuery] = useState('')
  const [deltas, setDeltas] = useState(false)
  const [hidden, setHidden] = useState(STARTS_HIDDEN)

  return useMemo(
    () => ({
      query,
      setQuery,
      families: eventFamilies.map((family) => ({ family, shown: !hidden.has(family) })),
      toggleFamily: (family) =>
        setHidden((before) => {
          const next = new Set(before)

          if (!next.delete(family)) {
            next.add(family)
          }

          return next
        }),
      deltas,
      setDeltas,
      hidden: hidden.size + (deltas ? 0 : 1),
    }),
    [query, deltas, hidden],
  )
}

function Provider({
  events,
  startedAt,
  labelFor,
  threadId,
  showThread,
  selected,
  select,
  searchText,
  children,
}: EventSource & OwnerProps) {
  const [follow, setFollow] = useState(true)
  const filter = useFilter()
  const { families, deltas } = filter
  const query = useDeferredValue(filter.query)

  const listed = useMemo(() => {
    const shown = new Set(families.filter((each) => each.shown).map(({ family }) => family))

    return {
      events: listEvents(events, { families: shown, deltas, query, threadId, searchText }),
      total: events.length,
    }
  }, [events, threadId, families, deltas, query, searchText])

  const state = useMemo<EventsState>(
    () => ({
      startedAt,
      labelFor,
      threadId,
      showThread,
      selected,
      select: (event) => {
        // Keep the picked event in view instead of chasing new arrivals.
        if (event !== undefined) {
          setFollow(false)
        }

        select(event)
      },
      follow,
      setFollow,
    }),
    [startedAt, labelFor, threadId, showThread, selected, select, follow],
  )

  return (
    <EventsStateContext value={state}>
      <EventFilterContext value={filter}>
        <ListedEventsContext value={listed}>{children}</ListedEventsContext>
      </EventFilterContext>
    </EventsStateContext>
  )
}
