import { useMemo } from 'react'

import { useProjection, useRunStore } from '@swirls/looms/react'

import {
  authoredPullsForSession,
  pullInbox,
  reviewedPullForSession,
  usePullsRunId,
  type PullInboxState,
  type PullInboxSummary,
} from '../pulls/pulls'
import { useSteadySession } from './session'
import type { PublishedPull } from './session-feed'

/** The pull requests a session is about: the one it reviews, and the ones it opened. */
export interface SessionPulls {
  readonly reviewed: PullInboxSummary | undefined
  readonly opened: readonly PublishedPull[]
}

/** The pull requests of the session the nearest `<Shuttle.Session>` follows. */
export function useSessionPulls(): SessionPulls {
  const { runId, feed } = useSteadySession()
  const inbox = useProjection(useRunStore(usePullsRunId()), pullInbox)

  return useMemo(
    () => ({
      reviewed: reviewedPullForSession(inbox, runId),
      opened: mergeSessionPulls(feed.publishedPulls, inbox, runId),
    }),
    [feed.publishedPulls, inbox, runId],
  )
}

function mergeSessionPulls(
  published: readonly PublishedPull[],
  inbox: PullInboxState,
  runId: string,
): PublishedPull[] {
  const byKey = new Map<string, PublishedPull>()

  for (const pull of authoredPullsForSession(inbox, runId)) {
    byKey.set(`${pull.fullName}#${pull.number}`, pull)
  }

  for (const pull of published) {
    const key = `${pull.fullName}#${pull.number}`
    const existing = byKey.get(key)

    byKey.set(key, {
      ...pull,
      threadId: pull.threadId ?? existing?.threadId,
      stack: pull.stack ?? existing?.stack,
    })
  }

  return [...byKey.values()]
}
