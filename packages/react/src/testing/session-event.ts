import type { SessionInput } from '@shuttle/core/session'
import type {
  SessionEvent as TypedSessionEvent,
  SessionEventOf,
} from '@shuttle/core/session-events'
import { asJson, type JsonValue } from '@swirls/looms/core'

import type { SessionEvent } from '../features/events/event-catalog'

/** Where a test event sits in its run. */
export interface EventPlace {
  readonly seq: number
  readonly threadId?: string | null
  readonly ephemeral?: boolean
}

/**
 * An event a session's run records, as a test writes it: its payload is checked against the
 * catalog that declares its type, so a fixture can't drift from what the run writes.
 */
export function sessionEvent<TType extends TypedSessionEvent['type']>(
  type: TType,
  payload: SessionEventOf<TType>['payload'],
  place: EventPlace,
): SessionEvent {
  const envelope: SessionEvent = {
    id: `evt_${place.seq}`,
    runId: 'run_test',
    seq: place.seq,
    ts: 1_000 + place.seq,
    type,
    payload: asJson(payload),
    threadId: place.threadId === undefined ? 'thr_root' : place.threadId,
    origin: { type: 'system' },
  }

  return place.ephemeral === true ? { ...envelope, ephemeral: true } : envelope
}

/** A thread of a session's run starting with `input`: the root thread's is the session's own. */
export function threadStarted(input: SessionInput | JsonValue, place: EventPlace): SessionEvent {
  const threadId = place.threadId ?? 'thr_root'

  return sessionEvent(
    'runtime.thread.started',
    {
      threadId,
      kind: 'shuttle-session',
      definitionName: 'coding',
      definitionVersion: '1',
      input: asJson(input),
      parentThreadId: null,
    },
    { ...place, threadId },
  )
}
