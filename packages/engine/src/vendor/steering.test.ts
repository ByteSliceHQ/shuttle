import { describe, expect, test } from 'bun:test'

import { z } from 'zod'

import { ASK_USER_SCHEMA_KEY, AskUserGateQuestions } from '@shuttle/api'
import type { AgentRunInput } from '@shuttle/sandbox/agent-runs'
import type {
  BridgeAskAnswer,
  BridgeEventBody,
  BridgeQuestion,
  BridgeSteer,
} from '@shuttle/sandbox/bridge/protocol'
import type { LlmCompleteArgs } from '@swirls/looms/agent'
import type { EventEnvelope, EventInput, JsonValue } from '@swirls/looms/core'

import { bindStepObserver, bindTurnThread, type VendorStep } from '../llm'
import { memoryStorage } from '../testing/memory-storage'
import { registerLiveVendorRun, relayEvent, vendorAskApprovalId } from './relay'
import { recapOf, runVendorTurn, unreadUserText, type VendorTurnDeps } from './turn'

const RUN_ID = 'run 1'
const THREAD_ID = 'thr_1'
const QUESTION_ID = '1f0e9a52-8c1d-4c1e-9d56-5e0a1b2c3d4e'

/**
 * A sandbox whose agent run plays back `pages` of events, one page per read. `beforeRead` runs
 * before each read, numbered from zero: what the session does while the agent works.
 */
function fakeSandbox(
  pages: BridgeEventBody[][],
  beforeRead: (read: number) => Promise<void> = async () => {},
) {
  const started: AgentRunInput[] = []
  const steers: { runKey: string; steer: BridgeSteer }[] = []
  const answers: { runKey: string; questionId: string; answer: BridgeAskAnswer }[] = []
  let seq = 0
  let cursor = 0

  const sandbox: VendorTurnDeps['sandbox'] = {
    startAgentRun: async (input) => {
      started.push(input)
      return { started: true }
    },
    readAgentEvents: async (_runKey, offset) => {
      await beforeRead(cursor)

      const body = pages[cursor] ?? []

      cursor += 1

      const events = body.map((event) => {
        seq += 1
        return { ...event, seq, at: seq }
      })

      return {
        events,
        offset: offset + events.length,
        done: events.some((event) => event.type === 'turn_done'),
      }
    },
    agentRunState: async () => ({ state: 'running' }),
    stopAgentRun: async () => ({ ok: true }),
    collectAgentFiles: async () => ({ files: {} }),
    removeAgentHome: async () => ({ ok: true }),
    sweepAgentHomes: async () => ({ ok: true }),
    sendAgentSteer: async (runKey, steer) => {
      steers.push({ runKey, steer })
      return { written: true }
    },
    sendAskAnswer: async (runKey, questionId, answer) => {
      answers.push({ runKey, questionId, answer })
      return { delivered: true }
    },
    sendPlanAnswer: async () => ({ delivered: true }),
  }

  return { sandbox, started, steers, answers }
}

function deps(
  sandbox: VendorTurnDeps['sandbox'],
  overrides: Partial<VendorTurnDeps> = {},
): VendorTurnDeps {
  return {
    harness: 'codex',
    runId: RUN_ID,
    cwd: '/workspace/.wt/run 1/demo',
    sandbox,
    storage: memoryStorage(),
    credentials: {
      get: async () => ({ files: { '.codex/auth.json': 'b2xk' } }),
      put: async () => {},
    },
    sleep: async () => {},
    newRunKey: () => 'key',
    ...overrides,
  }
}

/** A turn on THREAD_ID, with its own abort signal, reporting the agent's steps to `steps`. */
function args(
  messages: LlmCompleteArgs['messages'],
  steps: VendorStep[] = [],
  controller = new AbortController(),
): LlmCompleteArgs {
  bindTurnThread(controller.signal, THREAD_ID)

  bindStepObserver(controller.signal, {
    onStep: (step) => {
      steps.push(step)
    },
  })

  return {
    agent: { name: 'lead', version: '1' },
    turn: 1,
    input: '',
    instructions: 'You are the lead.',
    messages,
    tools: [],
    signal: controller.signal,
    run: { runId: RUN_ID, threadId: THREAD_ID, attributes: {}, secrets: {} },
  }
}

