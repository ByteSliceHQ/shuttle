import { describe, expect, test } from 'bun:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { z } from 'zod'

import { LlmCallError, type LlmAdapter, type LlmCompleteArgs } from '@swirls/looms/agent'
import { createLooms } from '@swirls/looms/runtime'

import { shuttleModules } from '../modules'
import { codingSession } from '../session/definitions'
import { MAX_HELPERS } from '../session/helpers'
import { routing, say } from '../session/module'
import { stopRequested } from '../session/signals'
import { fakeEnv } from '../testing/fake-env'
import {
  deriveSessionActivity,
  initialSessionActivityState,
  reduceSessionActivity,
} from '../workspace/activity-state'
import { defineShuttleAgent } from './agent'
import { teams } from './conducted'
import { defineTeam, type ShuttleTeam } from './team'

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 3_000) {
  const deadline = Date.now() + timeoutMs

  while (Date.now() < deadline) {
    if (await predicate()) {
      return
    }

    await sleep(20)
  }

  throw new Error('timed out waiting for condition')
}

/** One call of the model, as the test's stand-in for it saw it. */
interface Call {
  readonly agent: string
  readonly turn: number
  readonly tools: readonly string[]
  /** Everything in the conversation so far, tool results included. */
  readonly heard: string
  /** What each of its tool calls was answered with, by call. */
  readonly answers: Readonly<Record<string, string>>
}

function callOf(args: LlmCompleteArgs): Call {
  const answers = new Map<string, string>()

  for (const message of args.messages) {
    if (message.role === 'tool' && message.toolCallId !== undefined) {
      answers.set(message.toolCallId, message.content)
    }
  }

  return {
    agent: args.agent.name,
    turn: args.turn,
    tools: args.tools.map((tool) => tool.name),
    heard: args.messages.map((message) => message.content).join('\n'),
    answers: Object.fromEntries(answers),
  }
}

function reply(content: string) {
  return { message: { role: 'assistant' as const, content }, done: true }
}

interface ToolCall {
  readonly id: string
  readonly name: string
  readonly arguments: { readonly [key: string]: string | boolean }
}

function calling(toolCalls: ToolCall[]) {
  return { message: { role: 'assistant' as const, content: '', toolCalls }, toolCalls }
}

function recruit(id: string, task: string): ToolCall {
  return { id, name: 'recruit', arguments: { task } }
}

/** Holds whoever waits on it until the test opens it. Open, it holds nobody. */
function gate() {
  let open = false
  const waiting: (() => void)[] = []

  return {
    wait: () =>
      open
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            waiting.push(resolve)
          }),
    open: () => {
      open = true

      for (const resolve of waiting.splice(0)) {
        resolve()
      }
    },
  }
}

type Answer = ReturnType<typeof reply> | ReturnType<typeof calling>

/** A model each agent of which does what the test scripted for it. */
function modelOf(
  calls: Call[],
  scripts: Readonly<Record<string, (call: Call) => Answer | null | Promise<Answer | null>>>,
): LlmAdapter {
  return {
    complete: async (args) => {
      const call = callOf(args)

      calls.push(call)

      return (await scripts[call.agent]?.(call)) ?? reply('Done')
    },
  }
}

function sessionWith(model: LlmAdapter, offered: readonly ShuttleTeam[] = [teams.solo()]) {
  return createLooms({
    modules: shuttleModules(
      { env: fakeEnv(), teams: [...offered], ports: { llm: { resolve: () => model } } },
      'run_1',
    ),
  })
}

const LAUNCH = { goal: 'How many tests are there?', lessons: [], playbookVersion: 0 }

const Spawned = z.object({
  childThreadId: z.string(),
  agent: z.string(),
  role: z.string(),
  toolCallId: z.string().optional(),
  recruiter: z.string().optional(),
  output: z.object({ status: z.string(), thread: z.string() }).optional(),
})

