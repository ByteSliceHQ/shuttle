import {
  FileCode2,
  Files,
  GitCompareArrows,
  Globe,
  Images,
  ListChecks,
  ListTree,
  SquareTerminal,
} from 'lucide-react'
import type { ReactNode } from 'react'

import { worktreeRoot } from '../../lib/worktree'
import type { ShuttleCapabilities } from '../../shuttle'
import type { MarksChange, PreviewSend } from '../preview/preview-context'
import type { AgentIdentity } from '../sessions/agents'
import type { SessionMedia } from '../sessions/media'
import { tabTitleForKind } from '../sessions/session-tabs'
import type { ArtifactTab, ArtifactTabKind } from '../workspace/workspace'
import { BrowserPage } from './browser-page'
import { BrowserRoot } from './browser-root'
import { FilesRoot } from './files-root'
import { MediaViewer } from './media-viewer'
import { PlanViewer } from './plan-viewer'
import { ReviewViewer } from './review-viewer'
import { TerminalViewer } from './terminal-viewer'

/** What an artifact type is given to draw one of its tabs. */
export interface ArtifactViewProps {
  /** True when the host has opened the session for observation only. */
  readonly readOnly?: boolean
  readonly tab: ArtifactTab
  readonly runId: string
  readonly folderId?: string
  /** The session's files: what people attached and what agents shared. */
  readonly media: readonly SessionMedia[]
  readonly identities: ReadonlyMap<string, AgentIdentity>
  /** Changes each time "go to file" is asked for, for a type that has a file search to open. */
  readonly searchToken: number
  /** Renames the tab and points it somewhere else, as a browser does when it follows a link. */
  readonly retarget: (title: string, target: string) => void
  /**
   * Takes what a person marked on a page, with its screenshot: a draft in the session's message
   * box, or the host's own where the artifact is embedded. Left out where nothing takes it.
   */
  readonly send?: PreviewSend
  /** Told the marks on a page as they change, for a host that sends them with its next message. */
  readonly onMarks?: MarksChange
  /** Opens another tab beside this one. Left out where the artifact is shown on its own. */
  readonly open?: (kind: ArtifactTabKind, target?: string) => void
  /**
   * The bar over a browser's page, put together from `Browser`'s parts. A browser draws it inside
   * its own `Browser.Root`. Left out, or null, there is none.
   */
  readonly toolbar?: ReactNode
  /**
   * The session's files, put together from the parts of `Files` and `OpenFile`. Each kind of tab
   * that shows them draws it inside its own `Files.Root`. Left out, there is nothing in them.
   */
  readonly files?: ReactNode
  /** What to show while the browser has no page. Left out, that there is none yet. */
  readonly empty?: ReactNode
}

/**
 * One kind of tab in the artifacts pane: what it is called, and how it is drawn. The pane knows
 * nothing about any kind beyond what is registered here, so the set a session is given is the
 * set it can show. `<Shuttle.Session artifactTypes={[...defaultArtifactTypes, mine]}>` adds one.
 *
 * A type of the host's own names its kind `<namespace>:<name>`, as in `acme:designs`, which
 * keeps it apart from Shuttle's kinds. The backend keeps such a tab, with its title and its
 * `target`, without knowing what it shows: `target` is the type's to give meaning to (an id, a
 * path, an address).
 */
export interface ArtifactType {
  readonly kind: ArtifactTabKind
  readonly label: string
  readonly icon: ReactNode
  /**
   * What the backend has to serve for the type to work: the names of API modules it mounted
   * (`terminal`, `assets`, or a module of the host's own), or `previews`. A type whose needs the
   * backend does not meet is left out of the session, tabs and menu alike. Left out, it needs
   * nothing beyond the session itself.
   */
  readonly needs?: readonly string[]
  /**
   * There is one tab of this kind at most: opening it again brings the one that is open
   * forward. Left out, each opening is a new tab. Shuttle's own kinds decide this themselves.
   */
  readonly single?: boolean
  /** What a new tab is called, given what it was opened on. Left out, it is the label. */
  readonly title?: (target: string) => string
  /**
   * Offers the type wherever a tab can be opened by hand: the pane's "+" menu and the command
   * palette. Left out, tabs of this kind are only opened by something else, such as a link in
   * a message.
   */
  readonly launcher?: {
    /** More words the command palette finds it by. */
    readonly keywords?: string
    /** Also offered as a button in the empty pane. */
    readonly starter?: boolean
  }
  /** The tab's name in the strip, when it is not the title the tab was saved with. */
  readonly tabLabel?: (tab: ArtifactTab) => string
  readonly render: (props: ArtifactViewProps) => ReactNode
}

/** A file tab's target as a path under the session's worktree, which is how the workspace names files. */
function worktreePath(runId: string, target: string): string {
  const root = `${worktreeRoot(runId)}/`

  return target.startsWith(root) ? target.slice(root.length) : target
}

// One tab shows the workspace. Tabs saved under its earlier names open it too: a Changes tab on
// what changed, a single-file tab on that file.
function workspace({ tab, runId, searchToken, readOnly, files }: ArtifactViewProps): ReactNode {
  return (
    <FilesRoot
      id={runId}
      searchToken={searchToken}
      readOnly={readOnly}
      filter={tab.kind === 'changes' ? 'changed' : undefined}
      file={tab.kind === 'file' ? worktreePath(runId, tab.target) : undefined}
      className="flex h-full min-h-0 flex-col"
    >
      {files}
    </FilesRoot>
  )
}

