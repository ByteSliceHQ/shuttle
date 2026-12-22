import { useQuery } from '@tanstack/react-query'
import { useMemo, useState, type ReactNode } from 'react'

import { useProjection, useRunStore, useThreadTree } from '@swirls/looms/react'

import { TooltipProvider } from '../../components/ui/tooltip'
import { cn } from '../../lib/cn'
import { capabilitiesQuery, useShuttleHost } from '../../shuttle'
import type { MarksChange, PreviewSend } from '../preview/preview-context'
import { agentIdentities, nestRecruits } from '../sessions/agents'
import { sessionFeed } from '../sessions/session-feed'
import { previewAddress, useRunProgress } from '../sessions/session-progress'
import { tabTitleForKind } from '../sessions/session-tabs'
import type { ArtifactTabKind } from '../workspace/workspace'
import {
  artifactTypeFor,
  defaultArtifactTypes,
  servedArtifactTypes,
  type ArtifactAddress,
  type ArtifactType,
} from './artifact-types'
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
   * What a browser does with its address. Left out, it is `fixed`: the page is the session's to
   * choose, and the person looks at it.
   */
  readonly address?: ArtifactAddress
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

/** Where the person took the artifact, and what it was on: once that changes, it follows again. */
interface Moved {
  readonly from: string
  readonly target: string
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
  address = 'fixed',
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
  const latest = useRunProgress(id).previews.at(-1)
  const [moved, setMoved] = useState<Moved | null>(null)

  useFreshWorktree(id, useProjection(store, worktreeRevision))

  const identities = useMemo(
    () => agentIdentities(nestRecruits(tree.root, feed.recruiters), null, undefined),
    [tree.root, feed.recruiters],
  )

  const followed = kind === 'browser' && latest !== undefined ? previewAddress(latest.target) : ''

  const from = target ?? `${latest?.seq ?? ''}`
  const shown = moved?.from === from ? moved.target : (target ?? followed)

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
          address,
          empty,
          retarget: (_title, next) => setMoved({ from, target: next }),
        })}
      </div>
    </TooltipProvider>
  )
}