/** An event the session commits on THREAD_ID, now. */
function committed(
  type: string,
  payload: EventEnvelope['payload'],
  ts = Date.now(),
): EventEnvelope {
  return {
    id: crypto.randomUUID(),
    runId: RUN_ID,
    seq: 1,
    ts,
    type,
    payload,
    threadId: THREAD_ID,
    origin: { type: 'external' },
  }
}

type Decision = Readonly<Record<string, JsonValue>>

const steered = (messageId: string, content: string, extra: Record<string, boolean> = {}) =>
  committed('agent.steered', { messageId, message: { role: 'user', content }, ...extra })

const question: BridgeQuestion = {
  header: 'Database',
  question: 'Which database should the cache use?',
  options: [
    { label: 'Redis', description: 'Fast, one more service.' },
    { label: 'Postgres', description: 'Already running.' },
  ],
  multiSelect: false,
}

/** A run whose agent asks its question, works on, and ends. */
const asksThenDone: BridgeEventBody[][] = [
  [{ type: 'user_question', id: QUESTION_ID, questions: [question] }],
  [],
  [],
  [{ type: 'turn_done', status: 'completed', text: 'Done.' }],
]

const redis = {
  actionId: 'answer',
  outcome: 'approve',
  payload: { answers: [{ question: question.question, selected: ['Redis'] }] },
} satisfies Decision

/** The person's decision on the agent's question. */
const decided = (decision: Decision) =>
  committed('approval.decided', { approvalId: vendorAskApprovalId(QUESTION_ID), ...decision })

const user = (content: string, messageId?: string) =>
  messageId === undefined
    ? { role: 'user' as const, content }
    : { role: 'user' as const, content, messageId }

const assistant = (content: string) => ({ role: 'assistant' as const, content })

/** What a message is known by in a conversation's memory. */
async function printOf(content: string): Promise<string> {
  return (await unreadUserText(args([user(content)]))).through ?? ''
}

