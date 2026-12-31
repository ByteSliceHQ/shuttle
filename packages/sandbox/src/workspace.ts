/**
 * Workspace abstraction for coding tools.
 *
 * - Local effects inside a Looms Durable Object can call another DO over RPC.
 * - AbortSignal on ToolContext races the RPC; kill() cleans up when possible.
 * - The agents of one session share a single worktree per repo so edits are visible.
 * - D1 replica is optional; history tools degrade to in-run events when absent.
 */

import type { RepoRef } from '@shuttle/git/repo-ref'

import type { SetupRequest, SetupResult } from './environment'
import type {
  LayerAddress,
  LayerChangesetInput,
  NewLayerResult,
  SealLayerResult,
  StackStatus,
} from './stack'

export type {
  LayerAddress,
  LayerChangesetInput,
  NewLayerResult,
  SealLayerResult,
  StackStatus,
  StackStatusLayer,
  StackSummary,
} from './stack'

export interface ExecResult {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
}

export type { RepoRef } from '@shuttle/git/repo-ref'

export interface WorktreeResult {
  readonly root: string
  /** Each repository's worktree: `name` is its `dir`. */
  readonly repoDirs: readonly { readonly name: string; readonly root: string }[]
}

export type ChangesetFileStatus = 'added' | 'modified' | 'deleted'

export interface ChangesetFile {
  readonly path: string
  readonly status: ChangesetFileStatus
  /** Null for deleted files. */
  readonly content: string | null
  /** Git mode; defaults to 100644 for blobs. */
  readonly mode?: string
}

export interface ChangesetResult {
  readonly baseSha: string
  readonly files: readonly ChangesetFile[]
}

export interface CheckoutRefInput {
  readonly sha: string
  readonly branch?: string
  /** A commit to fetch alongside `sha` so the two can be compared, such as a pull request's base. */
  readonly baseSha?: string
}

export interface ExecOptions {
  readonly cwd?: string
  readonly timeoutMs?: number
  /** Caller-chosen id so `kill(execId)` targets this command, not another worker's. */
  readonly execId?: string
  /**
   * Environment variables for this command only, such as a session's environment values. Passed
   * to the process, never written into the command line.
   */
  readonly env?: Readonly<Record<string, string>>
  /**
   * Byte cap on stdout/stderr before truncation. Defaults to 32 KiB for agent shell commands;
   * internal git/workspace plumbing passes a higher cap so large listings or lockfiles are not
   * silently truncated.
   */
  readonly maxOutputBytes?: number
}

/**
 * A session's sandbox files and git. Every method that names a repository takes its `dir`, except
 * the two that read or check one out, which take the whole `RepoRef`.
 */
