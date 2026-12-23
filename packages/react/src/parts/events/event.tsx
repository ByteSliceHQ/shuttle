import { useMemo } from 'react'

import { asJson } from '@swirls/looms/core'

import { JsonTree } from '../../components/json-tree'
import type { SessionEvent } from '../../features/events/event-catalog'
import { drawChildren, type PartChildren } from '../children'
import { mergeProps, useRender, type PartProps } from '../part'
import { EventContext, useEvent, useEventFacts, useEventsState } from './context'

export type EventState = {
  readonly family: string
  readonly selected: boolean
  /** Seen only while it happens, as text is while it is written. */
  readonly ephemeral: boolean
}

/** One event. Its parts go inside, in any order. */
export function Row({
  event,
  render,
  ...props
}: PartProps<'div', EventState> & { event: SessionEvent }) {
  const facts = useEventFacts(event)

  const element = useRender({
    defaultTagName: 'div',
    render,
    state: {
      family: facts.family,
      selected: facts.selected,
      ephemeral: event.ephemeral === true,
    },
    props,
  })

  return <EventContext value={facts}>{element}</EventContext>
}

/**
 * Shows the event's details, or closes them if they show. For a row that is all one button, it is
 * what the row is drawn with: `<Events.Row event={event} render={<Events.Item />}>`.
 */
export function Item({ render, ...props }: PartProps<'button', { selected: boolean }>) {
  const { event, title, detail, selected } = useEvent()
  const { select } = useEventsState()

  return useRender({
    defaultTagName: 'button',
    render,
    state: { selected },
    props: mergeProps<'button'>(
      {
        type: 'button',
        title: detail === undefined ? title : `${title} — ${detail}`,
        children: title,
        onClick: () => select(selected ? undefined : event),
      },
      props,
    ),
  })
}

/** The number the run gave it. */
export function Seq({ render, ...props }: PartProps<'span'>) {
  const { event } = useEvent()

  return useRender({
    defaultTagName: 'span',
    render,
    props: mergeProps<'span'>({ children: event.seq }, props),
  })
}

/** When it was: how long after the start (`+1.2s`), or the time of day where that is not known. */
export function Time({ render, ...props }: PartProps<'span'>) {
  const { event, offset } = useEvent()

  return useRender({
    defaultTagName: 'span',
    render,
    props: mergeProps<'span'>(
      { children: offset === undefined ? timeOfDay(event.ts) : sinceStart(offset) },
      props,
    ),
  })
}

function sinceStart(ms: number): string {
  if (ms < 1000) {
    return `+${ms}ms`
  }

  if (ms < 60_000) {
    return `+${(ms / 1000).toFixed(1)}s`
  }

  return `+${Math.floor(ms / 60_000)}m`
}

/** To the second. A log's events are sent as they were kept, so a time may be none at all. */
function timeOfDay(ts: number): string {
  const date = new Date(ts)

  if (!Number.isFinite(date.getTime())) {
    return ''
  }

  return date.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
}

/** Its type, as the log has it: `agent.tool.result`. */
export function Type({ render, ...props }: PartProps<'span'>) {
  const { event } = useEvent()

  return useRender({
    defaultTagName: 'span',
    render,
    props: mergeProps<'span'>({ title: event.type, children: event.type }, props),
  })
}

/** The family its type is of. `familyColor` has the colour Shuttle gives each. */
export function Family({ render, ...props }: PartProps<'span', { family: string }>) {
  const { family } = useEvent()

  return useRender({
    defaultTagName: 'span',
    render,
    state: { family },
    props: mergeProps<'span'>({ children: family }, props),
  })
}

export interface EventWords {
  readonly title: string
  readonly detail: string | undefined
}

/** What happened, and with what, in a line. A function draws the two apart. */
export function Summary({
  render,
  children,
  ...props
}: Omit<PartProps<'span'>, 'children'> & { children?: PartChildren<EventWords> }) {
  const { title, detail } = useEvent()
  const words = detail === undefined ? title : `${title} ${detail}`

  return useRender({
    defaultTagName: 'span',
    render,
    props: mergeProps<'span'>(
      { children: drawChildren(children, { title, detail }, words) },
      props,
    ),
  })
}

/** Whose event it is, by name. Nothing for one of no agent's. */
export function Agent({ render, ...props }: PartProps<'span'>) {
  const { agent } = useEvent()

  return useRender({
    defaultTagName: 'span',
    render,
    enabled: agent !== undefined,
    props: mergeProps<'span'>({ children: agent }, props),
  })
}

/**
 * The event that was picked, for the same parts as a row and `Events.Payload` and `Events.Envelope`.
 * Nothing until one is. Another event starts it afresh.
 */
export function Detail(props: PartProps<'div', EventState>) {
  const { selected } = useEventsState()

  return selected === undefined ? null : (
    <Row key={`${selected.runId} ${selected.seq}`} event={selected} {...props} />
  )
}

/** Closes the details. */
export function CloseDetail({ render, ...props }: PartProps<'button'>) {
  const { select } = useEventsState()

  return useRender({
    defaultTagName: 'button',
    render,
    props: mergeProps<'button'>(
      {
        type: 'button',
        'aria-label': 'Close inspector',
        children: 'Close',
        onClick: () => select(undefined),
      },
      props,
    ),
  })
}

/** What the event carries, as JSON that folds and can be copied. A whole widget. */
export function Payload({ className }: { className?: string }) {
  const { event } = useEvent()

  return <JsonTree value={asJson(event.payload)} defaultExpandDepth={2} className={className} />
}

/** What the log keeps with it: its ids, its time and what caused it. A whole widget, as `Payload` is. */
export function Envelope({ className }: { className?: string }) {
  const { event } = useEvent()

  const envelope = useMemo(
    () =>
      asJson({
        id: event.id,
        runId: event.runId,
        seq: event.seq,
        ts: event.ts,
        type: event.type,
        threadId: event.threadId,
        parentThreadId: event.parentThreadId ?? null,
        causationId: event.causationId ?? null,
        correlationId: event.correlationId ?? null,
        effectId: event.effectId ?? null,
        origin: event.origin,
        ephemeral: event.ephemeral ?? false,
      }),
    [event],
  )

  return <JsonTree value={envelope} className={className} />
}
