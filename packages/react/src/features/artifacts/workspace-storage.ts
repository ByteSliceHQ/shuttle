import { z } from 'zod'

/**
 * What this browser tab had open in a session's files, and what it compared them with, so a reload
 * comes back to it.
 */

/** The most files kept open at once. Opening another closes the one opened longest ago. */
const MAX_OPEN = 12

export interface OpenFiles {
  readonly paths: readonly string[]
  readonly active: string | null
}

const NONE_OPEN: OpenFiles = { paths: [], active: null }

/** What sessionStorage holds for the files a tab had open. Anything else in it is left out. */
const StoredOpenFiles = z.object({
  paths: z.array(z.string().optional().catch(undefined)),
  active: z.string().nullable().catch(null),
})

function openKey(runId: string): string {
  return `shuttle:open-files:${runId}`
}

export function readOpenFiles(runId: string): OpenFiles {
  try {
    const stored = StoredOpenFiles.parse(
      JSON.parse(sessionStorage.getItem(openKey(runId)) ?? 'null'),
    )

    const paths = stored.paths.filter((path) => path !== undefined)
    const { active } = stored

    return {
      paths,
      active: active !== null && paths.includes(active) ? active : (paths.at(-1) ?? null),
    }
  } catch {
    // Nothing stored, or storage is unavailable.
  }

  return NONE_OPEN
}

export function keepOpenFiles(runId: string, open: OpenFiles): void {
  keep(openKey(runId), open)
}

export function withOpened(open: OpenFiles, path: string): OpenFiles {
  if (open.paths.includes(path)) {
    return { ...open, active: path }
  }

  return { paths: [...open.paths, path].slice(-MAX_OPEN), active: path }
}

export function withClosed(open: OpenFiles, path: string): OpenFiles {
  const at = open.paths.indexOf(path)
  const paths = open.paths.filter((item) => item !== path)

  // Closing the file in view moves to its neighbour, as editors do.
  const active =
    open.active === path ? (paths[Math.min(at, paths.length - 1)] ?? null) : open.active

  return { paths, active }
}

/**
 * What each repository is compared with, and which one is in front. Comparisons other than the
 * session's own are the only ones kept.
 */
export interface CompareState {
  readonly against: Readonly<Record<string, string>>
  readonly repo: string | null
}

/** What sessionStorage holds for a tab's comparisons. Anything else in it is left out. */
const StoredCompare = z.object({
  against: z.record(z.string(), z.string().optional().catch(undefined)).catch({}),
  repo: z.string().nullable().catch(null),
})

function compareKey(runId: string): string {
  return `shuttle:compare:${runId}`
}

export function readCompare(runId: string): CompareState {
  try {
    const stored = StoredCompare.parse(
      JSON.parse(sessionStorage.getItem(compareKey(runId)) ?? 'null'),
    )

    const against = Object.fromEntries(
      Object.entries(stored.against).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    )

    return { against, repo: stored.repo }
  } catch {
    // Nothing stored, or storage is unavailable.
  }

  return { against: {}, repo: null }
}

export function keepCompare(runId: string, compare: CompareState): void {
  keep(compareKey(runId), compare)
}

function keep(key: string, value: OpenFiles | CompareState): void {
  try {
    sessionStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Storage is unavailable; it lasts until the page reloads.
  }
}
