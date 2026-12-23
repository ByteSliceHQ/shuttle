import { z } from 'zod'

import type { PublishedBranch, PublishedPull } from '../../features/sessions/session-feed'
import type { QuestionItem } from './kind'

/** A text field of the proposal, or none where it was left empty or the gate gave it no text. */
const Text = z
  .string()
  .optional()
  .catch(undefined)
  .transform((text) => (text === undefined || text === '' ? null : text))

/** A flag of the proposal, false unless the gate's schema set it. */
const Flag = z.boolean().catch(false)

/**
 * What the session proposed to publish, as the publish gate's schema gives its fields' defaults:
 * the change's title and body, where it goes, and what it would update.
 */
const Proposal = z.object({
  title: Text,
  body: Text,
  repo: Text,
  parentPullLabel: Text,
  restackLabel: Text,
  existingPullLabel: Text,
  existingPullUrl: Text,
  existingPullDraft: Flag,
  existingBranch: Text,
  branchOnly: Flag,
})

/** What publishing pushes to, where the work was published before. */
export type PublishUpdates =
  | {
      readonly kind: 'pull'
      /** Its repository and number: `acme/shop#7`. */
      readonly label: string
      readonly url: string | null
      /** A draft stays one. */
      readonly draft: boolean
    }
  | { readonly kind: 'branch'; readonly name: string }

export interface PublishProposal {
  readonly title: string
  readonly body: string
  /** The repository it is for. Null where the session has but one, or publishes to each. */
  readonly repo: string | null
  /** The pull request or branch it updates. Null for one that is new. */
  readonly updates: PublishUpdates | null
  /** Whether it comes to branches alone: none of its repositories has pull requests. */
  readonly branchOnly: boolean
  /** The pull request it is stacked on, as its repository and number. */
  readonly stacksOn: string | null
  /** The pull requests above it, whose branches it pushes over: `#3, #4`. */
  readonly forceUpdates: string | null
}

export function proposalOf({ defaults }: QuestionItem): PublishProposal {
  const proposed = Proposal.parse(defaults ?? {})
  const { existingPullLabel, existingPullUrl, existingPullDraft, existingBranch } = proposed

  return {
    title: proposed.title ?? '',
    body: proposed.body ?? '',
    repo: proposed.repo,
    updates:
      existingPullLabel !== null
        ? { kind: 'pull', label: existingPullLabel, url: existingPullUrl, draft: existingPullDraft }
        : existingBranch !== null
          ? { kind: 'branch', name: existingBranch }
          : null,
    branchOnly: proposed.branchOnly,
    stacksOn: proposed.parentPullLabel,
    forceUpdates: proposed.restackLabel,
  }
}

function pullCount(n: number): string {
  return `${n} pull request${n === 1 ? '' : 's'}`
}

function branchCount(n: number): string {
  return n === 1 ? 'branch' : `${n} branches`
}

/** Where a proposal stands, in a few words: what it asks for, then what came of it. */
export function publishHeading(
  { decision, publish }: QuestionItem,
  { updates, branchOnly }: Pick<PublishProposal, 'updates' | 'branchOnly'>,
): string {
  const updated = updates?.kind === 'pull' ? updates.label : updates?.name

  if (decision === undefined) {
    if (updated !== undefined) {
      return `Update ${updated}`
    }

    return branchOnly ? 'Publish changes' : 'Publish pull requests'
  }

  if (decision.answer === null) {
    return updated !== undefined
      ? 'Update discarded'
      : branchOnly
        ? 'Publish discarded'
        : 'Pull requests discarded'
  }

  if (publish === undefined) {
    return updated !== undefined ? 'Update approved' : 'Publish approved'
  }

  switch (publish.status) {
    case 'published':
      return publishedHeading(publish.pulls, publish.branches ?? [])

    case 'failed':
      if (updated !== undefined) {
        return `Couldn’t update ${updated}`
      }

      return branchOnly ? 'Couldn’t publish changes' : 'Couldn’t publish pull requests'

    default: {
      const exhaustive: never = publish
      return exhaustive
    }
  }
}

function publishedHeading(
  pulls: readonly PublishedPull[],
  branches: readonly PublishedBranch[],
): string {
  const openedPulls = pulls.filter(
    (pull) => pull.outcome !== 'updated' && pull.outcome !== 'unchanged',
  )

  const updatedPulls = pulls.filter((pull) => pull.outcome === 'updated')

  if (pulls.length > 0 && branches.length === 0) {
    if (openedPulls.length > 0 && updatedPulls.length > 0) {
      return `Opened ${pullCount(openedPulls.length)}, updated ${pullCount(updatedPulls.length)}`
    }

    if (openedPulls.length > 0) {
      return `Opened ${pullCount(openedPulls.length)}`
    }

    if (updatedPulls.length > 0) {
      return updatedPulls.length === 1
        ? `Updated #${updatedPulls[0]?.number}`
        : `Updated ${pullCount(updatedPulls.length)}`
    }

    return 'Pull requests already up to date'
  }

  const openedBranches = branches.filter(
    (branch) => branch.outcome !== 'updated' && branch.outcome !== 'unchanged',
  )

  const updatedBranches = branches.filter((branch) => branch.outcome === 'updated')

  const parts: string[] = []

  if (openedPulls.length > 0) {
    parts.push(`Opened ${pullCount(openedPulls.length)}`)
  }

  if (updatedPulls.length > 0) {
    parts.push(
      updatedPulls.length === 1
        ? `updated #${updatedPulls[0]?.number}`
        : `updated ${pullCount(updatedPulls.length)}`,
    )
  }

  if (openedBranches.length > 0) {
    parts.push(
      `${parts.length === 0 ? 'Published' : 'published'} ${branchCount(openedBranches.length)}`,
    )
  }

  if (updatedBranches.length > 0) {
    parts.push(
      `${parts.length === 0 ? 'Updated' : 'updated'} ${branchCount(updatedBranches.length)}`,
    )
  }

  if (parts.length > 0) {
    const joined = parts.join(', ')
    return joined.charAt(0).toUpperCase() + joined.slice(1)
  }

  return 'Changes already up to date'
}

/** What to say while there is no result yet. */
export function publishingText({
  updates,
  branchOnly,
}: Pick<PublishProposal, 'updates' | 'branchOnly'>): string {
  if (updates !== null) {
    return 'Pushing changes…'
  }

  return branchOnly
    ? 'Committing and publishing changes…'
    : 'Committing changes and opening pull requests…'
}
