import { describe, expect, test } from 'bun:test'

import { PullReview, Shuttle, usePullReviewState, type PullReviewValue } from '../../index'
import type { ReplayEvent } from '../../replay/session-replay'
import { asking } from '../../testing/asking'
import { ENGINEER } from '../../testing/replayed-session'
import type { QuestionItem } from './kind'

const drafted: ReplayEvent = {
  at: 3,
  type: 'shuttle.review.comment.drafted',
  threadId: ENGINEER,
  payload: {
    commentId: 'c1',
    path: 'src/a.ts',
    line: 3,
    side: 'RIGHT',
    severity: 'warning',
    body: 'Look here',
  },
}

const asked: ReplayEvent = {
  at: 4,
  type: 'approval.requested',
  threadId: ENGINEER,
  payload: {
    approvalId: 'pr_review_1',
    title: 'Submit pull request review?',
    schema: {
      type: 'object',
      properties: {
        summary: { type: 'string', default: 'Fine work' },
        verdict: { type: 'string', default: 'request_changes' },
      },
    },
    actions: [],
  },
}

const discarded: ReplayEvent = {
  at: 5,
  type: 'approval.decided',
  threadId: ENGINEER,
  payload: { approvalId: 'pr_review_1', actionId: 'discard', outcome: 'reject' },
}

const plain = (item: QuestionItem) => (
  <PullReview.Root key={item.id} item={item}>
    <PullReview.Summary />
    <PullReview.Comments>
      {(comment) => (
        <li>
          <PullReview.Keep comment={comment} />
          {comment.body}
        </li>
      )}
    </PullReview.Comments>
    <PullReview.Verdicts />
    <PullReview.Error />
    <PullReview.Discard />
    <PullReview.Submit />
    <PullReview.Outcome />
  </PullReview.Root>
)

function Take({ take }: { take: (review: PullReviewValue) => void }) {
  take(usePullReviewState())

  return null
}

const take = (then: (review: PullReviewValue) => void) => (item: QuestionItem) => (
  <PullReview.Root key={item.id} item={item}>
    <Take take={then} />
  </PullReview.Root>
)

const card = (item: QuestionItem) => <Shuttle.QuestionCard key={item.id} item={item} />

describe('PullReview', () => {
  test('is a summary, its comments and a verdict, with no look of its own', async () => {
    const { draw } = await asking(drafted, asked)

    expect(draw(plain)).toBe(
      '<div><textarea aria-label="Review summary">Fine work</textarea>' +
        '<ul><li><input type="checkbox" aria-label="Keep the comment on src/a.ts:3" checked=""/>' +
        'Look here</li></ul>' +
        '<div role="group" aria-label="Verdict">' +
        '<button type="button" aria-pressed="false">Comment</button>' +
        '<button type="button" aria-pressed="false">Approve</button>' +
        '<button type="button" data-active="" aria-pressed="true">Request changes</button></div>' +
        '<button type="button">Discard</button><button type="button">Submit review</button></div>',
    )
  })

  test('has no list where nothing was commented on, and says only what became of it once decided', async () => {
    const bare = await asking(asked)
    const over = await asking(drafted, asked, discarded)

    expect(bare.draw(plain)).not.toContain('<ul')
    expect(over.draw(plain)).toBe('<div data-decided=""><p data-discarded="">Discarded</p></div>')
  })

  test('sends what it says, or what it is given in the place of that', async () => {
    const { draw, signals } = await asking(drafted, asked)

    draw(
      take((review) => review.submit()),
      true,
    )

    draw(take((review) => review.submit()))
    draw(take((review) => review.submit({ verdict: 'approve' })))
    draw(take((review) => review.discard()))
    await Bun.sleep(0)

    const comments = [{ path: 'src/a.ts', line: 3, side: 'RIGHT', body: 'Look here' }]

    expect(signals.map(({ input }) => input['choice'])).toEqual([
      {
        actionId: 'submit',
        outcome: 'approve',
        payload: { summary: 'Fine work', verdict: 'request_changes', comments },
      },
      {
        actionId: 'submit',
        outcome: 'approve',
        payload: { summary: 'Fine work', verdict: 'approve', comments },
      },
      { actionId: 'discard', outcome: 'reject' },
    ])
  })

  test('Shuttle’s card has them all', async () => {
    const { draw } = await asking(drafted, asked)
    const html = draw(card).replaceAll('<!-- -->', '')

    for (const text of [
      'Submit review',
      'Needs approval',
      'src/a.ts:3 · warning',
      'Look here',
      'Request changes',
      'Discard',
    ]) {
      expect(html).toContain(text)
    }

    expect(draw(card, true)).toMatch(/<textarea[^>]*disabled=""/)
  })
})
