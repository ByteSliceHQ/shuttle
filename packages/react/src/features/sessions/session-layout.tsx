import { PanelBottom, PanelRight, Users } from 'lucide-react'
import { useState, type ReactNode } from 'react'

import type { Command } from '../../components/command-palette'
import { Button } from '../../components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '../../components/ui/resizable'
import { cn } from '../../lib/cn'
import { useWidthBucket } from '../../lib/use-width-bucket'
import { ShuttleComposer } from '../../look/composer'
import { ShuttleConversation } from '../../look/conversation'
import { useSteadySession } from './session'
import { PaneToggle, SessionHeader } from './session-header'
import {
  AGENTS_SHORTCUT,
  ARTIFACTS_SHORTCUT,
  EVENTS_SHORTCUT,
  PALETTE_SHORTCUT,
  shortcutLabel,
  useCollapsiblePanel,
  usePaneShortcuts,
  type PaneShortcut,
} from './session-panes'
import { SessionAgents, SessionArtifacts, SessionEvents, SessionPalette } from './session-parts'

/**
 * Session-area widths, in CSS pixels, at which a pane can dock. Below the first only the
 * conversation shows (artifacts open over it); from the second the agents pane can dock too.
 */
const PANE_BREAKPOINTS = [640, 980] as const

type PaneLayout = 'one' | 'two' | 'three'

export interface SessionLayoutProps {
  /**
   * What stands in the message box's place, such as `<Shuttle.Composer send={…} />` or a notice
   * that the session takes no messages now. Left out, Shuttle's own message box.
   */
  readonly composer?: ReactNode
  /** Whether the arrangement has an agents pane. Left out, it does where there is room. */
  readonly agents?: boolean
  /** Whether the arrangement has event history. Left out, it does. */
  readonly events?: boolean
  /**
   * Whether the header names the session. A page that names it in a header of its own says
   * `false`, and the header keeps its controls and the way back out of an agent's timeline.
   */
  readonly title?: boolean
  /**
   * Whether the panes and the command palette answer to their keys from anywhere on the page.
   * A page with shortcuts of its own on the same keys says `false`; everything stays reachable
   * from the header.
   */
  readonly shortcuts?: boolean
}

/**
 * Shuttle's own arrangement of a session: agents, the conversation with its header and message
 * box, and artifacts side by side, with event history in a drawer underneath. Panes dock where
 * there is room and can be dragged, shown and hidden. It is one way to put the parts together;
 * a host that wants another puts them together itself inside `<Shuttle.Session>`.
 */