describe('unreadUserText', () => {
  test('reads a message that waited, which Looms keeps before the reply it arrived during', async () => {
    const promptedThrough = await printOf('Add a README')

    expect(
      await unreadUserText(
        args([
          user('first'),
          assistant('ok'),
          user('Add a README'),
          user('Also lint'),
          assistant('Done'),
        ]),
        { promptedThrough },
      ),
    ).toMatchObject({ text: 'Also lint', through: await printOf('Also lint') })
  })

  test('passes over what the agent already took while it worked, by its message id', async () => {
    const promptedThrough = await printOf('Add a README')

    expect(
      await unreadUserText(
        args([
          user('Add a README'),
          user('Use bun', 'msg_2'),
          // The same words sent again are another message, which the agent has not read.
          user('Use bun', 'msg_3'),
          assistant('Done'),
          user('Now ship it'),
        ]),
        { promptedThrough, deliveredMidRun: ['msg_2'] },
      ),
    ).toMatchObject({ text: 'Use bun\n\nNow ship it', through: await printOf('Now ship it') })
  })

  test('with no record of the last prompt, reads everything since the last reply', async () => {
    expect(
      await unreadUserText(args([user('old'), assistant('ok'), user('one'), user('two')])),
    ).toEqual({
      text: 'one\n\ntwo',
      since: await printOf('old'),
      through: await printOf('two'),
      before: recapOf([user('old'), assistant('ok')]),
    })
  })

  test('the same words sent twice are two messages', async () => {
    const said = [user('continue', 'msg_1'), assistant('ok'), user('continue', 'msg_2')]
    const first = await unreadUserText(args(said.slice(0, 1)))
    const second = await unreadUserText(args(said), { promptedThrough: first.through })

    expect(second).toMatchObject({ text: 'continue', since: first.through })
    expect(second.through).not.toBe(first.through)

    // Both were read, the second while the reply to the first was on its way.
    const later = [...said.slice(0, 1), ...said.slice(2), assistant('ok'), user('Ship it', 'msg_3')]

    expect(await unreadUserText(args(later), { promptedThrough: first.through })).toMatchObject({
      text: 'continue\n\nShip it',
    })

    expect(await unreadUserText(args(later), { promptedThrough: second.through })).toMatchObject({
      text: 'Ship it',
    })
  })

  test('the same words are two messages when their lines have no id', async () => {
    const said = [user('continue'), assistant('ok'), user('continue')]
    const first = await unreadUserText(args(said.slice(0, 1)))
    const second = await unreadUserText(args(said), { promptedThrough: first.through })

    expect(second.text).toBe('continue')
    expect((await unreadUserText(args(said), { promptedThrough: second.through })).text).toBe('')

    // The line another thread of the same conversation opened on is not this one.
    const elsewhere = args([user('continue')])

    elsewhere.run = { ...elsewhere.run, threadId: 'thr_2' }

    expect((await unreadUserText(elsewhere, { promptedThrough: first.through })).text).toBe(
      'continue',
    )
  })

  test('a conversation stored with a hash of the text alone goes on', async () => {
    // The first eight bytes of the SHA-256 of "continue", as it was stored.
    const promptedThrough = 'e256ee8e7aff6957'
    const asked = user('continue', 'msg_1')
    const again = user('continue', 'msg_2')

    const read = async (...messages: LlmCompleteArgs['messages']) =>
      (await unreadUserText(args(messages), { promptedThrough })).text

    expect(await read(asked, assistant('ok'), user('Ship it'))).toBe('Ship it')
    expect(await read(asked, user('Ship it'))).toBe('Ship it')
    expect(await read(asked, assistant('ok'), again)).toBe('continue')
    expect(await read(asked, assistant('ok'), again, user('Lint'))).toBe('continue\n\nLint')
    expect(await read(asked, assistant('ok'), again, assistant('ok'), user('Lint'))).toBe('Lint')
  })

  test('a recap keeps what was first asked for and the newest of the rest', () => {
    const long = 'x'.repeat(5900)

    const recap = recapOf([
      user('Build a booking page'),
      ...[1, 2, 3, 4, 5].flatMap((n) => [user(`${n} ${long}`), assistant(`Done ${n}`)]),
    ])

    expect(recap).toContain('The person: Build a booking page')
    expect(recapOf([user('old'), assistant('ok')])).toContain('The person: old\n\nYou: ok')
    expect(recap).toContain('You: Done 5')
    expect(recap).toContain('(Some of what was said is left out here.)')
    expect(recap).not.toContain('The person: 1 ')
    expect(recap.length).toBeLessThan(25_000)
    expect(recapOf([])).toBe('')
  })

  test('a recap keeps the summary of what Looms left out, and not the instructions', async () => {
    const { before } = await unreadUserText(
      args([
        { role: 'system', content: 'You are the lead.' },
        user('Build a booking page'),
        { role: 'system', content: 'Summary of the conversation so far:\nPrices are in euros.' },
        ...[1, 2, 3, 4, 5].flatMap((n) => [
          user(`${n} ${'x'.repeat(5900)}`),
          assistant(`Done ${n}`),
        ]),
        user('Go on'),
      ]),
    )

    expect(before).toContain('The person: Build a booking page\n\nSummary of the conversation')
    expect(before).toContain('Prices are in euros.')
    expect(before).toContain('You: Done 5')
    expect(before).not.toContain('You are the lead.')
  })
})

