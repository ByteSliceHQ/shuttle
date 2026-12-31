import { shellQuote } from './exec-argv'

/** The reflog message of a branch a restore moved off commits the session had saved before. */
export const RESTORED = 'Shuttle restore'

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
 * Shell functions for what only a reflog leads to. They read `$common`, the repository's own git
 * directory, and run in it or in a worktree of it.
 *
 * `list` prints commits for git to read, `remote_had` prints `^<commit>` for each a remote had, and
 * `lost <not these> <list>… -- <options>` prints the commits in the reflogs that nothing on the
 * lists, no remote and no ref in the options leads to, and that no other commit replaced.
 */
export const REFLOG_COMMITS: readonly string[] = [
  // Git stops at an empty line, and would leave out what follows.
  `list() { printf '%s\\n' "$@" | sed '/^^*$/d'; }`,
  // A commit made here is never a shallow boundary. The logs are read as files: asked by name, git
  // takes a branch `origin/main` for the remote's.
  `remote_had() { if [ -f "$common/shallow" ]; then sed 's/^/^/' "$common/shallow"; fi; find "$common/logs/refs/remotes" -type f -exec cat {} + 2> /dev/null | awk '{ print "^" $2 }' || true; }`,
  'lost() {',
  '  local but=$1 lists=() alone replaced; shift',
  '  while [ "$1" != -- ]; do lists+=("$1"); shift; done; shift',
  // A question git could not answer ends the script, so it is never taken for a no.
  `  alone=$(list "\${lists[@]}" | git rev-list --ignore-missing --stdin --reflog --not --remotes "$@") || return 1`,
  `  alone=$(grep -vxF -e "\${but:-none}" <<< "$alone" || true)`,
  '  if [ -z "$alone" ]; then return 0; fi',
  `  replaced=$({ find "$common/logs" "$common"/worktrees/*/logs -type f -exec awk -F '\\t' -v restored=${shellQuote(RESTORED)} ${shellQuote(REPLACED)} {} + 2> /dev/null || true; } | sort -u | { grep -F -f <(printf '%s\\n' "$alone") || true; })`,
  // The commits below the one that was replaced went with it, but for those the new one is on.
  `  replaced=$(while read -r old new; do if [ -n "$old" ]; then git rev-list --ignore-missing "$old" "^$new" | sed "s/$/ $new/"; fi; done <<< "$replaced")`,
  `  printf '%s\\n' "$alone" "$replaced" | awk ${shellQuote(NOT_REPLACED)}`,
  '}',
]
