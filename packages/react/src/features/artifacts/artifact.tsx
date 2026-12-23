import { useQuery } from '@tanstack/react-query'
import { useMemo, type ReactNode } from 'react'

import { useProjection, useRunStore, useThreadTree } from '@swirls/looms/react'

import { TooltipProvider } from '../../components/ui/tooltip'
import { cn } from '../../lib/cn'
import { capabilitiesQuery, useShuttleHost } from '../../shuttle'
import type { MarksChange, PreviewSend } from '../preview/preview-context'
import { agentIdentities, nestRecruits } from '../sessions/agents'
import { sessionFeed } from '../sessions/session-feed'
import { tabTitleForKind } from '../sessions/session-tabs'
import type { ArtifactTabKind } from '../workspace/workspace'
import {
  artifactTypeFor,
  defaultArtifactTypes,
  servedArtifactTypes,
  type ArtifactType,
} from './artifact-types'
import { useFollowedPage } from './browser-root'
import { useFreshWorktree } from './use-fresh-worktree'
import { worktreeRevision } from './worktree-revision'

export interface ArtifactProps {
  /** The session's run. */
  readonly id: string
  /** Which of the session's artifacts: `browser`, `plan`, `files`, `terminal`, or one of the host's own. */
  readonly kind: ArtifactTabKind
  /**
   * What the artifact shows, as its tab's target would say it. A browser left without one shows
   * the page the session's agents opened last, and follows them when they open another. A page the
   * person picks among the opened ones is shown until this, or the page followed, changes.
   */
  readonly target?: string
  /**
   * The bar over a browser's page: Shuttle's `<Shuttle.BrowserBar />`, or one put together from
   * `Browser`'s parts, which it stands inside a `Browser.Root` for. Null for none. Left out of
   * `Shuttle.Artifact`, it is `<Shuttle.PageBar />`: the page is the session's to choose, and the
   * person looks at it.
   */
  readonly toolbar?: ReactNode
  /**
   * How the session's files are laid out, for `files`, `changes` and `file`: the parts of `Files` and
   * `OpenFile`, which it stands inside a `Files.Root` for. Left out, it is `<Shuttle.Workspace />`.
   */
  readonly files?: ReactNode
  /**
   * Takes what the person marked on a page: the words, and a screenshot when they keep it. It is
   * the host's to hand on, to a message box of its own or to an agent of its own. Return `false`
   * when it could not be taken, to keep the marks. Left out, nothing can be sent.
   */
  readonly onSend?: PreviewSend
  /**
   * Told the marks on a page as the person makes them, as the message they would be, and null once
   * there are none. For a host whose message box sends them with whatever the person says next:
   * it keeps the last it was told, sends that, and calls its `clear`. Nobody has to send the marks
   * by themselves then; `onSend` is still how page data they pick by hand is handed over.
   */
  readonly onMarks?: MarksChange
  /** Shows the artifact without the means to change the session or to send from it. */
  readonly readOnly?: boolean
  /** What to show while a browser has no page yet. */
  readonly empty?: ReactNode
  /** The kinds of artifact there are. Shuttle's own, unless given others. */
  readonly artifactTypes?: readonly ArtifactType[]
  readonly className?: string
}

/**
 * One of a session's artifacts on a page of the host's own: the same panel the session shows in a
 * tab, with no tabs and no session around it. It needs `<Shuttle.Provider>` above it and no
 * `<Shuttle.Session>`.
 */
export function Artifact(props: ArtifactProps) {
  // Where the person took it is about one session's artifact.
  return <ArtifactRoot key={`${props.id}\n${props.kind}`} {...props} />
}

function ArtifactRoot({
  id,
  kind,
  target,
  toolbar,
  files,
  onSend,
  onMarks,
  readOnly = false,
  empty,
  artifactTypes = defaultArtifactTypes,
  className,
}: ArtifactProps) {
  const { data: capabilities = null } = useQuery(capabilitiesQuery(useShuttleHost()))
  const store = useRunStore(id)
  const feed = useProjection(store, sessionFeed)
  const tree = useThreadTree(store)
  const [shown, moveTo] = useFollowedPage(id, target, kind === 'browser')

  useFreshWorktree(id, useProjection(store, worktreeRevision))

  const identities = useMemo(
    () => agentIdentities(nestRecruits(tree.root, feed.recruiters), null, undefined),
    [tree.root, feed.recruiters],
  )

  const type = artifactTypeFor(servedArtifactTypes(artifactTypes, capabilities, readOnly), kind)

  return (
    <TooltipProvider>
      <div className={cn('flex h-full min-h-0 flex-col', className)} data-artifact-kind={kind}>
        {type?.render({
          tab: {
            tabId: kind,
            kind,
            title: tabTitleForKind(kind, shown),
            target: shown,
            openedAt: 0,
          },
          readOnly,
          runId: id,
          media: feed.media,
          identities,
          searchToken: 0,
          send: onSend,
          onMarks,
          toolbar,
          files,
          empty,
          retarget: (_title, next) => moveTo(next),
        })}
      </div>
    </TooltipProvider>
  )
}
