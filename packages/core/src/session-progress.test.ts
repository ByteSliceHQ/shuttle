import { describe, expect, test } from 'bun:test'

import type { ActivityEvent } from './session-activity'
import {
  advancePlan,
  decodeSessionOutcome,
  decodeSessionProgress,
  describePlan,
  initialSessionProgress,
  initialSessionProgressState,
  PLAN_LIMITS,
  type PlanItem,
  planProblem,
  emptyPlanRecord,
  reduceSessionProgress,
  sessionProgressChanges,
  type SessionProgressState,
  writePlan,
} from './session-progress'

const SESSION = 'thr_session'
const LEAD = 'thr_lead'

function fold(events: readonly ActivityEvent[], from = initialSessionProgressState) {
  return events.reduce<SessionProgressState>(reduceSessionProgress, from)
}

function sessionStarted(seq: number): ActivityEvent[] {
  return [
    {
      seq,
      type: 'runtime.run.started',
      payload: {
        rootThreadId: SESSION,
        kind: 'shuttle-session',
        definitionName: 'coding',
        definitionVersion: '1',
        input: null,
      },
    },
    {
      seq: seq + 1,
      type: 'runtime.thread.started',
      threadId: SESSION,
      payload: {
        threadId: SESSION,
        kind: 'shuttle-session',
        definitionName: 'coding',
        definitionVersion: '1',
        input: {
          goal: 'Add a settings page',
          repos: [
            {
              id: 'r1',
              dir: 'shop',
              label: 'acme/shop',
              defaultBranch: 'main',
              private: true,
              origin: {
                kind: 'github',
                owner: 'acme',
                name: 'shop',
                repositoryId: '42',
                installationId: 42,
              },
              store: null,
              hostRef: null,
            },
          ],
        },
        parentThreadId: null,
      },
    },
  ]
}

function leadStarted(seq: number): ActivityEvent[] {
  return [
    {
      seq,
      type: 'shuttle.agent.spawned',
      threadId: SESSION,
      payload: { childThreadId: LEAD, agent: 'lead', role: 'lead' },
    },
    {
      seq: seq + 1,
      type: 'runtime.thread.started',
      threadId: LEAD,
      payload: {
        threadId: LEAD,
        kind: 'agent',
        definitionName: 'lead',
        definitionVersion: '1',
        input: 'Start.',
        parentThreadId: SESSION,
      },
    },
  ]
}

function planUpdated(seq: number, revision: number, items: readonly PlanItem[]): ActivityEvent {
  return {
    seq,
    type: 'shuttle.plan.updated',
    payload: { items, by: LEAD, source: 'agent', revision },
  }
}

function published(seq: number, headSha: string, draft: boolean): ActivityEvent {
  return {
    seq,
    type: 'shuttle.pr.published',
    threadId: SESSION,
    payload: {
      approvalId: 'pr_publish_1',
      pulls: [{ fullName: 'acme/shop', number: 12, url: 'https://example.test/12', draft }],
      repo: 'r1',
      layers: [
        {
          layer: 1,
          branch: 'shuttle/settings',
          parentBranch: 'main',
          review: { kind: 'pull_request', number: 12, url: 'https://example.test/12', draft },
          remoteSha: headSha,
          publishedTree: 'tree',
          baseSha: 'base',
        },
      ],
    },
  }
}

const todo: PlanItem = { id: 'page', title: 'Build the page', status: 'pending' }
const doing: PlanItem = { ...todo, status: 'in_progress' }

