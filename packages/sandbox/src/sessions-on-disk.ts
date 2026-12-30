import { WORKTREES_ROOT, type Workspace } from './workspace'

/** A session with files in a sandbox. */
export interface SessionOnDisk {
  readonly runId: string
  /** What is in its directory: one worktree per repository, and anything an agent put beside them. */
  readonly entries: readonly string[]
}

const LIST = `if [ -d ${WORKTREES_ROOT} ]; then cd ${WORKTREES_ROOT} && find . -mindepth 2 -maxdepth 2; fi`

/**
 * Every session with files in this sandbox, read from its disk. Throws when the disk could not be
 * read, so a sandbox that does not answer is never taken for an empty one.
 */
export async function sessionsOnDisk(workspace: Pick<Workspace, 'exec'>): Promise<SessionOnDisk[]> {
  const listed = await workspace.exec(LIST)

  if (listed.exitCode !== 0) {
    throw new Error(`could not list the sessions in the sandbox: ${listed.stderr.trim()}`)
  }

  const sessions = new Map<string, string[]>()

  for (const path of listed.stdout.split('\n')) {
    const [, runId, entry] = path.split('/')

    if (runId !== undefined && entry !== undefined) {
      sessions.set(runId, [...(sessions.get(runId) ?? []), entry])
    }
  }

  return [...sessions].map(([runId, entries]) => ({ runId, entries }))
}
