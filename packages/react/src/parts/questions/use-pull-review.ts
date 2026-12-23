import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'

import {
  ReviewDefaults,
  type DraftReviewComment,
  type ReviewVerdict,
} from '../../features/sessions/session-feed'
import { decideStructuredApproval } from '../../features/sessions/signals'
import { useShuttleHost } from '../../shuttle'
import { useConversation, useRowFacts } from '../conversation/context'
import { reasonOf, type QuestionItem } from './kind'

export type { ReviewVerdict }

/** A comment the review was drafted with, and whether it goes with it. */
export interface PullReviewComment extends DraftReviewComment {
  readonly kept: boolean
}

/** What a review says: its words, and what it comes to. */
export interface PullReviewWords {
  readonly summary: string
  readonly verdict: ReviewVerdict
}

export interface PullReviewValue extends PullReviewWords {
  readonly item: QuestionItem
  readonly setSummary: (summary: string) => void
  readonly setVerdict: (verdict: ReviewVerdict) => void
  readonly comments: readonly PullReviewComment[]
  /** Keeps a comment, by its `commentId`, or drops it. Every one is kept to begin with. */
  readonly keep: (commentId: string, kept: boolean) => void
  /**
   * Sends the review as it stands. What is given is sent in the place of what it has, as for a
   * button that approves in one press: `submit({ verdict: 'approve' })`.
   */
  readonly submit: (words?: Partial<PullReviewWords>) => void
  readonly discard: () => void
  /** Whether it cannot be decided: by a reader who only watches, or once a decision is sent. */
  readonly disabled: boolean
  /** What was decided, from when it is sent. It stays: the item then carries the `decision`. */
  readonly pending: 'submit' | 'discard' | null
  /** Why the decision did not go. */
  readonly error: string | undefined
}

/** A review an agent drafted and asks to submit: what it says, and the ways to decide it. */
export function usePullReview(item: QuestionItem): PullReviewValue {
  const host = useShuttleHost()
  const { runId, readOnly } = useConversation()
  const { draftReviewComments } = useRowFacts().feed

  // What the agent proposed is where the person starts from.
  const [proposed] = useState(() => ReviewDefaults.safeParse(item.defaults ?? {}).data)
  const [summary, setSummary] = useState(proposed?.summary ?? '')
  const [verdict, setVerdict] = useState<ReviewVerdict>(proposed?.verdict ?? 'comment')
  const [dropped, setDropped] = useState<ReadonlySet<string>>(() => new Set())

  const comments = draftReviewComments.map((comment) => ({
    ...comment,
    kept: !dropped.has(comment.commentId),
  }))

  const { mutate, variables, isPending, isSuccess, error } = useMutation({
    mutationFn: (words: PullReviewWords | null) =>
      decideStructuredApproval(
        host,
        runId,
        item.approvalId,
        words === null
          ? { actionId: 'discard', outcome: 'reject' }
          : {
              actionId: 'submit',
              outcome: 'approve',
              payload: {
                summary: words.summary,
                verdict: words.verdict,
                comments: comments
                  .filter((comment) => comment.kept)
                  .map(({ path, line, side, body }) => ({ path, line, side, body })),
              },
            },
      ),
  })

  const sent = isPending || isSuccess
  const disabled = readOnly || sent || item.decision !== undefined

  return {
    item,
    summary,
    setSummary,
    verdict,
    setVerdict,
    comments,
    keep: (commentId, kept) =>
      setDropped((current) => {
        const next = new Set(current)

        if (kept) {
          next.delete(commentId)
        } else {
          next.add(commentId)
        }

        return next
      }),
    submit: (words) => {
      if (!disabled) {
        mutate({ summary, verdict, ...words })
      }
    },
    discard: () => {
      if (!disabled) {
        mutate(null)
      }
    },
    disabled,
    pending: sent ? (variables === null ? 'discard' : 'submit') : null,
    error: reasonOf(error),
  }
}
