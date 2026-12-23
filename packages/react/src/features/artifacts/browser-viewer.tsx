import { useQuery } from '@tanstack/react-query'
import {
  ArrowLeft,
  ArrowRight,
  CodeXml,
  Download,
  ExternalLink,
  FileCode2,
  Globe,
  RotateCw,
} from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

import { quiltDocument } from '@shuttle/quilt'

import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { EmptyState } from '../../components/ui/panel'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select'
import { capabilitiesQuery, useApi, useShuttleHost } from '../../shuttle'
import type { MarksChange, PreviewSend } from '../preview/preview-context'
import { ScreenSizes } from '../preview/preview-frame'
import { PageBar } from '../preview/quilt-view'
import { previewAddress, previewName, useRunProgress } from '../sessions/session-progress'
import { tabTitleForKind } from '../sessions/session-tabs'
import type { ArtifactAddress, ArtifactViewProps } from './artifact-types'
import { QuiltFrame } from './quilt-frame'
import { loopbackPreviewPort, resolveBrowserTarget, workspaceFileOf } from './sandbox'

/** The most HTML files the empty state offers. */
const offeredFiles = 8

/** How often a file's page is read again while the session is working. */
const WORKING_REREAD_MS = 4_000

/**
 * The Browser artifact: a page from the session's sandbox, a workspace file or an address, with
 * Quilt's tools over it. It reads only the run it is given, so it is the same thing in a session's
 * artifacts pane and embedded on a page of the host's own.
 */
export function BrowserViewer({
  runId,
  target,
  onRetarget,
  send,
  onMarks,
  openTab,
  address = 'editable',
  empty,
}: {
  runId: string
  target: string
  onRetarget: (title: string, nextTarget: string) => void
  /** Takes what the person marked on the page. */
  send?: PreviewSend
  /** Told the marks on the page as they change. */
  onMarks?: MarksChange
  openTab?: ArtifactViewProps['open']
  address?: ArtifactAddress
  /** Shown while there is no page. Left out, a way to open one. */
  empty?: ReactNode
}) {
  const api = useApi()
  const host = useShuttleHost()
  const { data: capabilities } = useQuery(capabilitiesQuery(host))
  const previews = capabilities?.previews ?? true

  // Where this session's sandbox answers previews. It does not change, so it is asked once.
  const { data: preview, isError: previewFailed } = useQuery({
    ...api.sandbox.preview.queryOptions({ input: { id: runId }, staleTime: Infinity }),
    enabled: previews,
  })

  const [reload, setReload] = useState(0)
  const [width, setWidth] = useState(0)
  const [draft, setDraft] = useState(target)
  const [syncedTarget, setSyncedTarget] = useState(target)
  const [history, setHistory] = useState<string[]>(() => (target !== '' ? [target] : []))
  const [index, setIndex] = useState(target === '' ? -1 : 0)
  const [blocked, setBlocked] = useState(false)
  /** The end of the address bar, where the page puts its Comment button. */
  const [barEnd, setBarEnd] = useState<HTMLElement | null>(null)

  // The tab may be pointed at another page from outside, as when an agent opens one. The address
  // bar follows, and the page before it is one step back.
  if (target !== syncedTarget) {
    setSyncedTarget(target)
    setDraft(target)

    if (target !== '' && history[index] !== target) {
      setBlocked(false)
      setHistory([...history.slice(0, index + 1), target])
      setIndex(index + 1)
    }
  }

  const file = workspaceFileOf(target)

  const src = useMemo(
    () => resolveBrowserTarget(target, preview?.label, preview?.host, host),
    [target, preview, host],
  )

  function navigate(next: string) {
    const resolved = next.trim()

    if (resolved === '') {
      return
    }

    setBlocked(false)
    setDraft(resolved)
    onRetarget(tabTitleForKind('browser', resolved), resolved)

    if (history[index] === resolved) {
      return
    }

    setHistory((prev) => [...prev.slice(0, index + 1), resolved])
    setIndex((prev) => prev + 1)
  }

  function go(delta: number) {
    const nextIndex = index + delta
    const entry = history[nextIndex]

    if (entry === undefined) {
      return
    }

    setBlocked(false)
    setIndex(nextIndex)
    setDraft(entry)
    onRetarget(tabTitleForKind('browser', entry), entry)
  }

  const common = {
    runId,
    width,
    // A host that takes the marks itself takes the screenshot with them: nothing is uploaded here.
    canUpload:
      send !== undefined ||
      onMarks !== undefined ||
      (capabilities?.modules.includes('assets') ?? true),
    send,
    onMarks,
  }

  function reopen() {
    setBlocked(false)
    setReload((current) => current + 1)
  }

  if (address !== 'editable' && target.trim() === '') {
    return (
      <div className="flex h-full min-h-0 flex-col">
        {empty ?? (
          <EmptyState icon={<Globe />} title="Nothing to preview yet">
            A page appears here when one of the session's agents opens one.
          </EmptyState>
        )}
      </div>
    )
  }

  const view = (
    <>
      <ScreenSizes width={width} onChange={setWidth} />
      {src !== '' ? (
        <Button variant="ghost" size="icon-sm" asChild aria-label="Open externally">
          <a href={src} target="_blank" rel="noreferrer">
            <ExternalLink />
          </a>
        </Button>
      ) : null}
    </>
  )

  // One bar either way, so the page keeps the height: the address bar has a place at its end for
  // what the page adds, and without one what is left goes on the page's own.
  const bar =
    address === 'editable' ? (
      <>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={index <= 0}
          onClick={() => go(-1)}
          aria-label="Back"
        >
          <ArrowLeft />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={index >= history.length - 1}
          onClick={() => go(1)}
          aria-label="Forward"
        >
          <ArrowRight />
        </Button>
        <Button variant="ghost" size="icon-sm" onClick={reopen} aria-label="Reload">
          <RotateCw />
        </Button>
        <form
          className="min-w-0 flex-1"
          onSubmit={(event) => {
            event.preventDefault()
            navigate(draft)
          }}
        >
          <Input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={previews ? 'Port, URL or HTML file' : 'HTML file in the workspace'}
            aria-label="Browser address"
            className="h-7 w-full rounded-md font-mono text-[11px]"
          />
        </form>
      </>
    ) : null

  const controls =
    address === 'editable' ? undefined : (
      <>
        <OpenedPages runId={runId} target={target} named={address === 'fixed'} open={navigate} />
        <Button variant="ghost" size="icon-sm" onClick={reopen} aria-label="Reload">
          <RotateCw />
        </Button>
        {/* On a phone the page is already phone-sized, and the bar has no room to spare. */}
        <div className="flex items-center max-sm:hidden">{view}</div>
      </>
    )

  const slot = address === 'editable' ? barEnd : undefined

  // Where there is no page for the controls to sit over, they have a bar to themselves.
  const alone = controls === undefined ? null : <PageBar controls={controls} />

  return (
    <div className="flex h-full min-h-0 flex-col">
      {bar === null ? null : (
        <div className="flex h-9 shrink-0 items-center gap-1 border-b px-2">
          {bar}
          {view}
          <div ref={setBarEnd} className="flex shrink-0 items-center gap-0.5 empty:hidden" />
        </div>
      )}

      {file !== null ? (
        <FilePage
          key={file}
          file={file}
          reload={reload}
          openTab={openTab}
          controls={controls}
          slot={slot}
          {...common}
        />
      ) : target.trim() === '' ? (
        (empty ?? <Start runId={runId} previews={previews} open={navigate} />)
      ) : !previews || previewFailed ? (
        <>
          {alone}
          <EmptyState icon={<Globe />} title="Previews are unavailable">
            This session's sandbox does not serve ports or addresses. Open an HTML file from the
            workspace instead, such as <code className="font-mono">repo/index.html</code>.
          </EmptyState>
        </>
      ) : src === '' ? (
        // A port waits for the sandbox's preview key; it has nothing to show until then.
        <>
          {alone}
          <div className="min-h-0 flex-1" />
        </>
      ) : blocked ? (
        <>
          {alone}
          <EmptyState icon={<Globe />} title="Page blocked framing">
            This site refuses to load in an iframe. Open it externally instead.
          </EmptyState>
        </>
      ) : (
        <QuiltFrame
          key={JSON.stringify([runId, src, reload])}
          page={{ kind: 'url', src, port: loopbackPreviewPort(target) }}
          onError={() => setBlocked(true)}
          controls={controls}
          slot={slot}
          {...common}
        />
      )}
    </div>
  )
}

