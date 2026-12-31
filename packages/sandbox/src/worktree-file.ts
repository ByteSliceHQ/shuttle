import { shellQuote } from './exec-argv'
import type { SandboxMachine } from './providers/types'
import { worktreeFilePath, worktreeRoot, type Workspace } from './workspace'

/**
 * Reading and writing one file of a session's worktree for a person looking at the session. They
 * may see what is in the worktree and nothing else on the machine, so the path is resolved twice:
 * as text, which takes out `..`, and on the machine, which follows links. A file that is outside
 * either way is `outside`, and is not opened.
 */

export type WorktreeFile =
  | { readonly status: 'found'; readonly content: string }
  | { readonly status: 'missing' }
  | { readonly status: 'outside' }

export type WorktreeWrite = { readonly status: 'written' | 'outside' }

/** Longest finding where a path really is may take, in milliseconds. */
const RESOLVE_TIMEOUT_MS = 15_000

/** What the script exits with when the path leaves the worktree. */
const OUTSIDE = 45

/**
 * The script that prints where `path`, inside the session's worktree, really is, with every link
 * followed. The file need not exist: the nearest directory that does is what is followed. Exits
 * 45 when that is outside the worktree, or cannot be told.
 */
export function realPathScript(runId: string, path: string): string {
  const root = worktreeRoot(runId)
  const parent = root.slice(0, root.lastIndexOf('/'))

  return [
    `path=${shellQuote(`${root}/${path}`)}`,
    // No worktree yet, so no links in it and no file either.
    `if [ ! -e ${shellQuote(root)} ]; then printf %s "$path"; exit 0; fi`,
    `at=$path`,
    `while [ ! -e "$at" ] && [ ! -L "$at" ]; do at=$(dirname "$at"); done`,
    // The worktree itself is never a link, so one put in its place is outside.
    `root=$(readlink -f ${shellQuote(parent)})/${shellQuote(root.slice(parent.length + 1))}`,
    `real=$(readlink -f "$at") || exit ${OUTSIDE}`,
    `case "$real/" in ("$root"/*) printf %s "$real\${path#"$at"}";; (*) exit ${OUTSIDE};; esac`,
  ].join('\n')
}

/** Where a file of the worktree really is, or null when that is outside the worktree. */
async function realPath(
  workspace: Workspace,
  kind: SandboxMachine['kind'],
  runId: string,
  path: string,
): Promise<string | null> {
  const relative = worktreeFilePath(runId, path, worktreeRoot(runId))

  if (relative === null) {
    return null
  }

  // A workspace kept in memory has no links to follow.
  if (kind === 'memory') {
    return `${worktreeRoot(runId)}/${relative}`
  }

  const resolved = await workspace.exec(realPathScript(runId, relative), {
    timeoutMs: RESOLVE_TIMEOUT_MS,
  })

  if (resolved.exitCode === OUTSIDE) {
    return null
  }

  if (resolved.exitCode !== 0 || resolved.stdout === '') {
    const reason = resolved.stderr.trim()

    throw new Error(reason === '' ? `Could not look for ${relative}` : reason)
  }

  return resolved.stdout
}

/** Whether a read failed because there is no such file. */
export function isMissingFile(cause: unknown): boolean {
  return cause instanceof Error && /ENOENT|No such file/i.test(cause.message)
}

export async function readWorktreeFile(
  workspace: Workspace,
  kind: SandboxMachine['kind'],
  runId: string,
  path: string,
): Promise<WorktreeFile> {
  const real = await realPath(workspace, kind, runId, path)

  if (real === null) {
    return { status: 'outside' }
  }

  try {
    return { status: 'found', content: await workspace.readFile(real) }
  } catch (cause) {
    if (isMissingFile(cause)) {
      return { status: 'missing' }
    }

    throw cause
  }
}

export async function writeWorktreeFile(
  workspace: Workspace,
  kind: SandboxMachine['kind'],
  runId: string,
  path: string,
  content: string,
): Promise<WorktreeWrite> {
  const real = await realPath(workspace, kind, runId, path)

  if (real === null) {
    return { status: 'outside' }
  }

  await workspace.writeFile(real, content)

  return { status: 'written' }
}