describe('mid-run messages', () => {
  test('go to a Codex run that is working, and the turn reports them as delivered', async () => {
    const steps: VendorStep[] = []
    const storage = memoryStorage()

    const fake = fakeSandbox(
      [
        [{ type: 'thread', vendorThreadId: 'cdx_1' }],
        [],
        [
          { type: 'steer_delivered', messageId: 'msg_2' },
          { type: 'message', text: 'Added the README, with bun.' },
          {
            type: 'turn_done',
            status: 'completed',
            text: 'Added the README, with bun.',
            deliveredMessageIds: ['msg_2'],
          },
        ],
      ],
      async (read) => {
        if (read === 1) {
          // Sent before the run started: it is in the prompt or waits, and is not relayed.
          await relayEvent(RUN_ID, storage, { ...steered('msg_1', 'Too early'), ts: 0 })
          // Interrupting messages stop the run instead.
          await relayEvent(RUN_ID, storage, steered('msg_3', 'Stop', { interrupt: true }))
          await relayEvent(RUN_ID, storage, steered('msg_2', 'Use bun'))
        }
      },
    )

    const logged: unknown[] = []

    const result = await runVendorTurn(
      deps(fake.sandbox, {
        storage,
        signalRun: async (events) => {
          logged.push(...events)
        },
      }),
      args([user('Add a README')], steps),
    )

    expect(fake.steers).toEqual([
      { runKey: 'run_1_key', steer: { messageId: 'msg_2', text: 'Use bun' } },
    ])

    expect(result).toMatchObject({
      message: { role: 'assistant', content: 'Added the README, with bun.' },
      deliveredMessageIds: ['msg_2'],
    })

    // On the session's log as the agent reads it, so the message shows read and stays sent.
    expect(logged).toMatchObject([
      { type: 'shuttle.steer.delivered', payload: { messageId: 'msg_2' } },
    ])

    expect(logged[0]).not.toHaveProperty('threadId')

    // Should Looms wake the agent again for the message it already took (a lost result), that
    // turn starts no run.
    const next = fakeSandbox([])

    const again = await runVendorTurn(
      deps(next.sandbox, { storage }),
      args([
        user('Add a README'),
        user('Use bun', 'msg_2'),
        assistant('Added the README, with bun.'),
      ]),
    )

    expect(next.started).toEqual([])
    expect(again.message).toEqual({ role: 'assistant', content: '' })
  })

  test("wait for the agent's next turn where it cannot take them mid-run", async () => {
    const heard: BridgeSteer[] = []
    const storage = memoryStorage()

    const live = registerLiveVendorRun(RUN_ID, THREAD_ID, {
      runKey: 'run_1_cursor',
      midRunSteer: false,
      since: 0,
      steer: async (steer) => {
        heard.push(steer)
        return true
      },
    })

    await relayEvent(RUN_ID, storage, steered('msg_1', 'Also lint'))
    live.release()

    expect(heard).toEqual([])

    // The message sits before the reply it arrived during; the next turn prompts with it.
    const first = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'Done.' }]])

    await runVendorTurn(deps(first.sandbox, { storage }), args([user('Add a README')]))

    const second = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'Linted.' }]])

    await runVendorTurn(
      deps(second.sandbox, { storage, newRunKey: () => 'key2' }),
      args([user('Add a README'), user('Also lint'), assistant('Done.')]),
    )

    expect(second.started[0]?.request).toMatchObject({ prompt: 'Also lint' })
  })
})

