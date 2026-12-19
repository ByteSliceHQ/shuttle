import { describe, expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { claudeMcpArgs } from './claude'
import { codexMcpOverrides } from './codex'
import { installCursorMcp } from './cursor'
import {
  isJsonArray,
  isJsonObject,
  isString,
  parseJson,
  type JsonObject,
  type JsonValue,
} from './json'
import { withProposals } from './main'
import {
  handleMcpMessage,
  takeQuestions,
  type McpResponse,
  PROPOSAL_RECEIVED,
  PROPOSE_PULL_REQUEST,
  takeBrowserQueries,
  takeProposals,
  writeBrowserQuery,
  writeProposal,
} from './mcp'
import {
  BRIDGE_ASK_DIR,
  BRIDGE_BROWSER_DIR,
  BRIDGE_REQUEST_FILE,
  BRIDGE_STOPPED_FILE,
  SHUTTLE_ASK_USER,
  SHUTTLE_INSPECT_BROWSER,
  type BridgeAskAnswer,
  type BridgeEventBody,
} from './protocol'

function runDir(proposePullRequest: boolean, browser = false, askUser = false): string {
  const dir = mkdtempSync(join(tmpdir(), 'shuttle-mcp-'))
  const tools = askUser ? { proposePullRequest, browser, askUser } : { proposePullRequest, browser }

  writeFileSync(
    join(dir, BRIDGE_REQUEST_FILE),
    JSON.stringify({
      harness: 'codex',
      prompt: 'p',
      cwd: '/w',
      shuttleTools: proposePullRequest || browser || askUser ? tools : undefined,
    }),
  )

  return dir
}

const quick = { timeoutMs: 400, intervalMs: 10 }

/** The `result` of a reply that has one. */
function resultOf(reply: McpResponse | null): JsonObject {
  const result = reply?.result

  if (!isJsonObject(result)) {
    throw new Error('expected a reply with a result')
  }

  return result
}

/** The text of the first content item of a tool result. */
function firstText(result: JsonObject): JsonValue | undefined {
  const [first] = isJsonArray(result.content) ? result.content : []

  return isJsonObject(first) ? first.text : undefined
}

const call = async (dir: string, args: JsonObject, name: string = PROPOSE_PULL_REQUEST) =>
  resultOf(
    await handleMcpMessage(
      dir,
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } },
      quick,
    ),
  )