const Reported = z.object({
  childThreadId: z.string(),
  recruiter: z.string(),
  agent: z.string(),
  toolCallId: z.string(),
  status: z.string(),
  messageId: z.string(),
  lead: z.boolean().optional(),
})

const Refused = z.object({ toolCallId: z.string(), agent: z.string(), error: z.string() })

const Steered = z.object({
  interrupt: z.boolean().optional(),
  messageId: z.string().optional(),
  message: z.object({ content: z.string() }),
})

const Replied = z.object({ status: z.string(), replyTo: z.string().optional() })

type Looms = ReturnType<typeof createLooms>

/** The payloads of one type of event on a run, read with `schema`. */
async function payloadsOf<T>(looms: Looms, runId: string, type: string, schema: z.ZodType<T>) {
  return (await looms.getEvents(runId))
    .filter((event) => event.type === type)
    .map((event) => schema.parse(event.payload))
}

async function typesOf(looms: Looms, runId: string) {
  return (await looms.getEvents(runId)).map((event) => event.type)
}

/** Whether the session reads as working, from everything on its log. */
async function activityOf(looms: Looms, runId: string) {
  const events = await looms.getEvents(runId)

  return deriveSessionActivity(
    events.reduce(
      (state, event) =>
        reduceSessionActivity(state, {
          seq: event.seq,
          type: event.type,
          payload: event.payload,
          threadId: event.threadId,
          effectId: event.effectId,
          id: event.id,
        }),
      initialSessionActivityState,
    ),
  )
}

/** The threads of a run that ended, by how. */
async function endedIn(looms: Looms, runId: string, type: string) {
  return (await looms.getEvents(runId))
    .filter((event) => event.type === type)
    .map((event) => event.threadId)
}

