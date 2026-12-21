import { decodeSessionEvent } from '@shuttle/core/session-events'
import {
  initialSessionProgressState,
  reduceSessionProgress,
  type PreviewTarget,
  type SessionPreview,
  type SessionProgress,
  type SessionProgressState,
} from '@shuttle/core/session-progress'
import type { AnyEventEnvelope, ProjectionDefinition } from '@swirls/looms/core'
import { useProjection, useRunStore } from '@swirls/looms/react'

import { previewPorts } from '../artifacts/artifact-links'

export type {
  PlanItem,
  PlanItemStatus,
  PreviewTarget,
  SessionAgent,
  SessionPlan,
  SessionPreview,
  SessionPreview as OpenedPreview,
  SessionProgress,
  SessionProgressKey,
  SessionPullRequest,
} from '@shuttle/core/session-progress'

/**
 * A session's progress, folded from its log by the reducer the engine keeps its own snapshot
 * with (`@shuttle/core/session-progress`), so a page and a host's `progress` port agree.
 */
export const sessionProgress: ProjectionDefinition<SessionProgressState> = {
  name: 'shuttleSessionProgress',
  initialState: initialSessionProgressState,
  reduce(state, event: AnyEventEnvelope): SessionProgressState {
    const decoded = decodeSessionEvent(event)

    return decoded === undefined ? state : reduceSessionProgress(state, decoded)
  },
}

/**
 * Where the session `runId` names stands, as one typed snapshot that follows the session live:
 * its activity, its open question, its pull requests and changes, the pages its agents opened,
 * its agents and its plan. For a page that is not a session view: it needs `<Shuttle.Provider>`
 * above it and no `<Shuttle.Session>`. A part of the snapshot keeps its identity until it
 * changes, so an effect can depend on `progress.plan` or `progress.previews` alone.
 */
export function useRunProgress(runId: string): SessionProgress {
  return useProjection(useRunStore(runId), sessionProgress).progress
}

/** A feed row as far as placing a preview under a message needs it. */
interface PlacedItem {
  readonly kind: string
  readonly seq: number
  readonly threadId?: string | null
}

/**
 * Which message each page an agent opened belongs under: the agent's first message after it
 * opened the page, which is the one that says what there is to see. By the message's `seq`. A
 * page whose agent has said nothing since is under no message yet.
 */
export function previewsByMessage(
  items: readonly PlacedItem[],
  previews: readonly SessionPreview[],
): ReadonlyMap<number, readonly PreviewTarget[]> {
  const placed = new Map<number, PreviewTarget[]>()

  for (const preview of previews) {
    const message = items.find(
      (item) => item.kind === 'agent' && item.threadId === preview.by && item.seq > preview.seq,
    )

    if (message !== undefined) {
      placed.set(message.seq, [...(placed.get(message.seq) ?? []), preview.target])
    }
  }

  return placed
}

/**
 * What a message links to: the pages its agent opened, or, when it opened none, the ports the
 * message names in words. A port named in words is the page the session last opened on it
 * (`known`), when it opened one, so the link goes where the agent pointed and not to the root.
 */
export function previewLinks(
  text: string,
  opened: readonly PreviewTarget[] | undefined,
  known: readonly SessionPreview[] = [],
): readonly PreviewTarget[] {
  if (opened !== undefined && opened.length > 0) {
    return opened
  }

  return previewPorts(text).map((named) => {
    const port = Number(named)

    return (
      known.findLast((preview) => 'port' in preview.target && preview.target.port === port)
        ?.target ?? { port }
    )
  })
}

/** A page an agent opened, as the Browser tab's address names it: a port, or a workspace file. */
export function previewAddress(target: PreviewTarget): string {
  return 'port' in target ? `${target.port}${target.path ?? ''}` : `file:${target.file}`
}

/** What to call a page an agent opened, in a line. */
export function previewName(target: PreviewTarget): string {
  return 'port' in target ? `port ${target.port}${target.path ?? ''}` : target.file
}

/** Whether two pages are the same one. */
export function samePreview(left: PreviewTarget, right: PreviewTarget): boolean {
  return previewAddress(left) === previewAddress(right)
}
