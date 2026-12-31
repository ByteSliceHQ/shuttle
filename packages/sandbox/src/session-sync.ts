import { gitAuthEnv } from '@shuttle/git/git-auth'

import { shellQuote } from './exec-argv'
import type { SandboxHost } from './host'
import { REFLOG_COMMITS, RESTORED } from './reflog-commits'
import type { SessionRemote } from './repo-access'
import { orElse } from './text'
import { repoCheckoutPath, worktreeRepoPath, type ExecOptions, type ExecResult } from './workspace'
import { baseCommitScript, GIT_IGNORING, IGNORE_SETUP } from './workspace-summary'

/**
 * Moves a session's work between sandboxes through a git remote.
 *
 * `snapshotSession` records a session's work on one repository (its own branches, the branch it has
 * checked out, and the uncommitted and untracked files on top of that) and pushes it to the
 * session's own refs on the remote. `restoreSession` rebuilds the same worktree somewhere
 * else from that. The branch, the index and the working files end up as they were: a snapshot is
 * not a commit on the session's branch, and restoring one does not create any.
 *
 * Ignored files (dependencies, build output) are not carried. They are rebuilt where needed.
 *
 * A clone is shared by the sessions of its sandbox, and they are not all for the same eyes: a save
 * is restored on the machine of whoever works in the session next. So it holds nothing but what is
 * the session's. What no save holds is named by `leftBehind` and `unsavedOnDisk`.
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
  /**
   * More of them, which the store has no ref for: it would not remove one whose name is in the way,
   * as `…/a` is of `…/a/b`. Each is a parent of `snapshotSha`.
   */
  readonly apart?: readonly { readonly name: string; readonly sha: string }[]
  /** Names the store still has a ref for that the session has no branch for any more. */
  readonly gone?: readonly string[]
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

/** Has, as its reflog, that of every worktree of the session's a restore replaced. */
function leftRef(runId: string, repoName: string): string {
  return `refs/shuttle/left/${runId}/${repoName}`
}

/**
 * What a sandbox has of a session's work on one repository: no worktree, one that was started
 * fresh or only half restored (`fresh`), or one that holds the session's work.
 */
export type WorktreeState = 'absent' | 'fresh' | 'present'

/**
 * Reads `WorktreeState`. Throws when it could not be read, so that is never taken for `absent`.
 *
 * `last` is the save of it on record. A version of Shuttle from before the mark saves a worktree and
 * leaves the mark, which would have the save restored over what was done since. Such a worktree is
 * the session's work, and the mark is taken away: the save's commit is in the clone, made there
 * after the worktree was, and no restore of it was started.
 */
