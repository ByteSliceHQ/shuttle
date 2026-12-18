import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'

import { proveTask } from './prove'
import { loadTasks, type Task } from './task'

const hard = await loadTasks(join(import.meta.dir, 'tasks-hard'))

const sum: Task = {
  id: 'sum',
  goal: 'Make total.sh add.',
  timeLimitMs: 60_000,
  messages: [],
  whenAsked: null,
  checks: [{ run: 'test "$(bash total.sh 2 3)" = 5', name: 'it adds' }, { changed: 'total.sh' }],
  folder: null,
  files: { 'total.sh': 'echo 0\n' },
  hidden: {},
  solution: { 'total.sh': 'echo $(($1 + $2))\n' },
}

describe('a task is proved by its solution', () => {
  test('and is sound when the checks fail before it and pass after it', async () => {
    expect(await proveTask(sum)).toEqual([])
  })

  test('and is not when its checks pass with nothing done', async () => {
    const trivial = { ...sum, checks: [{ run: 'test -f total.sh' }] }

    expect(await proveTask(trivial)).toEqual(['every check passes before any work is done'])
  })

  test('and is not when its solution does not pass them', async () => {
    const wrong = { ...sum, solution: { 'total.sh': 'echo $(($1 * $2))\n' } }

    expect(await proveTask(wrong)).toEqual(['"it adds" fails with the solution in place'])
  })

  test('and cannot be without one', async () => {
    expect(await proveTask({ ...sum, solution: {} })).toEqual([
      'it has no solution to prove it with',
    ])
  })
})

describe('the hard tasks that ship', () => {
  test('cover what the short ones do not', () => {
    expect(hard.map((task) => task.id)).toEqual([
      'bug-across-layers',
      'callbacks-to-promises',
      'corrections-pile-up',
      'detailed-spec',
      'investigate-no-edit',
      'query-engine',
      'question-while-building',
      'schedule-zones',
      'spec-edge-cases',
      'support-queue',
      'three-features',
    ])

    for (const task of hard) {
      expect(task.timeLimitMs).toBeLessThanOrEqual(30 * 60_000)
      expect(task.folder).toBeNull()
    }
  })

  // A question is judged on the answer alone, so there is no solution to lay over its files.
  const judgedOnFiles = hard.filter((task) => task.id !== 'investigate-no-edit')

  test.each(judgedOnFiles.map((task) => [task.id, task] as const))(
    '%s fails as it starts and passes with its solution',
    async (_id, task) => {
      expect(await proveTask(task)).toEqual([])
    },
    60_000,
  )
})
