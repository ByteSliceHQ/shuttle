import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  codexSteerInput,
  listCodexModels,
  runCodexLogin,
  runCodexTurn,
  unwrapShell,
} from './codex.ts'
import type {
  BridgeDeliverSteer,
  BridgeEventBody,
  BridgeSteer,
  BridgeSteerInbox,
  BridgeTurnRequest,
} from './protocol.ts'

const fake = [process.execPath, join(import.meta.dir, 'testing/fake-codex.ts')]

const request: BridgeTurnRequest = {
  harness: 'codex',
  prompt: 'Run the tests',
  cwd: '/workspace/repos/demo',
}

async function withMode<T>(mode: string, run: () => Promise<T>): Promise<T> {
  process.env.FAKE_CODEX_MODE = mode

  try {
    return await run()
  } finally {
    delete process.env.FAKE_CODEX_MODE
  }
}

async function turn(
  mode: string,
  overrides: Partial<BridgeTurnRequest> = {},
  signal = new AbortController().signal,
): Promise<BridgeEventBody[]> {
  const events: BridgeEventBody[] = []

  await withMode(mode, () =>
    runCodexTurn({ ...request, ...overrides }, (event) => events.push(event), signal, {
      command: fake,
      interruptGraceMs: 2_000,
    }),
  )

  return events
}

describe('codex turn', () => {
  test('maps a Codex turn onto bridge events', async () => {
    expect(await turn('turn')).toEqual([
      { type: 'thread', vendorThreadId: 'thr_new', model: 'gpt-test' },
      { type: 'thought_delta', delta: 'Checking the tests.' },
      { type: 'thought', text: 'Checking the tests.' },
      { type: 'tool_started', id: 'item_web', kind: 'web_search', title: 'bun test docs' },
      {
        type: 'tool_finished',
        id: 'item_web',
        kind: 'web_search',
        title: 'bun test docs',
        status: 'completed',
      },
      { type: 'tool_started', id: 'item_cmd', kind: 'command', title: 'bun test' },
      {
        type: 'tool_finished',
        id: 'item_cmd',
        kind: 'command',
        title: 'bun test',
        status: 'completed',
        output: '3 pass',
        exitCode: 0,
      },
      { type: 'tool_started', id: 'item_patch', kind: 'file_change', title: 'src/a.ts, src/b.ts' },
      {
        type: 'tool_finished',
        id: 'item_patch',
        kind: 'file_change',
        title: 'src/a.ts, src/b.ts',
        status: 'failed',
      },
      { type: 'text_delta', delta: 'All ' },
      { type: 'text_delta', delta: 'done.' },
      { type: 'message', text: 'All done.' },
      { type: 'usage', input: 120, output: 30, contextWindow: 400_000 },
      { type: 'turn_done', status: 'completed', text: 'All done.' },
    ])
  })

  test('continues the vendor thread it is given', async () => {
    const events = await turn('turn', { vendorThreadId: 'thr_existing' })

    expect(events[0]).toEqual({ type: 'thread', vendorThreadId: 'thr_existing' })
    expect(events.at(-1)).toMatchObject({ type: 'turn_done', status: 'completed' })
  })

  test('tells a new thread what was said, when the old one no longer exists', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'codex-input-')), 'input.json')

    process.env.FAKE_CODEX_INPUT_FILE = file

    try {
      const recap = 'The person: Add a price box.'

      const lost = await turn('turn', { vendorThreadId: 'lost', recap })

      expect(lost[0]).toMatchObject({ type: 'thread', vendorThreadId: 'thr_new' })
      expect(readFileSync(file, 'utf8')).toContain('<shuttle_recap>\\nThe person: Add a price box.')

      // A conversation that is still there has it already.
      await turn('turn', { vendorThreadId: 'thr_existing', recap })
      expect(readFileSync(file, 'utf8')).not.toContain('price box')
    } finally {
      delete process.env.FAKE_CODEX_INPUT_FILE
    }
  })

  test('goes on when an agent it started to help it finishes first', async () => {
    const command = { id: 'item_helper_cmd', kind: 'command', title: 'git diff' }
    const [opened, ...rest] = await turn('turn')

    // The helper's command is work of this turn. Its words, its count and its end are not.
    expect(await turn('helper')).toEqual([
      ...(opened === undefined ? [] : [opened]),
      { type: 'tool_started', ...command, kind: 'command' },
      { type: 'tool_finished', ...command, kind: 'command', status: 'completed', exitCode: 0 },
      ...rest,
    ])
  })

  test('an abort interrupts the turn', async () => {
    const controller = new AbortController()
    const pending = turn('hang', {}, controller.signal)

    setTimeout(() => controller.abort(), 150)

    expect((await pending).at(-1)).toEqual({ type: 'turn_done', status: 'interrupted', text: '' })
  })

  test('a crashed agent ends the turn as failed', async () => {
    const last = (await turn('crash')).at(-1)

    expect(last).toMatchObject({ type: 'turn_done', status: 'failed' })
    expect(last && 'error' in last ? last.error : '').toContain('exited')
  })

  test('a missing binary ends the turn as failed', async () => {
    const events: BridgeEventBody[] = []

    await runCodexTurn(request, (event) => events.push(event), new AbortController().signal, {
      command: ['/nonexistent/shuttle-fake-codex'],
    })

    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ type: 'turn_done', status: 'failed' })
  })
})