export interface Workspace {
  /**
   * Makes each repository's checkout, read from where it lives. `at`, per `RepoRef` id, is the
   * commit to check out instead of the default branch's head; a commit that cannot be read fails
   * with "<label> has no commit <sha>". With no repositories the sandbox seeds the demo one.
   */
  ensureRepos(
    runId: string,
    repos: readonly RepoRef[],
    at?: Readonly<Record<string, string>>,
  ): Promise<{ root: string }>
  /** Makes the session's worktree of each of `repos`, and of nothing else. */
  ensureWorktree(runId: string, repos: readonly RepoRef[]): Promise<WorktreeResult>
  /**
   * Diff the shared worktree (local commits, staged, unstaged, and untracked files)
   * against the commit the session branched from, for publishing.
   */
  changeset(runId: string, repoName: string, baseBranch?: string): Promise<ChangesetResult>
  /** Commit-to-commit diff between a parent ref and a layer tip. */
  layerChangeset(
    runId: string,
    repoName: string,
    input: LayerChangesetInput,
  ): Promise<ChangesetResult>
  stackStatus(runId: string, repoName: string, defaultBranch: string): Promise<StackStatus>
  /** Commit pending edits on the current layer and restack the layers above it. */
  sealLayer(runId: string, repoName: string, message: string): Promise<SealLayerResult>
  /** Stack a layer on top of the current stack. */
  newLayer(runId: string, repoName: string, defaultBranch: string): Promise<NewLayerResult>
  /** Start an independent stack off the session base (a standalone PR). */
  newStack(runId: string, repoName: string, defaultBranch: string): Promise<NewLayerResult>
  checkoutLayer(
    runId: string,
    repoName: string,
    address: LayerAddress,
    defaultBranch: string,
  ): Promise<StackStatus>
  /** Load a PR head (or other ref) into the session worktree. */
  checkoutRef(runId: string, repo: RepoRef, ref: CheckoutRefInput): Promise<{ root: string }>
  readFile(path: string, cwd?: string): Promise<string>
  writeFile(path: string, content: string, cwd?: string): Promise<void>
  /** A file's bytes, for media and other files that are not text. */
  readBytes(path: string, cwd?: string): Promise<Uint8Array>
  /** Writes bytes, creating the file's directory when it is missing. */
  writeBytes(path: string, content: Uint8Array, cwd?: string): Promise<void>
  editFile(path: string, oldText: string, newText: string, cwd?: string): Promise<number>
  grep(pattern: string, path?: string, cwd?: string): Promise<string>
  listFiles(root: string): Promise<string[]>
  exec(command: string, options?: ExecOptions): Promise<ExecResult>
  gitDiff(cwd?: string): Promise<string>
  /**
   * Stops the command `exec` was given this id for, and what it started. False when no such
   * command is running. Rejects when one is and could not be stopped.
   */
  kill(execId: string): Promise<boolean>
  /** Whether a command is running right now. Its effects are not in a snapshot taken now. */
  busy?(): boolean
  /**
   * Runs one repository's setup command once for a run in this sandbox, in the repository's
   * worktree with `request.env` as its environment. Asked again for the same run and repository,
   * it answers what the first run reported. A workspace that runs no processes answers `skipped`.
   */
  runSetup(runId: string, request: SetupRequest): Promise<SetupResult>
}

export function resolvePath(path: string, cwd?: string): string {
  if (path.startsWith('/')) {
    return path
  }

  const base = cwd ?? '/workspace'
  return `${base.replace(/\/$/, '')}/${path}`
}

/** Where a sandbox keeps its clone of each repository. */
export const REPOS_ROOT = '/workspace/repos'

/** Where a repository is checked out in a sandbox, by its `dir`. */
export function repoCheckoutPath(dir: string): string {
  return `${REPOS_ROOT}/${dir}`
}

/** Shared session worktree root: one per run, not per worker thread. */
/** Where every session's worktrees are, one directory per run id. */
export const WORKTREES_ROOT = '/workspace/.wt'

export function worktreeRoot(runId: string): string {
  return `${WORKTREES_ROOT}/${runId}`
}

export function worktreeRepoPath(runId: string, dir: string): string {
  return `${worktreeRoot(runId)}/${dir}`
}

/**
 * Where a session's agents start: inside its repository when it works in one, and at the root of
 * its worktree when it works in several, so every repository is a directory beside the others.
 */
export function sessionWorkDir(runId: string, repos: readonly { readonly dir: string }[]): string {
  return repos.length > 1 ? worktreeRoot(runId) : worktreeRepoPath(runId, repos[0]?.dir ?? 'demo')
}

/**
 * Whether `path`, resolved against `cwd`, is inside the session's worktree. Anything written
 * elsewhere is not shown with the session's files, not saved, and not carried to a teammate's
 * sandbox.
 */
export function insideSessionWorktree(runId: string, path: string, cwd?: string): boolean {
  return `${normalPath(path, cwd)}/`.startsWith(`${worktreeRoot(runId)}/`)
}

/** `path` resolved against `cwd`, with every `.` and `..` taken out. */
function normalPath(path: string, cwd?: string): string {
  const parts: string[] = []

  for (const part of resolvePath(path, cwd).split('/')) {
    if (part === '..') {
      parts.pop()
    } else if (part !== '' && part !== '.') {
      parts.push(part)
    }
  }

  return `/${parts.join('/')}`
}

/**
 * How a file in the session's worktree is named to whoever shows it: `<repository>/<path>`, from
 * the worktree's root. Null for a path outside the worktree, and for the root itself.
 */
export function worktreeFilePath(runId: string, path: string, cwd?: string): string | null {
  const root = `${worktreeRoot(runId)}/`
  const full = normalPath(path, cwd)

  return full.startsWith(root) && full.length > root.length ? full.slice(root.length) : null
}
