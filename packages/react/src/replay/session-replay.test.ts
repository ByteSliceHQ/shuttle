import { describe, expect, test } from 'bun:test'

import { z } from 'zod'

import { sessionReplayAnswers } from './answers'
import { createSessionReplay, readReplay, type ReplayEvent } from './session-replay'

const RUN = 'o-acme-replay'

const events: ReplayEvent[] = [
  {
    at: 0,
    type: 'runtime.thread.started',
    payload: { input: { goal: 'Ship it' } },
    threadId: 't1',
  },
  {
    at: 10,
    type: 'agent.turn.text_delta',
    payload: { delta: 'Do' },
    threadId: 't1',
    ephemeral: true,
  },
  {
    at: 20,
    type: 'agent.message',
    payload: { message: { role: 'assistant', content: 'Done' } },
    threadId: 't1',
  },
  { at: 60_000, type: 'agent.turn.settled', threadId: 't1' },
]

const Pulled = z.object({
  events: z.array(z.object({ seq: z.number(), type: z.string(), ephemeral: z.boolean() })),
})

const Frame = z.union([
  z.object({ type: z.literal('hello'), head: z.number(), tail: z.number() }),
  z.object({ batch: z.array(z.object({ seq: z.number(), type: z.string() })) }),
])

async function pull(
  fetch: ReturnType<typeof createSessionReplay>['fetch'],
  run = RUN,
  fromSeq = 1,
) {
  const response = await fetch(`/runs/${run}/events?fromSeq=${fromSeq}`)

  return Pulled.parse(await response.json()).events
}

/** Reads frames from a live stream until `count` have arrived, then hangs up. */
async function frames(response: Response, count: number) {
  const reader = response.body?.getReader()
  const decoder = new TextDecoder()
  const read: z.infer<typeof Frame>[] = []
  let buffer = ''

  if (reader === undefined) {
    return read
  }

  while (read.length < count) {
    const { done, value } = await reader.read()

    if (done) {
      break
    }

    buffer += decoder.decode(value, { stream: true })

    const chunks = buffer.split('\n\n')
    buffer = chunks.pop() ?? ''

    for (const chunk of chunks) {
      read.push(Frame.parse(JSON.parse(chunk.replace(/^data: /, ''))))
    }
  }

  await reader?.cancel()

  return read
}

describe('a replayed session', () => {
  test('opened at its end, has the whole log without what was only streamed', async () => {
    const replay = createSessionReplay({ runId: RUN, events })
    const log = await pull(replay.fetch)

    expect(log.map((event) => event.type)).toEqual([
      'runtime.thread.started',
      'agent.message',
      'agent.turn.settled',
    ])

    // Sequence numbers are the log's own, so what was streamed leaves a gap.
    expect(log.map((event) => event.seq)).toEqual([1, 3, 4])
    expect(replay.duration).toBe(60_000)
  })

  test('opened part of the way in, has only what had happened by then', async () => {
    const replay = createSessionReplay({ runId: RUN, events, from: 30, speed: 0 })

    expect((await pull(replay.fetch)).map((event) => event.type)).toEqual([
      'runtime.thread.started',
      'agent.message',
    ])

    replay.finish()

    expect((await pull(replay.fetch, RUN, 4)).map((event) => event.type)).toEqual([
      'agent.turn.settled',
    ])
  })

  test('streams where the log stands, what the reader is missing, then what happens', async () => {
    const replay = createSessionReplay({ runId: RUN, events, from: 'start', speed: 0 })
    const live = await replay.fetch(`/runs/${RUN}/events?live=true&fromSeq=1`)

    // Held at the start, only the first event has happened. The rest arrive when it is let go.
    setTimeout(() => replay.finish(), 5)

    const read = await frames(live, 3)

    expect(read[0]).toEqual({ type: 'hello', head: 1, tail: 1 })
    expect(read[1]).toMatchObject({ batch: [{ seq: 1, type: 'runtime.thread.started' }] })

    // What is streamed is sent to whoever is listening while it happens.
    expect(read[2]).toMatchObject({
      batch: [
        { seq: 2, type: 'agent.turn.text_delta' },
        { seq: 3, type: 'agent.message' },
        { seq: 4, type: 'agent.turn.settled' },
      ],
    })
  })

  test('has nothing for any other run, and says so in a way a store reads as caught up', async () => {
    const replay = createSessionReplay({ runId: RUN, events })

    expect(await pull(replay.fetch, 'o-acme-shuttle-workspace')).toEqual([])

    const live = await replay.fetch('/runs/o-acme-shuttle-workspace/events?live=true&fromSeq=1')

    expect(await frames(live, 1)).toEqual([{ type: 'hello', head: 1, tail: 0 }])
  })

  test('records a message sent while it plays, under the key the message box shows it by', async () => {
    const replay = createSessionReplay({
      runId: RUN,
      events,
      baseUrl: 'https://engine.example/shuttle',
      onSay: ({ text }) => [
        {
          at: 0,
          type: 'agent.message',
          payload: { message: { role: 'assistant', content: text } },
          threadId: 't1',
        },
      ],
    })

    const sent = await replay.fetch(`https://engine.example/shuttle/sessions/${RUN}/say`, {
      method: 'POST',
      body: JSON.stringify({ id: RUN, messageId: 'm1', text: 'And tests?' }),
    })

    expect(await sent.json()).toEqual({ messageId: 'm1' })

    const response = await replay.fetch(
      `https://engine.example/shuttle/runs/${RUN}/events?fromSeq=5`,
    )

    const added = z
      .object({ events: z.array(z.looseObject({ type: z.string() })) })
      .parse(await response.json())

    expect(added.events).toMatchObject([
      {
        type: 'shuttle.user.said',
        idempotencyKey: 'shuttle-say:m1',
        payload: { text: 'And tests?' },
      },
      { type: 'agent.message', payload: { message: { content: 'And tests?' } } },
    ])
  })

  test('answers what a session reads on arrival, and a 404 for what nothing answers', async () => {
    const replay = createSessionReplay({ runId: RUN, events, answer: sessionReplayAnswers })

    const harness = await replay.fetch(`/sessions/${RUN}/harness`)
    expect(await harness.json()).toEqual({ harness: 'shuttle' })

    expect((await replay.fetch(`/sessions/${RUN}/sandbox/files`)).status).toBe(404)
  })

  test('reads a recording kept as JSON, and refuses what is not one', () => {
    expect(readReplay(JSON.stringify([{ at: 0, type: 'a', payload: { n: 1 } }]))).toEqual([
      { at: 0, type: 'a', payload: { n: 1 } },
    ])

    expect(() => readReplay(JSON.stringify([{ type: 'a' }]))).toThrow()
  })
})
