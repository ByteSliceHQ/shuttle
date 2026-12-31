import { describe, expect, test } from 'bun:test'

import { githubRepo } from '../testing/repos'
import {
  buildLeadInput,
  initialLead,
  markLeadDown,
  markLeadLive,
  queueForLead,
  shouldSpawnLead,
} from './lead'

describe('lead state', () => {
  test('starts ready to spawn and becomes live on spawn', () => {
    const starting = initialLead()
    expect(shouldSpawnLead(starting)).toBe(true)

    const live = markLeadLive(starting, 'thr_c')
    expect(live).toEqual({ status: 'live', threadId: 'thr_c', generation: 0 })
    expect(shouldSpawnLead(live)).toBe(false)
  })

  test('markLeadDown is idempotent for a second delivery of the same failure', () => {
    const live = markLeadLive(initialLead(), 'thr_c')
    const first = markLeadDown(live, 'thr_c', 'failed')
    const second = markLeadDown(first, 'thr_c', 'failed')

    expect(first).toEqual({
      status: 'down',
      generation: 1,
      reason: 'failed',
      queued: [],
    })

    expect(second).toBe(first)
    expect(shouldSpawnLead(first)).toBe(false)
  })

  test('ignores terminal events for a different thread while live', () => {
    const live = markLeadLive(initialLead(), 'thr_c')
    expect(markLeadDown(live, 'thr_other', 'failed')).toBe(live)
  })

  test('queues work while down and then wants a spawn', () => {
    const down = markLeadDown(markLeadLive(initialLead(), 'thr_c'), 'thr_c', 'failed')

    const queued = queueForLead(down, { messageId: 'm1', text: 'add dark mode' })

    expect(shouldSpawnLead(queued)).toBe(true)

    const prompt = buildLeadInput({
      runId: 'session_1',
      goal: 'Build a todo app',
      said: ['use zod', 'add dark mode'],
      repoUrl: null,
      repos: [],
      lessons: [],
      playbookVersion: 0,
      leadState: queued,
      lead: 'engineer',
      reviews: false,
    })

    expect(prompt).toContain('Previous engineer ended (failed)')
    expect(prompt).toContain('cannot open pull requests')
    // What was asked of the lead before is said once; what is still queued for it, once more.
    expect(prompt).toContain('What people sent the work since the goal, oldest first:\n- use zod')
    expect(prompt).toContain('Queued user messages:\n- add dark mode')
    expect(prompt.split('add dark mode')).toHaveLength(2)
  })

  test("names the steps the session's host gave it, with the ids they are moved along under", () => {
    const told = {
      runId: 'session_1',
      goal: 'Build a todo app',
      said: [],
      repoUrl: null,
      repos: [],
      lessons: [],
      playbookVersion: 0,
      leadState: initialLead(),
      lead: 'engineer',
      reviews: false,
    }

    const prompt = buildLeadInput({
      ...told,
      givenPlan: [
        { id: 'design', title: 'Agree the design', status: 'completed' },
        { id: 'build', title: 'Build the page', status: 'pending' },
      ],
    })

    expect(prompt).toContain(
      '[Plan from the host] Whoever runs this session gave it these steps (id, status, title).',
    )

    expect(prompt).toContain(
      '- design (completed): Agree the design\n- build (pending): Build the page',
    )
    // A session whose host gave it no steps says nothing of a plan.

    expect(buildLeadInput(told)).not.toContain('Plan from the host')
    expect(buildLeadInput({ ...told, givenPlan: [] })).not.toContain('Plan from the host')
  })

  test('points the lead at session worktrees, not the shared clones', () => {
    const prompt = buildLeadInput({
      runId: 'session_1',
      goal: 'Add docs',
      said: [],
      repoUrl: null,
      repos: [githubRepo('acme', 'glue')],
      lessons: [],
      playbookVersion: 0,
      leadState: initialLead(),
      lead: 'engineer',
      reviews: false,
    })

    expect(prompt).toContain('acme/glue: /workspace/.wt/session_1/glue')
    expect(prompt).not.toContain('/workspace/repos/')
  })
})
