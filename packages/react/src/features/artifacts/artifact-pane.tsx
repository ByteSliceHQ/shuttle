import { useQueryClient } from '@tanstack/react-query'
import { LayoutPanelTop } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import { Button } from '../../components/ui/button'
import { EmptyState } from '../../components/ui/panel'
import { cn } from '../../lib/cn'
import { useShuttleHost } from '../../shuttle'
import type { SessionEvent } from '../events/event-catalog'
import type { AgentIdentity } from '../sessions/agents'
import type { SessionMedia } from '../sessions/media'
import type { SessionTabsController } from '../sessions/use-session-tabs'
import type { ArtifactTab } from '../workspace/workspace'
import {
  artifactTypeFor,
  defaultArtifactTypes,
  launchableArtifactTypes,
  unservedArtifact,
  type ArtifactType,
} from './artifact-types'
import { invalidateWorktree } from './sandbox'
import { TabStrip } from './tab-strip'
import { touchesWorktree } from './worktree-revision'

const NO_EVENTS: readonly SessionEvent[] = []

export function ArtifactPane({
  runId,
  folderId,
  readOnly = false,
  events = NO_EVENTS,
  revision,
  media,
  identities,
  controller,
  onReveal,
  types = defaultArtifactTypes,
}: {
  runId: string
  folderId?: string
  readOnly?: boolean
  /** The session's events, read for the steps that may have changed its files. */
  events?: readonly SessionEvent[]
  /**
   * A number that goes up whenever the session's files may have changed, in place of `events`
   * for a page that follows the session's log itself. See `worktreeRevision`.
   */
  revision?: number
  /** The session's files: what people attached and what agents shared. */
  media: readonly SessionMedia[]
  identities: ReadonlyMap<string, AgentIdentity>
  /** The session's tabs. The page owns them, since whether the pane shows depends on them. */
  controller: SessionTabsController
  /** Asks the page to show the pane, for a shortcut that opens a tab while it is closed. */
  onReveal?: () => void
  /** The kinds of tab the pane can show. Shuttle's own, unless the session was given others. */
  types?: readonly ArtifactType[]
}) {
  const host = useShuttleHost()

  const { tabs, activeTabId, setActiveTabId, openTab, closeTab, reorderTabs, retargetTab } =
    controller

  const orderedTabs = useMemo(
    () => tabs.order.flatMap((id) => (tabs.tabs[id] ? [tabs.tabs[id]] : [])),
    [tabs],
  )

  // Tools are how agents change files, so each tool event in the session's stream marks what
  // the tabs have read from the worktree as out of date. The tabs showing it read it again.
  const counted = useMemo(() => events.filter(touchesWorktree).length, [events])
  const toolEvents = revision ?? counted

  const queryClient = useQueryClient()

  // Coalesce bursts of tool events (e.g. parallel file writes or multi-step installs) so the UI
  // does not hammer the sandbox with overlapping `workspaceSummary` (`git add -A`) scripts on
  // every single tool call.
  useEffect(() => {
    if (toolEvents <= 0) {
      return
    }

    const timer = window.setTimeout(() => {
      void invalidateWorktree(host, queryClient, runId)
    }, 1500)

    return () => window.clearTimeout(timer)
  }, [host, queryClient, runId, toolEvents])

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
      onReveal?.()
      void openTab({ kind: 'files' }).catch(() => {})
      setSearchToken(Date.now())
    }

    window.addEventListener('keydown', onKeyDown, true)

    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [openTab, onReveal])

  return (
    <div className="bg-sidebar flex h-full min-h-0 flex-col">
      <TabStrip
        tabs={orderedTabs}
        types={types}
        activeTabId={activeTabId}
        onSelect={setActiveTabId}
        onClose={(tabId) => void closeTab(tabId).catch(() => {})}
        onReorder={(tabIds) => void reorderTabs(tabIds).catch(() => {})}
        onOpen={(kind) => void openTab({ kind }).catch(() => {})}
      />

      {controller.error != null ? (
        <p role="alert" className="text-destructive shrink-0 border-b px-3 py-2 text-[12px]">
          Couldn’t save tab changes. {controller.error}
        </p>
      ) : null}

      {orderedTabs.length === 0 ? (
        <EmptyState icon={<LayoutPanelTop />} title="Nothing open yet">
          <span className="mb-3 block">Choose a tab to open beside the conversation.</span>
          <span className="flex flex-wrap justify-center gap-1.5">
            {launchableArtifactTypes(types)
              .filter((type) => type.launcher?.starter === true)
              .map((type) => (
                <Button
                  key={type.kind}
                  variant="secondary"
                  size="sm"
                  onClick={() => void openTab({ kind: type.kind }).catch(() => {})}
                >
                  {type.icon}
                  {type.label}
                </Button>
              ))}
          </span>
        </EmptyState>
      ) : (
        <div className="relative min-h-0 flex-1">
          {orderedTabs.map((tab) => {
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
                {artifactTypeFor(types, tab.kind)?.render({
                  tab,
                  readOnly,
                  runId,
                  folderId,
                  searchToken,
                  media,
                  identities,
                  retarget: (title, target) =>
                    void retargetTab(tab.tabId, title, target).catch(() => {}),
                }) ?? (
                  <UnknownArtifact tab={tab} known={Boolean(artifactTypeFor(types, tab.kind))} />
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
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
