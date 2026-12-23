import { useMutation } from '@tanstack/react-query'

import type { AskUserAnswers } from '@shuttle/api'

import type { DraftReviewComment, ReviewVerdict } from '../../features/sessions/session-feed'
import { answerQuestion, decideStructuredApproval } from '../../features/sessions/signals'
import { useShuttleHost } from '../../shuttle'
import { useConversation, useRowFacts } from './context'
import type { ConversationItems } from './rows'

type Question = ConversationItems['question']

/** What a question asks for: an answer, or leave to publish changes or to submit a review. */
export function questionKind({ approvalId }: Question): 'ask' | 'publish' | 'review' {
  if (approvalId.startsWith('pr_publish_')) {
    return 'publish'
  }

  return approvalId.startsWith('pr_review_') ? 'review' : 'ask'
}

export interface QuestionAnswer {
  readonly answer: (answers: AskUserAnswers) => void
  /** Leaves it to the agent's judgment. */
  readonly defer: () => void
  /**
   * What was chosen, from when it is sent. It stays once the session has it: the item then
   * carries the `decision` in place of the question.
   */
  readonly pending: 'answer' | 'defer' | null
  readonly error: string | undefined
}

/** Answers a question an agent asked. */
export function useQuestionAnswer({ approvalId }: Question): QuestionAnswer {
  const host = useShuttleHost()
  const { runId } = useConversation()

  // `null` leaves the question to the agent's judgment.
  const { mutate, variables, isPending, isSuccess, error } = useMutation({
    mutationFn: (answers: AskUserAnswers | null) =>
      answerQuestion(host, runId, approvalId, answers),
  })

  return {
    answer: (answers) => mutate(answers),
    defer: () => mutate(null),
    pending: isPending || isSuccess ? (variables === null ? 'defer' : 'answer') : null,
    error: error?.message,
  }
}

/** A review as the reader sends it: its words, what it comes to, and the comments kept. */
export interface PullReview {
  readonly summary: string
  readonly verdict: ReviewVerdict
  readonly comments: readonly DraftReviewComment[]
}

export interface PullReviewDecision {
  /** The comments the review was drafted with. */
  readonly drafts: readonly DraftReviewComment[]
  readonly submit: (review: PullReview) => void
  readonly discard: () => void
  /** True from when it is decided. It stays so: the item then carries the `decision`. */
  readonly pending: boolean
  readonly error: string | undefined
}

/** Decides a review an agent drafted and asks to submit. */
export function usePullReview({ approvalId }: Question): PullReviewDecision {
  const host = useShuttleHost()
  const { runId } = useConversation()

  const { mutate, isPending, isSuccess, error } = useMutation({
    mutationFn: (review: PullReview | null) =>
      decideStructuredApproval(
        host,
        runId,
        approvalId,
        review === null
          ? { actionId: 'discard', outcome: 'reject' }
          : {
              actionId: 'submit',
              outcome: 'approve',
              payload: {
                summary: review.summary,
                verdict: review.verdict,
                comments: review.comments.map(({ path, line, side, body }) => ({
                  path,
                  line,
                  side,
                  body,
                })),
              },
            },
      ),
  })

  return {
    drafts: useRowFacts().feed.draftReviewComments,
    submit: (review) => mutate(review),
    discard: () => mutate(null),
    pending: isPending || isSuccess,
    error: error?.message,
  }
}