export async function worktreeState(
  host: SyncHost,
  runId: string,
  repoName: string,
  last: SessionSnapshot | null = null,
): Promise<WorktreeState> {
  const target = shellQuote(worktreeRepoPath(runId, repoName))
  const mark = shellQuote(unsavedWorktreeRef(runId, repoName))

  const savedHere =
    last === null
      ? []
      : [
          `if [ "$fresh" = commit ] && savedAt=$(git -C ${target} show -s --format=%ct ${shellQuote(last.snapshotSha)} 2> /dev/null); then`,
          `  madeAt=$(sed -n '1s/.*> \\([0-9]*\\) .*/\\1/p' "$(git -C ${target} rev-parse --absolute-git-dir)/logs/HEAD" 2> /dev/null || true)`,
          `  if [ -n "$madeAt" ] && [ "$savedAt" -ge "$madeAt" ]; then git -C ${target} update-ref -d ${mark} || exit 1; fresh=; fi`,
          'fi',
        ]

  const result = await host.exec(
    [
      `if [ ! -e ${target}/.git ]; then echo absent; exit 0; fi`,
      `fresh=$(git -C ${target} for-each-ref --format='%(objecttype)' ${mark}) || exit 1`,
      ...savedHere,
      'if [ -n "$fresh" ]; then echo fresh; else echo present; fi',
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
    work: `${prefix}w/${repoName}`,
    /** The commit the session's work started from, so a saved copy can say what changed. */
    base: `${prefix}x/${repoName}`,
    /**
     * The session's branches, and no others. Local ones are `shuttle/<runId>…`; these already sit
     * under the run id, so they have `s` in its place: some stores refuse a ref name that long.
     */
    branches: `${prefix}b/`,
  }
}

/** Matches the session's own branches: `shuttle/<runId>/…` and `shuttle/<runId>-stack<n>/…`. */
function sessionBranchPattern(runId: string): string {
  return `^shuttle/${runId.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)}(-stack[0-9]*)?/`
}

/** `git commit-tree` as Shuttle, for the commits a save is made of. */
const COMMIT_TREE = 'git -c user.name=Shuttle -c user.email=shuttle@local commit-tree'

/** Shell that prints a new commit from which each of `commits`, shell words, can be reached. */
function savedCommit(commits: string): string {
  return `${COMMIT_TREE} "$(git mktree < /dev/null)" $(printf -- '-p %s ' ${commits}) -m 'Shuttle save'`
}

/**
 * `git push` of the refs it is given and nothing else, whatever the repository's own settings and
 * hooks would have it push, sign or refuse.
 */
const PUSH =
  'git -c push.pushOption= push --quiet --force --no-verify --no-signed --no-follow-tags --recurse-submodules=no'

/**
 * Reads the session's branches, `mine <commit> <name> <ref in the store>`, then the store's refs,
 * `has <commit> <ref>`. Prints each of those that is for no branch: `way <commit> <ref>` when its
 * name is in the way of one, as `…/a` is of `…/a/b`, and `old <commit> <ref>` when not. Then
 * `apart <commit> <name>` for each branch that has one in its way.
 */
const OTHER_REFS = String.raw`
$1 == "mine" {
  name[$4] = $3; tip[$4] = $2; up = $4
  while (sub(/\/[^\/]*$/, "", up)) above[up]
  next
}
NF < 3 || $3 in name { next }
{
  blocks = $3 in above; up = $3
  while (sub(/\/[^\/]*$/, "", up)) if (up in name) blocks = 1
  if (blocks) way[$3]
  print (blocks ? "way" : "old"), $2, $3
}
END {
  for (ref in name) for (other in way)
    if (index(ref "/", other "/") == 1 || index(other "/", ref "/") == 1) { print "apart", tip[ref], name[ref]; break }
}
`

/** Shell that sets `$tree` to the working directory as it stands. The real index is untouched. */
const WORKING_TREE = [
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
]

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
  const apart: { name: string; sha: string }[] = []
  const gone: string[] = []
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

      case 'GONE':
        gone.push(rest)
        break

      case 'APART':

      case 'BRANCH': {
        const [sha = '', name = ''] = rest.split(' ')

        if (sha !== '' && name !== '') {
          ;(kind === 'BRANCH' ? branches : apart).push({ name, sha })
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

  return { repoName, ...fields, branches, apart, gone, config }
}

/**
 * Pushes the session's branches and a snapshot of its working directory for `repoName` to `remote`,
 * and returns what was pushed.
 *
 * A ref of a branch the session no longer has is removed after that, and only when `last`, the save
 * on record, names it as gone already. Whoever restores the save on record then finds every ref it
 * names, also when this one is cut off. A store that refuses to remove one takes the save all the
 * same, and is asked again the next time.
 */
export async function snapshotSession(
  host: SyncHost,
  runId: string,
  repoName: string,
  remote: SyncRemote,
  defaultBranch = 'main',
  last: SessionSnapshot | null = null,
): Promise<SessionSnapshot> {
  const refs = sessionRemoteRefs(remote.refs, repoName)
  const local = `shuttle/${runId}`

  const script = [
    'set -e',
    // A session always works on a branch; a detached HEAD has no branch to come back to.
    `head=$(git symbolic-ref -q --short HEAD) || { echo 'no branch is checked out' >&2; exit 1; }`,
    'headSha=$(git rev-parse HEAD)',
    ...WORKING_TREE,
    `snapshot=$(${COMMIT_TREE} "$tree" -p "$headSha" -m "Shuttle snapshot")`,
    // `<commit> <name>` for each. The space keeps the name's own pattern at its start.
    `tips=$(git for-each-ref --format='%(objectname) %(refname:short)' refs/heads/shuttle/ | grep -E ${shellQuote(sessionBranchPattern(runId).replace('^', ' '))} || true)`,
    baseCommitScript(defaultBranch),
    `mine=$(sed -n ${shellQuote(`s#^\\([^ ]*\\) ${local}\\(.*\\)#mine \\1 ${local}\\2 ${refs.branches}s\\2#p`)} <<< "$tips")`,
    `theirs=$(git ls-remote ${shellQuote(remote.url)} ${shellQuote(`${refs.branches}*`)})`,
    `others=$({ printf '%s\n' "$mine"; sed 's/^/has /' <<< "$theirs"; } | awk ${shellQuote(OTHER_REFS)})`,
    `apart=$(sed -n 's/^apart //p' <<< "$others")`,
    `way=; old=; stuck=; left=; removed=; kept=; gone=${shellQuote(` ${(last?.gone ?? []).join(' ')} `)}`,
    // One whose commit is not here is not this clone's to remove: it was never restored here.
    'while read -r kind sha ref; do',
    '  here=; if [ -n "$sha" ] && git cat-file -e "$sha" 2> /dev/null; then here=1; fi',
    `  name=${shellQuote(local)}\${ref#${shellQuote(`${refs.branches}s`)}}`,
    '  case "$kind$here$gone" in',
    '    (way1*) way="$way :$ref"; left="$left$name ";;',
    '    (way*) stuck=1;;',
    '    (old1*" $name "*) old="$old :$ref"; removed="$removed$name ";;',
    '    (old1*) kept="$kept$name ";;',
    '  esac',
    'done <<< "$others"',
    // Branch names hold no spaces and no wildcards, so lists of them split cleanly.
    `specs() { awk -v apart=" $(cut -d ' ' -f 2 <<< "$1" | tr '\n' ' ')" 'NF && !index(apart, " " $3 " ") { print "refs/heads/" $3 ":" $4 }' <<< "$mine"; }`,
    `push_work() { ${PUSH} ${shellQuote(remote.url)} "$snapshot:${refs.work}" \${base:+"$base:${refs.base}"} "$@"; }`,
    'if [ -n "$apart" ] && [ -z "$stuck" ] && push_work $(specs "") $way 2> /dev/null; then',
    '  apart=; left=',
    'else',
    `  if [ -n "$apart" ]; then snapshot=$(${COMMIT_TREE} "$tree" -p "$headSha" $(sed 's/^/-p /; s/ [^ ]*$//' <<< "$apart") -m "Shuttle snapshot" 2> /dev/null); fi`,
    '  push_work $(specs "$apart")',
    'fi',
    `if [ -n "$old" ] && ! ${PUSH} ${shellQuote(remote.url)} $old 2> /dev/null; then kept="$kept$removed"; fi`,
    `if [ -n "$apart" ]; then tips=$(grep -vxF -e "$apart" <<< "$tips" || true); fi`,
    `saved=$(${savedCommit('"$snapshot" $(printf \'%s\' "$tips" | cut -d \' \' -f 1)')})`,
    `git update-ref ${shellQuote(savedRef(runId, repoName))} "$saved"`,
    `git update-ref ${shellQuote(snapshotRef(runId, repoName))} "$snapshot"`,
    `git update-ref -d ${shellQuote(unsavedWorktreeRef(runId, repoName))}`,
    'echo "HEAD $head"',
    'echo "HEADSHA $headSha"',
    'echo "SNAPSHOT $snapshot"',
    `printf '%s' "$tips" | sed 's/^/BRANCH /'; echo`,
    `if [ -n "$apart" ]; then sed 's/^/APART /' <<< "$apart"; fi`,
    'for name in $left $kept; do echo "GONE $name"; done',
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
 * What is in the session's own worktree here and in no save, in words: a repository inside it, or
 * in its place, a merge that is not finished. Asked before a disk is deleted, once the session has been saved.
 * Files git ignores are not looked at. `moved` is a session that works somewhere else now, whose
 * worktree here is an old copy. The rest of the repository is `unsavedOnDisk`'s.
 */
export async function leftBehind(
  host: SyncHost,
  runId: string,
  repoName: string,
  moved = false,
): Promise<string[]> {
  const snapshot = shellQuote(snapshotRef(runId, repoName))

  const script = [
    'set -e',
    // One an agent made or cloned where the worktree was: nothing else looks at what it holds.
    'common_dir() { (cd "$1" && cd "$(git rev-parse --git-common-dir)" && pwd -P); }',
    'here=$(common_dir .)',
    `clone=$(common_dir ${shellQuote(repoCheckoutPath(repoName))})`,
    'if [ "$here" != "$clone" ]; then echo "LEFT a repository of its own where the session\'s was"; exit 0; fi',
    ...(moved
      ? [
          ...WORKING_TREE,
          `if [ "$tree" != "$(git rev-parse -q --verify ${shellQuote(`${snapshotRef(runId, repoName)}^{tree}`)} || true)" ]; then`,
          '  echo "LEFT changes made after it moved to another machine"',
          'fi',
        ]
      : [
          'for state in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD rebase-merge rebase-apply; do',
          '  if [ -e "$(git rev-parse --git-path "$state")" ]; then echo "LEFT a merge, rebase or cherry-pick that is not finished"; break; fi',
          'done',
        ]),
    IGNORE_SETUP,
    // A question git could not answer ends the script, so it is never taken for a no.
    'loose() { found=$(git -C "$1" rev-list -1 "$2" --not --remotes) || exit 1; [ -n "$found" ]; }',
    ...REFLOG_COMMITS,
    // Nor is what only its reflog leads to, after a `git reset` in it.
    'left_in() { found=$(cd "$1" && common=$(cd "$(git rev-parse --git-common-dir)" && pwd -P) && lost "" "$(remote_had)" -- --all HEAD) || exit 1; [ -n "$found" ]; }',
    `dirty() { found=$(${GIT_IGNORING} -C "$1" status --porcelain) || exit 1; [ -n "$found" ]; }`,
    // A repository inside this one is saved as the name of a commit, without its files.
    `if git rev-parse -q --verify ${snapshot} > /dev/null; then`,
    `  inside=$(git -c core.quotePath=false ls-tree -r ${snapshot} | awk -F '\t' '/^160000 /{print $2}' | while read -r path; do`,
    '    if [ ! -e "$path/.git" ]; then continue; fi',
    `    if ! git config -f .gitmodules --get-regexp '[.]path$' 2> /dev/null | cut -d ' ' -f 2- | grep -qxF -- "$path" || dirty "$path" || loose "$path" --all || loose "$path" HEAD || left_in "$path"; then`,
    '      echo inside',
    '    fi',
    '  done)',
    '  if [ -n "$inside" ]; then echo "LEFT a repository inside it"; fi',
    'fi',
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
 * Every branch the store has for the session comes back, but for those `snapshot` names as gone. A
 * save that was cut off after its push is in the store and in no snapshot, so then all of them do. One that is here with commits
 * made since it was saved keeps those at `shuttle/<runId>-saved/<commit>`.
 *
 * The branch it was on may be here already and be another session's, when it is not named after this
 * one. It is moved forward to the saved one, or, where that would lose something, the saved one is
 * put beside it at `shuttle/<runId>-saved/<name>`.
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
  const incoming = `refs/shuttle/incoming/${runId}/${snapshot.repoName}/`
  const left = leftRef(runId, snapshot.repoName)
  const own = `shuttle/${runId}`
  const apart = (snapshot.apart ?? []).map(({ sha, name }) => `${sha} ${name}\n`).join('')
  const aside = shellQuote(`shuttle/${runId}-saved/`)

  // Puts the session's branch `$1` at the commit `$2`. One of its branches that is in the way, as
  // `…/a` is of `…/a/b`, goes. Commits it had saved before are taken for replaced; any others are
  // put aside, and the reflog says nothing of them being replaced.
  const placeOwn = [
    'place_own() {',
    // Most are not here yet, or have not moved.
    '  here=$(git rev-parse -q --verify "refs/heads/$1" || true)',
    '  if [ "$here" = "$2" ]; then return 0; fi',
    `  if [ -z "$here" ] && git update-ref "refs/heads/$1" "$2" 2> /dev/null; then return 0; fi`,
    `  why=${shellQuote(RESTORED)}`,
    `  for old in $(git for-each-ref --format='%(refname:short)' refs/heads/shuttle/ | grep -E ${shellQuote(sessionBranchPattern(runId))} || true); do`,
    '    case "$old/" in ("$1/"*) ;; (*) case "$1/" in ("$old/"*) ;; (*) continue;; esac;; esac',
    '    at=$(git rev-parse "refs/heads/$old")',
    '    if ! git merge-base --is-ancestor "$at" "$2" && { [ -z "$was" ] || ! git merge-base --is-ancestor "$at" "$was"; }; then',
    `      git update-ref "refs/heads/"${aside}"$(git rev-parse --short "$at")" "$at"`,
    '      why="$why, commits put aside"',
    '    fi',
    '    if [ "$old" != "$1" ]; then git update-ref -d "refs/heads/$old"; fi',
    '  done',
    '  git update-ref -m "$why" "refs/heads/$1" "$2"',
    '}',
  ]

  // Puts the branch `$1`, which is not the session's own, at the commit `$2`, and says in `$head`
  // where that was.
  const placeHead = [
    'place_head() {',
    '  head=$1',
    '  here=$(git rev-parse -q --verify "refs/heads/$1" || true)',
    '  if [ "$here" = "$2" ]; then return 0; fi',
    '  if [ -n "$here" ]; then',
    '    if ! git merge-base --is-ancestor "$here" "$2" || git worktree list --porcelain | grep -qxF "branch refs/heads/$1"; then head=; fi',
    '  fi',
    // Also when git refuses the name, as it does `feature` beside `feature/one`.
    '  if [ -n "$head" ] && git update-ref "refs/heads/$head" "$2" 2> /dev/null; then return 0; fi',
    `  head=${aside}$1`,
    '  if git rev-parse -q --verify "refs/heads/$head" > /dev/null; then head=$head-$(git rev-parse --short "$2"); fi',
    '  git update-ref "refs/heads/$head" "$2"',
    '}',
  ]

  const unsaved = shellQuote(unsavedWorktreeRef(runId, snapshot.repoName))

  const script = [
    'set -e',
    // First, so a restore that stops half way is never taken for the session's work. On a tree, which
    // tells it from the mark a fresh worktree is made with.
    `git update-ref ${unsaved} "$(git hash-object -w -t tree --stdin < /dev/null)"`,
    `if [ -e ${shellQuote(target)} ]; then`,
    // Git drops a worktree's own history with it, which can be all that leads to a commit made there.
    `  if gitdir=$(git -C ${shellQuote(target)} rev-parse --absolute-git-dir 2> /dev/null) && [ -s "$gitdir/logs/HEAD" ]; then`,
    `    git update-ref --create-reflog ${shellQuote(left)} HEAD`,
    `    cat "$gitdir/logs/HEAD" >> "$(git rev-parse --git-path ${shellQuote(`logs/${left}`)})"`,
    '  fi',
    `  git worktree remove --force ${shellQuote(target)} 2>/dev/null || rm -rf ${shellQuote(target)}`,
    '  git worktree prune',
    'fi',
    `was=$(git rev-parse -q --verify ${shellQuote(saved)} || true)`,
    `drop_incoming() { git for-each-ref --format='delete %(refname)' ${shellQuote(incoming)} | git update-ref --stdin; }`,
    'drop_incoming',
    `git fetch --quiet --force --no-tags ${shellQuote(remote.url)} ${shellQuote(`+${refs.work}:${local}`)} ${shellQuote(`+${refs.branches}*:${incoming}*`)}`,
    `tips=$(git for-each-ref --format='%(objectname) %(refname)' ${shellQuote(incoming)} | sed ${shellQuote(`s# ${incoming}s# ${own}#`)})`,
    // What the save on record says of the store is so while the store has that save, not a later one.
    `if [ "$(git rev-parse ${shellQuote(local)})" = ${shellQuote(snapshot.snapshotSha)} ]; then`,
    `  tips=$(awk -v gone=${shellQuote(` ${(snapshot.gone ?? []).join(' ')} `)} 'NF && !index(gone, " " $2 " ")' <<< "$tips"; printf '%s' ${shellQuote(apart)})`,
    'fi',
    `git update-ref ${shellQuote(saved)} "$(${savedCommit(`${shellQuote(local)} $(printf '%s' "$tips" | cut -d ' ' -f 1)`)})"`,
    'drop_incoming',
    `head=${shellQuote(snapshot.head)}`,
    'own=',
    ...placeOwn,
    'while read -r sha name; do',
    '  if [ -z "$name" ]; then continue; fi',
    '  place_own "$name" "$sha"',
    '  if [ "$name" = "$head" ]; then own=1; fi',
    'done <<< "$tips"',
    ...placeHead,
    // The snapshot sits on the commit its branch was at.
    `if [ -z "$own" ]; then place_head "$head" "$(git rev-parse ${shellQuote(`${local}^`)})"; fi`,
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
