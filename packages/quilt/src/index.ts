import { z } from 'zod'

import { connect, elementLimit, lineLimit, type Ask, type Command } from './shared'

export * from './shared'
export * from './query'
export * from './format'
export * from './document'

const line = z.string().max(lineLimit)
const coordinate = z.int().min(-10_000_000).max(10_000_000)
const count = z.int().min(0).max(1_000_000_000)
/** `[x, y, width, height]` in CSS pixels from the top left of the page, not the viewport. */
const rect = z.tuple([coordinate, coordinate, count, count])

/** What an agent needs to find an element in the source and change how it looks. */
export const elementSchema = z.object({
  selector: line,
  tag: z.string().max(60),
  role: line.optional(),
  /** Framework components around it, innermost first: `SubmitButton < CheckoutForm`. */
  component: line.optional(),
  /** Where the source says it is, when a dev build marks it: `src/cart.tsx:42`. */
  source: line.optional(),
  classes: line.optional(),
  attributes: line.optional(),
  text: line.optional(),
  box: rect,
  /** Computed styles that differ from the usual defaults. */
  style: line.optional(),
  /** How its parent lays it out. */
  parent: line.optional(),
  visible: z.boolean(),
})

const mark = z.object({
  tool: z.enum(['inspect', 'comment', 'draw']),
  path: line,
  element: elementSchema,
  /** Where the person clicked or started drawing, in page pixels. */
  point: z.tuple([coordinate, coordinate]),
  /** The drawn stroke's bounds, in page pixels. */
  extent: rect.optional(),
})

export const logLevels = ['debug', 'log', 'info', 'warn', 'error'] as const

const logEntry = z.object({
  /** Milliseconds since the document started loading. */
  at: count,
  level: z.enum(logLevels),
  text: line,
  /** How many times the same message was logged in a row of the buffer. */
  count: z.int().min(1),
})

const networkEntry = z.object({
  at: count,
  /** `fetch`, `xhr`, or how a resource was loaded (`script`, `img`, `css`, ...). */
  kind: z.string().max(40),
  method: z.string().max(16),
  url: line,
  /** 0 when it failed or the response is opaque. Absent where the browser does not say. */
  status: z.int().min(0).max(999).optional(),
  ms: count,
  count: z.int().min(1),
})

const clickEntry = z.object({ at: count, selector: line })

const page = z.object({
  path: line,
  title: line,
  width: count,
  height: count,
  dpr: z.number().positive().max(16),
  scroll: z.tuple([coordinate, coordinate]),
  colorScheme: z.enum(['light', 'dark']),
  timing: line,
  /** Whether the page is wider than the viewport, so it scrolls sideways. */
  overflow: z.boolean(),
  /** Visible controls with no name a screen reader could read, up to 1000. */
  unlabeled: z.int().min(0).max(1000),
})

const totals = z.object({
  errors: count,
  warnings: count,
  logs: count,
  requests: count,
  failedRequests: count,
  resources: count,
  failedResources: count,
})

export const reportSchema = z.object({
  page,
  console: z.array(logEntry).max(60),
  network: z.array(networkEntry).max(60),
  clicks: z.array(clickEntry).max(10),
  totals,
})

const id = z.int().positive()

export const quiltEvent = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ready') }),
  z.object({ kind: z.literal('escape') }),
  z.object({ kind: z.literal('leave') }),
  z.object({
    kind: z.literal('mark'),
    mark,
    /** Where the pointer was in the viewport, for placing the host's comment box. */
    client: z.tuple([coordinate, coordinate]),
  }),
  z.object({ kind: z.literal('report'), id, report: reportSchema }),
  z.object({
    kind: z.literal('elements'),
    id,
    total: count,
    elements: z.array(elementSchema).max(elementLimit),
  }),
  z.object({
    kind: z.literal('image'),
    id,
    image: z
      .instanceof(Blob)
      .refine(
        (blob) => blob.type === 'image/png' && blob.size > 0 && blob.size <= 12 * 1024 * 1024,
      ),
    /** The page area the image shows, in CSS pixels. */
    region: rect,
    /** Image pixels per CSS pixel. */
    scale: z.number().positive().max(4),
  }),
  z.object({ kind: z.literal('failure'), id, reason: line }),
])

export type QuiltEvent = z.infer<typeof quiltEvent>
export type Mark = z.infer<typeof mark>
export type ElementInfo = z.infer<typeof elementSchema>
export type Report = z.infer<typeof reportSchema>
export type LogEntry = z.infer<typeof logEntry>
export type NetworkEntry = z.infer<typeof networkEntry>
export type ClickEntry = z.infer<typeof clickEntry>
export type Annotation = Mark & { note?: string }
export type Diagnostics = Pick<Report, 'console' | 'network' | 'clicks'>

