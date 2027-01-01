import type { ConversationItems } from '../conversation/rows'

export type QuestionItem = ConversationItems['question']

/** What a question that ended with no answer says: closed by the agent's turn, or left to it. */
export function unansweredText(decision: QuestionItem['decision']): string {
  return decision?.closed === true
    ? 'The agent is no longer waiting for an answer'
    : 'Left to the agent’s judgment'
}

/** What a question asks for: an answer, or leave to publish changes or to submit a review. */
export function questionKind({ approvalId }: QuestionItem): 'ask' | 'publish' | 'review' {
  if (approvalId.startsWith('pr_publish_')) {
    return 'publish'
  }

  return approvalId.startsWith('pr_review_') ? 'review' : 'ask'
}

/** What went wrong, or undefined where nothing did or it was not said. */
export function reasonOf(error: Error | null): string | undefined {
  return error === null || error.message === '' ? undefined : error.message
}