describe('an engineer that recruits a helper', () => {
  test('is answered at once, reads a message while the helper works, and is woken by its report', async () => {
    const calls: Call[] = []
    const helping = gate()

    const model = modelOf(calls, {
      engineer: (call) =>
        call.turn === 1 ? calling([recruit('call_count', 'Count the tests\nAll of them')]) : null,
      'engineer-helper': async () => {
        await helping.wait()

        return reply('Seven tests')
      },
    })

    const looms = sessionWith(model)
    const engineer = () => calls.filter((call) => call.agent === 'engineer')

    try {
      const { runId } = await looms.launch(codingSession, LAUNCH)

      // The call is answered while the helper has not said a word: the engineer goes on.
      await waitFor(() => engineer().length === 2)

      const [helper] = (await payloadsOf(looms, runId, 'shuttle.agent.spawned', Spawned)).filter(
        (spawned) => spawned.role === 'helper',
      )

      if (helper === undefined) {
        throw new Error('expected a helper')
      }

      const lead = helper.recruiter

      expect(helper).toMatchObject({ agent: 'engineer-helper', toolCallId: 'call_count' })
      expect(helper.output).toMatchObject({ status: 'started', thread: helper.childThreadId })

      const answer = engineer()[1]?.answers.call_count ?? ''

      expect(answer).toContain('"status":"started"')
      expect(answer).toContain(helper.childThreadId)
      expect(answer).toContain('[Report from')

      // Its turn ends with the helper still at work, and the session still reads as working.
      await waitFor(async () =>
        (await payloadsOf(looms, runId, 'shuttle.agent.replied', Replied)).some(
          (replied) => replied.status === 'answered',
        ),
      )

      expect(await endedIn(looms, runId, 'runtime.thread.completed')).not.toContain(
        helper.childThreadId,
      )

      expect(await activityOf(looms, runId)).toBe('working')

      // A message sent meanwhile reaches the engineer before the helper is done. Not awaited:
      // the signal joins the wake that is waiting on the helper's turn.
      void looms
        .signal(runId, [say({ messageId: 'm1', text: 'only the unit tests' })])
        .catch(() => undefined)

      await waitFor(() => engineer().some((call) => call.heard.includes('only the unit tests')))

      expect(await endedIn(looms, runId, 'runtime.thread.completed')).not.toContain(
        helper.childThreadId,
      )

      helping.open()

      // The report wakes an engineer whose turn had ended.
      await waitFor(() => engineer().some((call) => call.heard.includes('Seven tests')))

      const heard = engineer().at(-1)?.heard ?? ''

      expect(heard).toContain(
        '[Report from Engineer helper: finished]\nIts task: Count the tests\n\nSeven tests',
      )

      const [reported] = await payloadsOf(looms, runId, 'shuttle.helper.reported', Reported)

      expect(reported).toEqual({
        childThreadId: helper.childThreadId,
        recruiter: lead ?? '',
        agent: 'engineer-helper',
        toolCallId: 'call_count',
        status: 'completed',
        messageId: `helper_report_${helper.childThreadId}`,
        lead: true,
      })

      // It went as a message that waits for the engineer's turn, not one that breaks into it.
      const steers = await payloadsOf(looms, runId, 'agent.steered', Steered)
      const report = steers.find((steer) => steer.messageId === reported?.messageId)

      expect(report?.interrupt).toBe(false)
      expect(report?.message.content).toStartWith('[Report from Engineer helper: finished]')

      // The helper was started once, by the session, and the engineer never waited on a thread.
      const types = await typesOf(looms, runId)

      expect(types).not.toContain('agent.spawn.requested')
      expect(types.filter((type) => type === 'shuttle.helper.requested')).toHaveLength(1)
    } finally {
      helping.open()
      await looms.stop()
    }
  })

  test('does not have its answer to a report taken for one to a person', async () => {
    const calls: Call[] = []
    const helping = gate()

    const model = modelOf(calls, {
      engineer: (call) => (call.turn === 1 ? calling([recruit('call_count', 'Count')]) : null),
      'engineer-helper': async () => {
        await helping.wait()

        return reply('Seven tests')
      },
    })

    const looms = sessionWith(model)

    const answeredTo = async (runId: string) =>
      (await payloadsOf(looms, runId, 'shuttle.agent.replied', Replied)).flatMap((replied) =>
        replied.status === 'answered' && replied.replyTo !== undefined ? [replied.replyTo] : [],
      )

    try {
      const { runId } = await looms.launch(codingSession, LAUNCH)

      await waitFor(() => calls.some((call) => call.agent === 'engineer-helper'))

      // The helper is still at work: nothing to reflect on, however quiet the engineer is.
      await sleep(100)
      expect(await typesOf(looms, runId)).not.toContain('shuttle.reflection.launched')

      helping.open()

      await waitFor(async () =>
        (await answeredTo(runId)).some((messageId) => messageId.startsWith('helper_report_')),
      )

      // Nobody has said anything since the goal, so answering the report starts no reflection.
      await sleep(150)
      expect(await typesOf(looms, runId)).not.toContain('shuttle.reflection.launched')

      // Once a person's message has been answered, it does.
      await looms.signal(runId, [say({ messageId: 'm1', text: 'thanks' })])

      await waitFor(async () =>
        (await typesOf(looms, runId)).includes('shuttle.reflection.launched'),
      )
    } finally {
      helping.open()
      await looms.stop()
    }
  })

  test('gets both answers and both helpers when it recruits twice in one turn', async () => {
    const calls: Call[] = []
    const helping = gate()

    const model = modelOf(calls, {
      engineer: (call) =>
        call.turn === 1
          ? calling([recruit('call_a', 'Count the tests'), recruit('call_b', 'Count the files')])
          : null,
      'engineer-helper': async (call) => {
        await helping.wait()

        return reply(call.heard.includes('Count the tests') ? 'Seven tests' : 'Nine files')
      },
    })

    const looms = sessionWith(model)
    const engineer = () => calls.filter((call) => call.agent === 'engineer')

    try {
      const { runId } = await looms.launch(codingSession, LAUNCH)

      await waitFor(() => engineer().length === 2)

      // Neither call was left waiting: each has its own answer, naming its own helper.
      const helpers = (await payloadsOf(looms, runId, 'shuttle.agent.spawned', Spawned)).filter(
        (spawned) => spawned.role === 'helper',
      )

      expect(helpers.map((helper) => helper.toolCallId)).toEqual(['call_a', 'call_b'])
      expect(new Set(helpers.map((helper) => helper.childThreadId)).size).toBe(2)

      const answers = engineer()[1]?.answers ?? {}

      expect(Object.keys(answers)).toEqual(['call_a', 'call_b'])
      expect(answers.call_a).toContain(helpers[0]?.childThreadId ?? 'no helper')
      expect(answers.call_b).toContain(helpers[1]?.childThreadId ?? 'no helper')

      // Both are at work at once.
      await waitFor(() => calls.filter((call) => call.agent === 'engineer-helper').length === 2)

      helping.open()

      await waitFor(() => {
        const heard = engineer().at(-1)?.heard ?? ''

        return heard.includes('Seven tests') && heard.includes('Nine files')
      })

      const reported = await payloadsOf(looms, runId, 'shuttle.helper.reported', Reported)

      expect(reported.map((report) => report.toolCallId).toSorted()).toEqual(['call_a', 'call_b'])
      expect(reported.every((report) => report.status === 'completed')).toBe(true)
    } finally {
      helping.open()
      await looms.stop()
    }
  })

  test('is refused one more than a session runs at once, and told why', async () => {
    const calls: Call[] = []
    const helping = gate()
    const asked = Array.from({ length: MAX_HELPERS + 1 }, (_, index) => `call_${index + 1}`)

    const model = modelOf(calls, {
      engineer: (call) =>
        call.turn === 1 ? calling(asked.map((id) => recruit(id, `Task of ${id}`))) : null,
      'engineer-helper': async () => {
        await helping.wait()

        return reply('Done')
      },
    })

    const looms = sessionWith(model)
    const engineer = () => calls.filter((call) => call.agent === 'engineer')

    try {
      const { runId } = await looms.launch(codingSession, LAUNCH)

      await waitFor(() => engineer().length === 2)

      const helpers = (await payloadsOf(looms, runId, 'shuttle.agent.spawned', Spawned)).filter(
        (spawned) => spawned.role === 'helper',
      )

      expect(helpers.map((helper) => helper.toolCallId)).toEqual(asked.slice(0, MAX_HELPERS))

      const refused = await payloadsOf(looms, runId, 'shuttle.helper.refused', Refused)
      const last = asked.at(-1) ?? ''

      expect(refused).toEqual([
        {
          toolCallId: last,
          agent: 'engineer-helper',
          error: `${MAX_HELPERS} agents you started are still working, which is the most a session runs at once. Wait for one to report before you start another.`,
        },
      ])

      // The refused call is answered too, with the reason, as a failed call.
      const answers = engineer()[1]?.answers ?? {}

      expect(Object.keys(answers).toSorted()).toEqual(asked.toSorted())
      expect(answers[last]).toContain('Wait for one to report before you start another')
      expect(answers[last]).not.toContain('"status":"started"')
    } finally {
      helping.open()
      await looms.stop()
    }
  })

  test('is told when its helper failed, and with what', async () => {
    const calls: Call[] = []

    const model = modelOf(calls, {
      engineer: (call) => (call.turn === 1 ? calling([recruit('call_count', 'Count')]) : null),
      'engineer-helper': () => {
        throw new LlmCallError('the model refused the request', { status: 400, retryable: false })
      },
    })

    const looms = sessionWith(model)

    try {
      const { runId } = await looms.launch(codingSession, LAUNCH)

      await waitFor(() =>
        calls.some(
          (call) =>
            call.agent === 'engineer' &&
            call.heard.includes('[Report from Engineer helper: failed]'),
        ),
      )

      const heard = calls.findLast((call) => call.agent === 'engineer')?.heard ?? ''

      expect(heard).toContain('the model refused the request')

      const [reported] = await payloadsOf(looms, runId, 'shuttle.helper.reported', Reported)

      expect(reported).toMatchObject({ status: 'failed', toolCallId: 'call_count', lead: true })
    } finally {
      await looms.stop()
    }
  })
})