describe('codex models', () => {
  test('lists the models Codex shows in its own picker', async () => {
    expect(await listCodexModels({ command: fake })).toEqual([
      {
        id: 'gpt-test',
        label: 'GPT Test',
        description: 'The workhorse.',
        efforts: ['low', 'high'],
        defaultEffort: 'low',
        isDefault: true,
      },
    ])
  })
})

describe('unwrapShell', () => {
  test('shows the script Codex ran, not its shell wrapper', () => {
    expect(unwrapShell("/bin/bash -lc 'npm run build && git status'")).toBe(
      'npm run build && git status',
    )

    expect(unwrapShell('/bin/bash -lc "echo \\"hi\\" && pwd"')).toBe('echo "hi" && pwd')
    expect(unwrapShell('git status')).toBe('git status')
  })
})

describe('codex login', () => {
  test('surfaces the device code and reports success', async () => {
    const events: BridgeEventBody[] = []

    await withMode('login', () =>
      runCodexLogin((event) => events.push(event), new AbortController().signal, {
        command: fake,
      }),
    )

    expect(events).toEqual([
      { type: 'login_prompt', url: 'https://example.test/device', code: 'ABCD-1234' },
      { type: 'login_done', success: true },
    ])
  })

  test('an abort cancels sign-in', async () => {
    const controller = new AbortController()
    const events: BridgeEventBody[] = []

    const pending = withMode('hang', () =>
      runCodexLogin((event) => events.push(event), controller.signal, { command: fake }),
    )

    setTimeout(() => controller.abort(), 150)
    await pending

    expect(events.at(-1)).toEqual({
      type: 'login_done',
      success: false,
      error: 'sign-in was cancelled',
    })
  })
})

/** An inbox that hands `steers` to the harness as soon as it can take them, and records how each went. */
function steerInbox(steers: readonly BridgeSteer[]) {
  const outcomes: boolean[] = []
  let released = 0

  const inbox: BridgeSteerInbox = {
    accept: (deliver: BridgeDeliverSteer) => {
      for (const steer of steers) {
        void deliver(steer).then((taken) => outcomes.push(taken))
      }

      return () => {
        released += 1
      }
    },
  }

  return { inbox, outcomes, released: () => released }
}

describe('codex steering', () => {
  test('passes a message into the running turn with turn/steer', async () => {
    const { inbox, outcomes, released } = steerInbox([{ messageId: 'msg_1', text: 'Use bun' }])
    const events: BridgeEventBody[] = []

    await withMode('steer', () =>
      runCodexTurn(request, (event) => events.push(event), new AbortController().signal, {
        command: fake,
        interruptGraceMs: 2_000,
        steers: inbox,
      }),
    )

    expect(outcomes).toEqual([true])
    expect(released()).toBe(1)

    expect(events.at(-1)).toEqual({
      type: 'turn_done',
      status: 'completed',
      text: 'Heard: Use bun (msg_1)',
    })
  })

  test('reports a message it could not deliver, so the engine keeps it for the next turn', async () => {
    const { inbox, outcomes } = steerInbox([{ messageId: 'msg_late', text: 'Too late' }])

    // The default fake turn ends straight away: the steer that follows has no turn to join.
    await withMode('turn', () =>
      runCodexTurn(request, () => {}, new AbortController().signal, {
        command: fake,
        interruptGraceMs: 2_000,
        steers: inbox,
      }),
    )

    await Bun.sleep(50)

    expect(outcomes).toEqual([false])
  })

  test('sends images as local files beside the text', () => {
    expect(
      codexSteerInput({
        messageId: 'msg_2',
        text: 'Look at this',
        attachments: [
          { path: '/tmp/a.png', mediaType: 'image/png' },
          { path: '/tmp/notes.txt', mediaType: 'text/plain', name: 'notes.txt' },
        ],
      }),
    ).toEqual([
      { type: 'text', text: 'Look at this', text_elements: [] },
      { type: 'localImage', path: '/tmp/a.png' },
    ])
  })
})
