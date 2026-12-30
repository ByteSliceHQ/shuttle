import { gitAuthEnv } from '@shuttle/git/git-auth'

import { shellQuote } from './exec-argv'
import type { SessionRemote } from './repo-access'
import { orElse } from './text'
import { repoCheckoutPath, worktreeRepoPath, type ExecOptions, type ExecResult } from './workspace'
import { baseCommitScript, GIT_IGNORING, IGNORE_SETUP } from './workspace-summary'

/**
 * Moves a session's work between sandboxes through a git remote.
 *
 * `snapshotSession` records everything in a session's worktree for one repository (its branches,
 * and the uncommitted and untracked files on top of the one checked out) and pushes it to the
 * session's own branches on the remote. `restoreSession` rebuilds the same worktree somewhere
 * else from that. The branch, the index and the working files end up as they were: a snapshot is
 * not a commit on the session's branch, and restoring one does not create any.
 *
 * Ignored files (dependencies, build output) are not carried. They are rebuilt where needed.
 */

export interface SyncHost {
  exec(command: string, options?: ExecOptions): Promise<ExecResult>
}

/** A git remote, the credential for it, and where the session's refs go there (`sessionRemote`). */
export type SyncRemote = SessionRemote

export interface SessionSnapshot {
  readonly repoName: string
  /** The branch that was checked out. */
  readonly head: string
  readonly headSha: string
  /** A commit on top of `headSha` whose tree is the working directory as it stood. */
  readonly snapshotSha: string
  /** Every branch the session has in this repository. */
  readonly branches: readonly { readonly name: string; readonly sha: string }[]
  /** Git config the stack tools keep per branch (base commit, layer, parent). */
  readonly config: readonly { readonly key: string; readonly value: string }[]
}

const SYNC_TIMEOUT_MS = 300_000

/**
 * Set in the clone while the session's worktree does not hold what the session last saved: from
 * before a fresh one is made until its first save, and from before a restore starts until it is
 * done. It is in the clone and not the worktree so it can be there before the worktree is.
 */
export function unsavedWorktreeRef(runId: string, repoName: string): string {
  return `refs/shuttle/fresh/${runId}/${repoName}`
}

/**
 * What a sandbox has of a session's work on one repository: no worktree, one that was started
 * fresh or only half restored (`fresh`), or one that holds the session's work.
 */
export type WorktreeState = 'absent' | 'fresh' | 'present'

/** Reads `WorktreeState`. Throws when it could not be read, so that is never taken for `absent`. */
export async function worktreeState(
  host: SyncHost,
  runId: string,
  repoName: string,
): Promise<WorktreeState> {
  const target = shellQuote(worktreeRepoPath(runId, repoName))

  const result = await host.exec(
    [
      `if [ ! -e ${target}/.git ]; then echo absent; exit 0; fi`,
      `fresh=$(git -C ${target} for-each-ref --format=fresh ${shellQuote(unsavedWorktreeRef(runId, repoName))}) || exit 1`,
      'echo "${fresh:-present}"',
    ].join('\n'),
  )

  const state = result.stdout.trim()

  if (result.exitCode === 0 && (state === 'absent' || state === 'fresh' || state === 'present')) {
    return state
  }

  throw new Error(
    `Could not tell whether the session's work on ${repoName} is here: ${orElse(result.stderr.trim(), `exit ${result.exitCode}`)}`,
  )
}

/**
 * Where a session's branches and working snapshot live under `prefix`, the session's own refs as
 * the store names them (`StoreAccess.sessionRefs`).
 */
export function sessionRemoteRefs(prefix: string, repoName: string) {
  return {
    branches: `${prefix}b/`,
    work: `${prefix}w/${repoName}`,
    /** The commit the session's work started from, so a saved copy can say what changed. */
    base: `${prefix}x/${repoName}`,
  }
}

/**
 * The remote name for one of the session's branches. Local branches are `shuttle/<runId>…`, and
 * the remote ones already sit under the run id, so it is not repeated: some stores refuse a ref
 * name that long.
 */
