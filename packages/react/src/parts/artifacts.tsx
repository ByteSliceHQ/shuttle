import { LayoutPanelTop } from 'lucide-react'
import { useCallback, useEffect, useState, type ReactNode } from 'react'

import { useProjection, useRunStore } from '@swirls/looms/react'

import { EmptyState } from '../components/ui/panel'
import {
  artifactTypeFor,
  launchableArtifactTypes,
  unservedArtifact,
} from '../features/artifacts/artifact-types'
import { BrowserStart } from '../features/artifacts/browser-page'
import { useFreshWorktree } from '../features/artifacts/use-fresh-worktree'
import { worktreeRevision } from '../features/artifacts/worktree-revision'
import type { PreviewSend } from '../features/preview/preview-context'
import { useSteadySession, type SteadySession } from '../features/sessions/session'
import type { ArtifactTab, ArtifactTabKind } from '../features/workspace/workspace'
import { cn } from '../lib/cn'
import { Files, OpenFile } from './files'

/** One of the session's open artifacts, for a host that draws its own tabs. */
export interface ArtifactTabView {
  readonly id: string
  readonly kind: ArtifactTabKind
  readonly label: string
  readonly icon: ReactNode
  /** Whether it is the one `Artifacts.Panel` shows. */
  readonly active: boolean
  readonly show: () => void
  readonly close: () => void
}

/** A kind of artifact a person can open by hand. */
export interface ArtifactLauncher {
  readonly kind: ArtifactTabKind
  readonly label: string
  readonly icon: ReactNode
  /** Whether it is one of the few to offer where nothing is open. */
  readonly starter: boolean
  readonly open: () => void
}

export interface ArtifactTabs {
  readonly tabs: readonly ArtifactTabView[]
  readonly launchers: readonly ArtifactLauncher[]
  /** Puts the tabs in another order, by their ids. */
  readonly reorder: (ids: string[]) => void
  /** Why the last change to the tabs was refused. */
  readonly error: string | null
}

/** The tabs of the nearest `<Shuttle.Session>`, in order. `Artifacts.Panel` shows the active one. */
export function useArtifactTabs(): ArtifactTabs {
  const { tabs: controller, artifactTypes } = useSteadySession()
  const { activeTabId, setActiveTabId, openTab, closeTab, reorderTabs, error } = controller

  // A change that is refused is in `error`.
  return {
    tabs: openedTabs(controller).map((tab) => {
      const type = artifactTypeFor(artifactTypes, tab.kind)

      return {
        id: tab.tabId,
        kind: tab.kind,
        label: type?.tabLabel?.(tab) ?? tab.title,
        icon: type?.icon,
        active: tab.tabId === activeTabId,
        show: () => setActiveTabId(tab.tabId),
        close: () => void closeTab(tab.tabId).catch(() => {}),
      }
    }),
    launchers: launchableArtifactTypes(artifactTypes).map(({ kind, label, icon, launcher }) => ({
      kind,
      label,
      icon,
      starter: launcher?.starter === true,
      open: () => void openTab({ kind }).catch(() => {}),
    })),
    reorder: (ids) => void reorderTabs(ids).catch(() => {}),
    error: error ?? null,
  }
}

function openedTabs({ tabs }: SteadySession['tabs']): readonly ArtifactTab[] {
  return tabs.order.flatMap((id) => (tabs.tabs[id] ? [tabs.tabs[id]] : []))
}

/**
 * What is in the session's tabs, with the active one in front. The others stay as they were left,
 * behind it. ⌘P (Ctrl+P) opens the workspace and its file search while this is on the page.
 */
