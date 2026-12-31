import { describe, expect, test } from 'bun:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { z } from 'zod'

import { agent, defineAgent, type Message } from '@swirls/looms/agent'
import { approval } from '@swirls/looms/approval'
import { createLooms } from '@swirls/looms/runtime'

import { fakeEnv } from '../testing/fake-env'
import { STUB_TEAMS } from '../testing/stub-team'
import { deriveActivityFromRunState } from '../workspace/activity-state'
import { reviewSession, say, shuttleSession } from './module'

const Input = z.object({
  text: z.string().optional(),
  pull: z.object({ fullName: z.string(), number: z.number() }).optional(),
})

const Spawned = z.object({
  childThreadId: z.string(),
  role: z.string(),
  generation: z.number().optional(),
})

const idleAgent = (name: string) =>
  defineAgent({
    name,
    input: Input,
    instructions: 'Answer.',
    conversational: true,
    runTurn: () => ({ message: { role: 'assistant', content: 'ok' }, done: true }),
  })

async function until(what: string, holds: () => Promise<boolean>): Promise<void> {
  for (let tries = 0; tries < 150; tries++) {
    if (await holds()) {
      return
    }

    await sleep(20)
  }

  throw new Error(`never: ${what}`)
}

/** A session on a pull request, whose reviewer answers with the last message it read. */
async function review() {
  const started: z.infer<typeof Input>[] = []
  let failing = false

  const reviewer = defineAgent({
    name: 'reviewer',
    input: Input,
    instructions: 'Review.',
    conversational: true,
    runTurn: ({
      input,
      messages,
    }: {
      input: z.infer<typeof Input>
      messages: readonly Message[]
    }) => {
      if (failing) {
        failing = false

        throw new Error('the model went away')
      }

      const read = messages.filter((message) => message.role === 'user')

      if (read.length <= 1) {
        started.push(input)
      }

      return {
        message: { role: 'assistant', content: `Read: ${read.at(-1)?.content ?? ''}` },
        done: true,
      }
    },
  })

  const looms = createLooms({
    modules: [
      agent({
        definitions: [reviewer, ...['lead', 'worker', 'aside', 'reflector'].map(idleAgent)],
      }),
      approval(),
      shuttleSession({ teams: STUB_TEAMS, definitions: [reviewSession], env: fakeEnv() }),
    ],
  })

  const { runId } = await looms.launch(reviewSession, {
    goal: 'Review acme/glue#8',
    lessons: [],
    playbookVersion: 0,
    sandboxName: 'sandbox_1',
    pull: { fullName: 'acme/glue', number: 8, headSha: 'aaa', baseSha: 'bbb' },
  })

  const events = () => looms.getEvents(runId)

  const replied = (text: string) =>
    until(`a reply to ${text}`, async () =>
      (await events()).some(
        (event) => event.type === 'agent.reply' && JSON.stringify(event.payload).includes(text),
      ),
    )

  await replied('Review acme/glue#8')

  return {
    started,
    events,
    replied,
    fail: () => {
      failing = true
    },
    say: (messageId: string, text: string) => looms.signal(runId, [say({ messageId, text })]),
    activity: async () => deriveActivityFromRunState(await looms.getRun(runId)),
    spawned: async () =>
      (await events())
        .filter((event) => event.type === 'shuttle.agent.spawned')
        .map((event) => Spawned.parse(event.payload)),
  }
}

describe('a session on a pull request has one lead, its reviewer', () => {
  test('which gets a message that names nobody', async () => {
    const session = await review()

    await session.say('m1', 'Look at the tests too')
    await session.replied('Look at the tests too')
    await until('at rest', async () => (await session.activity()) === 'idle')

    expect(await session.spawned()).toMatchObject([{ role: 'reviewer', generation: 0 }])
  })

  test('which is started again, on the same pull request, when it has failed', async () => {
    const session = await review()

    session.fail()
    await session.say('m1', 'And the docs')

    await until('the reviewer failed', async () =>
      (await session.events()).some((event) => event.type === 'runtime.thread.failed'),
    )

    await session.say('m2', 'Try that again')
    await session.replied('Try that again')

    expect(await session.spawned()).toMatchObject([
      { role: 'reviewer', generation: 0 },
      { role: 'reviewer', generation: 1 },
    ])

    expect(session.started.at(-1)?.pull).toMatchObject({ fullName: 'acme/glue', number: 8 })
    expect(session.started.at(-1)?.text).toContain('Try that again')
  })
})
