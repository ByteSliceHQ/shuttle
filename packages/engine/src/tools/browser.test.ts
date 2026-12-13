import { afterEach, describe, expect, test } from 'bun:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { z } from 'zod'

import { agent, defineAgent } from '@swirls/looms/agent'
import {
  isJsonObject,
  type EventEnvelope,
  type EventInput,
  type JsonValue,
} from '@swirls/looms/core'
import { createLooms, type Looms } from '@swirls/looms/runtime'

import { handleApi } from '../api/handler'
import type { EngineEnv } from '../env'
import {
  awaitBrowserAnswer,
  bindToolEmitter,
  deliverBrowserAnswer,
  type NativeBrowserAnswer,
} from '../session/browser-queries'
import { shuttleSession } from '../session/module'
import type { Actor } from '../tenancy/access'
import { fakeEnv } from '../testing/fake-env'
import { nativeRunKey, runKeyPrefix } from '../vendor/run-key'
import { createInspectBrowserTool } from './browser'

const actor: Actor = { userId: 'alice', orgId: 'org_a', role: 'member', name: 'Alice', email: '' }

/** A session object that hands answers to the questions waiting here, as `ShuttleRun` does. */
function answeringRun(runId: string) {
  return {
    answerBrowserQuery: async (requestId: string, given: NativeBrowserAnswer) => ({
      delivered: deliverBrowserAnswer(runId, requestId, given),
    }),
  }
}

function answeringEnv(): EngineEnv {
  return fakeEnv({
    // SAFETY: the browser answer route calls only answerBrowserQuery on a run.
    LOOMS_RUN: { getByName: answeringRun as never },
  })
}

/** A browser answering through the API, as Quilt does. */
async function answer(env: EngineEnv, runId: string, body: { readonly [key: string]: JsonValue }) {
  const response = await handleApi({
    env,
    actor,
    request: new Request(
      `http://worker.test/sessions/${encodeURIComponent(runId)}/sandbox/browser-answers`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
    ),
  })

  if (!response) {
    throw new Error('the browser answer route is not in the contract')
  }

  return { status: response.status, body: z.json().parse(await response.json()) }
}

const RequestedSchema = z.object({
  turn: z.number(),
  runKey: z.string(),
  requestId: z.uuid(),
  query: z.string(),
})

type Requested = z.infer<typeof RequestedSchema>

/** A tool call's abort signal, with an emitter bound to it, and the question it sends. */
function asking() {
  const controller = new AbortController()

  const { promise: asked, resolve } = Promise.withResolvers<{
    readonly event: EventInput
    readonly question: Requested
  }>()

  bindToolEmitter(controller.signal, async (event) => {
    resolve({ event, question: RequestedSchema.parse(event.payload) })
  })

  return { signal: controller.signal, asked }
}

/** A tool context for calling the handler directly. */
function toolContext(runId: string, signal: AbortSignal) {
  return {
    runId,
    threadId: 'thread_1',
    turn: 3,
    attributes: {},
    secrets: {},
    signal,
    toolCallId: 'tc_1',
    effectId: 'effect_1',
    // SAFETY: the browser tool never makes ids.
    ids: undefined as never,
    progress: async () => {},
  }
}

