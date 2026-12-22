import {
  formatContext,
  formatFindings,
  formatLog,
  location,
  untrusted,
  type Annotation,
  type Diagnostics,
  type Report,
  type Where,
} from '@shuttle/quilt'

/**
 * Hands what a person gathered on a page to whatever shows the preview. Returns `false` when it
 * could not take it, so the marks stay for another try; anything else means it was taken.
 */
export type PreviewSend = (text: string, image?: File) => boolean | void

/**
 * The marks that are on a page now, as the message they make. A host that is told them as they
 * change (`onMarks`) sends them with whatever the person says next, with no step in between.
 */
export interface PageMarks {
  readonly text: string
  /** The page with the drawing on it, once it is captured. Only a drawing has one. */
  readonly image?: File
  readonly count: number
  /** Takes the marks off the page: after they were sent, or when the person drops them. */
  readonly clear: () => void
}

/** Told the marks on the page whenever they change, and null once there are none. */
export type MarksChange = (marks: PageMarks | null) => void

/** Whether a send was taken: only an explicit `false` says it was not. */
export function sent(send: PreviewSend | undefined, text: string, image?: File): boolean {
  return send !== undefined && send(text, image) !== false
}

/** A screenshot while it is being taken, after it failed, once it arrived, or not asked for. */
export type Shot = 'pending' | 'failed' | Blob | null

/** What the page's own checks, console and network say is worth a look, or nothing. */
export function findingsOf(report: Report): string[] {
  const { errors, failedRequests, failedResources } = report.totals
  const failed = failedRequests + failedResources

  return [
    ...(errors === 0 ? [] : [errors + (errors === 1 ? ' console error' : ' console errors')]),
    ...(failed === 0 ? [] : [failed + (failed === 1 ? ' failed request' : ' failed requests')]),
    ...formatFindings(report.page),
  ]
}

/** The findings as a message: what to check, then the latest console error, marked untrusted. */
export function findingsMessage(found: Report, where: Where): string {
  const lastError = found.console.findLast((entry) => entry.level === 'error')
  const at = location(found.page.path, where)

  return [
    `Check ${at === '' ? 'the page' : at} at ${found.page.width}px: ${findingsOf(found).join(', ')}. Verify each finding and fix confirmed problems.`,
    ...(lastError === undefined
      ? []
      : ['', untrusted, `Latest console error: ${formatLog(lastError, where)}`]),
  ].join('\n')
}

/**
 * The marks as a message: the numbered marks and their notes with the page data the person
 * chose, and the screenshot as a PNG when they keep it attached.
 */
export function contextMessage({
  report,
  marks,
  include,
  where,
  shot,
  attach,
}: {
  report: Report
  marks: readonly Annotation[]
  include: Record<keyof Diagnostics, boolean>
  where: Where
  shot: Shot
  attach: boolean
}): { text: string; image?: File } {
  const text = formatContext(report, marks, include, where)

  return attach && shot instanceof Blob
    ? { text, image: new File([shot], 'quilt.png', { type: 'image/png' }) }
    : { text }
}

/**
 * Whether a window message is the preview page's own: sent by the frame's window, from the
 * preview's origin. A page that navigated elsewhere in the frame is not heard.
 */
export function fromPreview<Source>(
  event: { readonly source: Source | null; readonly origin: string },
  frame: Source | null | undefined,
  origin: string | null,
): boolean {
  return (
    frame !== null &&
    frame !== undefined &&
    origin !== null &&
    event.source === frame &&
    event.origin === origin
  )
}

/** A schema's verdict on one message, in the Standard Schema shape. */
export type PreviewMessageResult<Message> =
  | { readonly value: Message; readonly issues?: undefined }
  | { readonly issues: readonly { readonly message: string }[] }

/**
 * Decodes the page's messages: any schema in the Standard Schema shape (https://standardschema.dev),
 * such as a zod schema or one from Valibot, ArkType or Effect.
 */
export interface PreviewMessageSchema<Message> {
  readonly '~standard': {
    readonly validate: (
      // oxlint-disable-next-line anti-slop/no-unknown-parameters -- SAFETY: this is the parser at the boundary; it takes what the page sent and decodes it.
      value: unknown,
    ) => PreviewMessageResult<Message> | Promise<PreviewMessageResult<Message>>
  }
}

/** Decodes one message from the page and hands it on when it is what the host expects. */
export function receive<Message>(
  schema: PreviewMessageSchema<Message>,
  event: MessageEvent,
  deliver: (message: Message, origin: string) => void,
): void {
  const result = schema['~standard'].validate(event.data)

  const hand = (verdict: PreviewMessageResult<Message>) => {
    if (verdict.issues === undefined) {
      deliver(verdict.value, event.origin)
    }
  }

  if (result instanceof Promise) {
    void result.then(hand, () => {})
  } else {
    hand(result)
  }
}
