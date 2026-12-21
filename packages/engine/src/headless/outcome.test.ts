import { describe, expect, test } from 'bun:test'

import { emptyRunState, type JsonValue, type ThreadRecord } from '@swirls/looms/core'

import { changesOf, outcomeOf, questionOf, sessionOutcome } from './outcome'

const shop = {
  id: 'r1',
  dir: 'shop',
  label: 'acme/shop',
  defaultBranch: 'main',
  private: true,
  origin: { kind: 'github', owner: 'acme', name: 'shop', repositoryId: '42', installationId: 42 },
  store: null,
  hostRef: null,
}

const site = {
  id: 'r2',
  dir: 'site',
  label: 'Site',
  defaultBranch: 'main',
  private: true,
  origin: { kind: 'store' },
  store: { repoName: 'org/site' },
  hostRef: null,
}

const layerOf = (
  layer: number,
  branch: string,
  head: string,
  extra: { readonly [key: string]: JsonValue },
) => ({
  layer,
  branch,
  parentBranch: 'main',
  remoteSha: head,
  publishedTree: `${head}-tree`,
  ...extra,
})

const published = {
  repos: [shop, site],
  stacks: {
    r1: {
      layers: [
        layerOf(1, 'shuttle/run/shop', 'h1', {
          baseSha: 'b0',
          review: {
            kind: 'pull_request',
            number: 7,
            url: 'https://github.com/acme/shop/pull/7',
            draft: true,
          },
        }),
        // Published by an earlier release: a pull request under `pull`, and no base.
        layerOf(2, 'shuttle/run-stack/shop/2', 'h2', {
          pull: { number: 8, url: 'https://github.com/acme/shop/pull/8', draft: false },
        }),
        layerOf(3, 'shuttle/run-stack/shop/3', 'h3', { review: null }),
      ],
      native: null,
    },
    'r2#2': {
      layers: [
        layerOf(1, 'changes/t1-s1-2-1', 's1', { baseSha: 'sb', review: { kind: 'branch' } }),
      ],
      native: null,
    },
  },
}

describe('changesOf', () => {
  test('lists every published layer, its repository named by id, across stacks and hosts', () => {
    expect(changesOf(published)).toEqual([
      {
        repo: 'r1',
        dir: 'shop',
        branch: 'shuttle/run/shop',
        baseSha: 'b0',
        headSha: 'h1',
        review: {
          kind: 'pull_request',
          number: 7,
          url: 'https://github.com/acme/shop/pull/7',
          draft: true,
        },
        stack: null,
        layer: 1,
      },
      {
        repo: 'r1',
        dir: 'shop',
        branch: 'shuttle/run-stack/shop/2',
        baseSha: 'h1',
        headSha: 'h2',
        review: {
          kind: 'pull_request',
          number: 8,
          url: 'https://github.com/acme/shop/pull/8',
          draft: false,
        },
        stack: null,
        layer: 2,
      },
      {
        repo: 'r2',
        dir: 'site',
        branch: 'changes/t1-s1-2-1',
        baseSha: 'sb',
        headSha: 's1',
        review: { kind: 'branch' },
        stack: '2',
        layer: 1,
      },
    ])
  })

  test('is empty for a session that has published nothing', () => {
    expect(changesOf({})).toEqual([])
  })
})

