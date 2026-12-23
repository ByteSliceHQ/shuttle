import { eventMeta, type SessionEvent } from '../../features/events/event-catalog'

/** Extra words an event is found by, beside its type, its thread and its summary. */
export type SearchText = (event: SessionEvent) => string

export interface EventQuery {
  /** The families that are listed. */
  readonly families: ReadonlySet<string>
  /** Whether what is seen only while it happens is listed. */
  readonly deltas: boolean
  readonly query: string
  /** Undefined for everyone's. */
  readonly threadId?: string | undefined
  readonly searchText?: SearchText | undefined
}

/** Those of the events that are asked for, in their order. */
export function listEvents(
  events: readonly SessionEvent[],
  { families, deltas, query, threadId, searchText }: EventQuery,
): readonly SessionEvent[] {
  const words = query.trim().toLowerCase()

  return events.filter((event) => {
    if (threadId !== undefined && event.threadId !== threadId) {
      return false
    }

    if (!deltas && event.ephemeral === true) {
      return false
    }

    const meta = eventMeta(event)

    if (!families.has(meta.family)) {
      return false
    }

    return (
      words === '' ||
      meta.searchText.includes(words) ||
      searchText?.(event).toLowerCase().includes(words) === true
    )
  })
}
