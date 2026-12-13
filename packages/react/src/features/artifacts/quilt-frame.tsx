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
import { useEffect, useRef, useState } from 'react'

import {
  connectQuilt,
  formatContext,
  markLimit,
  type QuiltConnection,
  type Annotation,
  type Command,
  type Diagnostics,
  type Mode,
  type Report,
} from '@shuttle/quilt'

import { Button } from '../../components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../components/ui/tooltip'
import { cn } from '../../lib/cn'

interface QuiltProps {
  src: string
  port: number | null
  canUpload: boolean
  append?: (text: string, image?: File) => boolean
  onError: () => void
}

const tools: [Mode, string, LucideIcon][] = [
  ['browse', 'Browse', MousePointer2],
  ['inspect', 'Inspect element', SquareDashedMousePointer],
  ['comment', 'Comment on element', MessageSquarePlus],
  ['draw', 'Draw on page', Pencil],
]

function Tool({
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

type Shot = 'pending' | 'failed' | Blob | null

export function QuiltFrame({ src, port, append, canUpload, onError }: QuiltProps) {
  const channel = useRef<QuiltConnection | null>(null)
  const [ready, setReady] = useState(false)
  const [mode, setMode] = useState<Mode>('browse')
  const [marks, setMarks] = useState<Annotation[]>([])
  const [report, setReport] = useState<Report | null>(null)
  const [shot, setShot] = useState<Shot>(null)
  const [saved, setSaved] = useState(false)
  const last = marks.at(-1)
  const pending = last?.tool === 'comment' && last.note === undefined ? last : null

  useEffect(() => () => channel.current?.close(), [])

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

  function send(command: Command) {
    channel.current?.send(command)
  }

  function select(next: Mode) {
    setSaved(false)
    setMode(next)
    send(next)
  }

  function close() {
    setReport(null)
    setShot(null)
  }

  function clear() {
    close()
    setMode('browse')
    setMarks([])
    send('clear')
  }

  function undo() {
    send('undo')
    setMarks((current) => current.slice(0, -1))
  }

  function attach(frame: HTMLIFrameElement) {
    channel.current?.close()
    setReady(false)
    setSaved(false)
    clear()

    if (port === null || frame.contentWindow === null) {
      return
    }

    channel.current = connectQuilt(frame.contentWindow, src, (event) => {
      switch (event.kind) {
        case 'ready':
          setReady(true)
          break
        case 'leave':
          setReady(false)
          close()
          channel.current?.close()
          break
        case 'mark':
          setSaved(false)
          setMarks((current) => (current.length >= markLimit ? current : [...current, event.mark]))

          if (event.mark.tool !== 'draw') {
            setMode('browse')
          }

          break
        case 'escape':
          setMode('browse')
          break
        case 'report':
          setReport(event.report)
          break
        case 'image':
          setShot((current) => (current === 'pending' ? event.image : current))
          break
        case 'failure':
          setShot((current) => (current === 'pending' ? 'failed' : current))
          break
      }
    })
  }

  function review(screenshot: boolean) {
    select('browse')
    send('report')

    if (screenshot) {
      setShot('pending')
      send('capture')
    }
  }

  const full = marks.length >= markLimit
  const busy = pending !== null || report !== null

  return (
    <>
      {ready ? (
        <div className="flex shrink-0 flex-wrap items-center gap-0.5 border-b px-2 py-1">
          {tools.map(([id, title, icon]) => (
            <Tool
              key={id}
              label={title}
              icon={icon}
              active={id === (full ? 'browse' : mode)}
              disabled={busy || (id !== 'browse' && full)}
              action={() => select(id === mode ? 'browse' : id)}
            />
          ))}
          <div className="bg-border mx-1 h-4 w-px" />
          <Tool label="Take screenshot" icon={Camera} disabled={busy} action={() => review(true)} />
          <Tool label="Undo last mark" icon={Undo2} disabled={busy || !last} action={undo} />
          <Tool label="Clear marks and diagnostics" icon={Trash2} disabled={busy} action={clear} />
          <Button
            variant={last ? 'brand' : 'secondary'}
            size="sm"
            className="ml-auto"
            disabled={busy}
            title="Review marks, console, network and clicks"
            onClick={() => review(marks.some((mark) => mark.tool === 'draw'))}
          >
            {saved ? (
              <>
                <Check /> Added
              </>
            ) : (
              <>Context{last ? ' · ' + marks.length : ''}</>
            )}
          </Button>
        </div>
      ) : (
        <div className="text-muted-foreground border-b px-3 py-1.5 text-[11px]">
          {port === null
            ? 'Browse only · Open a sandbox port to annotate it.'
            : 'Browse only · Quilt tools require a connected preview.'}
        </div>
      )}
      <div className="relative min-h-0 flex-1">
        <iframe
          title="Browser preview"
          src={src}
          className="bg-background h-full w-full border-0"
          // oxlint-disable-next-line react/iframe-missing-sandbox -- SAFETY: sandbox previews run on separate origins and require scripts and same-origin for HMR.
          sandbox="allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-scripts allow-same-origin allow-downloads"
          onError={onError}
          onLoad={(event) => attach(event.currentTarget)}
        />
        {pending !== null ? (
          <div className="absolute inset-0 overflow-auto">
            <form
              className="bg-popover absolute grid w-72 max-w-full gap-2 rounded-xl border p-3 shadow-xl"
              style={{
                left: `max(0px,min(${pending.x + 14}px,100% - 18rem))`,
                top: `max(0px,min(${pending.y + 14}px,100% - 10rem))`,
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
              <code className="truncate text-xs">{pending.selector}</code>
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
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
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
        ) : report && port !== null ? (
          <ContextReview
            report={report}
            marks={marks}
            port={port}
            shot={shot}
            close={close}
            canUpload={canUpload}
            append={append}
            done={() => {
              clear()
              setSaved(true)
            }}
          />
        ) : ready && mode !== 'browse' && !full ? (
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

function ContextReview({
  report,
  marks,
  port,
  shot,
  close,
  canUpload,
  append,
  done,
}: {
  report: Report
  marks: Annotation[]
  port: number
  shot: Shot
  close: () => void
  done: () => void
  canUpload: boolean
  append: QuiltProps['append']
}) {
  const [include, setInclude] = useState({ console: false, network: false, clicks: false })
  const [attach, setAttach] = useState(canUpload)
  const [error, setError] = useState(false)
  const imageRef = useRef<HTMLImageElement>(null)
  const linkRef = useRef<HTMLAnchorElement>(null)
  const text = formatContext(report, marks, include, port)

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
    const file =
      attach && shot instanceof Blob
        ? new File([shot], 'quilt.png', { type: 'image/png' })
        : undefined

    if (append?.(text, file) === true) {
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
          :{port}
          {report.path}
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
          <p className="truncate font-medium">{report.title}</p>
          <p className="text-muted-foreground mt-1">
            {report.viewport} · {report.timing}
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
              <code className="block truncate leading-5">{mark.selector}</code>
              {mark.note !== undefined ? (
                <p className="break-words whitespace-pre-wrap">{mark.note}</p>
              ) : null}
              <p className="text-muted-foreground truncate">{mark.text}</p>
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
                  {report[key].join('\n')}
                </div>
              ) : null}
            </div>
          ))}
        </div>
        <details>
          <summary className="text-muted-foreground cursor-pointer">
            Preview draft · {text.length.toLocaleString()} characters
          </summary>
          <pre className="mt-2 text-[11px] break-all whitespace-pre-wrap">{text}</pre>
        </details>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t p-3">
        <span className="text-muted-foreground">
          {error
            ? 'Check that the composer is editable and has room for the attachment.'
            : append
              ? 'Check for private data before adding.'
              : 'No editable draft in this session.'}
        </span>
        <Button size="sm" variant="brand" disabled={!append || shot === 'pending'} onClick={stage}>
          Add to draft
        </Button>
      </div>
    </div>
  )
}
