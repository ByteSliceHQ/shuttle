import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { claudeSignedIn, claudeSteerText, runClaudeLogin, runClaudeTurn } from './claude.ts'
import type {
  BridgeDeliverSteer,
  BridgeEventBody,
  BridgeSteerInbox,
  BridgeTurnRequest,
} from './protocol.ts'

const bin = join(import.meta.dir, 'testing/fake-claude.ts')
const request: BridgeTurnRequest = { harness: 'claude-code', prompt: 'Fix it', cwd: tmpdir() }

async function withEnv<T>(env: Record<string, string>, run: () => Promise<T>): Promise<T> {
  const before = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]))

  Object.assign(process.env, env)

  try {
    return await run()
  } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  }
}

async function turn(
  mode: string,
  overrides: Partial<BridgeTurnRequest> = {},
  signal = new AbortController().signal,
): Promise<BridgeEventBody[]> {
  const events: BridgeEventBody[] = []

  await withEnv({ FAKE_CLAUDE_MODE: mode }, () =>
    runClaudeTurn({ ...request, ...overrides }, (event) => events.push(event), signal, { bin }),
  )

  return events
}

describe('claude turn', () => {
  test('maps a Claude Code stream onto bridge events', async () => {
    expect(await turn('turn')).toEqual([
      { type: 'thread', vendorThreadId: 'sess_new', model: 'claude-test' },
      { type: 'thought_delta', delta: 'Look at the file.' },
      { type: 'thought', text: 'Look at the file.' },
      { type: 'tool_started', id: 'tool_1', kind: 'command', title: 'ls' },
      { type: 'tool_started', id: 'tool_2', kind: 'file_change', title: 'Edit src/a.ts' },
      {
        type: 'tool_finished',
        id: 'tool_1',
        kind: 'command',
        title: 'ls',
        status: 'completed',
        output: 'a.ts',
      },
      {
        type: 'tool_finished',
        id: 'tool_2',
        kind: 'file_change',
        title: 'Edit src/a.ts',
        status: 'failed',
        output: 'no match',
      },
      { type: 'text_delta', delta: 'Done.' },
      { type: 'message', text: 'Done.' },
      { type: 'usage', input: 100, output: 5 },
      { type: 'turn_done', status: 'completed', text: 'Done.' },
    ])
  })

  test("loads the session's bundles as plugins, one flag each, and none without any", async () => {
    const withPlugins = await turn('plugins', { plugins: ['/skills/house', '/skills/more'] })

    expect(withPlugins.at(-1)).toEqual({
      type: 'turn_done',
      status: 'completed',
      text: '/skills/house /skills/more',
    })

    expect((await turn('plugins')).at(-1)).toEqual({
      type: 'turn_done',
      status: 'completed',
      text: '',
    })
  })

  test('resumes the session it is given', async () => {
    expect((await turn('turn', { vendorThreadId: 'sess_old' }))[0]).toEqual({
      type: 'thread',
      vendorThreadId: 'sess_old',
      model: 'claude-test',
    })
  })

  test('starts a new session when the old one no longer exists', async () => {
    const events = await turn('turn', { vendorThreadId: 'lost' })

    expect(events[0]).toMatchObject({ type: 'thread', vendorThreadId: 'sess_new' })
    expect(events.at(-1)).toMatchObject({ type: 'turn_done', status: 'completed' })
  })

  test('tells a new session what was said, and not one that is still there', async () => {
    const recap = 'The person: Add a price box.'
    const lost = await turn('echo-prompt', { vendorThreadId: 'lost', recap })
    const kept = await turn('echo-prompt', { vendorThreadId: 'sess_old', recap })

    expect(lost.at(-1)).toMatchObject({
      type: 'turn_done',
      text: `<shuttle_recap>\n${recap}\n</shuttle_recap>\n\n${request.prompt}`,
    })

    expect(kept.at(-1)).toMatchObject({ type: 'turn_done', text: request.prompt })
  })

  test('reports a signed-out agent as a failed turn with its message', async () => {
    expect((await turn('unauthenticated')).at(-1)).toEqual({
      type: 'turn_done',
      status: 'failed',
      text: '',
      error: 'Not logged in · Please run /login',
    })
  })

  test('an abort interrupts the turn', async () => {
    const controller = new AbortController()
    const pending = turn('hang', {}, controller.signal)

    setTimeout(() => controller.abort(), 200)

    expect((await pending).at(-1)).toEqual({ type: 'turn_done', status: 'interrupted', text: '' })
  })

  test('a missing binary ends the turn as failed', async () => {
    const events: BridgeEventBody[] = []

    await runClaudeTurn(request, (event) => events.push(event), new AbortController().signal, {
      bin: '/nonexistent/shuttle-fake-claude',
    })

    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ type: 'turn_done', status: 'failed' })
  })
})

