import { useMemo } from 'react'

import { compactRelativeTime } from '../../../lib/time'
import { useNow } from '../../../lib/use-now'
import { useOptionalWorkspace, useWorkspaceSessions } from '../../workspace/workspace-context'
import { matchesLabel, scoreLabel, sessionLabel } from './search'
import { useSessionPaths, type SessionPaths } from './use-session-paths'

/**
 * What the message box offers after `@`: the session's team members, the other sessions in the
 * workspace, and the files in the session's repositories.
 *
 * The files are read when the menu first opens and searched in the browser from then on; the
 * session's event log says when they need reading again (see `use-session-paths.ts`).
 */

export type MentionOption =
  | { readonly kind: 'agent'; readonly id: string; readonly label: string; readonly detail: string }
  | {
      readonly kind: 'session'
      readonly id: string
      readonly label: string
      readonly detail: string
    }
  | { readonly kind: 'file'; readonly id: string; readonly label: string; readonly detail: string }

export interface MentionGroup {
  readonly label: string
  readonly options: readonly MentionOption[]
}

const CLOSED: MentionOptions = { groups: [], options: [], filesNote: null }

/** How many of each the menu shows. */
const MAX_SESSIONS = 5
const MAX_FILES = 30

export interface MentionOptions {
  readonly groups: readonly MentionGroup[]
  /** Every option in the order the menu shows them, for moving through with the arrow keys. */
  readonly options: readonly MentionOption[]
  /** What to say under the list about the files: still reading, could not, or how many. */
  readonly filesNote: string | null
}

export function useMentionOptions({
  runId,
  query,
  open,
  agents,
}: {
  runId: string
  query: string
  open: boolean
  agents: readonly { id: string; label: string }[]
}): MentionOptions {
  const sessions = useWorkspaceSessions()
  const folders = useOptionalWorkspace()?.tree.folders
  const now = useNow(60_000)

  const paths = useSessionPaths(runId, open)

  return useMemo(() => {
    // Nothing is worked out while the menu is closed: the message box draws on every keystroke.
    if (!open) {
      return CLOSED
    }

    const groups: MentionGroup[] = []

    const agentOptions = agents
      .filter((agent) => matchesLabel(query, agent.id) || matchesLabel(query, agent.label))
      .map((agent): MentionOption => ({
        kind: 'agent',
        id: agent.id,
        label: agent.label,
        detail: `@${agent.id}`,
      }))

    if (agentOptions.length > 0) {
      groups.push({ label: 'Hand to', options: agentOptions })
    }

    const folderId = sessions[runId]?.folderId

    const sessionOptions = Object.values(sessions)
      .filter((session) => session.runId !== runId && !session.archived)
      .map((session) => {
        const label = sessionLabel(session.title, session.goal)
        // Matched against the whole title, of which the label may be only the start.
        const score = scoreLabel(query, session.title.trim() === '' ? session.goal : session.title)

        return { session, label, score }
      })
      .filter((candidate) => candidate.score >= 0)
      // Best match first. Among equal matches, and before anything is typed, sessions in this
      // one's folder first, then the most recently changed.
      .toSorted((a, b) => {
        const match = b.score - a.score

        const sameFolder =
          Number(b.session.folderId === folderId) - Number(a.session.folderId === folderId)

        return match !== 0
          ? match
          : sameFolder !== 0
            ? sameFolder
            : b.session.updatedAt - a.session.updatedAt
      })
      .slice(0, MAX_SESSIONS)
      .map(({ session, label }): MentionOption => ({
        kind: 'session',
        id: session.runId,
        label,
        // Where it is and how recent, so two sessions with the same title can be told apart.
        detail: [
          folders?.[session.folderId]?.name,
          compactRelativeTime(session.updatedAt, now),
          session.status,
        ]
          .filter((part) => part !== undefined && part !== '')
          .join(' · '),
      }))

    if (sessionOptions.length > 0) {
      groups.push({ label: 'Sessions', options: sessionOptions })
    }

    const fileOptions = paths.search(query, MAX_FILES).map(({ path }): MentionOption => {
      const slash = path.lastIndexOf('/')

      return {
        kind: 'file',
        id: path,
        label: path.slice(slash + 1),
        detail: slash === -1 ? '' : path.slice(0, slash),
      }
    })

    if (fileOptions.length > 0) {
      groups.push({ label: 'Files', options: fileOptions })
    }

    return {
      groups,
      options: groups.flatMap((group) => group.options),
      filesNote: describeFiles(paths, query),
    }
  }, [open, agents, sessions, folders, now, runId, query, paths])
}

function describeFiles(paths: SessionPaths, query: string): string {
  if (paths.status === 'failed') {
    return 'Could not read the files'
  }

  if (paths.status === 'reading') {
    return 'Reading files…'
  }

  const { size, truncated } = paths
  const count = `${size.toLocaleString()}${truncated ? '+' : ''} ${size === 1 && !truncated ? 'file' : 'files'}`

  return query === '' ? `Type to search ${count}` : `Searching ${count}`
}

/** The element id of the option at `index`, for `aria-activedescendant`. */
export function mentionOptionId(menuId: string, index: number): string {
  return `${menuId}-option-${index}`
}
