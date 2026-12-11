/**
 * Records a session for `createSessionReplay` (`@shuttle/react`), by running one: the session
 * module, its routing and its conductor thread are the real ones, in memory. The conductor has no
 * model behind it. It follows the script below, and its tools answer from the script too.
 *
 * What a model would stream is not on a session's log, so two things are added afterwards and
 * are not from the run: the text of each reply as `agent.turn.text_delta` events before it, and a
 * thought ahead of each burst of work. Everything else is as the session recorded it.
 *
 *   bun run packages/engine/scripts/record-session.ts > examples/custom-ade/src/recording.json
 */
import { setTimeout as sleep } from 'node:timers/promises'

import { z } from 'zod'

import { agent, defineAgent, defineTool, type AgentDefinition } from '@swirls/looms/agent'
import { approval } from '@swirls/looms/approval'
import { type JsonValue } from '@swirls/looms/core'
import { evaluator } from '@swirls/looms/evaluator'
import { createLooms } from '@swirls/looms/runtime'

import { intake } from '../src/agents/intake'
import { codingSession, say, shuttleSession } from '../src/session/module'
import { fakeEnv } from '../src/testing/fake-env'

const TextInput = z.object({
  text: z.string().optional(),
  sessionRunId: z.string().optional(),
  playbookRunId: z.string().nullable().optional(),
  brief: z.string().optional(),
  workers: z.array(z.string()).optional(),
})

interface Call {
  readonly name: string
  readonly arguments: { readonly [key: string]: JsonValue }
  /** What the tool answers, and how long it takes to. */
  readonly result: JsonValue
  readonly takesMs: number
}

interface Step {
  /** What the agent thinks before it acts. Added to the recording, not said by the run. */
  readonly thought?: string
  readonly calls?: readonly Call[]
  /** What the agent says. A step with this and no calls ends the turn. */
  readonly says?: string
}

const LIMITER = `import type { Redis } from './redis'

export interface Limit {
  readonly max: number
  readonly windowSeconds: number
}

/** Counts one attempt for \`key\`, and says whether it is within the limit. */
export async function allow(redis: Redis, key: string, limit: Limit): Promise<boolean> {
  const count = await redis.incr(key)

  if (count === 1) {
    await redis.expire(key, limit.windowSeconds)
  }

  return count <= limit.max
}
`

const FIRST_TASK: readonly Step[] = [
  {
    thought:
      'The signup route is the place to start. I need to see how it reads the request and whether anything already counts attempts, then find where Redis is set up so the limiter can share that client.',
    calls: [
      {
        name: 'grep',
        arguments: { pattern: 'signup', path: 'src' },
        result: {
          matches: [
            'src/routes/signup.ts:12:export async function signup(request: Request) {',
            'src/routes/index.ts:8:  router.post("/signup", signup)',
            'src/emails/welcome.ts:3:// Sent after signup',
          ],
        },
        takesMs: 420,
      },
      {
        name: 'read_file',
        arguments: { path: 'src/routes/signup.ts' },
        result: { path: 'src/routes/signup.ts', lines: 48 },
        takesMs: 380,
      },
      {
        name: 'read_file',
        arguments: { path: 'src/lib/redis.ts' },
        result: { path: 'src/lib/redis.ts', lines: 21 },
        takesMs: 350,
      },
    ],
  },
  {
    calls: [
      {
        name: 'read_file',
        arguments: { path: 'test/signup.test.ts' },
        result: { path: 'test/signup.test.ts', lines: 64 },
        takesMs: 360,
      },
      {
        name: 'bash',
        arguments: { command: 'bun test test/signup.test.ts' },
        result: { exitCode: 0, output: ' 6 pass\n 0 fail\nRan 6 tests across 1 file. [212.00ms]' },
        takesMs: 2400,
      },
    ],
  },
  {
    thought:
      'A fixed window in Redis is enough here: one counter per address, expiring after a minute. The limiter goes in its own module so other routes can use it, and signup answers 429 with Retry-After when it refuses.',
    calls: [
      {
        name: 'write_file',
        arguments: { path: 'src/lib/rate-limit.ts', content: LIMITER },
        result: { path: 'src/lib/rate-limit.ts', ok: true },
        takesMs: 520,
      },
      {
        name: 'edit_file',
        arguments: {
          path: 'src/routes/signup.ts',
          old_text: 'const body = await request.json()',
          new_text:
            'if (!(await allow(redis, `signup:${addressOf(request)}`, SIGNUP_LIMIT))) {\n    return tooManyRequests(SIGNUP_LIMIT.windowSeconds)\n  }\n\n  const body = await request.json()',
        },
        result: { path: 'src/routes/signup.ts', replacements: 1 },
        takesMs: 460,
      },
      {
        name: 'edit_file',
        arguments: {
          path: 'test/signup.test.ts',
          old_text: "describe('signup', () => {",
          new_text:
            "describe('signup', () => {\n  test('refuses the sixth attempt in a minute', async () => {",
        },
        result: { path: 'test/signup.test.ts', replacements: 1 },
        takesMs: 440,
      },
    ],
  },
  {
    calls: [
      {
        name: 'bash',
        arguments: { command: 'bun test' },
        result: {
          exitCode: 1,
          output:
            ' 41 pass\n 1 fail\n\ntest/signup.test.ts:\n(fail) signup > refuses the sixth attempt in a minute\n  Expected: 429\n  Received: 201',
        },
        takesMs: 3100,
      },
    ],
  },
  {
    thought:
      'The test shares one Redis key across cases because every request in the suite comes from the same address, and an earlier case clears the store. The counter has to be set before the expiry is read, which it is. The real fault is the test harness: it builds a new fake Redis per request. I will give the suite one store.',
    calls: [
      {
        name: 'edit_file',
        arguments: {
          path: 'test/signup.test.ts',
          old_text: 'const redis = () => fakeRedis()',
          new_text: 'const store = fakeRedis()\nconst redis = () => store',
        },
        result: { path: 'test/signup.test.ts', replacements: 1 },
        takesMs: 430,
      },
      {
        name: 'bash',
        arguments: { command: 'bun test' },
        result: { exitCode: 0, output: ' 42 pass\n 0 fail\nRan 42 tests across 9 files. [1.84s]' },
        takesMs: 2900,
      },
    ],
  },
  {
    says: `Signup is now limited to **5 attempts a minute for each address**.

- \`src/lib/rate-limit.ts\` is new: a fixed-window counter in Redis that any route can use.
- \`src/routes/signup.ts\` checks it before reading the body, and answers \`429\` with \`Retry-After\` when it refuses.
- \`test/signup.test.ts\` covers the sixth attempt. The suite built a new fake Redis for every request, so I gave it one store.

\`\`\`ts
if (!(await allow(redis, \`signup:\${addressOf(request)}\`, SIGNUP_LIMIT))) {
  return tooManyRequests(SIGNUP_LIMIT.windowSeconds)
}
\`\`\`

All 42 tests pass. The limit is a constant in the route for now.`,
  },
]

