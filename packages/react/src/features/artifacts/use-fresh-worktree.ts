import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'

import { useShuttleHost } from '../../shuttle'
import { invalidateWorktree } from './sandbox'

/**
 * Reads the session's files again whenever `revision` goes up (see `worktreeRevision`), for
 * whatever is showing them.
 *
 * Bursts of tool events (parallel file writes, multi-step installs) are taken together, so the
 * page does not ask the sandbox for overlapping `workspaceSummary` (`git add -A`) scripts on
 * every single tool call.
 */
export function useFreshWorktree(runId: string, revision: number): void {
  const host = useShuttleHost()
  const queryClient = useQueryClient()

  useEffect(() => {
    if (revision <= 0) {
      return
    }

    const timer = window.setTimeout(() => {
      void invalidateWorktree(host, queryClient, runId)
    }, 1500)

    return () => window.clearTimeout(timer)
  }, [host, queryClient, runId, revision])
}