async function login(code: string): Promise<{ events: BridgeEventBody[]; signedIn: boolean }> {
  const events: BridgeEventBody[] = []
  const home = mkdtempSync(join(tmpdir(), 'shuttle-claude-home-'))

  return withEnv({ HOME: home }, async () => {
    await runClaudeLogin(
      (event) => events.push(event),
      new AbortController().signal,
      async () => code,
      { bin },
    )

    return { events, signedIn: await claudeSignedIn({ bin }) }
  })
}

describe('claude login', () => {
  test('shows the link, passes the pasted code to Claude Code, and reports success', async () => {
    const { events, signedIn } = await login(' good-code ')

    expect(events).toEqual([
      {
        type: 'login_prompt',
        url: 'https://example.test/oauth?state=abc',
        code: '',
        needsCode: true,
      },
      { type: 'login_done', success: true },
    ])

    expect(signedIn).toBe(true)
  })

  test('reports failure when Claude Code rejects the code', async () => {
    const { events, signedIn } = await login('bad-code')

    expect(events.at(-1)).toMatchObject({ type: 'login_done', success: false })
    expect(signedIn).toBe(false)
  })

  test('an abort cancels sign-in', async () => {
    const controller = new AbortController()
    const events: BridgeEventBody[] = []

    const pending = runClaudeLogin(
      (event) => events.push(event),
      controller.signal,
      () => new Promise<string>(() => {}),
      { bin },
    )

    setTimeout(() => controller.abort(), 300)
    await pending

    expect(events.at(-1)).toEqual({
      type: 'login_done',
      success: false,
      error: 'sign-in was cancelled',
    })
  })
})

/** An inbox that keeps the harness's delivery function, for a test to call when it likes. */
function heldInbox() {
  let deliver: BridgeDeliverSteer | undefined
  let released = false

  const inbox: BridgeSteerInbox = {
    accept: (next) => {
      deliver = next

      return () => {
        released = true
      }
    },
  }

  return {
    inbox,
    send: (messageId: string, text: string) =>
      deliver === undefined ? Promise.resolve(false) : deliver({ messageId, text }),
    released: () => released,
  }
}

describe('claude steering', () => {
  test('writes a message to the running agent and knows it landed from its replay', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shuttle-claude-steer-'))
    const inputFile = join(dir, 'input.json')
    const held = heldInbox()
    const events: BridgeEventBody[] = []
    let taken: Promise<boolean> | undefined

    await withEnv({ FAKE_CLAUDE_MODE: 'steer', FAKE_CLAUDE_INPUT_FILE: inputFile }, () =>
      runClaudeTurn(
        request,
        (event) => {
          events.push(event)

          // The person writes while the agent's first tool runs.
          if (event.type === 'tool_started') {
            taken = held.send('msg_1', 'Use bun')
          }
        },
        new AbortController().signal,
        { bin, steers: held.inbox },
      ),
    )

    expect(await taken).toBe(true)
    expect(held.released()).toBe(true)
    expect(JSON.parse(readFileSync(inputFile, 'utf8'))).toEqual(['Fix it', 'Use bun'])

    expect(events.at(-1)).toEqual({
      type: 'turn_done',
      status: 'completed',
      text: 'Heard: Use bun',
    })
  })

  test('puts the prompt first even when a message was already waiting', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shuttle-claude-steer-'))
    const inputFile = join(dir, 'input.json')
    const outcomes: boolean[] = []

    const inbox: BridgeSteerInbox = {
      accept: (deliver) => {
        void deliver({ messageId: 'msg_early', text: 'Early' }).then((taken) =>
          outcomes.push(taken),
        )

        return () => {}
      },
    }

    await withEnv({ FAKE_CLAUDE_MODE: 'steer', FAKE_CLAUDE_INPUT_FILE: inputFile }, () =>
      runClaudeTurn(request, () => {}, new AbortController().signal, { bin, steers: inbox }),
    )

    expect(outcomes).toEqual([true])
    expect(JSON.parse(readFileSync(inputFile, 'utf8'))).toEqual(['Fix it', 'Early'])
  })

  test('refuses a message once the run is over, so it waits for the next turn', async () => {
    const held = heldInbox()

    await withEnv({ FAKE_CLAUDE_MODE: 'turn' }, () =>
      runClaudeTurn(request, () => {}, new AbortController().signal, { bin, steers: held.inbox }),
    )

    expect(await held.send('msg_late', 'Too late')).toBe(false)
  })

  test('names attached files the text does not already mention', () => {
    expect(
      claudeSteerText({
        messageId: 'msg_2',
        text: 'See /tmp/a.png',
        attachments: [
          { path: '/tmp/a.png', mediaType: 'image/png' },
          { path: '/tmp/b.txt', mediaType: 'text/plain' },
        ],
      }),
    ).toBe('See /tmp/a.png\n\nAttached: /tmp/b.txt')
  })
})
