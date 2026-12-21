import { Monitor, Smartphone, Tablet } from 'lucide-react'
import {
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react'

import { Button } from '../../components/ui/button'
import { cn } from '../../lib/cn'
import {
  fromPreview,
  receive,
  type PreviewMessageSchema,
  type PreviewSend,
} from './preview-context'
import { QuiltView, type SendLabels } from './quilt-view'

/** Widths to try a page at, in CSS pixels. Fit (0) fills the space. */
export const previewSizes = [
  { name: 'Fit', width: 0, icon: Monitor },
  { name: 'Tablet', width: 768, icon: Tablet },
  { name: 'Phone', width: 390, icon: Smartphone },
] as const

/** Buttons for the page's width: fit, tablet and phone. */
export function ScreenSizes({
  width,
  onChange,
}: {
  width: number
  onChange: (width: number) => void
}) {
  return (
    <div className="flex items-center" role="group" aria-label="Screen size">
      {previewSizes.map((size) => (
        <Button
          key={size.name}
          size="icon-sm"
          variant={width === size.width ? 'secondary' : 'ghost'}
          aria-label={size.width === 0 ? size.name : `${size.name} (${size.width}px)`}
          title={size.width === 0 ? size.name : `${size.name} · ${size.width}px`}
          aria-pressed={width === size.width}
          onClick={() => onChange(size.width)}
        >
          <size.icon />
        </Button>
      ))}
    </div>
  )
}

/** What a host can do with the page in a `PreviewFrame`, through its `ref`. It posts `Outgoing`. */
export interface PreviewFrameHandle<Outgoing = never> {
  /**
   * Posts a message to the page while it is on `src`'s origin; a page that navigated elsewhere
   * does not get it. False when there is no page to post to yet.
   */
  post: (message: Outgoing, transfer?: Transferable[]) => boolean
  /** The frame's window, or null before it has loaded. */
  contentWindow: () => Window | null
  /** `src`'s origin: where `post` sends and what `onMessage` hears. Null for an invalid `src`. */
  readonly origin: string | null
  /** Loads `src` again. The connection starts afresh and the marks are cleared. */
  reload: () => void
}

/**
 * The page's own messages, for a host that speaks its own protocol with the page. Each window
 * message from the frame on `src`'s origin is decoded with `messageSchema`; what does not decode
 * is dropped.
 */
export type PreviewMessages<Incoming> =
  | { messageSchema?: undefined; onMessage?: undefined }
  | {
      messageSchema: PreviewMessageSchema<Incoming>
      onMessage: (message: Incoming, origin: string) => void
    }

/** `Incoming` is what the page's messages decode to, `Outgoing` what the host posts it. */
export type PreviewFrameProps<Incoming = never, Outgoing = never> = PreviewFrameOptions<Outgoing> &
  PreviewMessages<Incoming>

export interface PreviewFrameOptions<Outgoing = never> {
  /** The page: an absolute URL on a preview origin that serves Quilt's bridge. */
  src: string
  /**
   * The page's width in CSS pixels, 0 to fill the space. Given without `onWidthChange`, the host
   * controls it and the size buttons are hidden. Left out, the frame has its own size buttons.
   */
  width?: number
  /** Shows the size buttons for a controlled `width`, and hears which was chosen. */
  onWidthChange?: (width: number) => void
  /**
   * Called when the person sends what they gathered: their numbered marks with each element's
   * description and comment, the page data they chose, and a PNG when they keep the screenshot
   * attached. Return `false` when it could not be taken, to keep the marks for another try.
   */
  onSend: PreviewSend
  /** The host's own controls, in the bar above the page, before the size buttons. */
  toolbar?: ReactNode
  className?: string
  /** The frame's accessible name. */
  title?: string
  /** Whether a screenshot may go with what is sent. */
  canAttach?: boolean
  ref?: Ref<PreviewFrameHandle<Outgoing>>
}

const sendLabels: SendLabels = {
  send: 'Send',
  done: 'Sent',
  preview: 'Preview message',
  review: 'Check for private data before sending.',
  failed: 'It could not be sent. Try again.',
  unavailable: 'Sending is unavailable.',
}

/**
 * Any web page on a preview origin, with Quilt's tools over it and its screen sizes, outside a
 * session: no run, no backend, no `<Shuttle.Provider>`. It needs a `TooltipProvider` (from
 * `@swirls/shuttle/react/ui`) above it, and a page that serves Quilt's bridge with the host's
 * origin allowed (see `@swirls/shuttle/quilt/worker`). A page without the bridge can still be
 * browsed.
 */
export function PreviewFrame<Incoming = never, Outgoing = never>({
  src,
  width,
  onWidthChange,
  onSend,
  messageSchema,
  onMessage,
  toolbar,
  className,
  title = 'Preview',
  canAttach = true,
  ref,
}: PreviewFrameProps<Incoming, Outgoing>) {
  const [ownWidth, setOwnWidth] = useState(0)
  const [loads, setLoads] = useState(0)
  const frame = useRef<HTMLIFrameElement>(null)
  const url = URL.parse(src)
  const origin = url === null || url.origin === 'null' ? null : url.origin
  const shown = width ?? ownWidth
  const sized = width === undefined || onWidthChange !== undefined

  useImperativeHandle(
    ref,
    () => ({
      post: (message, transfer = []) => {
        const target = frame.current?.contentWindow

        if (target == null || origin === null) {
          return false
        }

        target.postMessage(message, origin, transfer)
        return true
      },
      contentWindow: () => frame.current?.contentWindow ?? null,
      origin,
      reload: () => setLoads((count) => count + 1),
    }),
    [origin],
  )

  const hear = useEffectEvent((event: MessageEvent) => {
    if (messageSchema !== undefined && fromPreview(event, frame.current?.contentWindow, origin)) {
      receive(messageSchema, event, onMessage)
    }
  })

  useEffect(() => {
    window.addEventListener('message', hear)
    return () => window.removeEventListener('message', hear)
  }, [])

  function resize(next: number) {
    if (width === undefined) {
      setOwnWidth(next)
    }

    onWidthChange?.(next)
  }

  return (
    <div className={cn('flex h-full min-h-0 flex-col', className)}>
      {toolbar !== undefined || sized ? (
        <div className="flex h-9 shrink-0 items-center gap-1 border-b px-2">
          <div className="flex min-w-0 flex-1 items-center gap-1">{toolbar}</div>
          {sized ? <ScreenSizes width={shown} onChange={resize} /> : null}
        </div>
      ) : null}
      <QuiltView
        key={JSON.stringify([src, loads])}
        page={{ kind: 'url', src, bridged: origin !== null }}
        where={{ host: url?.host ?? '' }}
        width={shown}
        canUpload={canAttach}
        onSend={onSend}
        labels={sendLabels}
        idle="Browse only · Quilt tools require a page that serves the bridge."
        title={title}
        frameRef={frame}
      />
    </div>
  )
}
