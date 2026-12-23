import type { WorkspaceRepo } from './sandbox'
import { pullSync, type RunPull } from './workspace-comparison'

/** One thing there is to say of a pull request, and whether it is good, waiting or wrong. */
export interface PullFact {
  readonly label: string
  readonly tone?: 'good' | 'wait' | 'bad'
  readonly title?: string
}

/** What GitHub and the sandbox say about a pull request, most telling last. */
export function pullFacts(run: RunPull, repo: WorkspaceRepo | undefined): readonly PullFact[] {
  const { pull } = run
  const sync = pullSync(pull, repo)
  const open = pull.state === 'open'

  const facts: (PullFact | null)[] = [
    pull.state === 'closed'
      ? { label: 'Closed' }
      : pull.draft
        ? { label: 'Draft' }
        : { label: 'Open', tone: 'good' },
    run.role === 'reviewer' ? { label: 'Reviewing' } : null,
    open && pull.checkRollup === 'passing'
      ? { label: 'Checks pass', tone: 'good' }
      : open && pull.checkRollup === 'failing'
        ? { label: 'Checks fail', tone: 'bad' }
        : open && pull.checkRollup === 'pending'
          ? { label: 'Checks running', tone: 'wait' }
          : null,
    pull.reviewDecision === 'approved'
      ? { label: 'Approved', tone: 'good' }
      : pull.reviewDecision === 'changes_requested'
        ? { label: 'Changes requested', tone: 'bad' }
        : null,
    sync === 'unpushed'
      ? {
          label: 'Not pushed',
          tone: 'wait',
          title: 'The sandbox has commits on this branch that GitHub does not.',
        }
      : sync === 'uncommitted'
        ? {
            label: 'Uncommitted work',
            tone: 'wait',
            title: 'This branch is checked out with work not committed yet.',
          }
        : sync === 'pushed'
          ? {
              label: 'Up to date',
              title: 'GitHub has everything the sandbox has on this branch.',
            }
          : null,
  ]

  return facts.filter((fact) => fact !== null)
}