describe('advancePlan', () => {
  const hosted = advancePlan(emptyPlanRecord, {
    source: 'host',
    items: [
      { id: 'design', title: 'Agree the design', status: 'pending' },
      { id: 'build', title: 'Build it', status: 'pending' },
      { id: 'ship', title: 'Open a pull request', status: 'pending' },
    ],
  })

  test("the host's list is the plan, and its items are the host's", () => {
    expect(hosted.revision).toBe(1)
    expect(hosted.seeded).toEqual(['design', 'build', 'ship'])
    expect(hosted.items.map((item) => item.id)).toEqual(['design', 'build', 'ship'])
  })

  test("an agent moves the host's items along but cannot rename them", () => {
    const next = advancePlan(hosted, {
      source: 'agent',
      items: [
        { id: 'design', title: 'Something else', status: 'completed', detail: 'Agreed.' },
        { id: 'build', title: 'Build it', status: 'in_progress' },
        { id: 'ship', title: 'Open a pull request', status: 'pending' },
      ],
    })

    expect(next.revision).toBe(2)

    expect(next.items[0]).toEqual({
      id: 'design',
      title: 'Agree the design',
      status: 'completed',
      detail: 'Agreed.',
    })

    expect(next.items[1]?.status).toBe('in_progress')
  })

  test("an item of the host's that an agent left out is put back where it was", () => {
    const next = advancePlan(hosted, {
      source: 'agent',
      items: [
        { id: 'tests', title: 'Write the tests', status: 'pending' },
        { id: 'design', title: 'Agree the design', status: 'completed' },
        { id: 'ship', title: 'Open a pull request', status: 'pending' },
      ],
    })

    expect(next.items.map((item) => item.id)).toEqual(['tests', 'design', 'build', 'ship'])
    expect(next.items[2]).toEqual({ id: 'build', title: 'Build it', status: 'pending' })
    expect(next.seeded).toEqual(hosted.seeded)
  })

  test("an agent's list with none of the host's items keeps them all, first", () => {
    const next = advancePlan(hosted, {
      source: 'agent',
      items: [{ id: 'tests', title: 'Write the tests', status: 'in_progress' }],
    })

    expect(next.items.map((item) => item.id)).toEqual(['design', 'build', 'ship', 'tests'])
  })

  test("an agent removes and renames items of its own, and the host's next list replaces all", () => {
    const withOwn = advancePlan(hosted, {
      source: 'agent',
      items: [...hosted.items, { id: 'tests', title: 'Write the tests', status: 'pending' }],
    })

    const without = advancePlan(withOwn, { source: 'agent', items: hosted.items })

    expect(without.items.map((item) => item.id)).toEqual(['design', 'build', 'ship'])

    const replaced = advancePlan(without, {
      source: 'host',
      items: [{ id: 'ship', title: 'Ship it', status: 'pending' }],
    })

    expect(replaced.revision).toBe(4)
    expect(replaced.items).toEqual([{ id: 'ship', title: 'Ship it', status: 'pending' }])
    expect(replaced.seeded).toEqual(['ship'])
  })
})

describe('planProblem', () => {
  test('accepts a plan and refuses what cannot be one', () => {
    expect(planProblem([todo])).toBeNull()
    expect(planProblem([todo, doing])).toContain('Two items')
    expect(planProblem([{ ...todo, id: 'not an id' }])).toContain('not an item id')
    expect(planProblem([{ ...todo, title: '  ' }])).toContain('title')
    expect(planProblem([{ ...todo, detail: 'x'.repeat(1_001) }])).toContain('detail')

    expect(
      planProblem(Array.from({ length: 51 }, (_, index) => ({ ...todo, id: `item-${index}` }))),
    ).toContain('at most 50')
  })
})