export function SessionLayout({
  composer,
  agents: hasAgents = true,
  events: hasEvents = true,
  title = true,
  shortcuts = true,
}: SessionLayoutProps = {}) {
  const { panes } = useSteadySession()
  const [layoutRef, paneCount] = useWidthBucket(PANE_BREAKPOINTS)

  // Without an agents pane the widest arrangement is the conversation beside its artifacts.
  const layout: PaneLayout = paneCount >= 2 && hasAgents ? 'three' : paneCount >= 1 ? 'two' : 'one'

  // An agent timeline must remain reachable in a split window. Opening a temporary picker
  // never changes the reader's preference for a docked tree on larger screens.
  const [pickerOpen, setPickerOpen] = useState(false)

  if (pickerOpen && (layout === 'three' || !hasAgents)) {
    setPickerOpen(false)
  }

  const agentsOpen = layout === 'three' ? panes.agents : pickerOpen
  const setAgents = layout === 'three' ? panes.setAgents : setPickerOpen
  const toggleAgents = () => setAgents(!agentsOpen)

  // In the one-pane layout the artifacts pane opens over the conversation.
  const artifactsOpen = layout === 'one' ? panes.artifactsOverlay : panes.artifacts

  const toggleArtifacts = () => {
    if (layout === 'one') {
      panes.setArtifactsOverlay(!panes.artifactsOverlay)
    } else {
      panes.setArtifacts(!panes.artifacts)
    }
  }

  // How a command's keys read in the palette, where the arrangement answers to keys at all.
  const keys = (shortcut: Pick<PaneShortcut, 'key' | 'shift'>) =>
    shortcuts ? shortcutLabel(shortcut) : undefined

  const commands: Command[] = [
    ...(hasAgents
      ? [
          {
            id: 'agents',
            label: agentsOpen ? 'Hide agents' : 'Show agents',
            icon: <Users />,
            shortcut: keys(AGENTS_SHORTCUT),
            keywords: 'threads tree agents lead member',
            run: toggleAgents,
          },
        ]
      : []),
    {
      id: 'artifacts',
      label: artifactsOpen ? 'Hide artifacts' : 'Show artifacts',
      icon: <PanelRight />,
      shortcut: keys(ARTIFACTS_SHORTCUT),
      keywords: 'panel tabs side',
      run: toggleArtifacts,
    },
    ...(hasEvents
      ? [
          {
            id: 'events',
            label: panes.events ? 'Hide event history' : 'Show event history',
            icon: <PanelBottom />,
            shortcut: keys(EVENTS_SHORTCUT),
            keywords: 'debug log inspect',
            run: () => panes.setEvents(!panes.events),
          },
        ]
      : []),
  ]

  const agentsPanel = useCollapsiblePanel({
    open: panes.agents,
    onOpenChange: panes.setAgents,
    preferredSize: '18',
  })

  const artifactsPanel = useCollapsiblePanel({
    open: panes.artifacts,
    onOpenChange: panes.setArtifacts,
    preferredSize: '34',
  })

  const eventsPanel = useCollapsiblePanel({
    open: panes.events,
    onOpenChange: panes.setEvents,
    preferredSize: '38',
  })

  usePaneShortcuts(
    shortcuts
      ? [
          ...(hasAgents ? [{ ...AGENTS_SHORTCUT, run: toggleAgents }] : []),
          { ...ARTIFACTS_SHORTCUT, run: toggleArtifacts },
          ...(hasEvents ? [{ ...EVENTS_SHORTCUT, run: () => panes.setEvents(!panes.events) }] : []),
          { ...PALETTE_SHORTCUT, run: () => panes.setPalette(!panes.palette) },
        ]
      : [],
  )

  return (
    <div ref={layoutRef} className="flex h-full min-h-0 flex-col">
      <SessionPalette commands={commands} />
      <ResizablePanelGroup orientation="vertical" className="min-h-0 flex-1">
        <ResizablePanel id="session" minSize={160}>
          <ResizablePanelGroup orientation="horizontal" className="h-full min-h-0">
            {layout === 'three' ? (
              <>
                <ResizablePanel
                  id="agents"
                  panelRef={agentsPanel.panelRef}
                  onResize={agentsPanel.onResize}
                  defaultSize={agentsPanel.defaultSize}
                  collapsible
                  collapsedSize={0}
                  minSize={200}
                  maxSize="30"
                >
                  <div inert={!panes.agents} className="h-full min-h-0">
                    <SessionAgents onClose={() => panes.setAgents(false)} />
                  </div>
                </ResizablePanel>
                <ResizableHandle className={panes.agents ? undefined : 'hidden'} />
              </>
            ) : null}
            <ResizablePanel id="conversation" minSize={layout === 'one' ? 0 : 320}>
              <main className="flex h-full min-h-0 flex-col">
                <SessionHeader
                  title={title}
                  events={hasEvents}
                  shortcuts={shortcuts}
                  onShowAgents={hasAgents ? () => setAgents(true) : undefined}
                  leading={
                    layout === 'three' && !panes.agents ? (
                      <PaneToggle
                        label="Agents"
                        shortcut={shortcuts ? AGENTS_SHORTCUT : undefined}
                        open={panes.agents}
                        onToggle={() => panes.setAgents(true)}
                        align="start"
                      >
                        <Users />
                      </PaneToggle>
                    ) : hasAgents && layout !== 'three' ? (
                      <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
                        <PopoverTrigger asChild>
                          <Button variant="ghost" size="icon-sm" aria-label="Agents">
                            <Users />
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent
                          aria-label="Choose an agent"
                          collisionPadding={12}
                          className="h-[min(26rem,var(--radix-popover-content-available-height))] max-w-[calc(100vw-24px)] overflow-hidden"
                        >
                          <SessionAgents
                            onClose={() => setPickerOpen(false)}
                            onPick={() => {
                              setPickerOpen(false)
                              panes.setArtifactsOverlay(false)
                            }}
                          />
                        </PopoverContent>
                      </Popover>
                    ) : null
                  }
                  trailing={
                    <PaneToggle
                      label="Artifacts"
                      shortcut={shortcuts ? ARTIFACTS_SHORTCUT : undefined}
                      open={artifactsOpen}
                      onToggle={toggleArtifacts}
                    >
                      <PanelRight />
                    </PaneToggle>
                  }
                />
                {/* Artifacts open over this area in the one-pane layout, under the title bar. */}
                <div className="relative flex min-h-0 flex-1 flex-col">
                  <ShuttleConversation />
                  {composer === undefined ? <ShuttleComposer /> : composer}
                  {layout === 'one' && panes.artifactsOverlay ? (
                    <aside className="bg-background absolute inset-0 z-20 min-h-0">
                      <SessionArtifacts />
                    </aside>
                  ) : null}
                </div>
              </main>
            </ResizablePanel>
            {layout === 'one' ? null : (
              <>
                <ResizableHandle className={panes.artifacts ? undefined : 'hidden'} />
                <ResizablePanel
                  id="artifacts"
                  panelRef={artifactsPanel.panelRef}
                  onResize={artifactsPanel.onResize}
                  defaultSize={artifactsPanel.defaultSize}
                  collapsible
                  collapsedSize={0}
                  minSize={280}
                >
                  <aside inert={!panes.artifacts} aria-label="Artifacts" className="h-full min-h-0">
                    <SessionArtifacts />
                  </aside>
                </ResizablePanel>
              </>
            )}
          </ResizablePanelGroup>
        </ResizablePanel>
        {hasEvents ? (
          <>
            <ResizableHandle
              className={cn(
                'h-px w-full after:inset-x-0 after:inset-y-auto after:top-1/2 after:left-0 after:h-2 after:w-full after:translate-x-0 after:-translate-y-1/2',
                !panes.events && 'hidden',
              )}
            />
            <ResizablePanel
              id="events"
              panelRef={eventsPanel.panelRef}
              onResize={eventsPanel.onResize}
              defaultSize={eventsPanel.defaultSize}
              collapsible
              collapsedSize={0}
              minSize={180}
              maxSize="80"
            >
              <section
                inert={!panes.events}
                aria-label="Event history"
                className="bg-sidebar h-full min-h-0"
              >
                <SessionEvents onClose={() => panes.setEvents(false)} />
              </section>
            </ResizablePanel>
          </>
        ) : null}
      </ResizablePanelGroup>
    </div>
  )
}
