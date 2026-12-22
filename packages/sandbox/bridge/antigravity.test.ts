import { describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  antigravitySignedIn,
  antigravityToolView,
  installAntigravityMcp,
  listAntigravityModels,
  parseAntigravityModels,
  runAntigravityLogin,
  runAntigravityTurn,
  type AntigravityOptions,
} from './antigravity.ts'
import { arrayField, isJsonObject, isString, parseJson, stringField } from './json.ts'
import {
  ANTIGRAVITY_COMPANION_FILES,
  ANTIGRAVITY_TOKEN_FILE,
  type BridgeEventBody,
  type BridgeTurnRequest,
} from './protocol.ts'

const bin = join(import.meta.dir, 'testing/fake-antigravity.ts')
const request: BridgeTurnRequest = { harness: 'antigravity', prompt: 'Fix it', cwd: tmpdir() }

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
  options: AntigravityOptions = {},
): Promise<BridgeEventBody[]> {
  const events: BridgeEventBody[] = []

  await withEnv({ FAKE_AGY_MODE: mode }, () =>
    runAntigravityTurn({ ...request, ...overrides }, (event) => events.push(event), signal, {
      bin,
      ...options,
    }),
  )

  return events
}

/** What the fake was given. */
interface Echo {
  readonly prompt: string
  readonly args: readonly string[]
}

/** What the fake was given, from its `echo-prompt` reply. */
function echoed(events: BridgeEventBody[]): Echo {
  const done = events.at(-1)
  const parsed = done?.type === 'turn_done' ? parseJson(done.text) : undefined

  if (!isJsonObject(parsed)) {
    return { prompt: '', args: [] }
  }

  const args = arrayField(parsed, 'args') ?? []

  return { prompt: stringField(parsed, 'prompt') ?? '', args: args.filter(isString) }
}

describe('antigravity turn', () => {
  test('maps an agy stream onto bridge events', async () => {
    expect(await turn('turn')).toEqual([
      { type: 'thread', vendorThreadId: 'conv_new', model: undefined },
      { type: 'text_delta', delta: 'Look' },
      { type: 'text_delta', delta: 'ing' },
      { type: 'message', text: 'Looking' },
      { type: 'tool_started', id: 'conv_new:2', kind: 'command', title: 'ls' },
      {
        type: 'tool_finished',
        id: 'conv_new:2',
        kind: 'command',
        title: 'ls',
        status: 'completed',
        output: 'README.md\n',
      },
      { type: 'tool_started', id: 'conv_new:3', kind: 'file_change', title: 'Edit notes.md' },
      {
        type: 'tool_finished',
        id: 'conv_new:3',
        kind: 'file_change',
        title: 'Edit notes.md',
        status: 'failed',
        output: 'read-only file system',
      },
      { type: 'text_delta', delta: 'Done.' },
      { type: 'message', text: 'Done.' },
      { type: 'usage', input: 120, output: 30 },
      { type: 'turn_done', status: 'completed', text: 'Done.' },
    ])
  })

  test('runs headless with every tool allowed, the prompt last', async () => {
    const { args } = echoed(await turn('echo-prompt', { model: 'gemini-4-neon-high' }))

    expect(args.slice(0, 5)).toEqual([
      '--output-format',
      'stream-json',
      '--dangerously-skip-permissions',
      '--model',
      'gemini-4-neon-high',
    ])

    expect(args.slice(-2)).toEqual(['--print', 'Fix it'])
  })

  test('resumes the conversation it is given', async () => {
    const events = await turn('echo-prompt', { vendorThreadId: 'conv_old' })

    expect(events[0]).toEqual({ type: 'thread', vendorThreadId: 'conv_old', model: undefined })
    expect(echoed(events).args).toContain('conv_old')
  })

  test('starts a new conversation when the old one is not on this machine', async () => {
    const events = await turn('turn', { vendorThreadId: 'lost' })

    expect(events[0]).toMatchObject({ type: 'thread', vendorThreadId: 'conv_new' })
    expect(events.at(-1)).toMatchObject({ type: 'turn_done', status: 'completed' })
  })

  test('opens a new conversation with the standing instructions', async () => {
    const opened = echoed(await turn('echo-prompt', { instructions: 'Detach dev servers.' }))

    expect(opened.prompt).toBe(
      '<shuttle_instructions>\nDetach dev servers.\n</shuttle_instructions>\n\nFix it',
    )

    const resumed = echoed(
      await turn('echo-prompt', { instructions: 'Detach dev servers.', vendorThreadId: 'c' }),
    )

    expect(resumed.prompt).toBe('Fix it')
  })

  test('reports the error agy gives for a failed turn', async () => {
    expect((await turn('fail')).at(-1)).toEqual({
      type: 'turn_done',
      status: 'failed',
      text: '',
      error: 'invalid model selection: nope',
    })
  })

  test('stops when interrupted', async () => {
    const controller = new AbortController()
    const events = turn('hang', {}, controller.signal)

    setTimeout(() => controller.abort(), 300)

    expect((await events).at(-1)).toMatchObject({ type: 'turn_done', status: 'interrupted' })
  })

  test('gives the agent Shuttle tools through its MCP config', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agy-home-'))
    const mcp = { command: 'node', args: ['/opt/bridge/main.ts', 'mcp', '--dir', '/runs/r1'] }

    await turn('turn', {}, new AbortController().signal, { home, mcp })

    const config = parseJson(
      readFileSync(join(home, '.gemini', 'config', 'mcp_config.json'), 'utf8'),
    )

    expect(config).toEqual({
      mcpServers: { shuttle: { command: 'node', args: ['/opt/bridge/main.ts', 'mcp'] } },
    })
  })
})