/**
 * The pages the session's agents opened, for a browser whose address nobody types: a choice
 * between them once there are several, and before that the page's name, when it is to be `named`.
 */
function OpenedPages({
  runId,
  target,
  named,
  open,
}: {
  runId: string
  target: string
  named: boolean
  open: (target: string) => void
}) {
  const opened = useRunProgress(runId).previews
  const known = opened.find((preview) => previewAddress(preview.target) === target)
  const name = known === undefined ? target : previewName(known.target)

  if (opened.length < 2) {
    return named ? (
      <span
        className="text-muted-foreground max-w-56 min-w-0 truncate px-1 font-mono text-[11px]"
        title={name}
      >
        {name}
      </span>
    ) : null
  }

  return (
    <div className="flex min-w-0 items-center">
      <Select value={target} onValueChange={open}>
        <SelectTrigger aria-label="Page" className="max-w-56 font-mono text-[11px]">
          <SelectValue placeholder={name} />
        </SelectTrigger>
        <SelectContent>
          {opened.map((preview) => (
            <SelectItem key={previewAddress(preview.target)} value={previewAddress(preview.target)}>
              {previewName(preview.target)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

/** What to open: a port, or one of the workspace's HTML files. */
function Start({
  runId,
  previews,
  open,
}: {
  runId: string
  previews: boolean
  open: (target: string) => void
}) {
  const api = useApi()
  const work = useQuery(api.sandbox.workspace.queryOptions({ input: { id: runId } }))

  const files = (work.data?.repos ?? [])
    .flatMap((repo) =>
      repo.files.filter((path) => /\.html?$/i.test(path)).map((path) => repo.name + '/' + path),
    )
    .slice(0, offeredFiles)

  return (
    <EmptyState icon={<Globe />} title="Open a preview">
      {previews ? (
        <>
          Enter a port (e.g. <code className="font-mono">3000</code> or{' '}
          <code className="font-mono">localhost:3000</code>), which opens on the session's sandbox,
          or an HTML file from the workspace.
        </>
      ) : (
        <>Enter an HTML file from the workspace, such as repo/index.html.</>
      )}
      {files.length > 0 ? (
        <span className="mt-3 flex flex-col items-center gap-1">
          {files.map((path) => (
            <Button
              key={path}
              size="xs"
              variant="outline"
              className="max-w-full font-mono"
              onClick={() => open(path)}
            >
              <FileCode2 />
              <span className="truncate">{path}</span>
            </Button>
          ))}
        </span>
      ) : null}
    </EmptyState>
  )
}

/**
 * A workspace HTML file, shown in a sandboxed frame with Quilt inside. It needs no server and no
 * preview hosting, and may load only what it carries inline. It is shown again when it changes,
 * except under a person's marks: while they are marking it, it stays as it is and says that there
 * is a newer one.
 */
function FilePage({
  file,
  reload,
  openTab,
  controls,
  slot,
  ...common
}: {
  file: string
  reload: number
  openTab?: ArtifactViewProps['open']
  /** The browser's own controls, when it has no address bar to hold them. */
  controls?: ReactNode
  /** The place at the end of its address bar, when it has one. */
  slot: HTMLElement | null | undefined
  runId: string
  width: number
  canUpload: boolean
  send?: PreviewSend
  onMarks?: MarksChange
}) {
  const api = useApi()
  const working = useRunProgress(common.runId).activity === 'working'

  const source = useQuery({
    ...api.sandbox.file.queryOptions({ input: { id: common.runId, path: file } }),
    // While the session works, the file is whatever its agents last wrote.
    refetchInterval: working ? WORKING_REREAD_MS : false,
  })

  // The page as it was when the person began marking it. Drawing it again would lose the marks.
  const [held, setHeld] = useState<string | null>(null)

  // Quilt is built into the page as it is shown, so it is fetched only when a file is.
  const bridge = useQuery({
    queryKey: ['shuttle', 'quilt', 'bridge'],
    queryFn: async () => (await import('@shuttle/quilt/bridge')).bridge,
    staleTime: Infinity,
  })

  const content = source.data?.content
  const whole = content != null && source.data?.binary !== true && source.data?.truncated !== true
  const latest = whole ? content : null
  const html = held ?? latest
  const outdated = held !== null && latest !== null && latest !== held

  const doc = useMemo(
    () =>
      html !== null && bridge.data !== undefined
        ? quiltDocument(html, { bridge: bridge.data, origins: [window.location.origin] })
        : null,
    [html, bridge.data],
  )

  // The address bar already says which file it is. What else there is to know of it, and to do
  // with it, goes at the end of it.
  const tools =
    slot !== undefined ? (
      <>
        {source.data?.source === 'saved' ? (
          <span className="text-muted-foreground px-1 text-[11px]">Last saved copy</span>
        ) : null}
        {openTab !== undefined ? (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Open source"
            title="Open source"
            onClick={() => openTab('file', file)}
          >
            <CodeXml />
          </Button>
        ) : null}
        {html !== null ? (
          <Button size="icon-sm" variant="ghost" asChild>
            <a
              aria-label="Download HTML"
              title="Download HTML"
              download={file.split('/').pop()}
              href={'data:text/html;charset=utf-8,' + encodeURIComponent(html)}
            >
              <Download />
            </a>
          </Button>
        ) : null}
      </>
    ) : (
      controls
    )

  return (
    <>
      {outdated ? (
        <div
          role="status"
          className="flex shrink-0 items-center gap-1 border-b px-3 py-1 text-[11px]"
        >
          <span className="min-w-0 flex-1 truncate">
            The page changed while you were marking it.
          </span>
          <Button size="xs" variant="outline" onClick={() => setHeld(null)}>
            Clear marks and show it
          </Button>
        </div>
      ) : null}
      {doc !== null ? (
        <QuiltFrame
          key={JSON.stringify([file, reload, html])}
          page={{ kind: 'file', doc, file }}
          onError={() => {}}
          onMarking={(marking) => setHeld(marking ? html : null)}
          controls={tools}
          slot={slot}
          {...common}
        />
      ) : (
        <>
          {slot != null ? createPortal(tools, slot) : null}
          {controls === undefined ? null : <PageBar controls={controls} />}
          <div
            className="text-muted-foreground m-auto max-w-xs p-4 text-center text-xs"
            role="status"
          >
            {source.isPending || bridge.isPending
              ? 'Reading the file…'
              : source.error
                ? `Couldn’t read ${file}. ${source.error.message}`
                : bridge.error
                  ? 'Couldn’t load the page tools.'
                  : 'Only a complete text file within the workspace file size limit can be shown.'}
          </div>
        </>
      )}
    </>
  )
}
