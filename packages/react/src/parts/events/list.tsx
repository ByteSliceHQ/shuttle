import { Fragment, memo, type ComponentType, type ReactNode } from 'react'

import { FollowList } from '../../components/follow-list'
import type { SessionEvent } from '../../features/events/event-catalog'
import { shortId } from '../../lib/cn'
import { drawChildren, type PartChildren } from '../children'
import { mergeProps, useRender, type PartProps } from '../part'
import { useEventFilter, useEventsState, useListedEvents, type EventFamily } from './context'

export interface EventsCount {
  /** How many are listed. */
  readonly shown: number
  readonly total: number
}

/** How many events there are, and how many of them are listed: `125`, or `36/125`. */
export function Count({
  render,
  children,
  ...props
}: Omit<PartProps<'span', { filtered: boolean }>, 'children'> & {
  children?: PartChildren<EventsCount>
}) {
  const { events, total } = useListedEvents()
  const shown = events.length
  const filtered = shown !== total

  return useRender({
    defaultTagName: 'span',
    render,
    state: { filtered },
    props: mergeProps<'span'>(
      {
        children: drawChildren(children, { shown, total }, filtered ? `${shown}/${total}` : total),
      },
      props,
    ),
  })
}

/** Looks for events by their type, their thread and what they say. */
export function Search({ render, ...props }: PartProps<'input'>) {
  const { query, setQuery } = useEventFilter()

  return useRender({
    defaultTagName: 'input',
    render,
    props: mergeProps<'input'>(
      {
        value: query,
        onChange: (event) => setQuery(event.target.value),
        placeholder: 'Search',
        'aria-label': 'Search events',
      },
      props,
    ),
  })
}

/** The families of events, each with a button that lists or hides it unless a function draws it. */
export function Families({
  render,
  children = drawFamily,
  ...props
}: Omit<PartProps<'div'>, 'children'> & { children?: (family: EventFamily) => ReactNode }) {
  const { families } = useEventFilter()

  return useRender({
    defaultTagName: 'div',
    render,
    props: mergeProps<'div'>(
      {
        role: 'group',
        'aria-label': 'Event families',
        children: families.map((family) => (
          <Fragment key={family.family}>{children(family)}</Fragment>
        )),
      },
      props,
    ),
  })
}

function drawFamily({ family }: EventFamily) {
  return <ToggleFamily family={family} />
}

/** Lists the events of one family, or leaves them out. */
export function ToggleFamily({
  family,
  render,
  ...props
}: PartProps<'button', { family: string; shown: boolean }> & { family: string }) {
  const { families, toggleFamily } = useEventFilter()
  const shown = families.some((each) => each.family === family && each.shown)

  return useRender({
    defaultTagName: 'button',
    render,
    state: { family, shown },
    props: mergeProps<'button'>(
      {
        type: 'button',
        'aria-pressed': shown,
        children: family,
        onClick: () => toggleFamily(family),
      },
      props,
    ),
  })
}

/** Lists text as it is written, a few words to an event, or leaves it out. */
export function ToggleDeltas({ render, ...props }: PartProps<'button', { shown: boolean }>) {
  const { deltas, setDeltas } = useEventFilter()

  return useRender({
    defaultTagName: 'button',
    render,
    state: { shown: deltas },
    props: mergeProps<'button'>(
      {
        type: 'button',
        'aria-pressed': deltas,
        children: 'Text as it is written',
        onClick: () => setDeltas(!deltas),
      },
      props,
    ),
  })
}

export interface EventsScope {
  readonly threadId: string
  /** What the agent is called, or a short form of its thread's id. */
  readonly label: string
}

/** Whose events are listed, and the way back to everyone's. Nothing while they are everyone's. */
export function Scope({
  render,
  children,
  ...props
}: Omit<PartProps<'div'>, 'children'> & { children?: PartChildren<EventsScope> }) {
  const { threadId, labelFor } = useEventsState()
  const scope = threadId === undefined ? undefined : scopeOf(threadId, labelFor(threadId))

  return useRender({
    defaultTagName: 'div',
    render,
    enabled: scope !== undefined,
    props: mergeProps<'div'>(
      {
        children:
          scope === undefined
            ? null
            : drawChildren(
                children,
                scope,
                <>
                  {scope.label} <Everyone />
                </>,
              ),
      },
      props,
    ),
  })
}

function scopeOf(threadId: string, label: string | undefined): EventsScope {
  return { threadId, label: label ?? shortId(threadId) }
}

/** Lists everyone's events again. Nothing while they are everyone's. */
export function Everyone({ render, ...props }: PartProps<'button'>) {
  const { threadId, showThread } = useEventsState()

  return useRender({
    defaultTagName: 'button',
    render,
    enabled: threadId !== undefined,
    props: mergeProps<'button'>(
      {
        type: 'button',
        'aria-label': 'Show all threads',
        children: 'Everyone',
        onClick: () => showThread(undefined),
      },
      props,
    ),
  })
}

/** Keeps the list to its newest event, or lets it be. Scrolling up and picking an event let it be too. */
export function Follow({ render, ...props }: PartProps<'button', { following: boolean }>) {
  const { follow, setFollow } = useEventsState()

  return useRender({
    defaultTagName: 'button',
    render,
    state: { following: follow },
    props: mergeProps<'button'>(
      {
        type: 'button',
        'aria-pressed': follow,
        'aria-label': 'Follow newest events',
        title: 'Follow newest events',
        children: 'Follow',
        onClick: () => setFollow(!follow),
      },
      props,
    ),
  })
}

export interface EventRowProps {
  readonly event: SessionEvent
}

export interface EventsRowsProps {
  /** What draws each event, such as an `Events.Row` with its parts. */
  readonly row: ComponentType<EventRowProps>
  /**
   * Shown while there is nothing to list. As a function it is told whether that is because the
   * filter leaves everything out.
   */
  readonly empty?: PartChildren<{ readonly filtered: boolean }>
  /** For the list as a whole, such as how short it may get. */
  readonly className?: string
  /** For the whole width of the list a row lies across, such as the room at its sides. */
  readonly itemClassName?: string
  /** How tall a row is taken to be until it is measured, in pixels. */
  readonly estimateSize?: number
  /** Drawn over the list, such as `Events.Latest`. */
  readonly children?: ReactNode
}

/**
 * The events as a list that follows its newest until the reader scrolls up or picks one, drawing only
 * those in view. A row is not drawn again for an event that comes after it.
 */
export function Rows({
  row,
  empty,
  className,
  itemClassName,
  estimateSize = 26,
  children,
}: EventsRowsProps) {
  const { events, total } = useListedEvents()
  const { follow, setFollow } = useEventsState()

  return (
    <FollowList
      items={events}
      getKey={(event) => event.id}
      estimateSize={estimateSize}
      overscan={16}
      follow={follow}
      onFollowChange={setFollow}
      className={className}
      itemClassName={itemClassName}
      empty={drawChildren(empty, { filtered: total > 0 }, null)}
      overlay={children ?? null}
      renderItem={(event) => <Drawn event={event} row={row} />}
    />
  )
}

const Drawn = memo(function Drawn({
  event,
  row: EventRow,
}: EventRowProps & Pick<EventsRowsProps, 'row'>) {
  return <EventRow event={event} />
})