async function listTools(dir: string): Promise<string[]> {
  const { tools } = resultOf(
    await handleMcpMessage(dir, { jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  )

  return isJsonArray(tools)
    ? tools.flatMap((tool) => (isJsonObject(tool) && isString(tool.name) ? [tool.name] : []))
    : []
}

describe("Shuttle's MCP server", () => {
  test('introduces itself in the protocol version the agent asks for', async () => {
    const result = resultOf(
      await handleMcpMessage(runDir(true), {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26' },
      }),
    )

    expect(result.protocolVersion).toBe('2025-03-26')
    expect(isJsonObject(result.serverInfo) ? result.serverInfo.name : undefined).toBe('shuttle')
  })

  test('offers each tool only to a turn the Worker allowed it', async () => {
    expect(await listTools(runDir(true))).toEqual([PROPOSE_PULL_REQUEST])
    expect(await listTools(runDir(false, true))).toEqual([SHUTTLE_INSPECT_BROWSER])

    expect(await listTools(runDir(true, true))).toEqual([
      PROPOSE_PULL_REQUEST,
      SHUTTLE_INSPECT_BROWSER,
    ])

    expect(await listTools(runDir(false))).toEqual([])
    expect(await listTools('')).toEqual([])
  })

  test('a proposal is left for the bridge, once, and the agent is told what happens next', async () => {
    const dir = runDir(true)
    const reply = await call(dir, { title: 'Add attachments', body: 'Tested.', draft: false })

    expect(reply.isError).toBeUndefined()
    expect(firstText(reply)).toBe(PROPOSAL_RECEIVED)

    const taken = takeProposals(dir)

    expect(taken).toHaveLength(1)
    expect(taken[0]).toMatchObject({ title: 'Add attachments', body: 'Tested.', draft: false })
    expect(takeProposals(dir)).toEqual([])
  })

  test('refuses a proposal without a title, or from a turn that may not propose', async () => {
    expect((await call(runDir(true), { body: 'no title' })).isError).toBe(true)
    expect((await call(runDir(false), { title: 'x', body: '' })).isError).toBe(true)
  })

  test('a browser question waits for the first answer the Worker leaves', async () => {
    const dir = runDir(false, true)
    const pending = call(dir, { what: 'console', level: 'error' }, SHUTTLE_INSPECT_BROWSER)

    await new Promise((done) => setTimeout(done, 30))
    const [question] = takeBrowserQueries(dir)

    expect(JSON.parse(question?.query ?? '')).toEqual({ what: 'console', level: 'error' })
    expect(takeBrowserQueries(dir)).toEqual([])

    writeFileSync(
      join(dir, BRIDGE_BROWSER_DIR, `${question?.id ?? ''}.answer.json`),
      JSON.stringify({ text: 'console: 1 error', image: btoa('png') }),
    )

    const reply = await pending
    const content = isJsonArray(reply.content) ? reply.content : []

    expect(reply.isError).toBeUndefined()
    expect(firstText(reply)).toContain('console: 1 error Saved at ')
    expect(content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' })

    expect(readFileSync(join(dir, BRIDGE_BROWSER_DIR, `${question?.id ?? ''}.png`), 'utf8')).toBe(
      'png',
    )
  })

  test('a browser question nobody answers says how to get one', async () => {
    const reply = await call(runDir(false, true), { what: 'summary' }, SHUTTLE_INSPECT_BROWSER)

    expect(reply.isError).toBe(true)
    expect(firstText(reply)).toContain('open the Browser tab')

    const refused = await call(runDir(true), { what: 'summary' }, SHUTTLE_INSPECT_BROWSER)
    expect(refused.isError).toBe(true)

    const vague = await call(runDir(false, true), {}, SHUTTLE_INSPECT_BROWSER)
    expect(firstText(vague)).toContain('Say what to inspect')
  })

  test('answers notifications with nothing and unknown methods with an error', async () => {
    const dir = runDir(true)

    expect(
      await handleMcpMessage(dir, { jsonrpc: '2.0', method: 'notifications/initialized' }),
    ).toBe(null)

    expect(
      await handleMcpMessage(dir, { jsonrpc: '2.0', id: 9, method: 'resources/list' }),
    ).toEqual({
      jsonrpc: '2.0',
      id: 9,
      error: { code: -32601, message: 'Method not found: resources/list' },
    })
  })

  test('speaks MCP over stdio end to end', async () => {
    const dir = runDir(true)

    const child = spawn(process.execPath, [
      resolve(import.meta.dir, 'main.ts'),
      'mcp',
      '--dir',
      dir,
    ])

    const lines: string[] = []
    let buffer = ''

    child.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString()
      const parts = buffer.split('\n')
      buffer = parts.pop() ?? ''
      lines.push(...parts.filter(Boolean))
    })

    const send = (message: JsonValue) => child.stdin.write(`${JSON.stringify(message)}\n`)

    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })
    send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })

    send({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: PROPOSE_PULL_REQUEST, arguments: { title: 'T', body: 'B' } },
    })

    for (let tries = 0; tries < 100 && lines.length < 3; tries += 1) {
      await new Promise((done) => setTimeout(done, 20))
    }

    child.stdin.end()

    const replies = lines.map((line) => parseJson(line))
    const second = replies[1]

    expect(replies.map((reply) => (isJsonObject(reply) ? reply.id : undefined))).toEqual([1, 2, 3])

    expect(JSON.stringify(isJsonObject(second) ? second.result : undefined)).toContain(
      PROPOSE_PULL_REQUEST,
    )

    expect(takeProposals(dir)[0]).toMatchObject({ title: 'T', body: 'B', draft: true })
  })
})

describe('proposals during a turn', () => {
  test('are reported as events, and the last ones before the turn ends are not lost', () => {
    const dir = runDir(true)
    const events: BridgeEventBody[] = []
    const { emit, stop } = withProposals(dir, (event) => events.push(event))

    writeProposal(dir, { id: 'p1', title: 'Late', body: '', draft: true })
    emit({ type: 'turn_done', status: 'completed', text: 'done' })
    stop()

    expect(events.map((event) => event.type)).toEqual(['pr_proposed', 'turn_done'])
    expect(events[0]).toMatchObject({ type: 'pr_proposed', id: 'p1', title: 'Late' })
  })

  test('browser questions are reported as soon as they are seen', async () => {
    const dir = runDir(false, true)
    const events: BridgeEventBody[] = []
    const { stop } = withProposals(dir, (event) => events.push(event))
    const id = crypto.randomUUID()

    writeBrowserQuery(dir, { id, query: '{"what":"summary"}' })
    await new Promise((done) => setTimeout(done, 450))
    stop()

    expect(events).toEqual([{ type: 'browser_query', id, query: '{"what":"summary"}' }])
  })
})

