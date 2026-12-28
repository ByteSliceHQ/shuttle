import { Checkpoint, type CheckpointAction } from '@shuttle/api'

import { shellQuote } from './exec-argv'
import { GIT_IGNORING, IGNORE_SETUP } from './workspace-summary'

// Snapshot the on-disk files in an alternate index. A checkpoint is reachable locally
// without moving HEAD, changing the user's staging area or entering a publication branch.
function snapshot(name: string) {
  return `
${IGNORE_SETUP}
scratch=$(mktemp -d)
trap 'rm -f "$scratch/index" "$scratch/index.lock" "$scratch/restore" "$ignore"; rmdir "$scratch"' EXIT
head=$(git rev-parse --verify HEAD)
index=$(git rev-parse --git-path index)
test -z "$(git ls-files --unmerged)" || { echo 'Resolve merge conflicts first.' >&2; exit 1; }
export GIT_INDEX_FILE="$scratch/index"
if test -f "$index"; then cp "$index" "$GIT_INDEX_FILE"; else git read-tree "$head"; fi
# Keep force-staged ignored files, but re-read tracked contents so cached stat data cannot hide an edit.
${GIT_IGNORING} add -u -- .
${GIT_IGNORING} add --renormalize -- .
${GIT_IGNORING} add -A -- .
tree=$(git write-tree)
export GIT_AUTHOR_NAME=Shuttle GIT_AUTHOR_EMAIL=shuttle@localhost
export GIT_COMMITTER_NAME=Shuttle GIT_COMMITTER_EMAIL=shuttle@localhost
saved=$(git commit-tree "$tree" -p "$head" -m ${shellQuote('chore: ' + name)})
git update-ref "$prefix/$saved" "$saved"
`
}

function operation(action: CheckpointAction, archive: string) {
  switch (action.kind) {
    case 'list':
      return ''
    case 'create':
      return snapshot(action.name)
    case 'restore':
      // Apply against the temporary index. Unlike checkout, apply refuses to clobber ignored files.
      // Keep the recovery ref even if the checkout fails.
      return (
        snapshot('Before restoring ' + action.id.slice(0, 8)) +
        `
git diff --no-color --no-ext-diff --no-textconv --no-renames --binary --full-index --src-prefix=a/ --dst-prefix=b/ "$tree" "$target^{tree}" -- > "$scratch/restore"
if test -s "$scratch/restore"; then
  git apply --index --whitespace=nowarn "$scratch/restore"
  test "$(git write-tree)" = "$(git rev-parse "$target^{tree}")" || { echo 'Incomplete restore. Check the worktree and recovery checkpoint.' >&2; exit 1; }
fi
`
      )
    case 'fork':
      return `
branch=shuttle-fork/${action.id.slice(0, 12)}
git branch "$branch" "$target"
printf 'branch %s\\n' "$branch"
`
    case 'download':
      return `
umask 077
set -C
git archive --format=zip "$target" > ${shellQuote(archive)}
`
  }
}

export function checkpointScript(scope: string, action: CheckpointAction, archive = ''): string {
  const select =
    'id' in action
      ? `
target=${shellQuote(action.id)}
if ! git show-ref --verify --quiet "$prefix/$target" || test "$(git rev-parse "$prefix/$target")" != "$target"; then
  echo 'This checkpoint is unavailable in this session.' >&2
  exit 1
fi
`
      : ''

  return `set -eu
test "$(git rev-parse --show-toplevel)" = "$(pwd -P)" || { echo 'Open a Git worktree first.' >&2; exit 1; }
scope=$(printf %s ${shellQuote(scope)} | git hash-object --stdin)
prefix=refs/shuttle/checkpoints/$scope
${select}
${operation(action, archive)}
git for-each-ref --sort=-creatordate --count=80 --format='%(objectname)%09%(creatordate:unix)%09%(subject)' "$prefix/"
echo done
`
}

export function checkpointResult(stdout: string) {
  const lines = stdout.trimEnd().split('\n')

  if (lines.pop() !== 'done') {
    throw new Error(
      'The sandbox returned an incomplete checkpoint list. Refresh to check the result.',
    )
  }

  let branch: string | null = null
  const items: Checkpoint[] = []

  for (const line of lines) {
    if (/^branch shuttle-fork\/[a-f0-9]{12}$/.test(line)) {
      branch = line.slice(7)
      continue
    }

    const [id, time, name] = line.split('\t')

    items.push(
      Checkpoint.parse({ id, at: Number(time) * 1000, name: name?.replace(/^chore: /, '') }),
    )
  }

  return { items, branch }
}