export function remoteBranchRef(
  prefix: string,
  runId: string,
  repoName: string,
  branch: string,
): string {
  const local = `shuttle/${runId}`
  const rest = branch.startsWith(local) ? branch.slice(local.length) : `/${branch}`

  return `${sessionRemoteRefs(prefix, repoName).branches}s${rest}`
}

/** Matches the session's own branches: `shuttle/<runId>/…` and `shuttle/<runId>-stack<n>/…`. */
function sessionBranchPattern(runId: string): string {
  return `^shuttle/${runId.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)}(-stack[0-9]*)?/`
}

/**
 * Runs `script` in `cwd`, with the remote's credential in the command's environment only: it never
 * appears on a command line or in the repository's config.
 */
async function run(
  host: SyncHost,
  script: string,
  cwd: string,
  what: string,
  remote: SyncRemote,
): Promise<string> {
  const result = await host.exec(script, {
    cwd,
    timeoutMs: SYNC_TIMEOUT_MS,
    env: gitAuthEnv([remote]),
  })

  if (result.exitCode !== 0) {
    throw new Error(
      `Could not ${what}: ${orElse(result.stderr.trim(), orElse(result.stdout.trim(), `exit ${result.exitCode}`))}`,
    )
  }

  return result.stdout
}

/** Reads what the snapshot script printed: one `KIND rest-of-line` record per line. */
export function parseSnapshot(repoName: string, output: string): SessionSnapshot {
  const fields = { head: '', headSha: '', snapshotSha: '' }
  const branches: { name: string; sha: string }[] = []
  const config: { key: string; value: string }[] = []

  for (const line of output.split('\n')) {
    const space = line.indexOf(' ')
    const kind = space < 0 ? line : line.slice(0, space)
    const rest = space < 0 ? '' : line.slice(space + 1)

    switch (kind) {
      case 'HEAD':
        fields.head = rest
        break
      case 'HEADSHA':
        fields.headSha = rest
        break
      case 'SNAPSHOT':
        fields.snapshotSha = rest
        break

      case 'BRANCH': {
        const [sha = '', name = ''] = rest.split(' ')

        if (sha !== '' && name !== '') {
          branches.push({ name, sha })
        }

        break
      }

      case 'CONFIG': {
        const at = rest.indexOf(' ')

        if (at > 0) {
          config.push({ key: rest.slice(0, at), value: rest.slice(at + 1) })
        }

        break
      }

      default:
        break
    }
  }

  if (fields.head === '' || fields.headSha === '' || fields.snapshotSha === '') {
    throw new Error(`Could not snapshot ${repoName}: the worktree reported no branch or commit`)
  }

  return { repoName, ...fields, branches, config }
}

/**
 * Pushes the session's branches and a snapshot of its working directory for `repoName` to
 * `remote`, and returns what was pushed.
 */