describe('a question from a Looms agent to the browser', () => {
  const tool = createInspectBrowserTool({ waitMs: 2_000 })

  test('goes out live under the session’s native run key, and the first answer comes back', async () => {
    const env = answeringEnv()
    const { signal, asked: sent } = asking()
    const result = tool.handler({ what: 'console', level: 'error' }, toolContext('ses:abc', signal))
    const { event, question: asked } = await sent

    expect(event).toMatchObject({
      type: 'shuttle.browser.requested',
      threadId: 'thread_1',
      ephemeral: true,
    })

    expect(asked.turn).toBe(3)
    expect(asked.runKey).toBe(nativeRunKey('ses:abc'))
    expect(JSON.parse(asked.query)).toEqual({ what: 'console', level: 'error' })

    const first = await answer(env, 'ses:abc', {
      runKey: asked.runKey,
      requestId: asked.requestId,
      text: 'TypeError: x is undefined',
    })

    expect(first).toEqual({ status: 200, body: { delivered: true } })
    expect(await result).toEqual({ answer: 'TypeError: x is undefined' })

    // Another browser answering the same question is too late.
    const second = await answer(env, 'ses:abc', {
      runKey: asked.runKey,
      requestId: asked.requestId,
      text: 'Something else',
    })

    expect(second).toEqual({ status: 200, body: { delivered: false } })
  })

  test('a page that cannot answer says why', async () => {
    const env = answeringEnv()
    const { signal, asked: sent } = asking()
    const result = tool.handler({ what: 'summary' }, toolContext('ses:abc', signal))
    const { question: asked } = await sent

    await answer(env, 'ses:abc', {
      runKey: asked.runKey,
      requestId: asked.requestId,
      text: 'The person has turned off agent access to their browser preview.',
      failed: true,
    })

    expect(await result).toEqual({
      failed: true,
      error: 'The person has turned off agent access to their browser preview.',
    })
  })

  test('nobody answering is said plainly once the wait is over', async () => {
    const quick = createInspectBrowserTool({ waitMs: 30 })
    const { signal } = asking()
    const result = await quick.handler({ what: 'summary' }, toolContext('ses:abc', signal))

    expect(result).toMatchObject({ failed: true })
    expect('error' in result ? result.error : '').toContain('Browser tab')
  })

  test('an answer from another session never reaches the question', async () => {
    const env = answeringEnv()
    const { signal, asked: sent } = asking()

    const result = createInspectBrowserTool({ waitMs: 100 }).handler(
      { what: 'summary' },
      toolContext('ses:abc', signal),
    )

    const { question: asked } = await sent

    // The key is this session's, so the other session's route refuses it.
    const refused = await answer(env, 'ses:other', {
      runKey: asked.runKey,
      requestId: asked.requestId,
      text: 'Not yours',
    })

    expect(refused.status).toBe(403)

    // Under its own native key it reaches only its own run, where nobody asked.
    const elsewhere = await answer(env, 'ses:other', {
      runKey: nativeRunKey('ses:other'),
      requestId: asked.requestId,
      text: 'Not yours',
    })

    expect(elsewhere).toEqual({ status: 200, body: { delivered: false } })
    expect(await result).toMatchObject({ failed: true })
  })

  test('a vendor run key of the session still goes to the sandbox', async () => {
    const env = fakeEnv({
      // SAFETY: the route reads only the sandbox's name from the run.
      LOOMS_RUN: { getByName: () => ({ getSandboxName: async () => null }) as never },
      // SAFETY: the route asks only whether the sandbox is awake and hands it the answer.
      SANDBOX: {
        getByName: () => ({
          isAwake: async () => ({ awake: true }),
          sendBrowserAnswer: async () => ({ delivered: true }),
        }),
      } as never,
    })

    const sent = await answer(env, 'ses:abc', {
      runKey: runKeyPrefix('ses:abc') + crypto.randomUUID(),
      requestId: crypto.randomUUID(),
      text: 'From the sandbox',
    })

    expect(sent).toEqual({ status: 200, body: { delivered: true } })
  })

  test('a stopped call stops waiting', async () => {
    const controller = new AbortController()

    const waiting = awaitBrowserAnswer({
      runId: 'ses:abc',
      requestId: crypto.randomUUID(),
      timeoutMs: 5_000,
      signal: controller.signal,
    })

    controller.abort()

    expect(waiting).rejects.toThrow('Aborted')
  })

  test('a session with no way to reach a browser says so without waiting', async () => {
    const result = await tool.handler(
      { what: 'summary' },
      toolContext('ses:abc', new AbortController().signal),
    )

    expect(result).toEqual({
      failed: true,
      error: 'This session has no browser preview to inspect.',
    })
  })
})

describe('a Looms agent in a Shuttle session', () => {
  let looms: Looms | undefined

  afterEach(async () => {
    await looms?.stop()
    looms = undefined
  })

  test('asks the browser, and a browser that has the page open answers it', async () => {
    const env = answeringEnv()
    const call = { id: 'tc_inspect', name: 'inspect_browser', arguments: { what: 'summary' } }
    const { promise: heard, resolve: hear } = Promise.withResolvers<string>()

    const conductor = defineAgent({
      name: 'conductor',
      input: z.object({ text: z.string().optional() }),
      instructions: 'Look at the page.',
      tools: [createInspectBrowserTool({ waitMs: 5_000 })],
      runTurn: ({ messages }) => {
        const result = messages.find((message) => message.role === 'tool')

        if (result === undefined) {
          return {
            message: { role: 'assistant', content: '', toolCalls: [call] },
            toolCalls: [call],
          }
        }

        hear(result.content)

        return { message: { role: 'assistant', content: 'Seen' }, done: true }
      },
    })

    looms = createLooms({
      modules: [agent({ definitions: [conductor] }), shuttleSession({ env })],
    })

    const { runId } = await looms.launch(conductor, { text: 'What is on the page?' })
    const asked = await eventWhen(looms, runId, 'shuttle.browser.requested')
    const question = RequestedSchema.parse(asked.payload)

    expect(asked.ephemeral).toBe(true)
    expect(question.runKey).toBe(nativeRunKey(runId))
    expect(JSON.parse(question.query)).toEqual({ what: 'summary' })

    // The browser answers with the event's own fields, as Quilt does for a vendor agent.
    const sent = await answer(env, runId, {
      runKey: question.runKey,
      requestId: question.requestId,
      text: 'Page http://localhost:3000/: 2 console errors.',
    })

    expect(sent).toEqual({ status: 200, body: { delivered: true } })

    expect(await heard).toContain('Page http://localhost:3000/: 2 console errors.')
  })
})

/** The first of the run's events of `type`, live ones included. */
async function eventWhen(looms: Looms, runId: string, type: string): Promise<EventEnvelope> {
  const deadline = Date.now() + 5_000

  while (Date.now() < deadline) {
    const found = (await looms.getEvents(runId)).find((event) => event.type === type)

    if (found !== undefined && isJsonObject(found.payload)) {
      return found
    }

    await sleep(10)
  }

  throw new Error(`the run never sent ${type}`)
}
