import { describe, expect, test } from 'bun:test'

import type {
  SessionEvent as TypedSessionEvent,
  SessionEventOf,
} from '@shuttle/core/session-events'

import { sessionEvent } from '../../testing/session-event'
import type { SessionEvent } from '../events/event-catalog'
import { pullRequestState } from './open-pull-request'
import { sessionFeed } from './session-feed'

let seq = 0

function event<TType extends TypedSessionEvent['type']>(
  type: TType,
  payload: SessionEventOf<TType>['payload'],
  threadId: string | null = 'thr_lead',
): SessionEvent {
  seq += 1

  return sessionEvent(type, payload, { seq, threadId })
}

const fold = (events: readonly SessionEvent[]) =>
  events.reduce((state, next) => sessionFeed.reduce(state, next), sessionFeed.initialState)

const gate = event('approval.requested', {
  approvalId: 'pr_publish_1',
  title: 'Publish?',
  actions: [],
})

describe('pullRequestState', () => {
  test('nothing proposed yet', () => {
    expect(pullRequestState(fold([]))).toEqual({ awaiting: null, publishing: false })
  })

  test('a card waiting for approval', () => {
    expect(pullRequestState(fold([gate]))).toEqual({ awaiting: 'pr_publish_1', publishing: false })
  })

  test('approved and publishing, then published', () => {
    const approved = event('approval.decided', {
      approvalId: 'pr_publish_1',
      actionId: 'approve',
      outcome: 'approve',
    })

    expect(pullRequestState(fold([gate, approved]))).toEqual({ awaiting: null, publishing: true })

    const published = event('shuttle.pr.published', {
      approvalId: 'pr_publish_1',
      pulls: [
        {
          fullName: 'acme/app',
          number: 3,
          url: 'https://github.com/acme/app/pull/3',
          draft: false,
        },
      ],
    })

    expect(pullRequestState(fold([gate, approved, published]))).toEqual({
      awaiting: null,
      publishing: false,
    })
  })

  test('approved and publishing, then published as a store branch', () => {
    const approved = event('approval.decided', {
      approvalId: 'pr_publish_1',
      actionId: 'approve',
      outcome: 'approve',
    })

    expect(pullRequestState(fold([gate, approved]))).toEqual({ awaiting: null, publishing: true })

    const published = event('shuttle.pr.published', {
      approvalId: 'pr_publish_1',
      repo: 'repo_1',
      repoLabel: 'granby-cabin',
      pulls: [],
      layers: [
        {
          layer: 1,
          branch: 'changes/t01-s1-1',
          parentBranch: 'main',
          review: { kind: 'branch' },
          outcome: 'opened',
          remoteSha: 'abc1234',
          publishedTree: 'tree1',
        },
      ],
    })

    expect(pullRequestState(fold([gate, approved, published]))).toEqual({
      awaiting: null,
      publishing: false,
    })
  })

  test('discarded', () => {
    const discarded = event('approval.decided', {
      approvalId: 'pr_publish_1',
      actionId: 'reject',
      outcome: 'reject',
    })

    expect(pullRequestState(fold([gate, discarded]))).toEqual({ awaiting: null, publishing: false })
  })
})