export async function snapshotSession(
  host: SyncHost,
  runId: string,
  repoName: string,
  remote: SyncRemote,
  defaultBranch = 'main',
): Promise<SessionSnapshot> {
  const refs = sessionRemoteRefs(remote.refs, repoName)

  const script = [
    'set -e',
    // A session always works on a branch; a detached HEAD has no branch to come back to.
    'head=$(git symbolic-ref --short HEAD)',
    'headSha=$(git rev-parse HEAD)',
    // Keep force-staged ignored files, but re-read tracked contents so cached stat data cannot hide an edit.
    'index=$(mktemp)',
    'cp "$(git rev-parse --git-path index)" "$index" 2>/dev/null || true',
    IGNORE_SETUP,
    `GIT_INDEX_FILE="$index" ${GIT_IGNORING} add -u -- .`,
    `GIT_INDEX_FILE="$index" ${GIT_IGNORING} add --renormalize -- .`,
    `GIT_INDEX_FILE="$index" ${GIT_IGNORING} add -A`,
    'rm -f "$ignore"',
    'tree=$(GIT_INDEX_FILE="$index" git write-tree)',
    'rm -f "$index"',
    'snapshot=$(git -c user.name=Shuttle -c user.email=shuttle@local commit-tree "$tree" -p "$headSha" -m "Shuttle snapshot")',
    `branches=$(git for-each-ref --format='%(refname:short)' refs/heads/shuttle/ | grep -E ${shellQuote(sessionBranchPattern(runId))} || true)`,
    baseCommitScript(defaultBranch),
    `set -- "$snapshot:${refs.work}"`,
    `if [ -n "$base" ]; then set -- "$@" "$base:${refs.base}"; fi`,
    // Branch names hold no spaces, so the list splits cleanly on whitespace.
    // The remote name drops the `shuttle/<runId>` the local one starts with: see `remoteBranchRef`.
    `for name in $branches; do set -- "$@" "refs/heads/$name:${refs.branches}s\${name#shuttle/${runId}}"; done`,
    `git push --quiet --force ${shellQuote(remote.url)} "$@"`,
    `git update-ref -d ${shellQuote(unsavedWorktreeRef(runId, repoName))}`,
    'echo "HEAD $head"',
    'echo "HEADSHA $headSha"',
    'echo "SNAPSHOT $snapshot"',
    'for name in $branches; do echo "BRANCH $(git rev-parse "refs/heads/$name") $name"; done',
    String.raw`git config --get-regexp '^branch\.shuttle/' | while read -r key value; do`,
    `  if printf '%s' "$key" | grep -qE ${shellQuote(sessionBranchPattern(runId).replace('^', String.raw`^branch\.`))}; then echo "CONFIG $key $value"; fi`,
    'done',
  ].join('\n')

  return parseSnapshot(
    repoName,
    await run(host, script, worktreeRepoPath(runId, repoName), `snapshot ${repoName}`, remote),
  )
}

/**
 * Rebuilds the session's worktree for `snapshot.repoName` from `remote`. The repository must
 * already be cloned here. A worktree this sandbox still has from an earlier turn is replaced:
 * the snapshot is newer than anything left behind.
 */
export async function restoreSession(
  host: SyncHost,
  runId: string,
  remote: SyncRemote,
  snapshot: SessionSnapshot,
): Promise<void> {
  const refs = sessionRemoteRefs(remote.refs, snapshot.repoName)
  const source = repoCheckoutPath(snapshot.repoName)
  const target = worktreeRepoPath(runId, snapshot.repoName)
  const local = `refs/shuttle/snapshots/${runId}/${snapshot.repoName}`

  const refspecs = [
    `+${refs.work}:${local}`,
    ...snapshot.branches.map(
      (branch) =>
        `+${remoteBranchRef(remote.refs, runId, snapshot.repoName, branch.name)}:refs/heads/${branch.name}`,
    ),
  ]

  const unsaved = shellQuote(unsavedWorktreeRef(runId, snapshot.repoName))

  const script = [
    'set -e',
    // First, so a restore that stops half way is never taken for the session's work.
    `git update-ref ${unsaved} HEAD`,
    // A branch that is checked out cannot be fetched into, so the old worktree goes first.
    `if [ -e ${shellQuote(target)} ]; then`,
    `  git worktree remove --force ${shellQuote(target)} 2>/dev/null || rm -rf ${shellQuote(target)}`,
    '  git worktree prune',
    'fi',
    `git fetch --quiet --force ${shellQuote(remote.url)} ${refspecs.map(shellQuote).join(' ')}`,
    `mkdir -p ${shellQuote(target.slice(0, target.lastIndexOf('/')))}`,
    `git worktree add --quiet --force ${shellQuote(target)} ${shellQuote(snapshot.head)}`,
    // The working files become the snapshot's while HEAD and the index stay on the branch, so
    // what was uncommitted there is uncommitted here.
    `git -C ${shellQuote(target)} restore --source=${shellQuote(local)} --worktree --no-overlay -- .`,
    ...snapshot.config.map(
      ({ key, value }) =>
        `git -C ${shellQuote(target)} config ${shellQuote(key)} ${shellQuote(value)}`,
    ),
    `git update-ref -d ${unsaved}`,
  ].join('\n')

  await run(host, script, source, `restore ${snapshot.repoName}`, remote)
}
