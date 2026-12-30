import { shellQuote } from './exec-argv'
import { REFLOG_COMMITS } from './reflog-commits'
import type { SyncHost } from './session-sync'
import { orElse } from './text'
import { REPOS_ROOT, WORKTREES_ROOT } from './workspace'
import { GIT_IGNORING, IGNORE_SETUP } from './workspace-summary'

/** A repository on a sandbox's disk with something in it that no save holds, and what, in words. */
export interface UnsavedRepository {
  readonly name: string
  readonly left: readonly string[]
  /**
   * The commits to keep for none to be lost: each stash, and every other commit no save holds that
   * no other such commit is on top of.
   */
  readonly commits: readonly string[]
}

const CHECK_TIMEOUT_MS = 300_000

/**
 * Reads a clone's saves, `save <ref> <commit> <parents>`, then where each of its refs and checkouts
 * is, `at <ref> <commit>`. Prints `held ^<commit>` for each save that is a session's latest, one of
 * `latest`; `copy ^<commit>` for each branch a session left here when it moved to another machine,
 * still where it was saved; and `at <commit>` for everything else.
 */
const PLACES = String.raw`
$2 ~ /^refs\/shuttle\// && $1 == "at" || $2 == "refs/stash" { next }
{ split($2, part, "/"); run = part[4] }
$1 == "save" && index(latest, " " $4 " ") { print "held ^" $3; next }
$1 == "save" { for (i = 4; i <= NF; i++) left[run, $i]; next }
{ sub(/-stack[0-9]*$/, "", run) }
$2 ~ /^refs\/heads\/shuttle\/[^\/]*\// && (run, $3) in left { print "copy ^" $3; next }
{ print "at " $3 }
`

/**
 * Every repository here with a commit, a stash, a tag or a change that no session's save holds.
 * Asked before a disk is deleted, once every session on it has been saved: a clone is shared by
 * its sessions, so what one of them cannot account for may be in another's save. `latest` is the
 * snapshot of each session's latest save. An older one here holds nothing: a session that moved to
 * another machine may have amended there what it had saved from this one.
 *
 * The rule: start from everything the repository can still reach, and take off what a save holds or
 * a remote had. Whatever a ref, a checkout or a stash reaches counts, but for Shuttle's own refs,
 * such as checkpoints, and a moved session's own branches as it left them, which went with it. What
 * is left is what only a reflog leads to. It counts too, unless an amend, a finished rebase or a
 * restore put another commit in its place.
 *
 * The words name no branch and no path: whoever deletes a machine may not be the one whose session
 * left the work there. The commits are named by id, so that they can be kept without a look through
 * the rest of the clone, where other sessions' work is too.
 */
export async function unsavedOnDisk(
  host: SyncHost,
  latest: readonly string[],
): Promise<UnsavedRepository[]> {
  const script = [
    'set -e -o pipefail',
    IGNORE_SETUP,
    ...REFLOG_COMMITS,
    `sessions=$(cd ${WORKTREES_ROOT} 2> /dev/null && pwd -P || echo none)`,
    // One moved aside when its repository changed still holds what was made in it.
    `for repo in ${REPOS_ROOT}/* ${REPOS_ROOT}/.replaced/*; do`,
    '  case "$repo" in (*.cloning) continue;; esac',
    '  if [ ! -e "$repo/.git" ]; then continue; fi',
    '  cd "$repo"',
    '  left() { printf \'LEFT %s\\t%s\\n\' "${repo##*/}" "$1"; }',
    '  common=$(cd "$(git rev-parse --git-common-dir)" && pwd -P)',
    '  if git rev-parse -q --verify refs/stash > /dev/null; then left "a stash"; fi',

    '  remote=$(remote_had)',
    `  places=$({ git for-each-ref --format='save %(refname) %(objectname) %(parent)' refs/shuttle/saved; git for-each-ref --format='at %(refname) %(objectname)'; git worktree list --porcelain | awk '$1 == "HEAD" { head = $2 } $1 == "detached" { print "at HEAD " head }'; } | awk -v latest=${shellQuote(` ${latest.join(' ')} `)} ${shellQuote(PLACES)})`,
    `  held=$(sed -n 's/^held //p' <<< "$places")`,
    `  reached=$(sed -n 's/^at //p' <<< "$places")`,
    `  unsaved=$(list "$remote" "$held" "$reached" | git rev-list --ignore-missing --stdin --not --remotes)`,
    '  if [ -n "$unsaved" ]; then left commits; fi',
    // A stash is commits as well, older ones in its reflog, and is named already.
    `  stash=$(git log -g --format='%H %P' refs/stash -- 2> /dev/null | awk '{ print $1; print $3; print $4 }' || true)`,
    // What an older save holds, its session took along.
    `  lost=$(lost "$stash" "$remote" "$(sed 's/^/^/' <<< "$reached")" -- --glob='refs/shuttle/saved/*')`,
    '  if [ -n "$lost" ]; then left "commits left behind by a reset or a deleted branch"; fi',
    `  { git log -g --format=%H refs/stash -- 2> /dev/null || true; if [ -n "$unsaved$lost" ]; then list "$unsaved" "$lost" | git log --no-walk=unsorted --stdin --format='%H %P' | awk '{ made[$1]; for (i = 2; i <= NF; i++) under[$i] } END { for (commit in made) if (!(commit in under)) print commit }' | sort; fi; } | while read -r commit; do printf 'COMMIT %s\\t%s\\n' "\${repo##*/}" "$commit"; done`,
    `  tagged=$(list "$remote" | git rev-list -1 --ignore-missing --stdin --tags --not --remotes)`,
    // One on a file or a folder is on no commit, and in no save.
    `  odd=$(git for-each-ref --format='%(objecttype) %(*objecttype)' refs/tags | awk '$NF != "commit"')`,
    '  if [ -n "$tagged$odd" ]; then left tags; fi',

    // The clone itself, and any worktree an agent made. A session's own are its to save.
    `  git worktree list --porcelain | sed -n 's/^worktree //p' | while read -r path; do`,
    '    path=$(cd "$path" 2> /dev/null && pwd -P) || continue',
    '    case "${path#"$sessions"/}" in (/* | */*/*) ;; (*/*) continue;; esac',
    `    if ! changed=$(${GIT_IGNORING} -C "$path" status --porcelain --untracked-files=normal) || [ -n "$changed" ]; then left "changes in another worktree"; break; fi`,
    '  done',
    'done',
    'rm -f "$ignore"',
  ].join('\n')

  const result = await host.exec(script, { timeoutMs: CHECK_TIMEOUT_MS })

  if (result.exitCode !== 0) {
    throw new Error(
      `Could not tell whether everything on the machine is saved: ${orElse(result.stderr.trim(), `exit ${result.exitCode}`)}`,
    )
  }

  const found = new Map<string, { left: string[]; commits: string[] }>()

  for (const line of result.stdout.split('\n')) {
    const [, kind, name = '', what = ''] = /^(LEFT|COMMIT) ([^\t]*)\t(.*)$/.exec(line) ?? []

    if (kind !== undefined) {
      const repository = found.get(name) ?? { left: [], commits: [] }

      repository[kind === 'LEFT' ? 'left' : 'commits'].push(what)
      found.set(name, repository)
    }
  }

  return [...found].map(([name, repository]) => ({ name, ...repository }))
}
