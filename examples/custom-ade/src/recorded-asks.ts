import type { ReplayEvent } from '@shuttle/react'

const text = (value: string) => ({ type: 'string', default: value })

/**
 * One of each thing an agent waits on a person for, at the end of the recording: a question with
 * choices, changes to publish, and a review to submit. `?replay&asks` shows them.
 */
export function recordedAsks(at: number, threadId: string): ReplayEvent[] {
  return [
    {
      at,
      type: 'approval.requested',
      threadId,
      payload: {
        approvalId: 'ask_limits',
        title: 'Questions',
        actions: [],
        schema: {
          'x-shuttle-ask-user': {
            questions: [
              {
                header: 'Login',
                question: 'Should login be limited too?',
                multiSelect: false,
                options: [
                  { label: 'Yes, ten a minute', description: 'The entry is there already.' },
                  { label: 'Not yet', description: '' },
                ],
              },
              {
                header: 'Told',
                question: 'Where should a refused attempt be counted?',
                multiSelect: true,
                options: [
                  { label: 'Logs', description: '' },
                  { label: 'Metrics', description: '' },
                ],
              },
            ],
          },
        },
      },
    },
    {
      at,
      type: 'approval.requested',
      threadId,
      payload: {
        approvalId: 'pr_publish_limits',
        title: 'Publish pull requests',
        actions: [],
        schema: {
          type: 'object',
          properties: {
            title: text('Make the limit configurable for each route'),
            body: text('Limits live in src/config.ts, one entry for each route.'),
            repo: text('acme/store'),
          },
        },
      },
    },
    {
      at,
      type: 'shuttle.review.comment.drafted',
      threadId,
      payload: {
        commentId: 'window',
        path: 'src/lib/rate-limit.ts',
        line: 12,
        side: 'RIGHT',
        severity: 'warning',
        body: 'Two requests at once can both read the count before either writes it.',
      },
    },
    {
      at,
      type: 'approval.requested',
      threadId,
      payload: {
        approvalId: 'pr_review_limits',
        title: 'Submit pull request review?',
        actions: [],
        schema: {
          type: 'object',
          properties: {
            summary: text('Good, but the counter needs one atomic step.'),
            verdict: text('request_changes'),
          },
        },
      },
    },
  ]
}
