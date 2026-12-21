import { expect, test } from 'bun:test'

import { typeIds } from '@swirls/looms/core'

import { agentRestriction, readAgentPolicy } from '../session/agent-policy'
import { fakeEnv } from '../testing/fake-env'
import { createReviewerAgent } from './reviewer'
import { createWorkerAgent } from './worker'

const env = fakeEnv()
const worker = createWorkerAgent(env, 'run_one')

const context = {
  runId: 'run_one',
  threadId: 'thr_w',
  turn: 1,
  ids: typeIds,
  attributes: {},
  secrets: {},
}

const limited = { mode: 'build', workerTurns: 5 } as const

test('only build workers have write, command and share tools at execution', async () => {
  for (const mode of ['plan', 'review', 'build'] as const) {
    const input = { text: 'Investigate', mode }
    const resolved = await worker.resolveTools?.({ ...context, input })
    const names = [...(worker.tools ?? []), ...(resolved ?? [])].map((tool) => tool.name)

    if (mode === 'build') {
      expect(names).toContain('write_file')
      expect(names).toContain('bash')
    } else {
      expect(names).toEqual(['read_file', 'grep', 'git_diff', 'inspect_browser'])
    }
  }
})

test('a PR review cannot dispatch a writable investigator', () => {
  const tool = createReviewerAgent(env, 'run_one').tools?.find((item) => item.name === 'delegate')

  expect(
    tool && 'mapInput' in tool && tool.mapInput?.({ text: 'look', mode: 'build' }),
  ).toMatchObject({ mode: 'review' })
})

test('vendor execution cannot bypass protected tasks or a per-worker turn limit', () => {
  expect(agentRestriction(limited, 'codex', { mode: 'review' }, 1, true)).toContain('read-only')
  expect(agentRestriction(limited, 'worker', { mode: 'plan' }, 1, true)).toContain('read-only')
  expect(agentRestriction(limited, 'worker', {}, 6, false)).toContain('5')
  expect(agentRestriction(limited, 'worker', {}, 5, false)).toBeNull()
  expect(agentRestriction(limited, 'engineer', {}, 6, false)).toBeNull()

  expect(agentRestriction({ ...limited, mode: 'review' }, 'engineer', {}, 1, true)).toContain(
    'read-only',
  )
})

test('a policy absent on older sessions defaults to build without increasing existing limits', async () => {
  expect(await readAgentPolicy(undefined)).toEqual({ mode: 'build', workerTurns: null })
})
