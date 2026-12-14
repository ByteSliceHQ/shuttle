import { useMutation } from '@tanstack/react-query'
import {
  Bot,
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
  answerBrowserQuery,
  browserQuerySchema,
  browserTargetSchema,
  connectQuilt,
  formatClick,
  formatContext,
  formatFindings,
  formatLog,
  formatRequest,
  location,
  markLimit,
  untrusted,
  type Annotation,
  type BrowserAnswer,
  type Diagnostics,
  type Mode,
  type QuiltConnection,
  type Report,
  type Where,
} from '@shuttle/quilt'
import { useLiveFold, useRunStore } from '@swirls/looms/react'

import { Button } from '../../components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../components/ui/tooltip'
import { cn } from '../../lib/cn'
import { useApi } from '../../shuttle'
import { browserRequests, browserRequestTtlMs, type BrowserRequest } from './browser-requests'

/** A server's page on a preview origin, or a workspace file in a sandboxed frame. */
export type QuiltPage =
  | { readonly kind: 'url'; readonly src: string; readonly port: number | null }
  | { readonly kind: 'file'; readonly doc: string; readonly file: string }

interface QuiltProps {
  runId: string
  page: QuiltPage
  /** The page's width in CSS pixels; 0 fills the pane. */
  width: number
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

const agentsKey = 'shuttle.quilt.agents'

/** Whether agents may inspect previews. A person turns it off for every preview at once. */
function readAgentsAllowed(): boolean {
  try {
    return localStorage.getItem(agentsKey) !== 'off'
  } catch {
    return true
  }
}

function writeAgentsAllowed(allowed: boolean) {
  try {
    localStorage.setItem(agentsKey, allowed ? 'on' : 'off')
  } catch {
    // Private mode: the choice lasts as long as the tab.
  }
}

/** The largest screenshot an answer carries, as base64. */
const maxImageChars = 3_000_000

async function base64Of(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''

  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000))
  }

  return btoa(binary)
}

