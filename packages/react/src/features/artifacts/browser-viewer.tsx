import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, ArrowRight, ExternalLink, Globe, RotateCw } from 'lucide-react'
import { useMemo, useState } from 'react'

import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { EmptyState } from '../../components/ui/panel'
import { capabilitiesQuery, useApi, useShuttleHost } from '../../shuttle'
import { useSteadySession } from '../sessions/session'
import { tabTitleForKind } from '../sessions/session-tabs'
import { QuiltFrame } from './quilt-frame'
import { loopbackPreviewPort, resolveBrowserTarget } from './sandbox'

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

  // Where this session's sandbox answers previews. It does not change, so it is asked once.
  const { data: preview, isError: previewFailed } = useQuery(
    api.sandbox.preview.queryOptions({ input: { id: runId }, staleTime: Infinity }),
  )

  const { draftRef, readOnly, panes } = useSteadySession()
  const { data: capabilities } = useQuery(capabilitiesQuery(host))
  const [reload, setReload] = useState(0)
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
            placeholder="Port or URL"
            aria-label="Browser address"
            className="h-7 w-full rounded-md font-mono text-[11px]"
          />
        </form>
        {src !== '' ? (
          <Button variant="ghost" size="icon-sm" asChild aria-label="Open externally">
            <a href={src} target="_blank" rel="noreferrer">
              <ExternalLink />
            </a>
          </Button>
        ) : null}
      </div>

      {src === '' && target.trim() !== '' ? (
        // A port waits for the sandbox's preview key; it has nothing to show until then.
        previewFailed ? (
          <EmptyState icon={<Globe />} title="Previews are unavailable">
            This session's sandbox does not serve port previews.
          </EmptyState>
        ) : (
          <div className="min-h-0 flex-1" />
        )
      ) : src === '' ? (
        <EmptyState icon={<Globe />} title="Open a preview">
          Enter a port (e.g. <code className="font-mono">3000</code> or{' '}
          <code className="font-mono">localhost:3000</code>). Both proxy through the sandbox
          container — not your Mac loopback.
        </EmptyState>
      ) : blocked ? (
        <EmptyState icon={<Globe />} title="Page blocked framing">
          This site refuses to load in an iframe. Open it externally instead.
        </EmptyState>
      ) : (
        <QuiltFrame
          key={JSON.stringify([runId, src, reload])}
          runId={runId}
          src={src}
          port={loopbackPreviewPort(target)}
          canUpload={capabilities?.modules.includes('assets') ?? true}
          append={readOnly ? undefined : append}
          onError={() => setBlocked(true)}
        />
      )}
    </div>
  )
}