describe('ask_user from a vendor agent', () => {
  test("raises the session's question gate and hands the agent the person's answer", async () => {
    const signalled: EventInput[] = []

    const storage = memoryStorage()

    const fake = fakeSandbox(
      [
        [{ type: 'user_question', id: QUESTION_ID, questions: [question] }],
        [],
        [{ type: 'turn_done', status: 'completed', text: 'Used Postgres.' }],
      ],
      async (read) => {
        if (read === 1) {
          await relayEvent(
            RUN_ID,
            storage,
            committed('approval.decided', {
              approvalId: vendorAskApprovalId(QUESTION_ID),
              actionId: 'answer',
              outcome: 'approve',
              payload: {
                answers: [
                  { question: question.question, selected: [], other: 'Postgres, the one we run' },
                ],
              },
            }),
          )
        }
      },
    )

    await runVendorTurn(
      deps(fake.sandbox, {
        storage,
        signalRun: async (events) => {
          signalled.push(...events)
        },
      }),
      args([user('Add a cache')]),
    )

    expect(fake.started[0]?.request).toMatchObject({ shuttleTools: { askUser: true } })

    const [requested, ...rest] = signalled

    expect(rest).toEqual([])

    expect(requested).toMatchObject({
      type: 'approval.requested',
      threadId: THREAD_ID,
      payload: { approvalId: vendorAskApprovalId(QUESTION_ID) },
    })

    const { schema } = z.object({ schema: AskUserGateQuestions }).parse(requested?.payload)

    expect(schema[ASK_USER_SCHEMA_KEY]).toEqual({ questions: [question] })

    expect(fake.answers).toEqual([
      {
        runKey: 'run_1_key',
        questionId: QUESTION_ID,
        answer: {
          kind: 'answered',
          answers: [
            { question: question.question, selected: [], other: 'Postgres, the one we run' },
          ],
        },
      },
    ])
  })

  test('closes the gate of a question nobody answered once the run ends', async () => {
    const signalled: EventInput[] = []

    const fake = fakeSandbox([
      [{ type: 'user_question', id: QUESTION_ID, questions: [question] }],
      [{ type: 'turn_done', status: 'interrupted', text: '' }],
    ])

    await runVendorTurn(
      deps(fake.sandbox, {
        signalRun: async (events) => {
          signalled.push(...events)
        },
      }),
      args([user('Add a cache')]),
    )

    expect(signalled.map((event) => event.type)).toEqual([
      'approval.requested',
      'approval.timed_out',
    ])

    expect(signalled[1]?.payload).toEqual({ approvalId: vendorAskApprovalId(QUESTION_ID) })
  })

  test('tells the agent nobody can answer where the session has no gate to raise', async () => {
    const fake = fakeSandbox([
      [
        { type: 'user_question', id: QUESTION_ID, questions: [question] },
        { type: 'turn_done', status: 'completed', text: 'Went with Redis.' },
      ],
    ])

    await runVendorTurn(deps(fake.sandbox), args([user('Add a cache')]))

    expect(fake.started[0]?.request).not.toHaveProperty('shuttleTools.askUser')

    expect(fake.answers).toEqual([
      {
        runKey: 'run_1_key',
        questionId: QUESTION_ID,
        answer: { kind: 'cancelled', reason: 'nobody can be asked in this session' },
      },
    ])
  })

  test('a decision the person leaves to the agent tells it to use its judgment', async () => {
    const storage = memoryStorage()

    const fake = fakeSandbox(asksThenDone, async (read) => {
      if (read === 1) {
        await relayEvent(RUN_ID, storage, decided({ actionId: 'defer', outcome: 'reject' }))
      }
    })

    await runVendorTurn(
      deps(fake.sandbox, { storage, signalRun: async () => {} }),
      args([user('Add a cache')]),
    )

    expect(fake.answers.map(({ answer }) => answer)).toEqual([{ kind: 'deferred' }])
  })

  test('an answer the sandbox could not take is tried again, and handed over once', async () => {
    const storage = memoryStorage()

    const fake = fakeSandbox(asksThenDone, async (read) => {
      if (read === 1) {
        await relayEvent(RUN_ID, storage, decided(redis))
      }
    })

    let attempts = 0

    await runVendorTurn(
      deps(
        {
          ...fake.sandbox,
          sendAskAnswer: async (...sent) => {
            attempts += 1

            if (attempts === 1) {
              throw new Error('the sandbox is unreachable')
            }

            return fake.sandbox.sendAskAnswer(...sent)
          },
        },
        { storage, signalRun: async () => {} },
      ),
      args([user('Add a cache')]),
    )

    expect(attempts).toBe(2)
    expect(fake.answers).toHaveLength(1)
    // Nothing of it is left once the agent has it.
    expect([...storage.values.keys()].filter((key) => key.includes('answer'))).toEqual([])
  })

  test('an answer given while no turn follows the run reaches it when one rejoins', async () => {
    const storage = memoryStorage()
    const signalled: EventInput[] = []

    const signalRun = async (events: readonly EventInput[]) => {
      signalled.push(...events)
    }

    // The first turn is lost once the agent has asked.
    const first = fakeSandbox(asksThenDone, async (read) => {
      if (read === 1) {
        throw new Error('the sandbox is unreachable')
      }
    })

    await runVendorTurn(
      deps(first.sandbox, { storage, signalRun }),
      args([user('Add a cache')]),
    ).then(
      () => expect.unreachable(),
      () => {},
    )

    await relayEvent(RUN_ID, storage, decided(redis))

    const second = fakeSandbox([[], [{ type: 'turn_done', status: 'completed', text: 'Done.' }]])

    await runVendorTurn(deps(second.sandbox, { storage, signalRun }), args([user('Add a cache')]))

    expect(second.started).toEqual([])
    expect(second.answers.map(({ questionId }) => questionId)).toEqual([QUESTION_ID])
    // The gate was decided, so the end of the run does not close it as unanswered.
    expect(signalled.map((event) => event.type)).toEqual(['approval.requested'])
  })
})

