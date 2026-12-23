import {
  Camera,
  Check,
  Download,
  MessageSquarePlus,
  MousePointer2,
  Pencil,
  SquareDashedMousePointer,
  Trash2,
  Undo2,
  X,
  type LucideIcon,
} from 'lucide-react'
import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react'
import { createPortal } from 'react-dom'

import {
  connectQuilt,
  formatClick,
  formatLog,
  formatRequest,
  location,
  markLimit,
  type Annotation,
  type Diagnostics,
  type Mode,
  type QuiltConnection,
  type Report,
  type Where,
} from '@shuttle/quilt'

import { Button } from '../../components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../components/ui/tooltip'
import { cn } from '../../lib/cn'
import {
  contextMessage,
  findingsMessage,
  findingsOf,
  sent,
  type MarksChange,
  type PreviewSend,
  type Shot,
} from './preview-context'

/**
 * A page on a preview origin, or a document in a sandboxed frame. `bridged` says whether the
 * page is expected to serve Quilt's bridge; one that is not stays browse-only.
 */
export type QuiltPage =
  | { readonly kind: 'url'; readonly src: string; readonly bridged: boolean }
  | { readonly kind: 'file'; readonly doc: string; readonly file: string }

/** What a toolbar extension sees once the page is connected. */
export interface QuiltState {
  readonly connection: QuiltConnection
  /** The marks the person finished: a comment still being written is not among them. */
  readonly marks: readonly Annotation[]
  /** Whether the person has the marking tools out. The bar is quiet until they do. */
  readonly marking: boolean
}

const QuiltStateContext = createContext<QuiltState | null>(null)

/** The connected page, for controls given to `QuiltView` as `tools`. */
export function useQuiltState(): QuiltState {
  const state = useContext(QuiltStateContext)

  if (state === null) {
    throw new Error('useQuiltState is for the tools of a connected QuiltView')
  }

  return state
}

/** The words for where marks go: a draft in a session, or whatever the host does with them. */
export interface SendLabels {
  /** The button that sends, and what it says once it has. */
  readonly send: string
  readonly done: string
  /** Names the text that will be sent, in the review. */
  readonly preview: string
  readonly review: string
  readonly failed: string
  readonly unavailable: string
}

interface QuiltViewProps {
  page: QuiltPage
  where: Where
  /** The page's width in CSS pixels; 0 fills the space. */
  width: number
  canUpload: boolean
  onSend?: PreviewSend
  labels: SendLabels
  /** What the bar says while the page is not connected. */
  idle: string
  title: string
  onError?: () => void
  /**
   * Told when the person starts marking the page and when nothing of theirs is left on it, so
   * whatever shows the page does not draw it again under their marks.
   */
  onMarking?: (marking: boolean) => void
  /** Told the finished marks as they change, ready to send, for a host that sends them itself. */
  onMarks?: MarksChange
  frameRef?: Ref<HTMLIFrameElement>
  /** Controls after the frame's own tools, once the page is connected. They read it with `useQuiltState`. */
  tools?: ReactNode
  /** Controls of whatever shows the page, on the bar's far side, whether or not it is connected. */
  controls?: ReactNode
  /**
   * A place on the bar of whatever shows the page, for the Comment button and `controls`. The page
   * then has no bar of its own until the tools are out. Null while that place is not there yet.
   */
  slot?: HTMLElement | null
}

/** What the bar says once a file's frame shows something else. */
const STRAYED = 'Browse only · The page left the file. Reload to show the file again.'

const modeTools: [Mode, string, LucideIcon][] = [
  ['browse', 'Browse', MousePointer2],
  ['inspect', 'Inspect element', SquareDashedMousePointer],
  ['comment', 'Comment on element', MessageSquarePlus],
  ['draw', 'Draw on page', Pencil],
]

