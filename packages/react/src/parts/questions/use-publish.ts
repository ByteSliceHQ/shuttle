import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import type { JsonObject } from '@swirls/looms/core'

import { openAsChoice, type OpenAs } from '../../features/sessions/pull-request-opener'
import { useSteadySession } from '../../features/sessions/session'
import type {
  PublishedBranch,
  PublishedPull,
  SessionFeed,
} from '../../features/sessions/session-feed'
import { decideStructuredApproval } from '../../features/sessions/signals'
import { firstLine } from '../../lib/text'
import { useNow } from '../../lib/use-now'
import { useApi, useShuttleHost } from '../../shuttle'
import { useConversation } from '../conversation/context'
import { questionKind, reasonOf, type QuestionItem } from './kind'
import {
  proposalOf,
  publishHeading,
  publishingText,
  type PublishProposal,
  type PublishUpdates,
} from './proposal'

export type { OpenAs, PublishUpdates }

/**
 * What can be decided of a proposal. One that is new is published or, for a pull request, opened
 * as a `draft`; one for work published before is an `update`. Either may be discarded.
 */
export type PublishAction = 'publish' | 'draft' | 'update' | 'discard'

/**
 * Where a proposal stands. `unreported` is one that was approved long enough ago that no word of
 * it is coming.
 */
export type PublishStatus =
  | 'proposed'
  | 'publishing'
  | 'unreported'
  | 'published'
  | 'failed'
  | 'discarded'

/** One thing a publish opened or updated. */
export type PublishResult =
  | ({ readonly kind: 'pull' } & PublishedPull)
  | ({ readonly kind: 'branch' } & PublishedBranch)

/** Who opens the pull request: the person approving it, or Shuttle's GitHub App. */
export interface PublishOpenAs {
  /** The GitHub login of the person approving it. */
  readonly login: string
  readonly value: OpenAs
  readonly choose: (value: OpenAs) => void
}

/** Asking for a failed publish again, which brings a new proposal for someone to approve. */
export interface PublishAgain {
  /** Asked, and the new proposal is on its way. */
  readonly pending: boolean
  readonly error: string | undefined
  readonly ask: () => void
}

export interface PublishValue extends Pick<
  PublishProposal,
  'updates' | 'branchOnly' | 'stacksOn' | 'forceUpdates'
> {
  readonly item: QuestionItem
  readonly status: PublishStatus
  /** Where it stands in a few words: `Publish pull requests`, `Updated #7`. */
  readonly heading: string
  readonly title: string
  readonly setTitle: (title: string) => void
  readonly body: string
  readonly setBody: (body: string) => void
  /** Null where there is no choice: it is not known who may, or it can only be Shuttle. */
  readonly openAs: PublishOpenAs | null
  /** Whether connecting a GitHub account would let the person open it as themselves. */
  readonly connectable: boolean
  /** What can be decided of this one. None once it is decided. */
  readonly actions: readonly PublishAction[]
  readonly decide: (action: PublishAction) => void
  /** Whether it cannot be decided: by a reader who only watches, or once a decision is sent. */
  readonly disabled: boolean
  /** What was decided, from when it is sent. It stays: the item then carries the `decision`. */
  readonly pending: PublishAction | null
  /** Why the decision did not go, or once it `failed`, why nothing was published. */
  readonly error: string | undefined
  /** What to say while there is no result. */
  readonly progress: string
  /** What was opened and updated: the pull requests, then the branches. */
  readonly results: readonly PublishResult[]
  /** Null where it did not fail, and where a later proposal has taken its place. */
  readonly again: PublishAgain | null
}

export interface PublishOptions {
  /**
   * The title of a pull request whose title was left empty. Left out, the title that was
   * proposed, and the session's own where none was.
   */
  readonly fallbackTitle?: string
}

/** Publishing commits and opens PRs in a few seconds; minutes of silence means no result is coming. */
const UNREPORTED_MS = 5 * 60_000

function statusOf({ decision, publish }: QuestionItem): Exclude<PublishStatus, 'unreported'> {
  if (decision === undefined) {
    return 'proposed'
  }

  return decision.answer === null ? 'discarded' : (publish?.status ?? 'publishing')
}

function actionsOf({ updates, branchOnly }: PublishProposal): readonly PublishAction[] {
  if (updates !== null) {
    return ['update', 'discard']
  }

  return branchOnly ? ['publish', 'discard'] : ['publish', 'draft', 'discard']
}