describe('a stop while helpers work', () => {
  test('cancels them all, and nothing wakes the engineer afterwards', async () => {
    const calls: Call[] = []
    const helping = gate()

    const model = modelOf(calls, {
      engineer: (call) =>
        call.turn === 1
          ? calling([recruit('call_a', 'Count the tests'), recruit('call_b', 'Count the files')])
          : null,
      'engineer-helper': async () => {
        await helping.wait()

        return reply('Seven')
      },
    })

    const looms = sessionWith(model)
    const engineer = () => calls.filter((call) => call.agent === 'engineer')

    try {
      const { runId } = await looms.launch(codingSession, LAUNCH)

      await waitFor(() => calls.filter((call) => call.agent === 'engineer-helper').length === 2)
      await waitFor(() => engineer().length === 2)

      const helpers = (await payloadsOf(looms, runId, 'shuttle.agent.spawned', Spawned))
        .filter((spawned) => spawned.role === 'helper')
        .map((helper) => helper.childThreadId)

      // Not awaited: the signal joins the wake that is waiting on the helpers' turns.
      void looms.signal(runId, [say({ messageId: 'm1', text: 'stop' })]).catch(() => undefined)

      await waitFor(async () => (await looms.project(runId, routing)).chips.length === 1)

      expect((await looms.project(runId, routing)).chips[0]?.summary).toBe(
        'stopped engineer and its helpers',
      )

      helping.open()

      await waitFor(async () => {
        const cancelled = await endedIn(looms, runId, 'runtime.thread.cancelled')

        return helpers.every((threadId) => cancelled.includes(threadId))
      })

      const turns = engineer().length

      await sleep(200)

      // Stopped helpers say nothing, so the engineer the person stopped is not woken.
      expect(engineer()).toHaveLength(turns)
      expect(await typesOf(looms, runId)).not.toContain('shuttle.helper.reported')

      expect(
        (await payloadsOf(looms, runId, 'agent.steered', Steered)).filter(
          (steer) => steer.messageId?.startsWith('helper_report_') === true,
        ),
      ).toEqual([])

      expect(await activityOf(looms, runId)).toBe('idle')

      // The next message still reaches it.
      await looms.signal(runId, [say({ messageId: 'm2', text: 'count again' })])
      await waitFor(() => engineer().some((call) => call.heard.includes('count again')))
    } finally {
      helping.open()
      await looms.stop()
    }
  })
})