export function QuiltTool({
  label,
  icon: Icon,
  active,
  disabled,
  action,
}: {
  label: string
  icon: LucideIcon
  active?: boolean
  disabled?: boolean
  action: () => void
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          size="icon-sm"
          variant={active === true ? 'secondary' : 'ghost'}
          className={active === true ? 'text-brand bg-brand/15' : ''}
          disabled={disabled}
          onClick={action}
          aria-label={label}
          aria-pressed={active}
        >
          <Icon />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

/** The bar over a page that Quilt is not connected to: a line about it, and the same controls. */
export function PageBar({ children, controls }: { children?: ReactNode; controls?: ReactNode }) {
  return (
    <div
      className={cn(
        'text-muted-foreground flex shrink-0 items-center gap-0.5 border-b px-3 text-[11px]',
        // As tall as the bar it becomes, so the page does not move when it connects.
        controls == null ? 'py-1.5' : 'min-h-9 py-1 pr-2',
      )}
    >
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {controls}
    </div>
  )
}

/** A mark as the host keeps it, with where the comment box goes while it is being written. */
type Held = Annotation & { client: [number, number] }

/**
 * A page in a frame with Quilt's tools over it: inspect, comment, draw and browse, a screenshot,
 * a findings bar and a review of what is sent. Most of the time a page is only looked at, so the
 * tools are behind one button until they are wanted. It knows nothing of runs or sessions.
 */
export function QuiltView({
  page,
  where,
  width,
  canUpload,
  onSend,
  labels,
  idle,
  title,
  onError,
  onMarking,
  onMarks,
  frameRef,
  tools,
  controls,
  slot,
}: QuiltViewProps) {
  const channel = useRef<QuiltConnection | null>(null)
  // The connection, once the page says it is ready.
  const [live, setLive] = useState<QuiltConnection | null>(null)
  const [mode, setMode] = useState<Mode>('browse')
  /** Whether the person took the tools out. Marks keep them out until the marks are gone. */
  const [opened, setOpened] = useState(false)
  const [marks, setMarks] = useState<Held[]>([])
  const [report, setReport] = useState<Report | null>(null)
  const [shot, setShot] = useState<Shot>(null)
  const [saved, setSaved] = useState(false)
  const [checked, setChecked] = useState<Report | null>(null)
  const [dismissed, setDismissed] = useState(false)
  const [strayed, setStrayed] = useState(false)
  const loads = useRef(0)
  const shotRequest = useRef(0)
  const last = marks.at(-1)
  const pending = last?.tool === 'comment' && last.note === undefined ? last : null

  // The page checks itself once it is connected and whenever its width changes.
  useEffect(() => {
    if (live === null) {
      return
    }

    const timer = setTimeout(() => {
      live.report().then(
        (found) => {
          // A page that has not yet taken the width chosen is asked again when it has.
          if (width === 0 || found.page.width === width) {
            setChecked(found)
            setDismissed(false)
          }
        },
        () => setChecked(null),
      )
    }, 400)

    return () => clearTimeout(timer)
  }, [live, width])

  useEffect(() => () => channel.current?.close(), [])

  const marked = marks.length > 0 || report !== null
  const tellMarking = useEffectEvent((now: boolean) => onMarking?.(now))

  useEffect(() => tellMarking(marked), [marked])

  useEffect(() => {
    if (saved) {
      const timer = setTimeout(() => setSaved(false), 1800)
      return () => clearTimeout(timer)
    }
  }, [saved])

  useEffect(() => {
    if (shot !== 'pending') {
      return
    }

    const timer = setTimeout(() => setShot('failed'), 15000)
    return () => clearTimeout(timer)
  }, [shot])

  // Only marks the person has finished: a comment still being written is not shared.
  const finished = marks.filter((mark) => mark.tool !== 'comment' || mark.note !== undefined)

  const tellMarks = useEffectEvent(onMarks ?? (() => {}))
  const clearMarks = useEffectEvent(clear)
  const told = useRef(false)
  // What the marks say, so they are told again only when that changes.
  const markKey = JSON.stringify(finished.map(({ tool, note, element }) => [tool, note, element]))
  const tells = onMarks !== undefined

  useEffect(() => {
    const connection = live

    if (!tells || connection === null || finished.length === 0) {
      if (told.current) {
        told.current = false
        tellMarks(null)
      }

      return
    }

    let current = true

    const tell = (found: Report, drawn: Shot) => {
      if (current) {
        told.current = true

        tellMarks({
          ...contextMessage({
            report: found,
            marks: finished,
            include: { console: false, network: false, clicks: false },
            where,
            shot: drawn,
            attach: canUpload,
          }),
          count: finished.length,
          clear: () => clearMarks(),
        })
      }
    }

    connection.report().then(
      (found) => {
        tell(found, null)

        // A drawing says nothing without the page under it.
        if (canUpload && finished.some((mark) => mark.tool === 'draw')) {
          connection.capture().then(
            ({ image }) => tell(found, image),
            () => {},
          )
        }
      },
      () => {},
    )

    return () => {
      current = false
    }
    // oxlint-disable-next-line react/exhaustive-deps -- SAFETY: `markKey` stands for `finished`, which is a new list on every render.
  }, [live, markKey, tells])

  // A page that goes away takes its marks with it.
  useEffect(
    () => () => {
      if (told.current) {
        tellMarks(null)
      }
    },
    [],
  )

  function select(next: Mode) {
    setSaved(false)
    setMode(next)
    channel.current?.send(next)
  }

  /** Takes a tool, or puts them all away by going back to browsing. */
  function pick(next: Mode) {
    setOpened(next !== 'browse')
    select(next)
  }

  function close() {
    setReport(null)
    setShot(null)
    shotRequest.current += 1
  }

  function clear() {
    close()
    setMode('browse')
    setOpened(false)
    setMarks([])
    channel.current?.send('clear')
  }

  function undo() {
    channel.current?.send('undo')
    setMarks((current) => current.slice(0, -1))
  }

  function attach(frame: HTMLIFrameElement) {
    channel.current?.close()
    channel.current = null
    loads.current += 1
    setLive(null)
    setSaved(false)
    setChecked(null)
    clear()

    // A file's frame has an opaque origin: only its first load is the file, which Quilt may
    // trust with a connection. Anything after is a page it navigated to.
    if (page.kind === 'file' && loads.current > 1) {
      setStrayed(true)
      return
    }

    if (page.kind === 'url' && !page.bridged) {
      return
    }

    if (frame.contentWindow === null) {
      return
    }

    const target = page.kind === 'url' ? page.src : null

    channel.current = connectQuilt(frame.contentWindow, target, (event) => {
      switch (event.kind) {
        case 'ready':
          setLive(channel.current)
          break
        case 'leave':
          setLive(null)
          close()
          channel.current?.close()
          break
        case 'mark':
          setSaved(false)

          setMarks((current) =>
            current.length >= markLimit
              ? current
              : [...current, { ...event.mark, client: event.client }],
          )

          if (event.mark.tool !== 'draw') {
            setMode('browse')
          }

          break
        case 'escape':
          setMode('browse')
          setOpened(false)
          break
        // Answers to questions, which the connection hands to whoever asked.
        case 'report':
        case 'elements':
        case 'image':
        case 'failure':
          break
      }
    })
  }

  function review(screenshot: boolean) {
    const connection = channel.current

    if (connection === null) {
      return
    }

    select('browse')
    connection.report().then(setReport, close)

    if (screenshot) {
      shotRequest.current += 1
      const asked = shotRequest.current
      setShot('pending')

      // Only the latest screenshot asked for is shown; an earlier one that arrives late is not.
      const show = (next: Shot) => {
        if (asked === shotRequest.current) {
          setShot(next)
        }
      }

      connection.capture().then(
        ({ image }) => show(image),
        () => show('failed'),
      )
    }
  }

  const full = marks.length >= markLimit
  const busy = pending !== null || report !== null
  const toolsOut = opened || marked

  const marking = (
    <>
      {modeTools.map(([id, label, icon]) => (
        <QuiltTool
          key={id}
          label={label}
          icon={icon}
          active={id === (full ? 'browse' : mode)}
          disabled={busy || (id !== 'browse' && full)}
          action={() => pick(id === mode ? 'browse' : id)}
        />
      ))}
      <div className="bg-border mx-1 h-4 w-px" />
      <QuiltTool
        label="Take screenshot"
        icon={Camera}
        disabled={busy}
        action={() => review(true)}
      />
      <QuiltTool label="Undo last mark" icon={Undo2} disabled={busy || !last} action={undo} />
      <QuiltTool label="Clear marks and diagnostics" icon={Trash2} disabled={busy} action={clear} />
    </>
  )

  // It puts the tools away again too, as Browse does. Marks keep them out.
  const comment = (
    <Button
      variant={toolsOut ? 'secondary' : 'ghost'}
      size="sm"
      disabled={busy}
      aria-pressed={toolsOut}
      onClick={() => pick(toolsOut && !(marked && mode === 'browse') ? 'browse' : 'comment')}
    >
      {saved ? (
        <>
          <Check /> {labels.done}
        </>
      ) : (
        <>
          <MessageSquarePlus /> Comment
        </>
      )}
    </Button>
  )

  const contextButton = (
    <Button
      variant={last ? 'brand' : 'secondary'}
      size="sm"
      disabled={busy}
      title="Review marks, console, network and clicks"
      onClick={() => review(marks.some((mark) => mark.tool === 'draw'))}
    >
      Context{last ? ' · ' + marks.length : ''}
    </Button>
  )

  const agents =
    live === null ? null : (
      <QuiltStateContext value={{ connection: live, marks: finished, marking: toolsOut }}>
        {tools}
      </QuiltStateContext>
    )

  const findings = checked === null || dismissed ? [] : findingsOf(checked)
  return (
    <>
      {slot !== undefined ? (
        <>
          {slot === null
            ? null
            : createPortal(
                <>
                  {controls}
                  {agents}
                  {live === null ? (
                    <span title={idle}>
                      <Button variant="ghost" size="sm" disabled>
                        <MessageSquarePlus /> Comment
                      </Button>
                    </span>
                  ) : (
                    comment
                  )}
                </>,
                slot,
              )}
          {live !== null && toolsOut ? (
            <div className="flex shrink-0 flex-wrap items-center gap-0.5 border-b px-2 py-1">
              {marking}
              <span className="ml-auto" />
              {contextButton}
            </div>
          ) : null}
          {strayed ? <PageBar>{STRAYED}</PageBar> : null}
        </>
      ) : live !== null ? (
        <div className="flex shrink-0 flex-wrap items-center gap-0.5 border-b px-2 py-1">
          {toolsOut ? marking : comment}
          {agents}
          <span className="ml-auto" />
          {controls}
          {toolsOut ? contextButton : null}
        </div>
      ) : (
        <PageBar controls={controls}>{strayed ? STRAYED : idle}</PageBar>
      )}
      {findings.length > 0 && checked !== null && report === null ? (
        <div
          role="status"
          className="flex shrink-0 items-center gap-1 border-b px-3 py-1 text-[11px]"
        >
          <span className="min-w-0 flex-1 truncate">
            {checked.page.width}px · {findings.join(' · ')}
          </span>
          {onSend ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                if (sent(onSend, findingsMessage(checked, where))) {
                  setDismissed(true)
                }
              }}
            >
              {labels.send}
            </Button>
          ) : null}
          <Button size="xs" variant="ghost" onClick={() => setDismissed(true)}>
            Dismiss
          </Button>
        </div>
      ) : null}
      <div className="relative min-h-0 flex-1">
        <div className={cn('h-full overflow-auto', width > 0 && 'bg-muted/40')}>
          <div className="relative mx-auto h-full" style={{ width: width > 0 ? width : '100%' }}>
            {page.kind === 'url' ? (
              <iframe
                ref={frameRef}
                title={title}
                src={page.src}
                className="bg-background h-full w-full border-0"
                // oxlint-disable-next-line react/iframe-missing-sandbox -- SAFETY: previews run on separate origins and require scripts and same-origin for HMR.
                sandbox="allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-scripts allow-same-origin allow-downloads"
                onError={onError}
                onLoad={(event) => attach(event.currentTarget)}
              />
            ) : (
              <iframe
                ref={frameRef}
                title={title}
                srcDoc={page.doc}
                className="h-full w-full border-0 bg-white"
                sandbox="allow-scripts"
                referrerPolicy="no-referrer"
                onLoad={(event) => attach(event.currentTarget)}
              />
            )}
            {pending !== null ? (
              <div className="absolute inset-0 overflow-auto">
                <form
                  className="bg-popover absolute grid w-72 max-w-full gap-2 rounded-xl border p-3 shadow-xl"
                  style={{
                    left: `max(0px,min(${pending.client[0] + 14}px,100% - 18rem))`,
                    top: `max(0px,min(${pending.client[1] + 14}px,100% - 10rem))`,
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      undo()
                    }
                  }}
                  onSubmit={(event) => {
                    event.preventDefault()
                    const entry = new FormData(event.currentTarget).get('note')
                    const note = entry instanceof File ? '' : (entry ?? '').trim()

                    if (note !== '') {
                      setMarks([...marks.slice(0, -1), { ...pending, note }])
                    }
                  }}
                >
                  <code className="truncate text-xs">{pending.element.selector}</code>
                  <textarea
                    name="note"
                    aria-label="Element comment"
                    autoFocus
                    required
                    maxLength={1000}
                    rows={2}
                    className="bg-background w-full resize-none rounded-md border p-2 text-xs"
                    placeholder="What should change?"
                    onKeyDown={(event) => {
                      if (
                        event.key === 'Enter' &&
                        !event.shiftKey &&
                        !event.nativeEvent.isComposing
                      ) {
                        event.preventDefault()
                        event.currentTarget.form?.requestSubmit()
                      }
                    }}
                  />
                  <div className="flex justify-end gap-1">
                    <Button size="sm" variant="ghost" onClick={undo}>
                      Cancel
                    </Button>
                    <Button size="sm" type="submit">
                      Pin comment
                    </Button>
                  </div>
                </form>
              </div>
            ) : null}
          </div>
        </div>
        {pending !== null ? null : report ? (
          <ContextReview
            report={report}
            marks={marks}
            where={where}
            shot={shot}
            close={close}
            canUpload={canUpload}
            onSend={onSend}
            labels={labels}
            done={() => {
              clear()
              setSaved(true)
            }}
          />
        ) : live !== null && mode !== 'browse' && !full ? (
          <div className="bg-popover text-popover-foreground pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border px-3 py-1.5 text-xs whitespace-nowrap shadow-lg">
            {mode === 'draw'
              ? 'Drag to draw'
              : mode === 'inspect'
                ? 'Pick an element'
                : 'Click to comment'}{' '}
            · Esc to exit
          </div>
        ) : null}
      </div>
    </>
  )
}

