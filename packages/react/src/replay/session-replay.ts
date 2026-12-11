import { z } from 'zod'

import type { JsonValue } from '@swirls/looms/core'
import type { RunStoreOptions } from '@swirls/looms/react'

import type { ShuttleFetch } from '../shuttle/host'

/** One event of a recorded session. */
export interface ReplayEvent {
  /** When it happens, in milliseconds from the start of the recording. */
  readonly at: number
  readonly type: string
  readonly payload?: JsonValue
  readonly threadId?: string
  readonly parentThreadId?: string
  /**
   * Seen only while it happens, as streamed text is. Someone who opens the session after it has
   * passed never receives it.
   */
  readonly ephemeral?: boolean
}

const ReplayEventSchema = z.object({
  at: z.number(),
  type: z.string(),
  payload: z.json().optional(),
  threadId: z.string().optional(),
  parentThreadId: z.string().optional(),
  ephemeral: z.boolean().optional(),
})

/** Reads a recording from the JSON text it was kept as, and throws if it is not one. */
export function readReplay(recording: string): ReplayEvent[] {
  return z.array(ReplayEventSchema).parse(JSON.parse(recording))
}

/** A request the replay was sent and does not answer itself. */
export interface ReplayRequest {
  readonly method: string
  /** The path asked for, without the host's `baseUrl`: `/sessions/s1/harness`. */
  readonly path: string
  readonly query: URLSearchParams
  /** The request's JSON body, or null when it has none that reads as JSON. */
  readonly body: JsonValue | null
}

/** A message sent from the message box while a recording plays. */
export interface ReplayMessage {
  readonly messageId: string
  readonly text: string
}

export interface SessionReplayOptions {
  /** The run the recording is of. Any other run a part opens is empty. */
  readonly runId: string
  readonly events: readonly ReplayEvent[]
  /**
   * How far into the recording the session is when it is opened: `end` for a session that has
   * finished, `start` for one about to begin, or a number of milliseconds. Left out, `end`.
   */
  readonly from?: 'start' | 'end' | number
  /** How fast the rest plays: 1 as it was recorded, 0 to hold it where it is. Left out, 1. */
  readonly speed?: number
  /** The host's `baseUrl`, when it has one, so its path is taken off what the parts ask for. */
  readonly baseUrl?: string
  /** Who a message sent while it plays is from. */
  readonly author?: { readonly id: string; readonly name: string }
  /**
   * What the session does about a message sent while it plays: events to add, timed from the
   * moment it was sent. Left out, the message is recorded and nothing answers it.
   */
  readonly onSay?: (message: ReplayMessage) => readonly ReplayEvent[]
  /**
   * Answers a request the replay does not answer itself, with what to send back as JSON.
   * Returning `undefined` leaves it unanswered, which the parts see as a 404.
   */
  readonly answer?: (request: ReplayRequest) => object | undefined
}

export interface SessionReplay {
  /** Give this to `createShuttleHost` as `fetch`. */
  readonly fetch: ShuttleFetch
  /** Give this to `createShuttleHost` as `runStore`. */
  readonly runStore: () => Partial<RunStoreOptions>
  /** How far into the recording the session is now, in milliseconds. */
  position(): number
  /** How long the recording is, in milliseconds. */
  readonly duration: number
  /** Plays everything that is left at once. */
  finish(): void
}

/** An event as the backend sends it. */
interface WireEvent {
  readonly id: string
  readonly seq: number
  readonly ts: number
  readonly type: string
  readonly payload: JsonValue
  readonly threadId: string | null
  readonly parentThreadId: string | null
  readonly ephemeral: boolean
  readonly origin: { readonly type: 'system' }
  readonly idempotencyKey?: string
}

type Listener = (events: readonly WireEvent[]) => void

const SayBody = z.object({ messageId: z.string().min(1), text: z.string().default('') })
const StopBody = z.object({ threadId: z.string().min(1) })

const RUN_EVENTS = /\/runs\/([^/]+)\/events$/
const RUN_GRANT = /\/runs\/([^/]+)\/grant$/
const RUN_SIGNAL = /\/runs\/([^/]+)\/signals\/[^/]+$/
const SESSION_SAY = /\/sessions\/([^/]+)\/say$/
const SESSION_STOP = /\/sessions\/([^/]+)\/stop$/

