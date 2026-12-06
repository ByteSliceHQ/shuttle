import type { StoreReader } from '@shuttle/git/store/port'

import { DEMO_REPO } from './names'
import { sessionRemoteRefs } from './session-sync'
import type { RepoRef } from './workspace'
import { isNeverWork, type WorkspaceRepoSummary } from './workspace-summary'

/**
 * Reads a session's work as it was last saved to its git store, without a sandbox.
 *
 * A save is a commit holding the session's working files, on a branch only that session can
 * push (see `session-sync.ts`). This reads that commit back: its files, one file's text, and how
 * it differs from the commit the session's branch was on. It is what the Files and Changes tabs
 * show while the sandbox that holds the session is asleep, so looking at a session never wakes
 * someone's sandbox.
 */

/** One repository's saved work. */
export interface SavedRepo {
  /** The repository's directory in the session's worktree. */
  readonly name: string
  /** The store's name for the repository that holds the save. */
  readonly repoName: string
  /** The save's ref, as the store's reader names it. */
  readonly ref: string
  /** The ref holding the commit the session started from. Null for a save made without one. */
  readonly baseRef: string | null
  readonly sha: string
  /** When it was saved, in milliseconds. Null when the store did not say. */
  readonly savedAt: number | null
  /** Reads the store the save is in, on read access for this session. */
  readonly reader: StoreReader
}

/** A store a save may be in: the repository's name there, a reader, and the session's refs. */
export interface SavedPlace {
  readonly repoName: string
  readonly reader: StoreReader
  /** The prefix of the session's own refs, as `reader` names them (`StoreAccess.sessionRefs`). */
  readonly refs: string
}

/**
 * The saves that exist for a session, one per repository it works in. `placesOf` says where a
 * repository's save may be: its store, or, for the demo repository, the session's scratch
 * repository. A repository with nowhere to keep work has no save.
 */
export async function findSavedWork(
  placesOf: (repo: RepoRef) => Promise<readonly SavedPlace[]>,
  repos: readonly RepoRef[],
): Promise<SavedRepo[]> {
  const saved: SavedRepo[] = []

  for (const repo of repos.length > 0 ? repos : [DEMO_REPO]) {
    for (const place of await placesOf(repo)) {
      const refs = sessionRemoteRefs(place.refs, repo.dir)
      const sha = await place.reader.head(refs.work)

      if (sha === null) {
        continue
      }

      // The save is a commit made at the moment of saving, so its date is when that was.
      const commit = await place.reader.commit(sha)
      const hasBase = (await place.reader.head(refs.base)) !== null

      saved.push({
        name: repo.dir,
        repoName: place.repoName,
        ref: refs.work,
        baseRef: hasBase ? refs.base : null,
        sha,
        savedAt: commit?.committedAt ?? null,
        reader: place.reader,
      })

      break
    }
  }

  return saved
}

const decoder = new TextDecoder()

/** Every saved file, as a path under the session's worktree: `<repository>/<path>`. */
export async function listSavedFiles(saved: readonly SavedRepo[]): Promise<string[]> {
  const paths: string[] = []

  for (const repo of saved) {
    for (const entry of (await repo.reader.tree(repo.ref)) ?? []) {
      paths.push(`${repo.name}/${entry.path}`)
    }
  }

  return paths
}

/** The saved repository a path under the worktree is in, and the path inside it. */
function savedPath(saved: readonly SavedRepo[], path: string) {
  const slash = path.indexOf('/')
  const repo = saved.find((item) => item.name === path.slice(0, slash))

  return slash < 0 || repo === undefined ? null : { repo, inRepo: path.slice(slash + 1) }
}

/** The text of one saved file, by its path under the worktree. Null when there is no such file. */
export async function readSavedFile(
  saved: readonly SavedRepo[],
  path: string,
): Promise<string | null> {
  const found = savedPath(saved, path)

  if (found === null) {
    return null
  }

  const bytes = await found.repo.reader.file(found.repo.ref, found.inRepo)

  return bytes === null ? null : decoder.decode(bytes)
}

/**
 * One file as it was when the session started, by its path under the worktree. `content` is null
 * when the file did not exist then. The whole answer is null when the save does not carry the
 * session's starting point, so it cannot be known.
 */
export async function readSavedBaseFile(
  saved: readonly SavedRepo[],
  path: string,
): Promise<{ content: string | null } | null> {
  const found = savedPath(saved, path)
  const baseRef = found?.repo.baseRef

  if (found === null || baseRef === undefined || baseRef === null || baseRef === '') {
    return null
  }

  const bytes = await found.repo.reader.file(baseRef, found.inRepo)

  return { content: bytes === null ? null : decoder.decode(bytes) }
}

/**
 * What a save changed. Measured from the commit the session started from when the save carries
 * it, and otherwise from the session's last commit (the save's parent), which shows only what was
 * uncommitted.
 */
async function savedChanges(repo: SavedRepo, paths?: readonly string[]) {
  const base =
    repo.baseRef !== null && repo.baseRef !== ''
      ? repo.baseRef
      : ((await repo.reader.commit(repo.sha))?.parents[0] ?? null)

  return base === null ? [] : repo.reader.diff(base, repo.ref, paths)
}

/** What each repository's save changed, as one diff per repository. */
export async function savedDiffs(
  saved: readonly SavedRepo[],
): Promise<{ name: string; diff: string }[]> {
  const diffs = []

  for (const repo of saved) {
    const files = await savedChanges(repo)
    const diff = files.map((file) => file.patch.replace(/\n?$/, '\n')).join('')

    if (diff.trim() !== '') {
      diffs.push({ name: repo.name, diff })
    }
  }

  return diffs
}

const STATUS = { added: 'A', modified: 'M', deleted: 'D' } as const

/** One saved repository's files and which of them the session changed, for the workspace view. */
export async function savedRepoSummary(repo: SavedRepo): Promise<WorkspaceRepoSummary> {
  const prefix = `${repo.name}/`

  const files = (await listSavedFiles([repo]))
    .map((path) => path.slice(prefix.length))
    .filter((path) => !isNeverWork(path))

  const changes = (await savedChanges(repo))
    .filter((file) => !isNeverWork(file.path))
    .map((file): WorkspaceRepoSummary['changes'][number] => ({
      path: file.path,
      status: STATUS[file.status],
    }))

  return { name: repo.name, files, changes }
}

/** One saved file's changes, by its path under the worktree. Empty when it has none. */
export async function savedFileDiff(saved: readonly SavedRepo[], path: string): Promise<string> {
  const found = savedPath(saved, path)

  if (found === null) {
    return ''
  }

  const files = await savedChanges(found.repo, [found.inRepo])

  return files.map((file) => file.patch.replace(/\n?$/, '\n')).join('')
}

/** The latest time any of `saved` was saved, or null when none carries one. */
export function latestSave(saved: readonly SavedRepo[]): number | null {
  const times = saved.flatMap((repo) => (repo.savedAt === null ? [] : [repo.savedAt]))

  return times.length > 0 ? Math.max(...times) : null
}
