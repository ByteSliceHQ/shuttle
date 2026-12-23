import { LayoutPanelTop } from 'lucide-react'

import {
  Artifact as PublicArtifact,
  Artifacts,
  useArtifactTabs,
  type ArtifactProps,
} from '../public'
import { Button, EmptyState } from '../ui'
import { TabStrip } from './artifact-tabs'
import { BrowserBar, PageBar } from './browser-bar'
import { Workspace } from './workspace'

/** The session's artifacts, one per tab: its files, a terminal, a browser and whatever is added. */
export function SessionArtifacts() {
  const { tabs, launchers, reorder, error } = useArtifactTabs()

  return (
    <div className="bg-sidebar flex h-full min-h-0 flex-col">
      <TabStrip tabs={tabs} launchers={launchers} reorder={reorder} />

      {error !== null ? (
        <p role="alert" className="text-destructive shrink-0 border-b px-3 py-2 text-[12px]">
          Couldn’t save tab changes. {error}
        </p>
      ) : null}

      <Artifacts.Panel
        toolbar={<BrowserBar />}
        files={<Workspace />}
        empty={
          <EmptyState icon={<LayoutPanelTop />} title="Nothing open yet">
            <span className="mb-3 block">Choose a tab to open beside the conversation.</span>
            <span className="flex flex-wrap justify-center gap-1.5">
              {launchers
                .filter((launcher) => launcher.starter)
                .map(({ kind, label, icon, open }) => (
                  <Button key={kind} variant="secondary" size="sm" onClick={open}>
                    {icon}
                    {label}
                  </Button>
                ))}
            </span>
          </EmptyState>
        }
      />
    </div>
  )
}

/**
 * One of a session's artifacts on a page of the host's own, with Shuttle's bar over a browser: the
 * page's name, unless given another `toolbar`, and Shuttle's arrangement of its files.
 */
export function Artifact({
  toolbar = <PageBar />,
  files = <Workspace />,
  ...props
}: ArtifactProps) {
  return <PublicArtifact toolbar={toolbar} files={files} {...props} />
}
