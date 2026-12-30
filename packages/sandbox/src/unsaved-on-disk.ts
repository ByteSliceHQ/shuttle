import { shellQuote } from './exec-argv'
import { RESTORED, type SyncHost } from './session-sync'
import { orElse } from './text'
import { REPOS_ROOT, WORKTREES_ROOT } from './workspace'
import { GIT_IGNORING, IGNORE_SETUP } from './workspace-summary'

/** A repository on a sandbox's disk with something in it that no save holds, and what, in words. */
export interface UnsavedRepository {
  readonly name: string
  readonly left: readonly string[]
}

const CHECK_TIMEOUT_MS = 300_000

/**
 * Reads reflogs and prints `<commit> <commit>` for each commit another took the place of: by an
 * amend, by a rebase that finished, or by a restore over what was saved. One that was aborted
 * replaced nothing. What a rebase made on its way, such as before a fixup, its last commit replaced.
 */
const REPLACED = String.raw`
FNR == 1 { rebasing = 0 }
{ split($1, at, " "); from = at[1]; to = at[2] }
$2 ~ /^commit [(]amend[)]/ || $2 == restored { print from, to; next }
$2 !~ /^(rebase|pull)/ { next }
$2 ~ /^[^:]*[(]start[)]/ { rebasing = 1; made = 0; next }
$2 ~ /^[^:]*[(]abort[)]/ { rebasing = 0; next }
$2 ~ /^[^:]*[(]finish[)]: refs\/heads\// { print from, to; next }
$2 ~ /^[^:]*[(]finish[)]/ { while (rebasing && made > 0) print step[made--], to; rebasing = 0; next }
rebasing { step[++made] = to }
`

/**
 * Reads commits that only a reflog leads to, one to a line, then `<commit> <commit>` for each that
 * was replaced and by what. Prints the ones to keep: a commit is let go only when what took its place
 * is not on the list, or was itself let go.
 */
const NOT_REPLACED = String.raw`
NF == 1 { alone[$1]; next }
$1 in alone { old[++pairs] = $1; by[pairs] = $2 }
END {
  do {
    again = 0
    for (i = 1; i <= pairs; i++) if (old[i] in alone && !(by[i] in alone)) { delete alone[old[i]]; again = 1 }
  } while (again)
  for (commit in alone) print commit
}
`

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
 * left the work there.
 */
export async function unsavedOnDisk(
  host: SyncHost,
  latest: readonly string[],
): Promise<UnsavedRepository[]> {
  const script = [
    'set -e -o pipefail',
    IGNORE_SETUP,
    `sessions=$(cd ${WORKTREES_ROOT} 2> /dev/null && pwd -P || echo none)`,
    // One moved aside when its repository changed still holds what was made in it.
    `for repo in ${REPOS_ROOT}/* ${REPOS_ROOT}/.replaced/*; do`,
    '  case "$repo" in (*.cloning) continue;; esac',
    '  if [ ! -e "$repo/.git" ]; then continue; fi',
    '  cd "$repo"',
    // Commits for git to read. It stops at an empty line, and would leave out what follows.
    `  list() { printf '%s\\n' "$@" | sed '/^^*$/d'; }`,
    '  left() { printf \'LEFT %s\\t%s\\n\' "${repo##*/}" "$1"; }',
    '  common=$(cd "$(git rev-parse --git-common-dir)" && pwd -P)',
    '  if git rev-parse -q --verify refs/stash > /dev/null; then left "a stash"; fi',

    // `^commit` for each commit a remote had. A commit made here is never a shallow boundary. The
    // logs are read as files: asked by name, git takes a branch `origin/main` for the remote's.
    `  remote=$(if [ -f "$common/shallow" ]; then sed 's/^/^/' "$common/shallow"; fi; find "$common/logs/refs/remotes" -type f -exec cat {} + 2> /dev/null | awk '{ print "^" $2 }' || true)`,
    `  places=$({ git for-each-ref --format='save %(refname) %(objectname) %(parent)' refs/shuttle/saved; git for-each-ref --format='at %(refname) %(objectname)'; git worktree list --porcelain | awk '$1 == "HEAD" { head = $2 } $1 == "detached" { print "at HEAD " head }'; } | awk -v latest=${shellQuote(` ${latest.join(' ')} `)} ${shellQuote(PLACES)})`,
    `  held=$(sed -n 's/^held //p' <<< "$places")`,
    `  reached=$(sed -n 's/^at //p' <<< "$places")`,
    `  unsaved=$(list "$remote" "$held" "$reached" | git rev-list -1 --ignore-missing --stdin --not --remotes)`,
    '  if [ -n "$unsaved" ]; then left commits; fi',
    // A stash is commits as well, older ones in its reflog, and is named already.
    `  stash=$(git log -g --format='%H %P' refs/stash -- 2> /dev/null | awk '{ print $1; print $3; print $4 }' || true)`,
    // What an older save holds, its session took along.
    `  alone=$(list "$remote" "$(sed 's/^/^/' <<< "$reached")" | git rev-list --ignore-missing --stdin --reflog --not --remotes --glob='refs/shuttle/saved/*' | { grep -vxF -e "\${stash:-none}" || true; })`,
    '  if [ -n "$alone" ]; then',
    `    replaced=$({ find "$common/logs" "$common"/worktrees/*/logs -type f -exec awk -F '\\t' -v restored=${shellQuote(RESTORED)} ${shellQuote(REPLACED)} {} + 2> /dev/null || true; } | sort -u | { grep -F -f <(printf '%s\\n' "$alone") || true; })`,
    // The commits below the one that was replaced went with it, but for those the new one is on.
    `    replaced=$(while read -r old new; do if [ -n "$old" ]; then git rev-list --ignore-missing "$old" "^$new" | sed "s/$/ $new/"; fi; done <<< "$replaced")`,
    `    if [ -n "$(printf '%s\\n' "$alone" "$replaced" | awk ${shellQuote(NOT_REPLACED)})" ]; then left "commits left behind by a reset or a deleted branch"; fi`,
    '  fi',
    `  tagged=$(list "$remote" | git rev-list -1 --ignore-missing --stdin --tags --not --remotes)`,
    '  if [ -n "$tagged" ]; then left tags; fi',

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

  const found = new Map<string, string[]>()

  for (const line of result.stdout.split('\n')) {
    const [name, what] = line.startsWith('LEFT ') ? line.slice('LEFT '.length).split('\t') : []

    if (name !== undefined && what !== undefined) {
      found.set(name, [...(found.get(name) ?? []), what])
    }
  }

  return [...found].map(([name, left]) => ({ name, left }))
}
