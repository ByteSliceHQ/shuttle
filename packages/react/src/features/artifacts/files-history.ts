import { parseComparison } from '@shuttle/api'

import { hasText } from '../../lib/text'
import { relativeTime } from '../../lib/time'
import type { WorkspaceRepo } from './sandbox'
import {
  pullComparison,
  pullShown,
  railBrackets,
  railPoints,
  railSpan,
  SESSION,
  shortRef,
  shortSha,
  type RailPoint,
  type RunPull,
} from './workspace-comparison'

/** One stop on the way from where a session started to its work now. */
export interface HistoryStop {
  readonly key: string
  readonly kind: 'base' | 'commit' | 'worktree'
  /** A word or two: a branch, a commit's short name, the working tree. */
  readonly name: string
  /** The whole name, where `name` is a long branch name with its middle left out. */
  readonly title?: string | undefined
  /** What it is, in a line, and what more there is to say of it. */
  readonly heading: string
  readonly facts: string | null
  /** What pressing it does. */
  readonly action: string
  /** Its name for someone who cannot see where it stands. */
  readonly label: string
  /** The comparison that starts here. */
  readonly against: string
  /** Where the comparison shown starts, what is in it, and what is not. */
  readonly standing: 'start' | 'inside' | 'outside'
  /** For the working tree: whether it has work in no commit yet. */
  readonly dirty: boolean
  /** Whether it can be compared from now. Only the start can while the sandbox is asleep. */
  readonly available: boolean
}

/** A pull request over the stops its commits are at: after `from`, up to and with `to`. */
export interface HistoryPull {
  readonly run: RunPull
  readonly from: number
  readonly to: number
  readonly shown: boolean
  /** What it is, in a line, and the branches it goes between. */
  readonly heading: string
  readonly facts: string
  /** The comparison that shows what it changes, and whether it can be measured now. */
  readonly available: boolean
  readonly against: string
}

export interface FilesHistory {
  readonly stops: readonly HistoryStop[]
  readonly pulls: readonly HistoryPull[]
}

type Told = Pick<
  HistoryStop,
  'name' | 'title' | 'heading' | 'facts' | 'action' | 'label' | 'against'
>

/** A repository's history as stops on a line: where it started, each commit, the working tree. */
export function filesHistory(
  repo: WorkspaceRepo,
  pulls: readonly RunPull[],
  { live, now }: { live: boolean; now: number },
): FilesHistory {
  const points = railPoints(repo)
  const span = railSpan(repo, points)
  const against = repo.comparison?.against ?? SESSION
  const shown = pullShown(against, pulls, repo)
  const parsed = parseComparison(against)

  // A base outside the session's history, such as another branch, stands at the start.
  const otherBase =
    parsed?.kind === 'ref' &&
    repo.commits?.some((commit) => commit.sha.startsWith(parsed.ref)) !== true &&
    shown === undefined
      ? parsed.ref
      : null

  const tell = (point: RailPoint): Told => {
    switch (point.kind) {
      case 'base': {
        if (otherBase === null) {
          return {
            name: repo.defaultBranch,
            heading: `Where the session started, on ${repo.defaultBranch}`,
            facts: shortSha(point.sha),
            action: 'Press to compare every change since.',
            label: `Where the session started, ${repo.defaultBranch} at ${shortSha(point.sha)}`,
            against: SESSION,
          }
        }

        const name = shortRef(otherBase)

        return {
          name,
          title: name === otherBase ? undefined : otherBase,
          heading: otherBase,
          facts:
            repo.comparison?.baseMode === 'tip'
              ? 'Measured from its latest commit'
              : `The two split at ${shortSha(repo.comparison?.baseSha)}`,
          action: 'Press to compare every change in this session instead.',
          label: `Compared with ${otherBase}`,
          against: SESSION,
        }
      }

      case 'commit': {
        const { commit } = point
        const sha = shortSha(point.sha)

        return {
          name: sha,
          heading: commit.subject !== '' ? commit.subject : sha,
          facts: [sha, relativeTime(commit.at, now), ...commit.branches.map(shortRef)]
            .filter(Boolean)
            .join(' · '),
          action: 'Press to compare changes after this commit.',
          label: `Commit ${sha}, ${commit.subject}`,
          against: `ref:${point.sha}`,
        }
      }

      case 'worktree':
        return {
          name: point.dirty ? 'Uncommitted' : 'Working tree',
          heading: point.dirty
            ? 'The working tree has uncommitted work'
            : 'The working tree is clean',
          facts: hasText(repo.head?.branch) ? `On ${shortRef(repo.head.branch)}` : null,
          action: 'Press to compare only changes not committed yet.',
          label: point.dirty ? 'Working tree, with uncommitted work' : 'Working tree, clean',
          against: 'uncommitted',
        }
    }
  }

  const standing = (index: number): HistoryStop['standing'] =>
    span === null
      ? 'outside'
      : index === span.from
        ? 'start'
        : index > span.from && index <= span.to
          ? 'inside'
          : 'outside'

  return {
    stops: points.map((point, index) => ({
      key: point.kind === 'commit' ? point.sha : point.kind,
      kind: point.kind,
      ...tell(point),
      standing: standing(index),
      dirty: point.kind === 'worktree' && point.dirty,
      available: live || point.kind === 'base',
    })),
    pulls: railBrackets(repo, points, pulls).map(({ run, from, to }) => ({
      run,
      from,
      to,
      shown: shown?.pull.number === run.pull.number,
      heading: `#${run.pull.number} ${run.pull.title}`,
      facts: `${shortRef(run.pull.headRef)} into ${shortRef(run.pull.baseRef)}`,
      available: live,
      against: pullComparison(run, repo),
    })),
  }
}
