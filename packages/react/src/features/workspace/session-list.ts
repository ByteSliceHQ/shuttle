import { isSessionUnread, type SeenSessionsSnapshot } from '../sessions/seen-sessions'
import { resolveSessionIndicator } from '../sessions/session-activity'
import {
  orderedFolders,
  sessionsForFolder,
  type WorkspaceSession,
  type WorkspaceTree,
} from './workspace'

export type SessionListFilter = 'all' | 'attention' | 'working'

export interface SessionListOptions {
  readonly query: string
  readonly filter: SessionListFilter
  readonly includeArchived: boolean
  readonly snapshot: SeenSessionsSnapshot
}

function matchesWords(value: string, query: string): boolean {
  if (query === '') {
    return true
  }

  const text = value.toLocaleLowerCase()
  return query
    .toLocaleLowerCase()
    .trim()
    .split(/\s+/)
    .every((word) => text.includes(word))
}

export function matchesSession(
  session: Pick<
    WorkspaceSession,
    'runId' | 'title' | 'goal' | 'activity' | 'status' | 'lastCompletedAt'
  >,
  context: string,
  options: SessionListOptions,
): boolean {
  if (!matchesWords(`${context} ${session.title} ${session.goal}`, options.query)) {
    return false
  }

  if (options.filter === 'all') {
    return true
  }

  const tone = resolveSessionIndicator({
    ...session,
    // Completion attention uses the same seen state as the sidebar indicators.
    unread: isSessionUnread(session, { snapshot: options.snapshot }),
  })

  switch (options.filter) {
    case 'working':
      return tone === 'working' || tone === 'starting'
    case 'attention':
      return tone === 'needs_input' || tone === 'ready' || tone === 'failed'
  }
}

/** Search folder/repository names and every session, including ones beyond the preview. */
export function sessionList(tree: WorkspaceTree, options: SessionListOptions) {
  const filtering = options.query.trim() !== '' || options.filter !== 'all'

  return orderedFolders(tree, options).flatMap((folder) => {
    const context = `${folder.name} ${folder.repos.map((repo) => repo.label).join(' ')}`

    const sessions = sessionsForFolder(tree, folder.folderId, options).filter((session) =>
      matchesSession(session, context, options),
    )

    const matchesEmptyFolder = options.filter === 'all' && matchesWords(context, options.query)

    return !filtering || sessions.length > 0 || matchesEmptyFolder ? [{ folder, sessions }] : []
  })
}

/** Keep the current session visible without changing the list's chronological order. */
export function sessionPreview(
  sessions: readonly WorkspaceSession[],
  activeRunId: string | null,
  limit: number,
): readonly WorkspaceSession[] {
  const preview = sessions.slice(0, limit)
  const active = sessions.find((session) => session.runId === activeRunId)

  if (active !== undefined && !preview.includes(active)) {
    const included = new Set([...preview.slice(0, Math.max(0, limit - 1)), active])
    return sessions.filter((session) => included.has(session))
  }

  return preview
}