export type Capture = Omit<Extract<QuiltEvent, { kind: 'image' }>, 'kind' | 'id'>

export interface QuiltConnection {
  /** Changes the tool, or undoes or clears marks. Nothing comes back. */
  send: (command: Exclude<Command, { id: number }>) => void
  /** The page and its recent console, network and click history. */
  report: (timeoutMs?: number) => Promise<Report>
  /** Up to `limit` elements matching a CSS selector, and how many match in all. */
  elements: (
    selector: string,
    limit: number,
    timeoutMs?: number,
  ) => Promise<{ total: number; elements: ElementInfo[] }>
  /** A PNG of the viewport, or of one element's box, with the marks drawn on it. */
  capture: (options?: { selector?: string; scale?: number }, timeoutMs?: number) => Promise<Capture>
  close: () => void
}

interface Waiting {
  readonly resolve: (event: QuiltEvent) => void
  readonly reject: (error: Error) => void
}

const unexpectedAnswer = () => new Error('The page gave an unexpected answer')

/**
 * Connects once per frame load. The port belongs to this document, even if the iframe navigates.
 * `receive` gets what the page says unasked: ready, marks, escape and leave. Requests are matched
 * to their answers by id; each rejects when the page fails, does not answer in time or goes away.
 *
 * `previewUrl` is null for a sandboxed document from `quiltDocument`, whose origin is opaque. Call
 * it on that frame's first load only: a later load may be a page it navigated to.
 */
export function connectQuilt(
  frame: Pick<Window, 'postMessage'>,
  previewUrl: string | null,
  receive: (event: QuiltEvent) => void,
): QuiltConnection {
  const origin = previewUrl === null ? '*' : new URL(previewUrl).origin
  const { port1, port2 } = new MessageChannel()
  const waiting = new Map<number, Waiting>()
  let closed = false
  let next = 0

  function settle(error: Error) {
    for (const entry of waiting.values()) {
      entry.reject(error)
    }

    waiting.clear()
  }

  port1.addEventListener('message', (message: MessageEvent<unknown>) => {
    const parsed = quiltEvent.safeParse(message.data)

    if (closed || !parsed.success) {
      return
    }

    const event = parsed.data

    if ('id' in event) {
      // An answer nobody asked for, or one that came too late, is dropped.
      const entry = waiting.get(event.id)
      waiting.delete(event.id)

      if (event.kind === 'failure') {
        entry?.reject(new Error(event.reason))
      } else {
        entry?.resolve(event)
      }

      return
    }

    if (event.kind === 'leave') {
      settle(new Error('The page navigated away'))
    }

    receive(event)
  })

  port1.start()
  frame.postMessage(connect, origin, [port2])

  function ask(question: Ask, timeoutMs = 15_000): Promise<QuiltEvent> {
    if (closed) {
      return Promise.reject(new Error('The preview is not connected'))
    }

    next += 1
    const requestId = next
    const { promise, resolve, reject } = Promise.withResolvers<QuiltEvent>()

    const timer = setTimeout(() => {
      waiting.delete(requestId)
      reject(new Error('The page did not answer in time'))
    }, timeoutMs)

    waiting.set(requestId, {
      resolve: (event) => {
        clearTimeout(timer)
        resolve(event)
      },
      reject: (error) => {
        clearTimeout(timer)
        reject(error)
      },
    })

    port1.postMessage({ ...question, id: requestId }, [])
    return promise
  }

  return {
    send(command) {
      if (!closed) {
        port1.postMessage(command, [])
      }
    },
    async report(timeoutMs) {
      const event = await ask({ ask: 'report' }, timeoutMs)

      if (event.kind !== 'report') {
        throw unexpectedAnswer()
      }

      return event.report
    },
    async elements(selector, limit, timeoutMs) {
      const event = await ask({ ask: 'elements', selector, limit }, timeoutMs)

      if (event.kind !== 'elements') {
        throw unexpectedAnswer()
      }

      return { total: event.total, elements: event.elements }
    },
    async capture(options = {}, timeoutMs) {
      const event = await ask({ ask: 'capture', ...options }, timeoutMs)

      if (event.kind !== 'image') {
        throw unexpectedAnswer()
      }

      return { image: event.image, region: event.region, scale: event.scale }
    },
    close() {
      closed = true
      settle(new Error('The preview is not connected'))
      port1.close()
    },
  }
}