describe('the stop button while helpers work', () => {
  test('stops the engineer, cancels its helpers, and nothing wakes it afterwards', async () => {
    const calls: Call[] = []
    const helping = gate()

    const model = modelOf(calls, {
      engineer: (call) =>
        call.turn === 1
          ? calling([recruit('call_a', 'Count the tests'), recruit('call_b', 'Count the files')])
          : reply('Two helpers are counting.'),
      'engineer-helper': async () => {
        await helping.wait()

        return reply('Seven')
      },
    })

    const looms = sessionWith(model)
    const engineer = () => calls.filter((call) => call.agent === 'engineer')

    try {
      const { runId } = await looms.launch(codingSession, LAUNCH)

      await waitFor(() => calls.filter((call) => call.agent === 'engineer-helper').length === 2)
      await waitFor(() => engineer().length === 2)

      const spawned = await payloadsOf(looms, runId, 'shuttle.agent.spawned', Spawned)
      const lead = spawned.find((agent) => agent.role === 'lead')?.childThreadId ?? ''

      const helpers = spawned
        .filter((agent) => agent.role === 'helper')
        .map((helper) => helper.childThreadId)

      // What the stop route sends: the session is told, and the engineer's own turn is ended.
      // Not awaited: the signal joins the wake that is waiting on the helpers' turns.
      void looms
        .signal(runId, [
          stopRequested({ threadId: lead, key: 'test' }),
          { type: 'agent.turn.stopped', threadId: lead, payload: {} },
        ])
        .catch(() => undefined)

      await waitFor(async () =>
        (await typesOf(looms, runId)).includes('shuttle.turn.stop.requested'),
      )

      helping.open()

      await waitFor(async () => {
        const cancelled = await endedIn(looms, runId, 'runtime.thread.cancelled')

        return helpers.every((threadId) => cancelled.includes(threadId))
      })

      const turns = engineer().length

      await sleep(200)

      expect(engineer()).toHaveLength(turns)
      expect(await typesOf(looms, runId)).not.toContain('shuttle.helper.reported')

      expect(
        (await payloadsOf(looms, runId, 'agent.steered', Steered)).filter(
          (steer) => steer.messageId?.startsWith('helper_report_') === true,
        ),
      ).toEqual([])

      expect(await activityOf(looms, runId)).toBe('idle')

      // The next message still reaches it.
      await looms.signal(runId, [say({ messageId: 'm1', text: 'count again' })])
      await waitFor(() => engineer().some((call) => call.heard.includes('count again')))
    } finally {
      helping.open()
      await looms.stop()
    }
  })
})