/** The artifact types Shuttle comes with. */
export const defaultArtifactTypes: readonly ArtifactType[] = [
  {
    kind: 'files',
    label: 'Workspace',
    icon: <Files />,
    launcher: { keywords: 'files changes diff code', starter: true },
    // The workspace tab was once called Files, and tabs saved then still say so.
    tabLabel: () => 'Workspace',
    render: workspace,
  },
  {
    kind: 'terminal',
    label: 'Terminal',
    icon: <SquareTerminal />,
    needs: ['terminal'],
    launcher: { keywords: 'shell console', starter: true },
    render: ({ tab, runId, folderId }) => (
      <TerminalViewer runId={runId} folderId={folderId} cwd={tab.target} />
    ),
  },
  {
    kind: 'browser',
    label: 'Browser',
    icon: <Globe />,
    // Without previews it still shows the workspace's HTML files.
    launcher: {
      keywords:
        'quilt preview web page html app inspect comment draw screenshot console network responsive phone tablet',
      starter: true,
    },
    render: ({ tab, runId, retarget, readOnly, send, onMarks, open, toolbar, empty }) => (
      <BrowserRoot
        id={runId}
        target={tab.target}
        onTarget={(target) => retarget(tabTitleForKind('browser', target), target)}
        onSend={send}
        onMarks={onMarks}
        onSource={open === undefined ? undefined : (file) => open('file', file)}
        readOnly={readOnly}
        className="flex h-full min-h-0 flex-col"
      >
        {toolbar}
        <BrowserPage empty={empty} />
      </BrowserRoot>
    ),
  },
  {
    kind: 'plan',
    label: 'Plan',
    icon: <ListChecks />,
    launcher: { keywords: 'steps progress todo tasks', starter: true },
    render: ({ runId }) => <PlanViewer runId={runId} />,
  },
  {
    kind: 'review',
    label: 'Review',
    icon: <GitCompareArrows />,
    launcher: { keywords: 'pull request diff' },
    render: ({ runId, folderId, readOnly }) => (
      <ReviewViewer runId={runId} folderId={folderId} readOnly={readOnly} />
    ),
  },
  {
    kind: 'media',
    label: 'Media',
    icon: <Images />,
    needs: ['assets'],
    launcher: { keywords: 'images video audio files attachments assets generated' },
    render: ({ runId, media, identities }) => (
      <MediaViewer runId={runId} media={media} identities={identities} />
    ),
  },
  { kind: 'changes', label: 'Changes', icon: <GitCompareArrows />, render: workspace },
  { kind: 'file', label: 'File', icon: <FileCode2 />, render: workspace },
  // Event history opens as a drawer under the session; it is never shown as a tab.
  { kind: 'events', label: 'Events', icon: <ListTree />, render: () => null },
]

/** Whether the backend serves `need`: a module it mounted, or previews. */
export function serves(capabilities: ShuttleCapabilities, need: string): boolean {
  return need === 'previews' ? capabilities.previews : capabilities.modules.includes(need)
}

/**
 * The types the backend can serve. Null is a backend that does not say what it serves, which
 * is taken to serve everything.
 */
export function servedArtifactTypes(
  types: readonly ArtifactType[],
  capabilities: ShuttleCapabilities | null,
  readOnly = false,
): readonly ArtifactType[] {
  // Interactive terminals can write to the checkout. Do not reconnect even a previously open
  // tab while the page has a watch ticket, including before capabilities arrive.
  const available = readOnly ? types.filter((type) => type.kind !== 'terminal') : types

  return capabilities === null
    ? available
    : available.filter((type) => (type.needs ?? []).every((need) => serves(capabilities, need)))
}

/** The type that draws tabs of `kind`. The last one registered for a kind wins. */
export function artifactTypeFor(
  types: readonly ArtifactType[],
  kind: string,
): ArtifactType | undefined {
  return types.findLast((type) => type.kind === kind)
}

/**
 * What to say about a tab of `kind` when it cannot be shown because the backend does not serve
 * it, though Shuttle knows the kind: a Terminal where the session's sandbox has no terminal. Null for a kind Shuttle does not know.
 */
export function unservedArtifact(kind: string): { title: string; detail: string } | null {
  const known = artifactTypeFor(defaultArtifactTypes, kind)

  return known === undefined
    ? null
    : {
        title: `${known.label} is not available here`,
        detail: `This session runs where a ${known.label.toLowerCase()} tab cannot be shown.`,
      }
}

/**
 * Whether a session with these types, on a backend that serves `previews`, can show a server's
 * page, so links to one are worth offering.
 */
export function servesPreviews(types: readonly ArtifactType[], previews: boolean): boolean {
  return previews && artifactTypeFor(types, 'browser') !== undefined
}

/** The types a person can open a tab of by hand, in the order they were registered. */
export function launchableArtifactTypes(types: readonly ArtifactType[]): readonly ArtifactType[] {
  return types.filter(
    (type) => type.launcher !== undefined && artifactTypeFor(types, type.kind) === type,
  )
}
