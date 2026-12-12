import { useQuery } from '@tanstack/react-query'
import {
  CodeXml,
  Download,
  Monitor,
  MousePointer2,
  RotateCw,
  Smartphone,
  Tablet,
} from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { Button } from '../../components/ui/button'
import { useApi } from '../../shuttle'
import { useSteadySession } from '../sessions/session'
import {
  appDocument,
  previewIssues,
  previewNote,
  PreviewEvent,
  type Selection,
} from './app-preview'

const ENTRY = 'app/index.html'

export function AppViewer({ runId }: { runId: string }) {
  const api = useApi()
  const { activity, openArtifact } = useSteadySession()
  const working = activity.activity === 'working'

  const work = useQuery({
    ...api.sandbox.workspace.queryOptions({ input: { id: runId } }),
    refetchInterval: (q) =>
      working && q.state.data?.repos.some((repo) => repo.files.includes(ENTRY)) !== true
        ? 5000
        : false,
  })

  const candidates = work.data?.repos.filter((repo) => repo.files.includes(ENTRY)) ?? []
  const [repo, setRepo] = useState<string | null>(null)

  const chosen =
    candidates.find((item) => item.name === repo) ??
    (candidates.length === 1 ? candidates[0] : undefined)

  const path = chosen ? chosen.name + '/' + ENTRY : ''

  const source = useQuery({
    ...api.sandbox.file.queryOptions({ input: { id: runId, path } }),
    enabled: path !== '',
  })

  const [refresh, setRefresh] = useState(0)
  const [version, setVersion] = useState({ html: source.data?.content, number: 0 })

  if (version.html !== source.data?.content) {
    setVersion({ html: source.data?.content, number: version.number + 1 })
  }

  const html = source.data?.content

  const ready =
    path !== '' && html != null && source.data?.binary !== true && source.data?.truncated !== true

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-1 border-b px-2">
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Refresh app"
          disabled={source.isFetching || work.isFetching}
          onClick={() => {
            void work.refetch()

            if (path !== '') {
              void source.refetch()
            }

            setRefresh((n) => n + 1)
          }}
        >
          <RotateCw />
        </Button>
        <span
          className="text-muted-foreground min-w-0 flex-1 truncate font-mono text-[11px]"
          title={path}
        >
          {path !== '' ? path : ENTRY}
        </span>
        {candidates.length > 1 ? (
          <Button size="xs" variant="ghost" onClick={() => setRepo(null)}>
            Switch
          </Button>
        ) : null}
        {path !== '' ? (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Open app source"
            onClick={() => openArtifact('file', path)}
          >
            <CodeXml />
          </Button>
        ) : null}
        {ready ? (
          <Button size="icon-sm" variant="ghost" asChild>
            <a
              aria-label="Download app HTML"
              download="index.html"
              href={'data:text/html;charset=utf-8,' + encodeURIComponent(html)}
            >
              <Download />
            </a>
          </Button>
        ) : null}
      </div>
      {source.data?.source === 'saved' ? (
        <p className="text-muted-foreground px-3 py-2 text-xs">Showing the last saved copy.</p>
      ) : null}
      {work.error || source.error ? (
        <p role="alert" className="text-destructive px-3 py-2 text-xs">
          Couldn’t refresh. {work.error?.message ?? source.error?.message}
        </p>
      ) : null}
      {ready ? (
        <AppFrame key={path + ':' + refresh + ':' + version.number} html={html} path={path} />
      ) : (
        <div
          className="text-muted-foreground m-auto flex max-w-xs flex-col gap-2 p-4 text-center text-xs"
          role="status"
        >
          {work.isPending || source.isFetching
            ? 'Reading the app…'
            : candidates.length > 1 && !chosen
              ? candidates.map((item) => (
                  <Button
                    key={item.name}
                    variant="outline"
                    size="sm"
                    onClick={() => setRepo(item.name)}
                  >
                    {item.name}
                  </Button>
                ))
              : chosen
                ? 'The app must be a complete text file within the workspace file size limit.'
                : working
                  ? 'Waiting for the agent to create app/index.html…'
                  : 'Add a self-contained app/index.html to see it here. For apps with a dev server, open Browser.'}
        </div>
      )}
    </div>
  )
}

const sizes = [
  { name: 'Fit', width: 0, icon: Monitor },
  { name: 'Tablet', width: 768, icon: Tablet },
  { name: 'Phone', width: 390, icon: Smartphone },
] as const