function resultsOf({ publish }: QuestionItem): readonly PublishResult[] {
  return publish?.status === 'published'
    ? [
        ...publish.pulls.map((pull) => ({ kind: 'pull' as const, ...pull })),
        ...(publish.branches ?? []).map((branch) => ({ kind: 'branch' as const, ...branch })),
      ]
    : []
}

/**
 * Whether it is the last proposal to publish of the session. Only that one can be asked for
 * again: a later one is either waiting already or has settled what this one could not.
 */
function isLatestProposal({ items }: SessionFeed, { approvalId }: QuestionItem): boolean {
  const latest = items.findLast(
    (entry) => entry.kind === 'question' && questionKind(entry) === 'publish',
  )

  return latest?.kind === 'question' && latest.approvalId === approvalId
}

/** A proposal to publish: what it says, the ways to decide it, and what came of it. */
export function usePublish(item: QuestionItem, options: PublishOptions = {}): PublishValue {
  const host = useShuttleHost()
  const api = useApi()
  const { runId, readOnly } = useConversation()
  const session = useSteadySession()
  const proposal = proposalOf(item)
  const { updates, branchOnly, repo } = proposal
  const [title, setTitle] = useState(proposal.title)
  const [body, setBody] = useState(proposal.body)
  const [picked, setPicked] = useState<OpenAs | null>(null)
  const settled = statusOf(item)
  const now = useNow(settled === 'publishing' ? 15_000 : null)
  const decidedAt = item.decision?.ts ?? item.ts

  // Who opens it is only a question for a pull request that does not exist yet: GitHub keeps
  // whoever opened one, and a store branch has no opener.
  const opensPull = settled === 'proposed' && updates === null && !branchOnly

  const known = useQuery({
    ...api.sessions.pullRequestOpener.queryOptions({ input: { id: runId } }),
    enabled: opensPull && !readOnly,
    staleTime: 60_000,
    retry: false,
  }).data

  const openers = opensPull ? known : undefined
  const you = openers?.you ?? null
  const openAs = openAsChoice(openers, picked)

  const titleToSend = [
    title,
    options.fallbackTitle ?? '',
    proposal.title,
    firstLine(session.title),
  ].find((candidate) => candidate.trim() !== '')

  const decision = useMutation({
    mutationFn: (action: PublishAction) => {
      if (action === 'discard') {
        return decideStructuredApproval(host, runId, item.approvalId, {
          actionId: 'discard',
          outcome: 'reject',
        })
      }

      const fields = {
        title: titleToSend?.trim() ?? '',
        body,
        draft: action === 'update' ? updates?.kind !== 'pull' || updates.draft : action === 'draft',
      }

      // The choice is left out when there is none to make: the session then opens it as the
      // approver if it can, and as Shuttle if not.
      const payload: JsonObject = openAs === null ? fields : { ...fields, openAs }

      return decideStructuredApproval(host, runId, item.approvalId, {
        actionId: action,
        outcome: 'approve',
        payload,
      })
    },
  })

  // A publish that failed is asked for again the way the session's PR button asks: a new card,
  // with what this one said, for someone to approve. Nothing is published without that.
  const again = useMutation(api.sessions.pullRequest.mutationOptions())

  // Once the session has the decision it stays locked: the item then carries the outcome.
  const sent = decision.isPending || decision.isSuccess
  const disabled = readOnly || sent
  const actions = settled === 'proposed' ? actionsOf(proposal) : []

  return {
    item,
    status: settled === 'publishing' && now - decidedAt > UNREPORTED_MS ? 'unreported' : settled,
    heading: publishHeading(item, proposal),
    title,
    setTitle,
    body,
    setBody,
    updates,
    branchOnly,
    stacksOn: proposal.stacksOn,
    forceUpdates: proposal.forceUpdates,
    openAs:
      you === null || openAs === null
        ? null
        : { login: you.login, value: openAs, choose: setPicked },
    connectable: openers !== undefined && you === null && openers.connectable,
    actions,
    decide: (action) => {
      if (!disabled && actions.includes(action)) {
        decision.mutate(action)
      }
    },
    disabled,
    pending: sent ? decision.variables : null,
    error: item.publish?.status === 'failed' ? item.publish.error : reasonOf(decision.error),
    progress: publishingText(proposal),
    results: resultsOf(item),
    again:
      settled !== 'failed' || readOnly || !isLatestProposal(session.feed, item)
        ? null
        : {
            pending: again.isPending || again.isSuccess,
            error: reasonOf(again.error),
            ask: () =>
              again.mutate({ id: runId, title: title.trim(), body, repo: repo ?? undefined }),
          },
  }
}