describe('questionOf', () => {
  test('is the question an agent asked', () => {
    expect(
      questionOf({
        state: {},
        asked: [{ approvalId: 'ask_1', title: 'Which database?', description: null, asks: null }],
      }),
    ).toEqual({
      approvalId: 'ask_1',
      title: 'Which database?',
      description: null,
      kind: 'question',
      asks: null,
      expiresAt: null,
    })
  })

  test('a pull request proposal says so, and when it stops taking a decision', () => {
    expect(
      questionOf({
        state: {
          pendingPrPublish: {
            approvalId: 'pr_publish_1',
            title: 'Fix the test',
            status: 'awaiting_approval',
            expiresAt: 5_000,
          },
        },
        asked: [{ approvalId: 'ask_1', title: 'Which database?', description: null, asks: null }],
      }),
    ).toEqual({
      approvalId: 'pr_publish_1',
      title: 'Publish this pull request?',
      description: 'Fix the test',
      kind: 'publish-pull-request',
      asks: null,
      expiresAt: 5_000,
    })
  })

  test('a proposal that is already publishing is no longer a question', () => {
    expect(
      questionOf({
        state: { pendingPrPublish: { approvalId: 'pr_publish_1', status: 'publishing' } },
      }),
    ).toBeNull()
  })

  test('is null when nothing is open', () => {
    expect(questionOf({ state: {} })).toBeNull()
  })
})

describe('outcomeOf', () => {
  test('a session still at work has nothing to report', () => {
    expect(outcomeOf({ activity: 'working', state: published })).toEqual({ state: 'working' })
  })

  test('an idle session has completed, with the changes it published', () => {
    const outcome = outcomeOf({ activity: 'idle', state: published })

    expect(outcome.state).toBe('completed')
    expect('changes' in outcome && outcome.changes).toHaveLength(3)
  })

  test('a session waiting on a person is blocked on the question', () => {
    const outcome = outcomeOf({
      activity: 'needs_input',
      state: {},
      asked: [{ approvalId: 'ask_1', title: 'Which database?', description: null, asks: null }],
    })

    expect(outcome).toEqual({
      state: 'blocked',
      question: {
        approvalId: 'ask_1',
        title: 'Which database?',
        description: null,
        kind: 'question',
        asks: null,
        expiresAt: null,
      },
      changes: [],
    })
  })

  test('a review an agent asks to submit is a decision, not a question', () => {
    const outcome = outcomeOf({
      activity: 'needs_input',
      state: {},
      asked: [
        {
          approvalId: 'pr_review_1',
          title: 'Submit pull request review?',
          description: null,
          asks: null,
        },
      ],
    })

    expect(outcome).toMatchObject({
      state: 'blocked',
      question: { approvalId: 'pr_review_1', kind: 'submit-review' },
    })
  })

  test('a session waiting on nothing the run can name is blocked with no id to answer', () => {
    expect(outcomeOf({ activity: 'needs_input', state: {} })).toMatchObject({
      state: 'blocked',
      question: { approvalId: null, kind: 'question' },
    })
  })

  test('an open proposal blocks a session that is otherwise at rest or still in a tool call', () => {
    const state = {
      pendingPrPublish: { approvalId: 'pr_publish_1', title: 'Fix', status: 'awaiting_approval' },
    }

    expect(outcomeOf({ activity: 'idle', state }).state).toBe('blocked')
    expect(outcomeOf({ activity: 'working', state }).state).toBe('blocked')
  })

  test('a session that stopped on an error has failed', () => {
    expect(outcomeOf({ activity: 'error', state: { error: { message: 'boom' } } })).toEqual({
      state: 'failed',
      error: 'boom',
      changes: [],
    })
  })
})

const thread = (threadId: string, overrides: Partial<ThreadRecord>): ThreadRecord => ({
  threadId,
  kind: 'agent',
  definitionName: 'agent',
  definitionVersion: '1',
  parentThreadId: null,
  status: 'running',
  input: null,
  output: null,
  error: null,
  state: {},
  ...overrides,
})

describe('sessionOutcome', () => {
  test('a failed run whose root says nothing gives the error of the thread that failed under it', () => {
    const run = {
      ...emptyRunState('session'),
      status: 'failed' as const,
      rootThreadId: 'root',
      threads: {
        root: thread('root', { status: 'failed' }),
        turn: thread('turn', {
          parentThreadId: 'root',
          status: 'failed',
          error: 'This request requires more credits',
        }),
      },
    }

    expect(sessionOutcome(run)).toEqual({
      state: 'failed',
      error: 'This request requires more credits',
      changes: [],
    })
  })
})
