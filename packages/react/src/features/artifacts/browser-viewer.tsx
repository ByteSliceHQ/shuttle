import { useQuery } from '@tanstack/react-query'
import {
  ArrowLeft,
  ArrowRight,
  CodeXml,
  Download,
  ExternalLink,
  FileCode2,
  Globe,
  Monitor,
  RotateCw,
  Smartphone,
  Tablet,
} from 'lucide-react'
import { useMemo, useState } from 'react'

import { quiltDocument } from '@shuttle/quilt'

import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { EmptyState } from '../../components/ui/panel'
import { capabilitiesQuery, useApi, useShuttleHost } from '../../shuttle'
import { useSteadySession } from '../sessions/session'
import { tabTitleForKind } from '../sessions/session-tabs'
import { QuiltFrame } from './quilt-frame'
import { loopbackPreviewPort, resolveBrowserTarget, workspaceFileOf } from './sandbox'

/** Widths to try a page at. Fit fills the pane. */
const sizes = [
  { name: 'Fit', width: 0, icon: Monitor },
  { name: 'Tablet', width: 768, icon: Tablet },
  { name: 'Phone', width: 390, icon: Smartphone },
] as const

/** The most HTML files the empty state offers. */
const offeredFiles = 8

export function BrowserViewer({
  runId,
  target,
  onRetarget,
}: {
  runId: string
  target: string
  onRetarget: (title: string, nextTarget: string) => void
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

  const { draftRef, readOnly, panes } = useSteadySession()
  const [reload, setReload] = useState(0)
  const [width, setWidth] = useState(0)
  const [draft, setDraft] = useState(target)
  const [syncedTarget, setSyncedTarget] = useState(target)
  const [history, setHistory] = useState<string[]>(() => (target !== '' ? [target] : []))
  const [index, setIndex] = useState(target === '' ? -1 : 0)
  const [blocked, setBlocked] = useState(false)

  // Keep the address bar in sync when the tab target changes externally.
  if (target !== syncedTarget) {
    setSyncedTarget(target)
    setDraft(target)
  }

  const file = workspaceFileOf(target)

  const src = useMemo(
    () => resolveBrowserTarget(target, preview?.label, preview?.host, host),
    [target, preview, host],
  )

  function append(note: string, image?: File) {
    if (draftRef?.current?.(note, { image }) !== true) {
      return false
    }

    panes.setArtifactsOverlay(false)
    return true
  }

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
    canUpload: capabilities?.modules.includes('assets') ?? true,
    append: readOnly ? undefined : append,
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-1 border-b px-2">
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
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => {
            setBlocked(false)
            setReload((current) => current + 1)
          }}
          aria-label="Reload"
        >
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
        <div className="flex items-center" role="group" aria-label="Screen size">
          {sizes.map((size) => (
            <Button
              key={size.name}
              size="icon-sm"
              variant={width === size.width ? 'secondary' : 'ghost'}
              aria-label={size.width === 0 ? size.name : `${size.name} (${size.width}px)`}
              title={size.width === 0 ? size.name : `${size.name} · ${size.width}px`}
              aria-pressed={width === size.width}
              onClick={() => setWidth(size.width)}
            >
              <size.icon />
            </Button>
          ))}
        </div>
        {src !== '' ? (
          <Button variant="ghost" size="icon-sm" asChild aria-label="Open externally">
            <a href={src} target="_blank" rel="noreferrer">
              <ExternalLink />
            </a>
          </Button>
        ) : null}
      </div>

      {file !== null ? (
        <FilePage key={file} file={file} reload={reload} {...common} />
      ) : target.trim() === '' ? (
        <Start runId={runId} previews={previews} open={navigate} />
      ) : !previews || previewFailed ? (
        <EmptyState icon={<Globe />} title="Previews are unavailable">
          This session's sandbox does not serve ports or addresses. Open an HTML file from the
          workspace instead, such as <code className="font-mono">repo/index.html</code>.
        </EmptyState>
      ) : src === '' ? (
        // A port waits for the sandbox's preview key; it has nothing to show until then.
        <div className="min-h-0 flex-1" />
      ) : blocked ? (
        <EmptyState icon={<Globe />} title="Page blocked framing">
          This site refuses to load in an iframe. Open it externally instead.
        </EmptyState>
      ) : (
        <QuiltFrame
          key={JSON.stringify([runId, src, reload])}
          page={{ kind: 'url', src, port: loopbackPreviewPort(target) }}
          onError={() => setBlocked(true)}
          {...common}
        />
      )}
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
 * preview hosting, and may load only what it carries inline. It is shown again when it changes.
 */
function FilePage({
  file,
  reload,
  ...common
}: {
  file: string
  reload: number
  runId: string
  width: number
  canUpload: boolean
  append?: (text: string, image?: File) => boolean
}) {
  const api = useApi()
  const { openArtifact } = useSteadySession()

  const source = useQuery(
    api.sandbox.file.queryOptions({ input: { id: common.runId, path: file } }),
  )

  // Quilt is built into the page as it is shown, so it is fetched only when a file is.
  const bridge = useQuery({
    queryKey: ['shuttle', 'quilt', 'bridge'],
    queryFn: async () => (await import('@shuttle/quilt/bridge')).bridge,
    staleTime: Infinity,
  })

  const html = source.data?.content
  const shown = html != null && source.data?.binary !== true && source.data?.truncated !== true

  const doc = useMemo(
    () =>
      shown && bridge.data !== undefined
        ? quiltDocument(html, { bridge: bridge.data, origins: [window.location.origin] })
        : null,
    [shown, html, bridge.data],
  )

  return (
    <>
      <div className="text-muted-foreground flex h-7 shrink-0 items-center gap-1 border-b px-2 text-[11px]">
        <span className="min-w-0 flex-1 truncate font-mono" title={file}>
          {file}
          {source.data?.source === 'saved' ? ' · last saved copy' : ''}
        </span>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Open source"
          title="Open source"
          onClick={() => openArtifact('file', file)}
        >
          <CodeXml />
        </Button>
        {shown ? (
          <Button size="icon-xs" variant="ghost" asChild>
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
      </div>
      {doc !== null ? (
        <QuiltFrame
          key={JSON.stringify([file, reload, html])}
          page={{ kind: 'file', doc, file }}
          onError={() => {}}
          {...common}
        />
      ) : (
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
      )}
    </>
  )
}