describe('giving each agent the server', () => {
  const mcp = {
    command: '/usr/bin/node',
    args: ['/opt/shuttle-bridge/main.ts', 'mcp', '--dir', '/r'],
  }

  test('Codex, through config overrides that approve its tools', () => {
    expect(codexMcpOverrides(mcp)).toEqual([
      '-c',
      'mcp_servers.shuttle.command="/usr/bin/node"',
      '-c',
      'mcp_servers.shuttle.args=["/opt/shuttle-bridge/main.ts","mcp","--dir","/r"]',
      '-c',
      'mcp_servers.shuttle.default_tools_approval_mode="approve"',
    ])

    expect(codexMcpOverrides(undefined)).toEqual([])
  })

  test('Claude Code, through --mcp-config', () => {
    const [flag, config] = claudeMcpArgs(mcp)

    expect(flag).toBe('--mcp-config')

    expect(JSON.parse(config ?? '')).toEqual({
      mcpServers: { shuttle: { type: 'stdio', ...mcp } },
    })

    expect(claudeMcpArgs(undefined)).toEqual([])
  })

  test("Cursor, in its user config beside the user's servers, naming no turn", () => {
    const home = mkdtempSync(join(tmpdir(), 'shuttle-cursor-'))

    expect(installCursorMcp(home, mcp)).toBe(true)

    writeFileSync(
      join(home, '.cursor', 'mcp.json'),
      JSON.stringify({ mcpServers: { linear: { url: 'https://example.test' } } }),
    )

    expect(installCursorMcp(home, mcp)).toBe(true)

    expect(JSON.parse(readFileSync(join(home, '.cursor', 'mcp.json'), 'utf8'))).toEqual({
      mcpServers: {
        linear: { url: 'https://example.test' },
        shuttle: { command: '/usr/bin/node', args: ['/opt/shuttle-bridge/main.ts', 'mcp'] },
      },
    })
  })
})

const ask = (dir: string, args: JsonObject) =>
  handleMcpMessage(
    dir,
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: SHUTTLE_ASK_USER, arguments: args },
    },
    quick,
    { intervalMs: 10 },
  ).then(resultOf)

/** Waits for the agent's questions to be left, then answers them as the Worker does. */
async function answer(dir: string, given: BridgeAskAnswer) {
  for (let tries = 0; tries < 100; tries += 1) {
    const [asked] = takeQuestions(dir)

    if (asked !== undefined) {
      writeFileSync(join(dir, BRIDGE_ASK_DIR, `${asked.id}.answer.json`), JSON.stringify(given))
      return asked
    }

    await Bun.sleep(10)
  }

  throw new Error('the agent asked nothing')
}

describe('ask_user', () => {
  const database = {
    header: 'Database',
    question: 'Which database should the cache use?',
    options: [
      { label: 'Redis', description: 'Fast, one more service.' },
      { label: 'Postgres', description: 'Already running.' },
    ],
    multiSelect: false,
  }

  const checks = {
    header: 'Checks',
    question: 'Which checks should run?',
    options: [
      { label: 'Lint', description: '' },
      { label: 'Tests', description: '' },
    ],
    multiSelect: true,
  }

  const questions = [database, checks]

  test('is offered only to a turn whose session has someone to ask', async () => {
    expect(await listTools(runDir(false, false, true))).toEqual([SHUTTLE_ASK_USER])
    expect(await listTools(runDir(true, true))).not.toContain(SHUTTLE_ASK_USER)

    const refused = await ask(runDir(true), { questions })

    expect(refused.isError).toBe(true)
    expect(firstText(refused)).toContain('Use your own judgment')
  })

  test('waits until the person answers, choices and free text both', async () => {
    const dir = runDir(false, false, true)
    const pending = ask(dir, { questions })

    const asked = await answer(dir, {
      kind: 'answered',
      answers: [
        { question: 'Which database should the cache use?', selected: ['Postgres'] },
        { question: 'Which checks should run?', selected: ['Lint'], other: 'Typecheck too' },
      ],
    })

    expect(asked.questions).toEqual(questions)

    const reply = await pending

    expect(reply.isError).toBeUndefined()

    expect(firstText(reply)).toBe(
      [
        'Database: Which database should the cache use?\nAnswer: Postgres',
        'Checks: Which checks should run?\nAnswer: Lint; Typecheck too',
      ].join('\n\n'),
    )
  })

  test('tells the agent to use its judgment when the person leaves it to them', async () => {
    const dir = runDir(false, false, true)
    const pending = ask(dir, { questions })

    await answer(dir, { kind: 'deferred' })

    expect(firstText(await pending)).toContain('left these decisions to you')
  })

  test('gives up when the run is stopped', async () => {
    const dir = runDir(false, false, true)
    const pending = ask(dir, { questions })

    await Bun.sleep(30)
    writeFileSync(join(dir, BRIDGE_STOPPED_FILE), '')

    const reply = await pending

    expect(reply.isError).toBe(true)
    expect(firstText(reply)).toContain('stopped before the person answered')
  })

  test('refuses questions that are not one to four with two to four options each', async () => {
    const reply = await ask(runDir(false, false, true), {
      questions: [{ ...database, options: [{ label: 'Only one', description: '' }] }],
    })

    expect(reply.isError).toBe(true)
    expect(firstText(reply)).toContain('one to four questions')
  })

  test('are reported to the Worker as soon as they are asked', async () => {
    const dir = runDir(false, false, true)
    const events: BridgeEventBody[] = []
    const { stop } = withProposals(dir, (event) => events.push(event))
    const pending = ask(dir, { questions: [database] })

    await Bun.sleep(450)
    stop()
    writeFileSync(join(dir, BRIDGE_STOPPED_FILE), '')
    await pending

    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ type: 'user_question', questions: [database] })
  })
})