const groups: [keyof Diagnostics, string][] = [
  ['console', 'Console'],
  ['network', 'Network'],
  ['clicks', 'Clicks'],
]

function linesOf(report: Report, key: keyof Diagnostics, where: Where): string[] {
  switch (key) {
    case 'console':
      return report.console.map((entry) => formatLog(entry, where))
    case 'network':
      return report.network.map((entry) => formatRequest(entry, where))
    case 'clicks':
      return report.clicks.map((entry) => formatClick(entry, where))
  }
}

function ContextReview({
  report,
  marks,
  where,
  shot,
  close,
  canUpload,
  onSend,
  labels,
  done,
}: {
  report: Report
  marks: Annotation[]
  where: Where
  shot: Shot
  close: () => void
  done: () => void
  canUpload: boolean
  onSend: PreviewSend | undefined
  labels: SendLabels
}) {
  const [include, setInclude] = useState({ console: false, network: false, clicks: false })
  const [attach, setAttach] = useState(canUpload)
  const [error, setError] = useState(false)
  const imageRef = useRef<HTMLImageElement>(null)
  const linkRef = useRef<HTMLAnchorElement>(null)
  const message = contextMessage({ report, marks, include, where, shot, attach })

  useEffect(() => {
    if (!(shot instanceof Blob)) {
      return
    }

    const preview = URL.createObjectURL(shot)

    if (imageRef.current && linkRef.current) {
      imageRef.current.src = preview
      linkRef.current.href = preview
    }

    return () => URL.revokeObjectURL(preview)
  }, [shot])

  function stage() {
    if (sent(onSend, message.text, message.image)) {
      done()
    } else {
      setError(true)
    }
  }

  return (
    <div
      className="bg-background absolute inset-0 flex flex-col text-xs"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          close()
        }
      }}
    >
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <strong>Browser context</strong>
        <span className="text-muted-foreground truncate font-mono">
          {location(report.page.path, where)}
        </span>
        <Button
          autoFocus
          className="ml-auto"
          variant="ghost"
          size="icon-xs"
          aria-label="Back to preview"
          onClick={close}
        >
          <X />
        </Button>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3">
        <div>
          <p className="truncate font-medium">{report.page.title}</p>
          <p className="text-muted-foreground mt-1">
            {report.page.width}×{report.page.height} @{report.page.dpr}x · {report.page.timing}
          </p>
        </div>
        {shot === 'pending' ? (
          <p role="status">Capturing the viewport…</p>
        ) : shot === 'failed' ? (
          <p role="alert" className="text-destructive">
            Screenshot unavailable. You can still add the element details.
          </p>
        ) : shot instanceof Blob ? (
          <div className="space-y-2">
            <img
              className="max-h-64 w-full rounded-md border object-contain"
              alt="Quilt screenshot"
              ref={imageRef}
            />
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={attach}
                  disabled={!canUpload}
                  onChange={(event) => setAttach(event.target.checked)}
                />
                {canUpload ? 'Attach screenshot' : 'Uploads unavailable'}
              </label>
              <Button asChild size="xs" variant="outline">
                <a download="quilt.png" ref={linkRef}>
                  <Download /> Download
                </a>
              </Button>
            </div>
          </div>
        ) : null}
        {marks.map((mark, index) => (
          <div key={index} className="flex gap-2">
            <span
              className={cn(
                'grid size-5 shrink-0 place-items-center rounded-full text-[11px] text-white',
                mark.tool === 'draw' ? 'bg-rose-600' : 'bg-violet-600',
              )}
            >
              {index + 1}
            </span>
            <div className="min-w-0">
              <code className="block truncate leading-5">{mark.element.selector}</code>
              {mark.note !== undefined ? (
                <p className="break-words whitespace-pre-wrap">{mark.note}</p>
              ) : null}
              {mark.element.component !== undefined ? (
                <p className="text-muted-foreground truncate font-mono">{mark.element.component}</p>
              ) : null}
              <p className="text-muted-foreground truncate">{mark.element.text}</p>
            </div>
          </div>
        ))}
        <div className="divide-y rounded-lg border">
          {groups.map(([key, label]) => (
            <div key={key} className="p-2">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  disabled={report[key].length === 0}
                  checked={include[key]}
                  onChange={(event) => setInclude({ ...include, [key]: event.target.checked })}
                />
                {label}
                <span className="text-muted-foreground ml-auto tabular-nums">
                  {report[key].length}
                </span>
              </label>
              {include[key] ? (
                <div className="bg-muted mt-2 max-h-36 overflow-auto rounded p-2 font-mono text-[11px] break-all whitespace-pre-wrap">
                  {linesOf(report, key, where).join('\n')}
                </div>
              ) : null}
            </div>
          ))}
        </div>
        <details>
          <summary className="text-muted-foreground cursor-pointer">
            {labels.preview} · {message.text.length.toLocaleString()} characters
          </summary>
          <pre className="mt-2 text-[11px] break-all whitespace-pre-wrap">{message.text}</pre>
        </details>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t p-3">
        <span className="text-muted-foreground">
          {error ? labels.failed : onSend ? labels.review : labels.unavailable}
        </span>
        <Button size="sm" variant="brand" disabled={!onSend || shot === 'pending'} onClick={stage}>
          {labels.send}
        </Button>
      </div>
    </div>
  )
}