describe('a lead that hands a task to a member of its team', () => {
  const chief = defineShuttleAgent({
    name: 'chief',
    label: 'Chief',
    conversational: true,
    recruit: true,
    instructions: () => 'Lead.',
    tools: ({ shuttle }) => [shuttle.files],
  })

  const painter = defineShuttleAgent({
    name: 'painter',
    label: 'Painter',
    description: 'Paints what it is told to',
    instructions: () => 'Paint.',
    tools: ({ shuttle }) => [shuttle.files],
  })

  const crew = defineTeam({
    name: 'crew',
    lead: chief,
    members: [painter],
    messages: { kind: 'direct' },
  })

  test('is answered at once and gets the member’s report as a message', async () => {
    const calls: Call[] = []
    const painting = gate()

    const model = modelOf(calls, {
      chief: (call) =>
        call.turn === 1
          ? calling([
              { id: 'call_paint', name: 'recruit_painter', arguments: { task: 'Paint the wall' } },
            ])
          : null,
      painter: async () => {
        await painting.wait()

        return reply('Painted it blue')
      },
    })

    const looms = sessionWith(model, [crew])
    const lead = () => calls.filter((call) => call.agent === 'chief')

    try {
      const { runId } = await looms.launch(codingSession, { ...LAUNCH, team: 'crew' })

      await waitFor(() => lead().length === 2)

      const [member] = (await payloadsOf(looms, runId, 'shuttle.agent.spawned', Spawned)).filter(
        (spawned) => spawned.role === 'member',
      )

      expect(member).toMatchObject({ agent: 'painter', toolCallId: 'call_paint' })
      expect(lead()[1]?.answers.call_paint).toContain('"status":"started"')

      painting.open()

      await waitFor(() => lead().some((call) => call.heard.includes('Painted it blue')))

      expect(lead().at(-1)?.heard).toContain(
        '[Report from Painter: finished]\nIts task: Paint the wall\n\nPainted it blue',
      )

      const [reported] = await payloadsOf(looms, runId, 'shuttle.helper.reported', Reported)

      expect(reported).toMatchObject({ agent: 'painter', status: 'completed', lead: true })
    } finally {
      painting.open()
      await looms.stop()
    }
  })
})