describe('antigravity mcp config', () => {
  test('keeps the servers already configured', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agy-home-'))
    const path = join(home, '.gemini', 'config', 'mcp_config.json')

    await Bun.write(path, JSON.stringify({ mcpServers: { other: { command: 'x' } }, keep: 1 }))

    expect(installAntigravityMcp(home, { command: 'node', args: ['mcp'] })).toBe(true)

    expect(parseJson(readFileSync(path, 'utf8'))).toEqual({
      mcpServers: { other: { command: 'x' }, shuttle: { command: 'node', args: ['mcp'] } },
      keep: 1,
    })
  })

  test('fills in the empty config agy creates on its first run', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agy-home-'))
    const path = join(home, '.gemini', 'config', 'mcp_config.json')

    await Bun.write(path, '')

    expect(installAntigravityMcp(home, { command: 'node', args: ['mcp'] })).toBe(true)

    expect(parseJson(readFileSync(path, 'utf8'))).toEqual({
      mcpServers: { shuttle: { command: 'node', args: ['mcp'] } },
    })
  })

  test('leaves a config that is not JSON alone', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agy-home-'))
    const path = join(home, '.gemini', 'config', 'mcp_config.json')

    await Bun.write(path, '{ not json')

    expect(installAntigravityMcp(home, { command: 'node', args: ['mcp'] })).toBe(false)
    expect(readFileSync(path, 'utf8')).toBe('{ not json')
  })
})

describe('antigravity tool view', () => {
  test('names a tool call by what it does', () => {
    expect(antigravityToolView('view_file', { AbsolutePath: '/w/a.ts' })).toEqual({
      kind: 'other',
      title: 'Read /w/a.ts',
    })

    expect(antigravityToolView('search_web', { query: 'bun test' })).toEqual({
      kind: 'web_search',
      title: 'bun test',
    })

    expect(
      antigravityToolView('call_mcp_tool', { ServerName: 'shuttle', ToolName: 'propose' }),
    ).toEqual({ kind: 'mcp', title: 'shuttle/propose' })

    expect(antigravityToolView('call_mcp_tool', {})).toEqual({ kind: 'mcp', title: 'MCP tool' })

    expect(antigravityToolView('edit_file', { Path: '/w/a.ts' })).toEqual({
      kind: 'file_change',
      title: 'Edit /w/a.ts',
    })

    expect(antigravityToolView('shuttle/propose_pull_request', undefined)).toEqual({
      kind: 'mcp',
      title: 'shuttle/propose_pull_request',
    })
  })
})

/** Signs in to the fake, which accepts only `good-code`. */
async function login(code: string, mode = 'turn') {
  const home = mkdtempSync(join(tmpdir(), 'agy-home-'))
  const events: BridgeEventBody[] = []

  await withEnv({ FAKE_AGY_MODE: mode, HOME: home }, () =>
    runAntigravityLogin(
      (event) => events.push(event),
      new AbortController().signal,
      () => Promise.resolve(code),
      {
        bin,
        home,
        terminal: (command) => ({ command, args: [] }),
        loginQuietMs: 50,
        loginSettleTimeoutMs: 2_000,
      },
    ),
  )

  return { home, events }
}

describe('antigravity sign-in', () => {
  test('accepts first-run choices, passes the link on and returns the code', async () => {
    const { home, events } = await login('good-code')

    expect(events).toEqual([
      {
        type: 'login_prompt',
        url: 'https://example.test/agy-login?state=xyz',
        code: '',
        needsCode: true,
      },
      { type: 'login_done', success: true },
    ])

    expect(antigravitySignedIn({ home })).toBe(true)

    for (const path of ANTIGRAVITY_COMPANION_FILES) {
      expect(existsSync(join(home, path))).toBe(true)
    }
  })

  test('reports a code agy refused', async () => {
    const { home, events } = await login('wrong', 'reject-login')

    expect(events.at(-1)).toEqual({
      type: 'login_done',
      success: false,
      error:
        'Antigravity did not accept the sign-in. token exchange failed: oauth2: "invalid_grant" "Bad Request"',
    })

    expect(existsSync(join(home, ANTIGRAVITY_TOKEN_FILE))).toBe(false)
  })
})

describe('antigravity models', () => {
  test('lists the models agy offers this account', async () => {
    expect(await listAntigravityModels({ bin })).toEqual([
      { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)', description: '', efforts: [] },
      {
        id: 'gemini-pro-orchestrator-neon',
        label: 'Orchestrator (Neon)',
        description: '',
        efforts: [],
      },
    ])
  })

  test('skips lines that are not a model', () => {
    expect(parseAntigravityModels('Fetching available models...\n\nnot a model line\n')).toEqual([])
  })
})
