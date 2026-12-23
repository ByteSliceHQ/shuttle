import { useQuery } from '@tanstack/react-query'
import { FileCode2, Globe } from 'lucide-react'
import { useMemo, type ReactNode } from 'react'

import { quiltDocument } from '@shuttle/quilt'

import { Button } from '../../components/ui/button'
import { EmptyState } from '../../components/ui/panel'
import { cn } from '../../lib/cn'
import { useApi } from '../../shuttle'
import { MarkingTools, PageNote, ReviewButton, ToolRow } from '../preview/quilt-tools'
import { useBrowserInside } from './browser-root'
import { QuiltFrame } from './quilt-frame'
import { loopbackPreviewPort } from './sandbox'

/** The most HTML files the empty state offers. */
const offeredFiles = 8

/**
 * The page itself: a port of the session's sandbox, an address, or a workspace file, with
 * everything that is about marking it. The marking tools and what there is to say of a page that
 * left its file are drawn over it, unless a bar has `Browser.Tools` or `Browser.Note`.
 */
export function BrowserPage({
  empty,
  className,
}: {
  /** What to show while there is no page. Left out, that there is none yet. */
  empty?: ReactNode
  className?: string
}) {
  const { target } = useBrowserInside()

  return (
    <div className={cn('flex h-full min-h-0 flex-1 flex-col', className)}>
      {target.trim() === '' ? (
        (empty ?? (
          <EmptyState icon={<Globe />} title="Nothing to preview yet">
            A page appears here when one of the session's agents opens one.
          </EmptyState>
        ))
      ) : (
        <ShownPage />
      )}
    </div>
  )
}

/** What the page has over it where no bar has it already. */
function OverPage() {
  const { tools, isPlaced } = useBrowserInside()

  return (
    <>
      {tools?.marking === true && !isPlaced('tools') ? (
        <ToolRow>
          <MarkingTools control={tools} />
          <span className="ml-auto" />
          <ReviewButton control={tools} />
        </ToolRow>
      ) : null}
      {tools?.strayed === true && !isPlaced('note') ? <PageNote>{tools.note}</PageNote> : null}
    </>
  )
}

function ShownPage() {
  const browser = useBrowserInside()
  const { runId, target, file, url, servesPages, previewFailed, blocked, reloads } = browser

  if (file !== null) {
    return <FilePage file={file} />
  }

  if (!servesPages || previewFailed) {
    return (
      <EmptyState icon={<Globe />} title="Previews are unavailable">
        This session's sandbox does not serve ports or addresses. Open an HTML file from the
        workspace instead, such as <code className="font-mono">repo/index.html</code>.
      </EmptyState>
    )
  }

  // A port waits for the sandbox's preview key; it has nothing to show until then.
  if (url === '') {
    return <div className="min-h-0 flex-1" />
  }

  if (blocked) {
    return (
      <EmptyState icon={<Globe />} title="Page blocked framing">
        This site refuses to load in an iframe. Open it externally instead.
      </EmptyState>
    )
  }

  return (
    <>
      <OverPage />
      <QuiltFrame
        key={JSON.stringify([runId, url, reloads])}
        runId={runId}
        page={{ kind: 'url', src: url, port: loopbackPreviewPort(target) }}
        width={browser.width}
        canUpload={browser.canUpload}
        send={browser.send}
        onMarks={browser.onMarks}
        onError={() => browser.setBlocked(true)}
        onControl={browser.setTools}
        onAgentRead={browser.setAgentRead}
      />
    </>
  )
}

/** What to open: a port, or one of the workspace's HTML files. */
export function BrowserStart() {
  const { runId, servesPages, open } = useBrowserInside()
  const api = useApi()
  const work = useQuery(api.sandbox.workspace.queryOptions({ input: { id: runId } }))

  const files = (work.data?.repos ?? [])
    .flatMap((repo) =>
      repo.files.filter((path) => /\.html?$/i.test(path)).map((path) => repo.name + '/' + path),
    )
    .slice(0, offeredFiles)

  return (
    <EmptyState icon={<Globe />} title="Open a preview">
      {servesPages ? (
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
function FilePage({ file }: { file: string }) {
  const browser = useBrowserInside()
  const { html, reloads, reading, readError } = browser

  // Quilt is built into the page as it is shown, so it is fetched only when a file is.
  const bridge = useQuery({
    queryKey: ['shuttle', 'quilt', 'bridge'],
    queryFn: async () => (await import('@shuttle/quilt/bridge')).bridge,
    staleTime: Infinity,
  })

  const doc = useMemo(
    () =>
      html !== null && bridge.data !== undefined
        ? quiltDocument(html, { bridge: bridge.data, origins: [window.location.origin] })
        : null,
    [html, bridge.data],
  )

  return (
    <>
      {browser.outdated ? (
        <div
          role="status"
          className="flex shrink-0 items-center gap-1 border-b px-3 py-1 text-[11px]"
        >
          <span className="min-w-0 flex-1 truncate">
            The page changed while you were marking it.
          </span>
          <Button size="xs" variant="outline" onClick={browser.showLatest}>
            Clear marks and show it
          </Button>
        </div>
      ) : null}
      <OverPage />
      {doc !== null ? (
        <QuiltFrame
          key={JSON.stringify([file, reloads, html])}
          runId={browser.runId}
          page={{ kind: 'file', doc, file }}
          width={browser.width}
          canUpload={browser.canUpload}
          send={browser.send}
          onMarks={browser.onMarks}
          onError={() => {}}
          onMarking={browser.setMarking}
          onControl={browser.setTools}
          onAgentRead={browser.setAgentRead}
        />
      ) : (
        <div
          className="text-muted-foreground m-auto max-w-xs p-4 text-center text-xs"
          role="status"
        >
          {reading || bridge.isPending
            ? 'Reading the file…'
            : readError !== null
              ? `Couldn’t read ${file}. ${readError}`
              : bridge.error
                ? 'Couldn’t load the page tools.'
                : 'Only a complete text file within the workspace file size limit can be shown.'}
        </div>
      )}
    </>
  )
}
