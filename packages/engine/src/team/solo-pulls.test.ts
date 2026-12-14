import { describe, expect, test } from 'bun:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { z } from 'zod'

import type { LlmAdapter, LlmCompleteArgs } from '@swirls/looms/agent'
import { decision } from '@swirls/looms/approval'
import { createLooms } from '@swirls/looms/runtime'

import { shuttleModules } from '../modules'
import { codingSession } from '../session/definitions'
import { fakeEnv } from '../testing/fake-env'
import { githubRepo } from '../testing/repos'
import { teams } from './conducted'

async function waitFor(predicate: () => Promise<boolean>, timeoutMs = 3_000) {
  const deadline = Date.now() + timeoutMs

  while (Date.now() < deadline) {
    if (await predicate()) {
      return
    }

    await sleep(20)
  }

  throw new Error('timed out waiting for condition')
}

const proposeCall = {
  id: 'call_propose',
  name: 'propose_pull_request',
  arguments: { title: 'Fix login', body: 'Fixes the redirect loop.', draft: true },
}

/** What the model was offered and told, one entry a call. */
interface Call {
  readonly agent: string
  readonly tools: readonly string[]
  readonly heard: string
}

/** An engineer that proposes a pull request on its first turn, then says how it went. */
function proposing(calls: Call[]): LlmAdapter {
  return {
    complete: (args: LlmCompleteArgs) => {
      calls.push({
        agent: args.agent.name,
        tools: args.tools.map((tool) => tool.name),
        heard: args.messages.map((message) => message.content).join('\n'),
      })

      return Promise.resolve(
        args.agent.name === 'engineer' && args.turn === 1
          ? {
              message: { role: 'assistant' as const, content: '', toolCalls: [proposeCall] },
              toolCalls: [proposeCall],
            }
          : { message: { role: 'assistant' as const, content: 'Done.' }, done: true },
      )
    },
  }
}

function soloSession(model: LlmAdapter) {
  return createLooms({
    modules: shuttleModules(
      { env: fakeEnv(), teams: [teams.solo()], ports: { llm: { resolve: () => model } } },
      'run_1',
    ),
  })
}

const LAUNCH = {
  goal: 'Fix login',
  lessons: [],
  playbookVersion: 0,
  repos: [githubRepo('larkspur', 'storefront')],
}

const Proposed = z.object({ approvalId: z.string() })
const Spawned = z.object({ childThreadId: z.string(), agent: z.string(), role: z.string() })

const ToolResult = z.object({
  toolCallId: z.string().optional(),
  error: z.string().nullable().optional(),
})

type Looms = ReturnType<typeof createLooms>

async function eventOf(looms: Looms, runId: string, type: string) {
  return (await looms.getEvents(runId)).find((event) => event.type === type)
}

async function engineerThread(looms: Looms, runId: string) {
  return (await looms.getEvents(runId))
    .filter((event) => event.type === 'shuttle.agent.spawned')
    .map((event) => Spawned.parse(event.payload))
    .find((spawned) => spawned.role === 'lead')?.childThreadId
}

/** The answer the engineer's `propose_pull_request` call got. */
async function proposeResult(looms: Looms, runId: string) {
  return (await looms.getEvents(runId)).find(
    (event) =>
      event.type === 'agent.tool.result' &&
      ToolResult.parse(event.payload).toolCallId === proposeCall.id,
  )
}

describe('an engineer with a linked repository', () => {
  test('proposes a pull request that waits for a person, and hears when it is approved', async () => {
    const calls: Call[] = []
    const looms = soloSession(proposing(calls))

    try {
      const { runId } = await looms.launch(codingSession, LAUNCH)

      await waitFor(async () => (await eventOf(looms, runId, 'shuttle.pr.proposed')) !== undefined)

      const proposal = await eventOf(looms, runId, 'shuttle.pr.proposed')
      const lead = await engineerThread(looms, runId)

      expect(calls[0]?.agent).toBe('engineer')
      expect(calls[0]?.tools).toContain('propose_pull_request')
      expect(lead).toBeDefined()
      // The proposal is the engineer's own: nobody stands between it and the gate.
      expect(proposal?.threadId).toBe(lead)

      // Nothing is published until a person decides.
      expect(await eventOf(looms, runId, 'shuttle.pr.published')).toBeUndefined()
      expect(await eventOf(looms, runId, 'shuttle.pr.publish_failed')).toBeUndefined()
      expect(await proposeResult(looms, runId)).toBeUndefined()

      await looms.signal(runId, [
        decision({
          approvalId: Proposed.parse(proposal?.payload).approvalId,
          choice: {
            actionId: 'draft',
            outcome: 'approve',
            payload: { title: 'Fix login', body: 'Fixes the redirect loop.', draft: true },
          },
        }),
      ])

      await waitFor(async () => (await proposeResult(looms, runId)) !== undefined)

      // No sandbox is bound here, so publishing fails fast: reaching it shows the approval
      // started the publish, and the engineer is told how it went.
      expect((await eventOf(looms, runId, 'shuttle.pr.publish_failed'))?.payload).toMatchObject({
        error: 'Sandbox is not bound for this session',
      })

      expect((await proposeResult(looms, runId))?.threadId).toBe(lead)

      expect(ToolResult.parse((await proposeResult(looms, runId))?.payload).error).toBe(
        'Sandbox is not bound for this session',
      )

      await waitFor(() =>
        Promise.resolve(calls.filter((call) => call.agent === 'engineer').length > 1),
      )

      expect(calls.findLast((call) => call.agent === 'engineer')?.heard).toContain(
        'Sandbox is not bound for this session',
      )
    } finally {
      await looms.stop()
    }
  })

  test('is told when a person discards the proposal', async () => {
    const looms = soloSession(proposing([]))

    try {
      const { runId } = await looms.launch(codingSession, LAUNCH)

      await waitFor(async () => (await eventOf(looms, runId, 'shuttle.pr.proposed')) !== undefined)

      const proposal = await eventOf(looms, runId, 'shuttle.pr.proposed')
      const { approvalId } = Proposed.parse(proposal?.payload)

      await looms.signal(runId, [
        decision({ approvalId, choice: { actionId: 'discard', outcome: 'reject' } }),
      ])

      await waitFor(async () => (await proposeResult(looms, runId)) !== undefined)

      expect((await proposeResult(looms, runId))?.payload).toMatchObject({
        result: { approvalId },
        error: null,
      })

      expect(await eventOf(looms, runId, 'shuttle.pr.published')).toBeUndefined()
    } finally {
      await looms.stop()
    }
  })
})

describe('an engineer with no linked repository', () => {
  test('holds no pull request tool', async () => {
    const calls: Call[] = []
    const looms = soloSession(proposing(calls))

    try {
      const { runId } = await looms.launch(codingSession, { ...LAUNCH, repos: [] })

      await waitFor(() => Promise.resolve(calls.some((call) => call.agent === 'engineer')))

      expect(calls.find((call) => call.agent === 'engineer')?.tools).not.toContain(
        'propose_pull_request',
      )

      expect(await eventOf(looms, runId, 'shuttle.pr.proposed')).toBeUndefined()
    } finally {
      await looms.stop()
    }
  })
})