function json(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

/** One frame of a live stream, as the bytes it is sent as. */
function frame(data: JsonValue): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(data)}\n\n`)
}

function readJson(text: string): JsonValue | null {
  if (text === '') {
    return null
  }

  try {
    return z.json().parse(JSON.parse(text))
  } catch {
    return null
  }
}

async function bodyText(input: RequestInfo | URL, init: RequestInit | undefined): Promise<string> {
  const given = z.string().safeParse(init?.body)

  if (given.success) {
    return given.data
  }

  return input instanceof Request ? input.clone().text() : ''
}

/**
 * A backend that plays a recorded session, for looking at the parts without one. It answers what
 * a run's store asks (the log, and the live stream after it) from the recording, in the time the
 * recording took, and takes a message from the message box as a session would.
 *
 * ```tsx
 * const replay = createSessionReplay({ runId, events, from: 'start' })
 * const host = createShuttleHost({ fetch: replay.fetch, runStore: replay.runStore })
 * ```
 */
export function createSessionReplay(options: SessionReplayOptions): SessionReplay {
  const speed = Math.max(0, options.speed ?? 1)
  const recorded = options.events.toSorted((left, right) => left.at - right.at)
  const duration = recorded.at(-1)?.at ?? 0
  const from = options.from ?? 'end'
  const startedAt = from === 'end' ? duration : from === 'start' ? 0 : from
  const openedAt = Date.now()
  const prefix = (options.baseUrl ?? '').replace(/\/+$/, '')
  const author = options.author ?? { id: 'replay', name: 'You' }

  /** What the session has recorded so far, in the order it was. */
  const log: WireEvent[] = []
  /** What is still to happen, soonest first, each with the moment it is due. */
  let coming = recorded.map((event) => ({ event, due: event.at }))
  const listeners = new Set<Listener>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let finished = false

  const position = () =>
    finished ? Math.max(duration, startedAt) : startedAt + (Date.now() - openedAt) * speed

  function record(event: ReplayEvent, ts: number, idempotencyKey?: string): WireEvent {
    const seq = log.length + 1

    const wire: WireEvent = {
      id: `replay_${seq}`,
      seq,
      ts,
      type: event.type,
      payload: event.payload ?? {},
      threadId: event.threadId ?? null,
      parentThreadId: event.parentThreadId ?? null,
      ephemeral: event.ephemeral === true,
      origin: { type: 'system' },
      ...(idempotencyKey === undefined ? null : { idempotencyKey }),
    }

    log.push(wire)

    return wire
  }

  /** Moves what is due from the recording to the log, and tells whoever is listening. */
  function advance() {
    const now = position()
    const due = coming.filter((entry) => entry.due <= now)

    if (due.length === 0) {
      return
    }

    coming = coming.filter((entry) => entry.due > now)

    // What had already happened when the session was opened keeps the time it happened at.
    const added = due.map(({ event, due: at }) =>
      record(
        event,
        Math.min(Date.now(), speed > 0 ? openedAt + (at - startedAt) / speed : openedAt),
      ),
    )

    for (const listener of listeners) {
      listener(added)
    }
  }

  function schedule() {
    clearTimeout(timer)
    timer = undefined

    const next = coming[0]

    if (next === undefined || listeners.size === 0 || speed === 0 || finished) {
      return
    }

    timer = setTimeout(
      () => {
        advance()
        schedule()
      },
      Math.max(0, (next.due - position()) / speed),
    )
  }

  /** Adds events the recording did not have, timed from now. */
  function splice(events: readonly ReplayEvent[]) {
    const now = position()

    coming = [...coming, ...events.map((event) => ({ event, due: now + event.at }))].toSorted(
      (left, right) => left.due - right.due,
    )

    advance()
    schedule()
  }

  function asJson(event: WireEvent): JsonValue {
    return { ...event }
  }

  /** The live stream: where the log stands, what the reader is missing, then what happens. */
  function stream(fromSeq: number, mine: boolean, signal: AbortSignal | null | undefined) {
    let listener: Listener | undefined

    const close = () => {
      if (listener !== undefined) {
        listeners.delete(listener)
        listener = undefined
        schedule()
      }
    }

    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        if (mine) {
          advance()
        }

        const held = mine ? log : []

        controller.enqueue(frame({ type: 'hello', head: 1, tail: held.length }))

        const missing = held.filter((event) => event.seq >= fromSeq && !event.ephemeral)

        if (missing.length > 0) {
          controller.enqueue(frame({ batch: missing.map(asJson) }))
        }

        if (!mine) {
          return
        }

        listener = (events) => {
          try {
            controller.enqueue(frame({ batch: events.map(asJson) }))
          } catch {
            close()
          }
        }

        listeners.add(listener)
        schedule()

        signal?.addEventListener('abort', () => {
          close()

          try {
            controller.close()
          } catch {
            // Already closed by the reader.
          }
        })
      },
      cancel: close,
    })

    return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
  }

  const fetchReplay: ShuttleFetch = async (input, init) => {
    const address = input instanceof Request ? input.url : String(input)
    const url = new URL(address, 'http://replay.invalid')
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()

    const path =
      prefix !== '' && url.href.startsWith(prefix)
        ? url.href.slice(prefix.length).replace(/[?#].*$/, '')
        : url.pathname

    const runEvents = RUN_EVENTS.exec(path)

    if (runEvents !== null && method === 'GET') {
      const mine = decodeURIComponent(runEvents[1] ?? '') === options.runId
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : {}))
      const last = Number(headers.get('last-event-id') ?? '')
      const asked = Number(url.searchParams.get('fromSeq') ?? '1')
      const fromSeq = last > 0 ? last + 1 : Number.isFinite(asked) && asked >= 1 ? asked : 1

      if (url.searchParams.get('live') === 'true') {
        return stream(fromSeq, mine, init?.signal)
      }

      if (mine) {
        advance()
      }

      return json(
        JSON.stringify({
          events: (mine ? log : [])
            .filter((event) => event.seq >= fromSeq && !event.ephemeral)
            .map(asJson),
        }),
      )
    }

    if (RUN_GRANT.test(path) || RUN_SIGNAL.test(path)) {
      return json(JSON.stringify({ ok: true }))
    }

    const body = readJson(await bodyText(input, init))

    if (SESSION_SAY.test(path) && method === 'POST') {
      const said = SayBody.safeParse(body)

      if (!said.success) {
        return json(JSON.stringify({ code: 'BAD_REQUEST', message: 'A message needs an id.' }), 400)
      }

      advance()

      const added = record(
        {
          at: position(),
          type: 'shuttle.user.said',
          payload: { messageId: said.data.messageId, text: said.data.text, author },
        },
        Date.now(),
        // The key the message box shows its own copy under, which this one replaces.
        `shuttle-say:${said.data.messageId}`,
      )

      for (const listener of listeners) {
        listener([added])
      }

      splice(options.onSay?.(said.data) ?? [])

      return json(JSON.stringify({ messageId: said.data.messageId }))
    }

    if (SESSION_STOP.test(path) && method === 'POST') {
      const stopped = StopBody.safeParse(body)

      if (!stopped.success) {
        return json(
          JSON.stringify({ code: 'BAD_REQUEST', message: 'Stopping needs a thread.' }),
          400,
        )
      }

      // Whatever that agent was still to do in the recording never happens.
      coming = coming.filter((entry) => entry.event.threadId !== stopped.data.threadId)
      splice([{ at: 0, type: 'agent.turn.stopped', threadId: stopped.data.threadId }])

      return json(JSON.stringify({ ok: true, threadId: stopped.data.threadId }))
    }

    const answered = options.answer?.({ method, path, query: url.searchParams, body })

    return answered === undefined
      ? json(
          JSON.stringify({
            code: 'NOT_FOUND',
            message: `The replay has no answer for ${method} ${path}.`,
          }),
          404,
        )
      : json(JSON.stringify(answered))
  }

  return {
    fetch: fetchReplay,
    // The stream is read through `fetch`, which a socket would go around, and nothing is kept
    // between visits: a recording opened at another point is another log.
    runStore: () => ({ transport: 'sse', cache: undefined }),
    position,
    duration,
    finish() {
      finished = true
      advance()
      schedule()
    },
  }
}
