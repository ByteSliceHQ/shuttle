import { gitAuthEnv } from '@shuttle/git/git-auth'

import { shellQuote } from './exec-argv'
import type { SandboxHost } from './host'
import type { SessionRemote } from './repo-access'
import { orElse } from './text'
import {
  repoCheckoutPath,
  worktreeRepoPath,
  WORKTREES_ROOT,
  type ExecOptions,
  type ExecResult,
} from './workspace'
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
 *
 * A clone is shared by the sessions of its sandbox, so a branch that is not named after a session
 * is saved by each of them. What no save holds, such as a stash, `leftBehind` names.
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
  /** Every branch in this repository that is named after the session. */
  readonly branches: readonly { readonly name: string; readonly sha: string }[]
  /** Whether other branches were saved with it, at `sessionRemoteRefs`' `others`. */
  readonly others?: boolean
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

/** The commit in the clone that every commit in the session's last save is reachable from. */
function savedRef(runId: string, repoName: string): string {
  return `refs/shuttle/saved/${runId}/${repoName}`
}

/** The session's working files as they were last saved, or restored, in the clone. */
function snapshotRef(runId: string, repoName: string): string {
  return `refs/shuttle/snapshots/${runId}/${repoName}`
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

/** A repository asked about, and whether the session has a save of it. */
export interface WorktreeAsked {
  readonly dir: string
  readonly saved: boolean
}

/**
 * Whether the worktree of every one of `repos` is here, and is not one its save was never restored
 * to. Asked before every tool call, so it is one command, with no login shell.
 */
export async function hasWorktrees(
  host: Pick<SandboxHost, 'exec'>,
  runId: string,
  repos: readonly WorktreeAsked[],
): Promise<boolean> {
  const looked = await host.exec([
    'bash',
    '-c',
    [
      'while [ $# -gt 0 ]; do',
      '  [ -e "$1/.git" ] || exit 1',
      '  if [ -n "$2" ]; then fresh=$(git -C "$1" for-each-ref "$2") && [ -z "$fresh" ] || exit 1; fi',
      '  shift 2',
      'done',
    ].join('\n'),
    'bash',
    ...repos.flatMap(({ dir, saved }) => [
      worktreeRepoPath(runId, dir),
      saved ? unsavedWorktreeRef(runId, dir) : '',
    ]),
  ])

  return (await looked.output()).exitCode === 0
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
    /**
     * The branches not named after a session: one commit with each of their tips as a parent, and
     * their names in its message. A ref for each would leave ones no longer there in the way of
     * new ones, as `feature` is of `feature/one`.
     */
    others: `${prefix}o/${repoName}`,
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
 * Shell that sets `$others` to the local branches that are not the session's own, for a script run
 * in its worktree. Left out are the branches of another session with files here, which saves them
 * itself, and the one the clone has checked out while it has no commit of its own.
 */
function otherBranchesScript(runId: string): string {
  return [
    'checkout=$(git --git-dir="$(git rev-parse --git-common-dir)" symbolic-ref -q --short HEAD || true)',
    `others=$(git for-each-ref --format='%(refname)' refs/heads/ | while read -r name; do`,
    '  name=${name#refs/heads/}',
    // With both brackets: bash before 4 cannot read a lone one inside `$( )`.
    '  case "$name" in (shuttle/*/*)',
    '    owner=${name#shuttle/}',
    `    owner=$(printf '%s' "\${owner%%/*}" | sed 's/-stack[0-9]*$//')`,
    `    if [ "$owner" = ${shellQuote(runId)} ] || [ -d ${WORKTREES_ROOT}/"$owner" ]; then continue; fi;;`,
    '  esac',
    '  if [ "$name" = "$checkout" ]; then',
    `    own=$(git rev-list -1 "refs/heads/$name" --not HEAD --remotes --branches=${shellQuote(`shuttle/${runId}/*`)}) || exit 1`,
    '    if [ -z "$own" ]; then continue; fi',
    '  fi',
    '  echo "$name"',
    'done)',
  ].join('\n')
}

/** `git commit-tree` as Shuttle, for the commits a save is made of. */
const COMMIT_TREE = 'git -c user.name=Shuttle -c user.email=shuttle@local commit-tree'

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
  let others = false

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

      case 'OTHERS':
        others = true
        break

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

  const snapshot = { repoName, ...fields, branches, config }

  return others ? { ...snapshot, others } : snapshot
}

/**
 * Pushes the repository's branches and a snapshot of its working directory for `repoName` to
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
    `head=$(git symbolic-ref -q --short HEAD) || { echo 'no branch is checked out' >&2; exit 1; }`,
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
    `snapshot=$(${COMMIT_TREE} "$tree" -p "$headSha" -m "Shuttle snapshot")`,
    `branches=$(git for-each-ref --format='%(refname:short)' refs/heads/shuttle/ | grep -E ${shellQuote(sessionBranchPattern(runId))} || true)`,
    baseCommitScript(defaultBranch),
    `set -- "$snapshot:${refs.work}"`,
    `if [ -n "$base" ]; then set -- "$@" "$base:${refs.base}"; fi`,
    // Branch names hold no spaces, so the list splits cleanly on whitespace.
    // The remote name drops the `shuttle/<runId>` the local one starts with: see `remoteBranchRef`.
    `for name in $branches; do set -- "$@" "refs/heads/$name:${refs.branches}s\${name#shuttle/${runId}}"; done`,
    `git push --quiet --force ${shellQuote(remote.url)} "$@"`,
    otherBranchesScript(runId),
    `parents() { for name in "$@"; do echo "-p $(git rev-parse "refs/heads/$name")"; done; }`,
    'none=$(git mktree < /dev/null)',
    `saved=$(${COMMIT_TREE} "$none" -p "$snapshot" $(parents $branches) -m "Shuttle save")`,
    'if [ -n "$others" ]; then',
    `  all=$(for name in $others; do echo "$(git rev-parse "refs/heads/$name") $name"; done | ${COMMIT_TREE} "$none" -p "$saved" $(parents $others))`,
    // On its own: a store that refuses one of these still has the session's own work, and
    // `leftBehind` then names the branches it has not.
    `  if git push --quiet --force ${shellQuote(remote.url)} "$all:${refs.others}"; then saved=$all; echo OTHERS; fi`,
    'fi',
    `git update-ref ${shellQuote(savedRef(runId, repoName))} "$saved"`,
    `git update-ref ${shellQuote(snapshotRef(runId, repoName))} "$snapshot"`,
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
 * What is in the session's repository here and in no save, in words, such as `a stash`. Asked
 * before a disk is deleted, once the session has been saved. Files git ignores are not looked at.
 * `moved` is a session that works somewhere else now, whose worktree here is an old copy.
 */
export async function leftBehind(
  host: SyncHost,
  runId: string,
  repoName: string,
  moved = false,
): Promise<string[]> {
  const snapshot = shellQuote(snapshotRef(runId, repoName))
  const unsaved = `--not --remotes --glob='refs/shuttle/saved/*'`

  const script = [
    'set -e',
    IGNORE_SETUP,
    // A question git could not answer ends the script, so it is never taken for a no.
    `loose() { found=$(git -C "$1" rev-list -1 "$2" ${unsaved}) || exit 1; [ -n "$found" ]; }`,
    `dirty() { found=$(${GIT_IGNORING} -C "$1" status --porcelain) || exit 1; [ -n "$found" ]; }`,
    'if git rev-parse -q --verify refs/stash > /dev/null; then echo "LEFT a stash"; fi',
    otherBranchesScript(runId),
    'for name in $others; do',
    '  if loose . "refs/heads/$name"; then echo "LEFT the branch $name"; fi',
    'done',
    // All tags at once: a repository can have thousands.
    `tagged=$(git rev-list -1 --tags ${unsaved})`,
    'if [ -n "$tagged" ]; then',
    `  git for-each-ref --count=1 --contains "$tagged" --format='LEFT the tag %(refname:strip=2)' refs/tags/`,
    'fi',
    `git for-each-ref --format='%(refname)' | { grep -vE '^refs/(heads|tags|remotes|shuttle|bisect)/|^refs/stash$' || true; } | while read -r ref; do`,
    '  if loose . "$ref"; then echo "LEFT $ref"; fi',
    'done',
    // The clone itself, and any worktree an agent made. A session's own are its to save.
    `git worktree list --porcelain | sed -n 's/^worktree //p' | while read -r path; do`,
    `  case "$path" in (${WORKTREES_ROOT}/*) continue;; esac`,
    '  if [ ! -d "$path" ]; then continue; fi',
    '  if dirty "$path"; then echo "LEFT changes in $path"; fi',
    '  if ! git -C "$path" symbolic-ref -q HEAD > /dev/null && loose "$path" HEAD; then echo "LEFT commits in $path"; fi',
    'done',
    // A repository inside this one is saved as the name of a commit, without its files.
    `if git rev-parse -q --verify ${snapshot} > /dev/null; then`,
    `  git -c core.quotePath=false ls-tree -r ${snapshot} | awk -F '\t' '/^160000 /{print $2}' | while read -r path; do`,
    '    if [ ! -e "$path/.git" ]; then continue; fi',
    `    if ! git config -f .gitmodules --get-regexp '[.]path$' 2> /dev/null | cut -d ' ' -f 2- | grep -qxF -- "$path" || dirty "$path" || loose "$path" --all || loose "$path" HEAD; then`,
    '      echo "LEFT the repository in $path"',
    '    fi',
    '  done',
    'fi',
    ...(moved
      ? []
      : [
          'for state in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD rebase-merge rebase-apply; do',
          '  if [ -e "$(git rev-parse --git-path "$state")" ]; then echo "LEFT a merge, rebase or cherry-pick that is not finished"; break; fi',
          'done',
        ]),
    'rm -f "$ignore"',
  ].join('\n')

  const result = await host.exec(script, {
    cwd: worktreeRepoPath(runId, repoName),
    timeoutMs: SYNC_TIMEOUT_MS,
  })

  if (result.exitCode !== 0) {
    throw new Error(
      `Could not tell whether everything in ${repoName} is saved: ${orElse(result.stderr.trim(), `exit ${result.exitCode}`)}`,
    )
  }

  return result.stdout
    .split('\n')
    .flatMap((line) => (line.startsWith('LEFT ') ? [line.slice('LEFT '.length)] : []))
}

/**
 * Rebuilds the session's worktree for `snapshot.repoName` from `remote`. The repository must
 * already be cloned here. A worktree this sandbox still has from an earlier turn is replaced:
 * the snapshot is newer than anything left behind.
 *
 * A branch that is not named after the session may be here already, and be another session's work.
 * It is moved forward to the saved one or left where it is ahead of it. Where the two have parted,
 * the saved one is put beside it, at `shuttle/<runId>-saved/<name>`.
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
  const local = snapshotRef(runId, snapshot.repoName)
  const saved = savedRef(runId, snapshot.repoName)
  const ownHead = snapshot.branches.some((branch) => branch.name === snapshot.head)

  const refspecs = [
    `+${refs.work}:${local}`,
    ...snapshot.branches.map(
      (branch) =>
        `+${remoteBranchRef(remote.refs, runId, snapshot.repoName, branch.name)}:refs/heads/${branch.name}`,
    ),
    ...(snapshot.others === true ? [`+${refs.others}:${saved}`] : []),
  ]

  // Puts the branch `$1` at the commit `$2`, and says where that was in `$at`.
  const place = [
    'place() {',
    '  at=$1',
    '  here=$(git rev-parse -q --verify "refs/heads/$1" || true)',
    '  if [ "$here" = "$2" ]; then return 0; fi',
    '  if [ -n "$here" ]; then',
    '    if [ "$1" != "$head" ] && git merge-base --is-ancestor "$2" "$here"; then return 0; fi',
    '    if ! git merge-base --is-ancestor "$here" "$2" || git worktree list --porcelain | grep -qxF "branch refs/heads/$1"; then at=; fi',
    '  fi',
    // Also when git refuses the name, as it does `feature` beside `feature/one`.
    '  if [ -n "$at" ] && git update-ref "refs/heads/$at" "$2" 2> /dev/null; then return 0; fi',
    `  at=${shellQuote(`shuttle/${runId}-saved/`)}$1`,
    '  if git rev-parse -q --verify "refs/heads/$at" > /dev/null; then at=$at-$(git rev-parse --short "$2"); fi',
    '  git update-ref "refs/heads/$at" "$2"',
    '}',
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
    `head=${shellQuote(snapshot.head)}`,
    ...place,
    ...(snapshot.others === true
      ? [
          `while read -r sha name; do if [ -n "$name" ] && [ "$name" != "$head" ]; then place "$name" "$sha"; fi; done <<< "$(git log -1 --format=%B ${shellQuote(saved)})"`,
        ]
      : []),
    // The snapshot sits on the commit its branch was at, so this also restores a save made before
    // other branches were kept.
    ...(ownHead ? [] : [`place "$head" "$(git rev-parse ${shellQuote(`${local}^`)})"`, 'head=$at']),
    `mkdir -p ${shellQuote(target.slice(0, target.lastIndexOf('/')))}`,
    `git worktree add --quiet --force ${shellQuote(target)} "$head"`,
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