/** What an agent asked, checked: the question came from the agent, through the run, unchecked. */
function readRequest(request: BrowserRequest) {
  let raw: unknown

  try {
    raw = JSON.parse(request.query)
  } catch {
    return { ok: false, error: 'The question was not JSON.' } as const
  }

  const query = browserQuerySchema.safeParse(raw)

  if (!query.success) {
    return {
      ok: false,
      error:
        'The question was not understood: ' +
        query.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`).join('; '),
    } as const
  }

  const target = browserTargetSchema.safeParse(raw)

  return {
    ok: true,
    query: query.data,
    port: target.success ? target.data.port : undefined,
  } as const
}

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

/** A mark as the host keeps it, with where the comment box goes while it is being written. */
type Held = Annotation & { client: [number, number] }

/** What the page's own checks, console and network say is worth a look, or nothing. */
function findingsOf(report: Report): string[] {
  const { errors, failedRequests, failedResources } = report.totals
  const failed = failedRequests + failedResources

  return [
    ...(errors === 0 ? [] : [errors + (errors === 1 ? ' console error' : ' console errors')]),
    ...(failed === 0 ? [] : [failed + (failed === 1 ? ' failed request' : ' failed requests')]),
    ...formatFindings(report.page),
  ]
}

export function QuiltFrame({ runId, page, width, append, canUpload, onError }: QuiltProps) {
  const api = useApi()
  const channel = useRef<QuiltConnection | null>(null)
  const [ready, setReady] = useState(false)
  const [mode, setMode] = useState<Mode>('browse')
  const [marks, setMarks] = useState<Held[]>([])
  const [report, setReport] = useState<Report | null>(null)
  const [shot, setShot] = useState<Shot>(null)
  const [saved, setSaved] = useState(false)
  const [agentsAllowed, setAgentsAllowed] = useState(readAgentsAllowed)
  const [agentRead, setAgentRead] = useState<string | null>(null)
  const [checked, setChecked] = useState<Report | null>(null)
  const [dismissed, setDismissed] = useState(false)
  const [strayed, setStrayed] = useState(false)
  const loads = useRef(0)
  const shotRequest = useRef(0)
  const answered = useRef(new Set<string>())
  const requests = useLiveFold(useRunStore(runId), browserRequests)
  const answer = useMutation(api.sandbox.browserAnswer.mutationOptions())
  const last = marks.at(-1)
  const pending = last?.tool === 'comment' && last.note === undefined ? last : null
  const port = page.kind === 'url' ? page.port : null

  const where: Where =
    page.kind === 'url'
      ? { port: page.port ?? undefined, host: new URL(page.src).host }
      : { file: page.file }

  // The page checks itself once it is connected and whenever its width changes.
  useEffect(() => {
    const connection = channel.current

    if (!ready || connection === null) {
      return
    }

    const timer = setTimeout(() => {
      connection.report().then(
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
  }, [ready, width])

  useEffect(() => () => channel.current?.close(), [])

  useEffect(() => {
    if (saved) {
      const timer = setTimeout(() => setSaved(false), 1800)
      return () => clearTimeout(timer)
    }
  }, [saved])

  useEffect(() => {
    if (agentRead !== null) {
      const timer = setTimeout(() => setAgentRead(null), 5000)
      return () => clearTimeout(timer)
    }
  }, [agentRead])

  // Only marks the person has finished: a comment still being written is not shared.
  const finished = marks.filter((mark) => mark.tool !== 'comment' || mark.note !== undefined)

  async function respond(connection: QuiltConnection, request: BrowserRequest) {
    const asked = readRequest(request)
    let reply: BrowserAnswer

    if (!agentsAllowed) {
      reply = {
        text: 'The person has turned off agent access to their browser preview. Ask them what they see instead.',
        failed: true,
      }
    } else if (!asked.ok) {
      reply = { text: asked.error, failed: true }
    } else {
      // A page on the port the agent named answers first. This one answers a moment later.
      if (asked.port !== undefined && asked.port !== port) {
        await new Promise((resolve) => setTimeout(resolve, 1500))
      }

      reply = await answerBrowserQuery(connection, asked.query, finished, where)

      if (asked.port !== undefined && port !== null && asked.port !== port) {
        reply = {
          ...reply,
          text: `This page is on port ${port}, not ${asked.port}.\n${reply.text}`,
        }
      }

      if (reply.failed !== true) {
        setAgentRead(asked.query.what === 'marks' ? 'your marks' : asked.query.what)
      }
    }

    const image = reply.image === undefined ? undefined : await base64Of(reply.image)
    const fits = image === undefined || image.length <= maxImageChars

    answer.mutate({
      id: runId,
      runKey: request.runKey,
      requestId: request.requestId,
      text: fits
        ? reply.text
        : reply.text + ' The screenshot was too large to send: ask for an element.',
      image: fits ? image : undefined,
      failed: reply.failed,
    })
  }

  // An agent's question arrives live from the run. This page answers it when it is connected,
  // and the agent hears whichever browser answers first.
  useEffect(() => {
    const connection = channel.current

    if (!ready || connection === null) {
      return
    }

    for (const request of requests) {
      if (
        answered.current.has(request.requestId) ||
        Date.now() - request.at > browserRequestTtlMs
      ) {
        continue
      }

      answered.current.add(request.requestId)
      void respond(connection, request)
    }
  })

  useEffect(() => {
    if (shot !== 'pending') {
      return
    }

    const timer = setTimeout(() => setShot('failed'), 15000)
    return () => clearTimeout(timer)
  }, [shot])

  function select(next: Mode) {
    setSaved(false)
    setMode(next)
    channel.current?.send(next)
  }

  function close() {
    setReport(null)
    setShot(null)
    shotRequest.current += 1
  }

  function clear() {
    close()
    setMode('browse')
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
    setReady(false)
    setSaved(false)
    setChecked(null)
    clear()

    // A file's frame has an opaque origin: only its first load is the file, which Quilt may
    // trust with a connection. Anything after is a page it navigated to.
    if (page.kind === 'file' && loads.current > 1) {
      setStrayed(true)
      return
    }

    if (port === null && page.kind === 'url') {
      return
    }

    if (frame.contentWindow === null) {
      return
    }

    const target = page.kind === 'url' ? page.src : null

    channel.current = connectQuilt(frame.contentWindow, target, (event) => {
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

  function allowAgents() {
    writeAgentsAllowed(!agentsAllowed)
    setAgentsAllowed(!agentsAllowed)
  }

  const full = marks.length >= markLimit
  const busy = pending !== null || report !== null
  const findings = checked === null || dismissed ? [] : findingsOf(checked)

  function draftFindings(found: Report) {
    const lastError = found.console.findLast((entry) => entry.level === 'error')
    const at = location(found.page.path, where)

    const note = [
      `Check ${at === '' ? 'the page' : at} at ${found.page.width}px: ${findingsOf(found).join(', ')}. Verify each finding and fix confirmed problems.`,
      ...(lastError === undefined
        ? []
        : ['', untrusted, `Latest console error: ${formatLog(lastError, where)}`]),
    ].join('\n')

    if (append?.(note) === true) {
      setDismissed(true)
    }
  }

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
          <div className="bg-border mx-1 h-4 w-px" />
          <Tool
            label={
              agentsAllowed
                ? 'Agents can inspect this page. Turn off'
                : 'Agents cannot inspect this page. Turn on'
            }
            icon={Bot}
            active={agentsAllowed}
            action={allowAgents}
          />
          <span role="status" className="text-muted-foreground ml-1 truncate text-[11px]">
            {agentRead === null ? '' : `An agent read ${agentRead}`}
          </span>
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
          {strayed
            ? 'Browse only · The page left the file. Reload to show the file again.'
            : page.kind === 'file'
              ? 'Starting the page…'
              : port === null
                ? 'Browse only · Open a sandbox port to annotate it.'
                : 'Browse only · Quilt tools require a connected preview.'}
        </div>
      )}
      {findings.length > 0 && checked !== null && report === null ? (
        <div
          role="status"
          className="flex shrink-0 items-center gap-1 border-b px-3 py-1 text-[11px]"
        >
          <span className="min-w-0 flex-1 truncate">
            {checked.page.width}px · {findings.join(' · ')}
          </span>
          {append ? (
            <Button size="xs" variant="outline" onClick={() => draftFindings(checked)}>
              Add to draft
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
                title="Browser preview"
                src={page.src}
                className="bg-background h-full w-full border-0"
                // oxlint-disable-next-line react/iframe-missing-sandbox -- SAFETY: sandbox previews run on separate origins and require scripts and same-origin for HMR.
                sandbox="allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-scripts allow-same-origin allow-downloads"
                onError={onError}
                onLoad={(event) => attach(event.currentTarget)}
              />
            ) : (
              <iframe
                title="Browser preview"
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
  append,
  done,
}: {
  report: Report
  marks: Annotation[]
  where: Where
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
  const text = formatContext(report, marks, include, where)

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