function AppFrame({ html, path }: { html: string; path: string }) {
  const { draftRef, readOnly, panes, summary } = useSteadySession()
  const frame = useRef<HTMLIFrameElement>(null)
  const [width, setWidth] = useState(0)
  const [picking, setPicking] = useState(false)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [issues, setIssues] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const doc = useMemo(() => appDocument(html), [html])
  const canSend = !readOnly && !summary.finished

  useLayoutEffect(() => {
    function receive(event: MessageEvent<unknown>) {
      if (
        !frame.current ||
        event.source !== frame.current.contentWindow ||
        event.origin !== 'null'
      ) {
        return
      }

      const message = PreviewEvent.safeParse(event.data).data

      if (message?.type === 'shuttle:ready') {
        setLoaded(true)
      } else if (message?.type === 'shuttle:checks') {
        setIssues(previewIssues(message))
      } else if (message?.type === 'shuttle:error') {
        setError(message.message + (message.line > 0 ? ' (preview line ' + message.line + ')' : ''))
      } else if (message?.type === 'shuttle:element' && picking) {
        setSelection(message)
        setPicking(false)
      }
    }

    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [picking])

  useEffect(() => {
    if (loaded) {
      return
    }

    const timer = window.setTimeout(
      () =>
        setError(
          (previous) => previous ?? 'The app did not finish loading. Refresh or check the source.',
        ),
      10000,
    )

    return () => window.clearTimeout(timer)
  }, [loaded])

  const draft = (note: string) => {
    if (draftRef?.current?.(note) === true) {
      panes.setArtifactsOverlay(false)
      setSelection(null)
      setUnavailable(false)
    } else {
      setUnavailable(true)
    }
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-1 border-b px-2 py-1">
        {sizes.map((size) => (
          <Button
            size="icon-sm"
            key={size.name}
            variant={width === size.width ? 'secondary' : 'ghost'}
            aria-label={size.name}
            title={size.name}
            aria-pressed={width === size.width}
            onClick={() => setWidth(size.width)}
          >
            <size.icon />
          </Button>
        ))}
        <span className="text-muted-foreground flex-1 text-[11px]">
          {error !== null
            ? 'Preview error'
            : width > 0
              ? width + 'px'
              : loaded
                ? 'Ready'
                : 'Loading…'}
        </span>
        {canSend ? (
          <Button
            variant={picking ? 'secondary' : 'ghost'}
            size="xs"
            disabled={!loaded}
            aria-pressed={picking}
            onClick={() => {
              setSelection(null)
              setPicking(!picking)

              frame.current?.contentWindow?.postMessage(
                { type: 'shuttle:inspect', enabled: !picking },
                '*',
              )
            }}
          >
            <MousePointer2 />
            {picking ? 'Cancel' : 'Inspect'}
          </Button>
        ) : null}
      </div>
      {error !== null ? (
        <div
          role="alert"
          className="text-destructive flex items-center justify-between gap-1 border-b px-3 py-1 text-xs"
        >
          <span className="min-w-0 break-words">{error}</span>
          {canSend ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                draft(
                  'Investigate the browser error in ' +
                    path +
                    '. Error reported by the page: ' +
                    JSON.stringify(error),
                )
              }
            >
              Add to draft
            </Button>
          ) : null}
        </div>
      ) : null}
      {issues !== '' && error === null ? (
        <div role="status" className="flex items-center gap-1 border-b px-3 py-1 text-xs">
          <span className="min-w-0 flex-1">{issues}</span>
          {canSend ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                draft(
                  'Check the preview of ' +
                    path +
                    ' at ' +
                    issues +
                    '. Verify each finding and fix confirmed problems.',
                )
              }
            >
              Add to draft
            </Button>
          ) : null}
          <Button size="xs" variant="ghost" onClick={() => setIssues('')}>
            Dismiss
          </Button>
        </div>
      ) : null}
      {selection && canSend ? (
        <div className="flex items-center gap-1 border-b px-2 py-1 text-xs">
          <code className="min-w-0 flex-1 truncate" title={selection.selector}>
            {selection.selector}
          </code>
          <Button size="xs" variant="ghost" onClick={() => setSelection(null)}>
            Dismiss
          </Button>
          <Button size="xs" onClick={() => draft(previewNote(path, selection))}>
            Add to draft
          </Button>
        </div>
      ) : null}
      {unavailable ? (
        <p role="alert" className="text-muted-foreground px-2 text-xs">
          The message box is unavailable.
        </p>
      ) : null}
      <div className="bg-muted/40 min-h-0 flex-1 overflow-auto">
        <iframe
          ref={frame}
          title="App preview"
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={doc}
          className="mx-auto block h-full border-0 bg-white"
          style={{ width: width > 0 ? width : '100%' }}
        />
      </div>
    </>
  )
}
