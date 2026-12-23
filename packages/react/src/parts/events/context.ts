import { createContext, useContext, useMemo } from 'react'

import { eventMeta, type SessionEvent } from '../../features/events/event-catalog'

/** A family of events, such as `agent` or `runtime`, and whether those in it are listed. */
export interface EventFamily {
  readonly family: string
  readonly shown: boolean
}

/** Which events are listed. It changes when the reader says so, and not with an event. */
export interface EventFilter {
  /** What is looked for in an event's type, thread and summary. */
  readonly query: string
  readonly setQuery: (query: string) => void
  readonly families: readonly EventFamily[]
  readonly toggleFamily: (family: string) => void
  /** Whether what is seen only while it happens is listed: text as it is written. */
  readonly deltas: boolean
  readonly setDeltas: (deltas: boolean) => void
  /** How many kinds of event are left out: families, and the text as it is written. */
  readonly hidden: number
}

/** What is looked at in the events, and what an event is drawn by. Nothing in it changes with an event. */
export interface EventsState {
  /** When the events began, which their times count from. Undefined where each has the time of day. */
  readonly startedAt: number | undefined
  readonly labelFor: (threadId: string | null) => string | undefined
  /** The agent whose events are listed. Undefined for everyone's. */
  readonly threadId: string | undefined
  readonly showThread: (threadId: string | undefined) => void
  /** The event whose details show. */
  readonly selected: SessionEvent | undefined
  /** Shows an event's details, and stops following so that it stays in view. Undefined closes them. */
  readonly select: (event: SessionEvent | undefined) => void
  /** Whether the list keeps to its newest event. */
  readonly follow: boolean
  readonly setFollow: (follow: boolean) => void
}

/** The events themselves, which change with every one. Only what lists or counts them reads it. */
export interface ListedEvents {
  /** The events that are listed, the newest last. */
  readonly events: readonly SessionEvent[]
  /** How many there are with nothing left out. */
  readonly total: number
}

export interface EventsValue extends EventsState, ListedEvents {
  readonly filter: EventFilter
}

/** What there is to say of one event. */
export interface EventValue {
  readonly event: SessionEvent
  readonly family: string
  /** What happened, in a word or two. */
  readonly title: string
  /** What it happened with: the words of a message, the arguments of a tool. */
  readonly detail: string | undefined
  /** Whose event it is, by name. Undefined for one of no agent's. */
  readonly agent: string | undefined
  /** How long after the start it was, in milliseconds. Undefined where the start is not known. */
  readonly offset: number | undefined
  readonly selected: boolean
}

export const EventsStateContext = createContext<EventsState | null>(null)
export const EventFilterContext = createContext<EventFilter | null>(null)
export const ListedEventsContext = createContext<ListedEvents | null>(null)
export const EventContext = createContext<EventValue | null>(null)

function inside<Value>(value: Value | null, root = 'Events.Root'): Value {
  if (value === null) {
    throw new Error(`Events parts must be used inside <${root}>`)
  }

  return value
}

export function useEventsState(): EventsState {
  return inside(useContext(EventsStateContext))
}

export function useListedEvents(): ListedEvents {
  return inside(useContext(ListedEventsContext))
}

/**
 * The events of the nearest `Events.Root` and what is looked at in them. A part that reads it draws
 * again with every event. A row reads `useEvent()`, and a filter `useEventFilter()`, and do not.
 */
export function useEvents(): EventsValue {
  const state = useEventsState()
  const listed = useListedEvents()
  const filter = useEventFilter()

  return useMemo(() => ({ ...state, ...listed, filter }), [state, listed, filter])
}

/** Which events the nearest `Events.Root` lists, and the means to change that. */
export function useEventFilter(): EventFilter {
  return inside(useContext(EventFilterContext))
}

/** The event of the nearest `Events.Row` or `Events.Detail`, for a part of the host's own. */
export function useEvent(): EventValue {
  return inside(useContext(EventContext), 'Events.Row')
}

/** Whether two are the same event. A run numbers its own, so in a log of many the run counts too. */
export function sameEvent(
  left: Pick<SessionEvent, 'runId' | 'seq'>,
  right: Pick<SessionEvent, 'runId' | 'seq'> | undefined,
): boolean {
  return left.seq === right?.seq && left.runId === right.runId
}

/** What there is to say of an event, among those of the nearest `Events.Root`. */
export function useEventFacts(event: SessionEvent): EventValue {
  const { startedAt, labelFor, selected } = useEventsState()
  const isSelected = sameEvent(event, selected)
  const agent = labelFor(event.threadId)

  return useMemo(() => {
    const { family, summary } = eventMeta(event)

    return {
      event,
      family,
      title: summary.title,
      detail: summary.detail === '' ? undefined : summary.detail,
      agent: agent === '' ? undefined : agent,
      offset: startedAt === undefined ? undefined : Math.max(0, event.ts - startedAt),
      selected: isSelected,
    }
  }, [event, agent, startedAt, isSelected])
}