describe('reduceSessionProgress', () => {
  test('starts as a schema-valid snapshot at version 1', () => {
    expect(initialSessionProgress.version).toBe(1)
    expect(decodeSessionProgress(initialSessionProgress)).toEqual(initialSessionProgress)
    expect(decodeSessionProgress({ ...initialSessionProgress, version: 2 })).toBeUndefined()
  })

  test('follows activity and the agents the session started', () => {
    const state = fold([...sessionStarted(1), ...leadStarted(3)])

    expect(state.progress.activity).toBe('working')

    expect(state.progress.agents).toEqual([
      { threadId: LEAD, name: 'lead', role: 'lead', state: 'working' },
    ])

    const ended = fold(
      [
        {
          seq: 5,
          type: 'runtime.thread.completed',
          threadId: LEAD,
          payload: { threadId: LEAD, output: null },
        },
      ],
      state,
    )

    expect(ended.progress.agents[0]?.state).toBe('completed')
  })

  test('keeps the plan with the highest revision, whatever order updates arrive in', () => {
    const first = fold([...sessionStarted(1), planUpdated(3, 2, [doing])])

    expect(first.progress.plan).toEqual({ revision: 2, items: [doing], source: 'agent' })

    // The same update again, and one that lost a race to it, change nothing at all.
    expect(reduceSessionProgress(first, planUpdated(4, 2, [doing]))).toBe(first)
    expect(reduceSessionProgress(first, planUpdated(5, 1, [todo]))).toBe(first)

    const next = reduceSessionProgress(first, planUpdated(6, 3, [{ ...todo, status: 'completed' }]))

    expect(next.progress.plan.items[0]?.status).toBe('completed')
    expect(sessionProgressChanges(first.progress, next.progress)).toEqual(['plan'])
  })

  test('lists each page once, the latest opened last', () => {
    const state = fold([
      ...sessionStarted(1),
      { seq: 3, type: 'shuttle.preview.opened', payload: { port: 5173, by: LEAD } },
      { seq: 4, type: 'shuttle.preview.opened', payload: { file: 'shop/mock.html', by: LEAD } },
      {
        seq: 5,
        type: 'shuttle.preview.opened',
        payload: { port: 5173, path: '/settings', by: LEAD },
      },
      { seq: 6, type: 'shuttle.preview.opened', payload: { port: 5173, by: LEAD } },
    ])

    expect(state.progress.previews).toEqual([
      { target: { file: 'shop/mock.html' }, by: LEAD, seq: 4 },
      { target: { port: 5173, path: '/settings' }, by: LEAD, seq: 5 },
      { target: { port: 5173 }, by: LEAD, seq: 6 },
    ])
  })

  test('shows the question an agent asked until it is answered', () => {
    const asks = {
      questions: [
        {
          header: 'Database',
          question: 'Which database?',
          options: [
            { label: 'Postgres', description: 'What the app uses.' },
            { label: 'SQLite', description: 'One file.' },
          ],
          multiSelect: false,
        },
      ],
    }

    const asked = fold([
      ...sessionStarted(1),
      ...leadStarted(3),
      {
        seq: 5,
        type: 'approval.requested',
        threadId: LEAD,
        payload: {
          approvalId: 'apr_1',
          title: 'Which database?',
          actions: [{ id: 'answer', label: 'Answer', outcome: 'approve' }],
          schema: { type: 'object', 'x-shuttle-ask-user': asks },
        },
      },
    ])

    expect(asked.progress.activity).toBe('needs_input')

    expect(asked.progress.question).toEqual({
      approvalId: 'apr_1',
      title: 'Which database?',
      description: null,
      kind: 'question',
      asks,
      expiresAt: null,
    })

    const answered = reduceSessionProgress(asked, {
      seq: 6,
      type: 'approval.decided',
      threadId: LEAD,
      payload: { approvalId: 'apr_1', actionId: 'answer', outcome: 'approve' },
    })

    expect(answered.progress.question).toBeNull()
    expect(sessionProgressChanges(asked.progress, answered.progress)).toContain('question')
  })

  test('puts a pull request proposal before other questions, with when it expires', () => {
    const state = fold([
      ...sessionStarted(1),
      ...leadStarted(3),
      {
        seq: 5,
        type: 'approval.requested',
        threadId: LEAD,
        payload: { approvalId: 'apr_1', title: 'Which database?', actions: [] },
      },
      {
        seq: 6,
        type: 'approval.requested',
        threadId: SESSION,
        payload: {
          approvalId: 'pr_publish_1',
          title: 'Open a pull request?',
          description: 'Add a settings page',
          actions: [],
        },
      },
      {
        seq: 7,
        type: 'shuttle.pr.proposed',
        threadId: SESSION,
        payload: {
          approvalId: 'pr_publish_1',
          title: 'Add a settings page',
          body: '',
          draft: true,
          repos: ['r1'],
          expiresAt: 1_000,
        },
      },
    ])

    expect(state.progress.question).toEqual({
      approvalId: 'pr_publish_1',
      title: 'Open a pull request?',
      description: 'Add a settings page',
      kind: 'publish-pull-request',
      asks: null,
      expiresAt: 1_000,
    })
  })

  test('records what a publish opened, and replaces a stack published again', () => {
    const first = fold([...sessionStarted(1), published(3, 'head1', true)])

    expect(first.progress.pullRequests).toEqual([
      {
        repo: 'r1',
        fullName: 'acme/shop',
        number: 12,
        url: 'https://example.test/12',
        draft: true,
      },
    ])

    expect(first.progress.changes).toEqual([
      {
        repo: 'r1',
        dir: 'shop',
        branch: 'shuttle/settings',
        baseSha: 'base',
        headSha: 'head1',
        review: { kind: 'pull_request', number: 12, url: 'https://example.test/12', draft: true },
        stack: null,
        layer: 1,
      },
    ])

    const again = reduceSessionProgress(first, published(4, 'head2', false))

    expect(again.progress.pullRequests).toHaveLength(1)
    expect(again.progress.pullRequests[0]?.draft).toBe(false)
    expect(again.progress.changes).toHaveLength(1)
    expect(again.progress.changes[0]?.headSha).toBe('head2')

    expect(sessionProgressChanges(first.progress, again.progress)).toEqual([
      'pullRequests',
      'changes',
    ])
  })

  test('keeps the snapshot, and each part of it, until what it says changes', () => {
    const state = fold([...sessionStarted(1), ...leadStarted(3), planUpdated(5, 1, [todo])])

    const next = reduceSessionProgress(state, {
      seq: 6,
      type: 'shuttle.preview.opened',
      payload: { port: 3000, by: LEAD },
    })

    expect(next.progress).not.toBe(state.progress)
    expect(next.progress.plan).toBe(state.progress.plan)
    expect(next.progress.agents).toBe(state.progress.agents)
    expect(sessionProgressChanges(state.progress, next.progress)).toEqual(['previews'])
    expect(sessionProgressChanges(state.progress, state.progress)).toEqual([])
  })
})