const SECOND_TASK: readonly Step[] = [
  {
    thought:
      'Each route should name its own limit, with a default. A small table keyed by route keeps it in one place and lets the environment override a number without a deploy.',
    calls: [
      {
        name: 'read_file',
        arguments: { path: 'src/config.ts' },
        result: { path: 'src/config.ts', lines: 37 },
        takesMs: 340,
      },
      {
        name: 'edit_file',
        arguments: {
          path: 'src/config.ts',
          old_text: 'export const config = {',
          new_text:
            'export const limits = {\n  signup: { max: envNumber("SIGNUP_LIMIT", 5), windowSeconds: 60 },\n  login: { max: envNumber("LOGIN_LIMIT", 10), windowSeconds: 60 },\n} satisfies Record<string, Limit>\n\nexport const config = {',
        },
        result: { path: 'src/config.ts', replacements: 1 },
        takesMs: 450,
      },
      {
        name: 'edit_file',
        arguments: {
          path: 'src/routes/signup.ts',
          old_text: 'SIGNUP_LIMIT',
          new_text: 'limits.signup',
        },
        result: { path: 'src/routes/signup.ts', replacements: 2 },
        takesMs: 410,
      },
      {
        name: 'bash',
        arguments: { command: 'bun test && bun run check-types' },
        result: { exitCode: 0, output: ' 42 pass\n 0 fail\n$ tsc --noEmit' },
        takesMs: 4200,
      },
    ],
  },
  {
    says: `Limits now live in \`src/config.ts\`, one entry for each route, and \`SIGNUP_LIMIT\` or \`LOGIN_LIMIT\` in the environment overrides the number. Signup reads \`limits.signup\`; login has an entry ready but does not check it yet. Tests and types pass.`,
  },
]

/** A conductor that does what the script says, one step for each model turn. */
function scriptedConductor(): AgentDefinition {
  const tasks = [FIRST_TASK, SECOND_TASK]
  const results = new Map<string, Call>()
  let task = 0
  let step = 0
  let calls = 0

  const tool = (name: string) =>
    defineTool({
      name,
      description: name,
      handler: async (input: JsonValue) => {
        const call = results.get(`${name}:${JSON.stringify(input)}`)

        await sleep(call?.takesMs ?? 300)

        return call?.result ?? {}
      },
    })

  return defineAgent({
    name: 'conductor',
    input: TextInput,
    instructions: 'Conduct.',
    conversational: true,
    maxTurns: 500,
    tools: ['grep', 'read_file', 'write_file', 'edit_file', 'bash'].map(tool),
    runTurn: async () => {
      const next = tasks[task]?.[step]

      // The time a model takes to answer.
      await sleep(next?.says === undefined ? 900 : 1600)

      if (next === undefined) {
        return { message: { role: 'assistant', content: 'Nothing left to do.' }, done: true }
      }

      step += 1

      if (next.says !== undefined) {
        task += 1
        step = 0

        return { message: { role: 'assistant', content: next.says }, done: true }
      }

      const toolCalls = (next.calls ?? []).map((call) => {
        calls += 1
        results.set(`${call.name}:${JSON.stringify(call.arguments)}`, call)

        return { id: `tc_${calls}`, name: call.name, arguments: call.arguments }
      })

      return { message: { role: 'assistant', content: '', toolCalls }, toolCalls }
    },
  })
}

