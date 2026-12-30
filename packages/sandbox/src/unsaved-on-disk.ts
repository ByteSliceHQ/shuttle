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
 * Every repository here with a commit, a stash, a tag or a change that no session's save holds.
 * Asked before a disk is deleted, once every session on it has been saved: a clone is shared by
 * its sessions, so what one of them cannot account for may be in another's save.
 *
 * The commits are every one a ref, a checkout or git's own history of those (the reflog) leads to,
 * so one whose branch, session or worktree is gone is found too. Commits that came from a remote
 * are not work: its branches, and the commits a shallow fetch ended at. Nor is what an amend or a
 * rebase replaced, or the checkpoints Shuttle keeps on the machine.
 *
 * The words name no branch and no path: whoever deletes a machine may not be the one whose session
 * left the work there.
 */
export async function unsavedOnDisk(host: SyncHost): Promise<UnsavedRepository[]> {
  const script = [
    'set -e -o pipefail',
    IGNORE_SETUP,
    `sessions=$(cd ${WORKTREES_ROOT} 2> /dev/null && pwd -P || echo none)`,
    // One moved aside when its repository changed still holds what was made in it.
    `for repo in ${REPOS_ROOT}/* ${REPOS_ROOT}/.replaced/*; do`,
    '  case "$repo" in (*.cloning) continue;; esac',
    '  if [ ! -e "$repo/.git" ]; then continue; fi',
    '  cd "$repo"',
    '  left() { printf \'LEFT %s\\t%s\\n\' "${repo##*/}" "$1"; }',
    '  common=$(cd "$(git rev-parse --git-common-dir)" && pwd -P)',
    '  if git rev-parse -q --verify refs/stash > /dev/null; then left "a stash"; fi',

    // `^commit` for each commit a remote had. A commit made here is never a shallow boundary. The
    // logs are read as files: asked by name, git takes a branch `origin/main` for the remote's.
    `  remote=$(if [ -f "$common/shallow" ]; then sed 's/^/^/' "$common/shallow"; fi; find "$common/logs/refs/remotes" -type f -exec cat {} + 2> /dev/null | awk '{ print "^" $2 }' || true)`,
    `  replaced=$(find "$common/logs" "$common"/worktrees/*/logs -type f -exec cat {} + 2> /dev/null | awk -F '\\t' '$2 ~ /^(commit [(]amend[)]|rebase|${RESTORED}$)/ { print "^" substr($1, 1, index($1, " ") - 1) }' || true)`,
    // A stash is commits as well, and is named already.
    `  stash=$(git log -g --format='%H %P' refs/stash -- 2> /dev/null | awk '{ print $1; print $3; print $4 }' || true)`,
    `  commits=$(printf '%s\\n' "$remote" "$replaced" | git rev-list --ignore-missing --stdin --exclude='refs/shuttle/*' --all --reflog --not --remotes --glob='refs/shuttle/saved/*')`,
    `  if [ -n "$commits" ] && printf '%s\\n' "$commits" | grep -vxF -e "\${stash:-none}" > /dev/null; then left commits; fi`,
    `  tagged=$(printf '%s\\n' "$remote" | git rev-list -1 --ignore-missing --stdin --tags --not --remotes)`,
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