function ArtifactsPanel({
  className,
  toolbar,
  files = <PlainFiles />,
  empty,
}: {
  className?: string
  /**
   * The bar over a browser's page: `<Shuttle.BrowserBar />`, or one put together from `Browser`'s
   * parts. Left out, there is none.
   */
  toolbar?: ReactNode
  /**
   * How the session's files are laid out: `<Shuttle.Workspace />`, or the parts of `Files` and
   * `OpenFile`. Left out, a plain list with the file in front under it.
   */
  files?: ReactNode
  /** What to show while nothing is open. Left out, nothing. */
  empty?: ReactNode
}) {
  const session = useSteadySession()
  const { runId, draftRef, openArtifact } = session
  const { setArtifactsOverlay } = session.panes
  const { activeTabId } = session.tabs
  const tabs = openedTabs(session.tabs)

  // Tools are how agents change files, so each tool event in the session's log marks what the
  // tabs have read from the worktree as out of date. The tabs showing it read it again.
  useFreshWorktree(runId, useProjection(useRunStore(runId), worktreeRevision))

  // What is marked on a page goes to the message box, which the overlay would be covering.
  const send = useCallback<PreviewSend>(
    (text, image) => {
      if (draftRef?.current?.(text, { image }) !== true) {
        return false
      }

      setArtifactsOverlay(false)
      return true
    },
    [draftRef, setArtifactsOverlay],
  )

  // Go to file, on the shortcut editors use for it. It brings the Files tab forward and opens
  // its search, from anywhere on the page.
  const [searchToken, setSearchToken] = useState(0)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mac = /mac|iphone|ipad/i.test(navigator.userAgent)
      const chord = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey

      if (!chord || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'p') {
        return
      }

      // In a terminal Ctrl+P belongs to the shell: it recalls the previous command.
      if (!mac && event.target instanceof Element && event.target.closest('.xterm')) {
        return
      }

      event.preventDefault()
      openArtifact('files')
      setSearchToken(Date.now())
    }

    window.addEventListener('keydown', onKeyDown, true)

    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [openArtifact])

  if (tabs.length === 0) {
    return empty
  }

  return (
    <div className={cn('relative h-full min-h-0 flex-1', className)}>
      {tabs.map((tab) => {
        const active = tab.tabId === activeTabId

        return (
          <div
            key={tab.tabId}
            data-artifact-tab={tab.tabId}
            data-artifact-kind={tab.kind}
            data-active={active ? 'true' : 'false'}
            // `hidden` (display:none) — not `invisible` — so inactive panels can't paint over the active one.
            className={cn('absolute inset-0 flex min-h-0 flex-col', !active && 'hidden')}
            aria-hidden={!active}
          >
            <OpenArtifact
              tab={tab}
              searchToken={searchToken}
              toolbar={toolbar}
              files={files}
              send={send}
            />
          </div>
        )
      })}
    </div>
  )
}

/** The session's files with nothing said of how they should look. */
function PlainFiles() {
  return (
    <>
      <Files.Repos />
      <Files.Compare />
      <Files.Nothing />
      <Files.Tree />
      <Files.Tabs />
      <OpenFile.Root>
        <OpenFile.Code />
      </OpenFile.Root>
      <Files.QuickOpen />
    </>
  )
}

/** One tab's artifact, as its type draws it. */
function OpenArtifact({
  tab,
  searchToken,
  toolbar,
  files,
  send,
}: {
  tab: ArtifactTab
  searchToken: number
  toolbar: ReactNode
  files: ReactNode
  send: PreviewSend
}) {
  const session = useSteadySession()
  const { retargetTab } = session.tabs
  const type = artifactTypeFor(session.artifactTypes, tab.kind)

  return (
    type?.render({
      tab,
      readOnly: session.readOnly,
      runId: session.runId,
      folderId: session.folder?.folderId,
      searchToken,
      media: session.feed.media,
      identities: session.identities,
      send,
      open: session.openArtifact,
      toolbar,
      files,
      // A tab with no page in it was opened by hand, by someone with a page in mind.
      empty: <BrowserStart />,
      retarget: (title, target) => void retargetTab(tab.tabId, title, target).catch(() => {}),
    }) ?? <UnknownArtifact tab={tab} known={type !== undefined} />
  )
}

/**
 * Stands in for a tab no registered type draws. A tab is kept with the session, so one opened
 * where a host's own artifact type is installed is still there where it is not.
 */
function UnknownArtifact({ tab, known }: { tab: ArtifactTab; known: boolean }) {
  // A type that is registered and draws nothing has said so on purpose.
  if (known) {
    return null
  }

  // A kind Shuttle knows, left out because the backend does not serve it.
  const unserved = unservedArtifact(tab.kind)

  if (unserved !== null) {
    return (
      <EmptyState icon={<LayoutPanelTop />} title={unserved.title}>
        <span className="block">{unserved.detail}</span>
      </EmptyState>
    )
  }

  return (
    <EmptyState icon={<LayoutPanelTop />} title="This tab can't be shown here">
      <span className="block">
        It was opened as <code className="font-mono">{tab.kind}</code>, which is not something this
        app knows how to show. It is still part of the session, and shows wherever that kind of tab
        is supported.
      </span>
    </EmptyState>
  )
}

/** The session's artifacts, for a host with tabs of its own: `useArtifactTabs()` has those. */
export const Artifacts = { Panel: ArtifactsPanel }
