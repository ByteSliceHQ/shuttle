import { expect, test } from 'bun:test'

import { typeIds } from '@swirls/looms/core'

import { agentRestriction, readAgentPolicy } from '../session/agent-policy'
import { DEFAULT_TEAM } from '../team'
import { fakeEnv } from '../testing/fake-env'
import { createConductorAgent, delegateTools } from './conductor'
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
  const [delegate] = delegateTools(DEFAULT_TEAM, { worker })

  for (const mode of ['plan', 'review', 'build'] as const) {
    const input = { text: 'Investigate', mode }
    const mapped = delegate?.mapInput?.(input)
    expect(mapped).toMatchObject({ mode })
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

test('a protected session has no publish, share or delegation tools even when it has repos', async () => {
  const storage = { get: async () => ({ mode: 'plan', workerTurns: null }) }
  // SAFETY: Only the policy is read when the conductor may not delegate.
  const conductor = createConductorAgent(env, 'run_one', storage as never)

  const tools = await conductor.resolveTools?.({
    ...context,
    input: { text: 'go', repos: ['org/app'] },
  })

  expect([...(conductor.tools ?? []), ...(tools ?? [])].map((tool) => tool.name)).toEqual([
    'ask_user',
    'read_file',
    'grep',
    'git_diff',
    'inspect_browser',
  ])
})

test('vendor execution cannot bypass protected tasks or a per-worker turn limit', () => {
  expect(agentRestriction(limited, 'codex', { mode: 'review' }, 1, true)).toContain('read-only')
  expect(agentRestriction(limited, 'worker', { mode: 'plan' }, 1, true)).toContain('read-only')
  expect(agentRestriction(limited, 'worker', {}, 6, false)).toContain('5')
  expect(agentRestriction(limited, 'worker', {}, 5, false)).toBeNull()
  expect(agentRestriction(limited, 'conductor', {}, 6, false)).toBeNull()

  expect(agentRestriction({ ...limited, mode: 'review' }, 'conductor', {}, 1, true)).toContain(
    'read-only',
  )
})

test('a policy absent on older sessions defaults to build without increasing existing limits', async () => {
  expect(await readAgentPolicy(undefined)).toEqual({ mode: 'build', workerTurns: null })
})