describe('interrupt and send', () => {
  test('stops the run, then resumes the conversation with the new message', async () => {
    const started: AgentRunInput[] = []
    const stopped: string[] = []
    let seq = 0

    const sandbox: VendorTurnDeps['sandbox'] = {
      ...fakeSandbox([]).sandbox,
      startAgentRun: async (input) => {
        started.push(input)
        return { started: true }
      },
      // The first run works until it is stopped; the second answers at once.
      readAgentEvents: async (runKey, offset) => {
        await Bun.sleep(1)

        const body: BridgeEventBody[] =
          runKey === 'run_1_key2'
            ? [{ type: 'turn_done', status: 'completed', text: 'Switched to bun.' }]
            : stopped.includes(runKey)
              ? [{ type: 'turn_done', status: 'interrupted', text: '' }]
              : offset === 0
                ? [
                    { type: 'thread', vendorThreadId: 'cdx_1' },
                    { type: 'text_delta', delta: 'Writing it with npm' },
                  ]
                : []

        const events = body.map((event) => {
          seq += 1
          return { ...event, seq, at: seq }
        })

        return {
          events,
          offset: offset + events.length,
          done: events.some((event) => event.type === 'turn_done'),
        }
      },
      stopAgentRun: async (runKey) => {
        stopped.push(runKey)
        return { ok: true }
      },
    }

    const storage = memoryStorage()
    const keys = ['key', 'key2']
    const turnDeps = deps(sandbox, { storage, newRunKey: () => keys.shift() ?? 'spare' })
    const stop = new AbortController()

    const firstTurn = (async () => {
      try {
        await runVendorTurn(turnDeps, args([user('Add a README')], [], stop))

        return 'finished'
      } catch (error) {
        return error instanceof Error ? error.message : 'not an error'
      }
    })()

    while (started.length === 0) {
      await Bun.sleep(1)
    }

    // Looms ends the interrupted call at once and makes the next one while the run still stops.
    stop.abort()

    const second = await runVendorTurn(
      turnDeps,
      args([user('Add a README'), user('Stop, use bun instead')]),
    )

    expect(await firstTurn).toBe('Aborted')
    expect(stopped).toEqual(['run_1_key'])
    expect(started.map((input) => input.runKey)).toEqual(['run_1_key', 'run_1_key2'])

    expect(started[1]?.request).toMatchObject({
      prompt: 'Stop, use bun instead',
      vendorThreadId: 'cdx_1',
    })

    expect(second.message).toEqual({ role: 'assistant', content: 'Switched to bun.' })
  })
})