const quiet = (name: string) =>
  defineAgent({
    name,
    input: TextInput,
    instructions: name,
    runTurn: () => ({ message: { role: 'assistant', content: 'ok' }, done: true }),
  })

interface Recorded {
  at: number
  type: string
  payload?: JsonValue
  threadId?: string
  parentThreadId?: string
  ephemeral?: boolean
}

const Message = z.object({
  message: z.object({ role: z.literal('assistant'), content: z.string().min(1) }),
  turn: z.number().optional(),
})

const Turn = z.object({ turn: z.number().optional() })

/** How long before a reply its first word shows, and before a burst of work its thought ends. */
const STREAM_MS = 1400
const THOUGHT_MS = 800

async function main() {
  const looms = createLooms({
    modules: [
      agent({
        definitions: [scriptedConductor(), quiet('narrator'), quiet('worker'), quiet('reflector')],
      }),
      evaluator({ definitions: [intake] }),
      approval(),
      shuttleSession({ definitions: [codingSession], env: fakeEnv() }),
    ],
  })

  const settled = async (runId: string, replies: number) => {
    for (;;) {
      const events = await looms.getEvents(runId)

      const said = events.filter(
        (event) => event.type === 'agent.message' && Message.safeParse(event.payload).success,
      )

      if (said.length >= replies) {
        return events
      }

      await sleep(200)
    }
  }

  try {
    const { runId } = await looms.launch(codingSession, {
      goal: 'Add rate limiting to the signup endpoint. Five attempts a minute for each address.',
      lessons: [],
      playbookVersion: 0,
    })

    await settled(runId, 1)
    // Long enough to read the answer before the next message goes in.
    await sleep(2500)

    await looms.signal(runId, [
      say({
        messageId: 'm_followup',
        text: 'Make the limit configurable for each route.',
        forceKind: 'task',
      }),
    ])

    const events = await settled(runId, 2)
    await sleep(600)

    const all = await looms.getEvents(runId)
    const log = all.length > events.length ? all : events
    const start = log[0]?.ts ?? 0

    const thoughts = [...FIRST_TASK, ...SECOND_TASK].flatMap((step) =>
      step.thought === undefined ? [] : [step.thought],
    )

    const recording: Recorded[] = []
    const thoughtFor = new Set<string>()

    for (const event of log) {
      const at = event.ts - start

      const base: Recorded = {
        at,
        type: event.type,
        payload: event.payload,
        ...(event.threadId === null || event.threadId === undefined
          ? null
          : { threadId: event.threadId }),
        ...(event.parentThreadId === null || event.parentThreadId === undefined
          ? null
          : { parentThreadId: event.parentThreadId }),
      }

      const reply = event.type === 'agent.message' ? Message.safeParse(event.payload) : null

      // The reply's text, as a model would have streamed it in the moments before.
      if (reply?.success === true && event.threadId !== null && event.threadId !== undefined) {
        const words = reply.data.message.content.split(/(?<=\s)/)
        const each = STREAM_MS / words.length

        words.forEach((delta, index) => {
          recording.push({
            at: Math.round(at - STREAM_MS + index * each),
            type: 'agent.turn.text_delta',
            payload: { delta, turn: reply.data.turn ?? 0 },
            threadId: event.threadId ?? undefined,
            ephemeral: true,
          })
        })
      }

      // A thought ahead of the first call of a scripted step that has one.
      if (event.type === 'agent.tool_call.requested' && event.threadId !== null) {
        const turn = Turn.parse(event.payload).turn ?? 0
        const key = `${event.threadId}:${turn}`

        const scripted = [...FIRST_TASK, ...SECOND_TASK].filter((step) => step.calls)[
          thoughtFor.size
        ]

        if (!thoughtFor.has(key)) {
          thoughtFor.add(key)

          if (scripted?.thought !== undefined && thoughts.includes(scripted.thought)) {
            const words = scripted.thought.split(/(?<=\s)/)
            const each = THOUGHT_MS / words.length

            words.forEach((delta, index) => {
              recording.push({
                at: Math.round(at - THOUGHT_MS - 60 + index * each),
                type: 'shuttle.turn.thinking_delta',
                payload: { delta, turn },
                threadId: event.threadId ?? undefined,
                ephemeral: true,
              })
            })

            recording.push({
              at: at - 40,
              type: 'shuttle.turn.thought',
              payload: { text: scripted.thought, turn, durationMs: 6000 + words.length * 90 },
              threadId: event.threadId ?? undefined,
            })
          }
        }
      }

      recording.push(base)
    }

    recording.sort((left, right) => left.at - right.at)
    process.stdout.write(`${JSON.stringify(recording, null, 1)}\n`)
  } finally {
    await looms.stop()
  }
}

await main()