describe('SessionOutcomeSchema', () => {
  test('reads each state of an outcome and refuses anything else', () => {
    expect(decodeSessionOutcome({ state: 'working' })).toEqual({ state: 'working' })

    expect(decodeSessionOutcome({ state: 'completed', changes: [] })).toEqual({
      state: 'completed',
      changes: [],
    })

    expect(decodeSessionOutcome({ state: 'failed', error: null, changes: [] })).toBeDefined()
    expect(decodeSessionOutcome({ state: 'blocked', changes: [] })).toBeUndefined()
    expect(decodeSessionOutcome({ state: 'done' })).toBeUndefined()
  })
})

function steps(count: number, prefix: string): PlanItem[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${index}`,
    title: `Step ${index}`,
    status: 'pending' as const,
  }))
}

describe('writePlan', () => {
  const seeded = advancePlan(emptyPlanRecord, { source: 'host', items: steps(40, 'host') })

  test('refuses a list that breaks a rule, and leaves the plan as it was', () => {
    const written = writePlan(seeded, { source: 'agent', items: [todo, todo] })

    expect(written).toEqual({ ok: false, problem: 'Two items have the id "page".' })
  })

  test("counts the host's steps an agent left out, which stay, against the limit", () => {
    // Fifty of the agent's own is within the limit as a list, and past it once laid over forty.
    const written = writePlan(seeded, { source: 'agent', items: steps(50, 'own') })

    expect(written.ok).toBe(false)
    expect(written.ok ? '' : written.problem).toContain('at most 50 items')
    expect(written.ok ? '' : written.problem).toContain('would hold 90')
    expect(written.ok ? '' : written.problem).toContain('40 of the steps the session was given')
  })

  test('takes a list that fills the plan exactly', () => {
    const written = writePlan(seeded, {
      source: 'agent',
      items: [...seeded.items, ...steps(PLAN_LIMITS.items - 40, 'own')],
    })

    expect(written.ok && written.record.items).toHaveLength(PLAN_LIMITS.items)
    expect(written.ok && written.record.revision).toBe(2)
  })

  test("the host's own list is held to the limit as it is written", () => {
    expect(writePlan(seeded, { source: 'host', items: steps(51, 'new') }).ok).toBe(false)
    expect(writePlan(seeded, { source: 'host', items: steps(50, 'new') }).ok).toBe(true)
  })

  test('tells an agent a plan with each id, how far it has got and its title', () => {
    expect(
      describePlan([doing, { id: 'ship', title: 'Open a pull request', status: 'pending' }]),
    ).toBe('- page (in_progress): Build the page\n- ship (pending): Open a pull request')
  })
})
