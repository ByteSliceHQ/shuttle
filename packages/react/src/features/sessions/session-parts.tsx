import { Copy } from 'lucide-react'

import { CommandPalette, type Command } from '../../components/command-palette'
import { launchableArtifactTypes } from '../artifacts/artifact-types'
import { useSteadySession } from './session'

/**
 * The session's command palette: everything the default view keeps out of sight, findable by
 * name. It lists a command for each artifact type that can be opened by hand, after any the
 * arrangement adds for its own panes.
 */
export function SessionPalette({ commands = [] }: { commands?: readonly Command[] }) {
  const session = useSteadySession()

  const all: Command[] = [
    ...commands,
    ...launchableArtifactTypes(session.artifactTypes).map((type) => ({
      id: type.kind,
      label: `Open ${type.label.toLowerCase()}`,
      icon: type.icon,
      keywords: type.launcher?.keywords,
      run: () => session.openArtifact(type.kind),
    })),
    {
      id: 'copy-run-id',
      label: 'Copy run ID',
      icon: <Copy />,
      keywords: 'session identifier',
      run: () => void navigator.clipboard.writeText(session.runId),
    },
  ]

  return (
    <CommandPalette
      open={session.panes.palette}
      onOpenChange={session.panes.setPalette}
      commands={all}
    />
  )
}
