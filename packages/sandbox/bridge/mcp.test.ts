import { describe, expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { claudeMcpArgs } from './claude.ts'
import { codexMcpOverrides } from './codex.ts'
import { installCursorMcp } from './cursor.ts'
import {
  isJsonArray,
  isJsonObject,
  isString,
  parseJson,
  type JsonObject,
  type JsonValue,
} from './json.ts'
import { withProposals } from './main.ts'
import {
  handleMcpMessage,
  takeQuestions,
  type McpResponse,
  PROPOSAL_RECEIVED,
  PROPOSE_PULL_REQUEST,
  takeBrowserQueries,
  takePlans,
  takePreviews,
  takeProposals,
  writeBrowserQuery,
  writePlan,
  writePreview,
  writeProposal,
  type PlanWait,
  type PortProbe,
} from './mcp.ts'
import {
  BRIDGE_ASK_DIR,
  BRIDGE_BROWSER_DIR,
  BRIDGE_PLAN_ANSWERS_DIR,
  BRIDGE_REQUEST_FILE,
  BRIDGE_STOPPED_FILE,
  SHUTTLE_ASK_USER,
  SHUTTLE_BROWSE_PREVIEW,
  SHUTTLE_INSPECT_BROWSER,
  SHUTTLE_OPEN_PREVIEW,
  SHUTTLE_UPDATE_PLAN,
  type BridgeAskAnswer,
  type BridgeEventBody,
  type BridgePlanAnswer,
  type BridgePlanItem,
} from './protocol.ts'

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

/** A run directory for a turn given the plan and preview tools, with a worktree of its own. */
function progressDir(tools: { updatePlan?: boolean; openPreview?: boolean; worktree?: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), 'shuttle-mcp-'))
  const worktree = mkdtempSync(join(tmpdir(), 'shuttle-wt-'))

  mkdirSync(join(worktree, 'shop'))

  writeFileSync(
    join(dir, BRIDGE_REQUEST_FILE),
    JSON.stringify({
      harness: 'codex',
      prompt: 'p',
      cwd: join(worktree, 'shop'),
      shuttleTools: { updatePlan: tools.updatePlan, openPreview: tools.openPreview },
      worktree: tools.worktree === false ? undefined : worktree,
    }),
  )

  return { dir, worktree }
}

/** Waits for the agent's plan to be left, then answers it as the Worker does. */
async function recordPlan(dir: string, given: BridgePlanAnswer) {
  for (let tries = 0; tries < 100; tries += 1) {
    const [plan] = takePlans(dir)

    if (plan !== undefined) {
      mkdirSync(join(dir, BRIDGE_PLAN_ANSWERS_DIR), { recursive: true })

      writeFileSync(
        join(dir, BRIDGE_PLAN_ANSWERS_DIR, `${plan.id}.answer.json`),
        JSON.stringify(given),
      )

      return plan
    }

    await new Promise((done) => setTimeout(done, 10))
  }

  throw new Error('the agent left no plan')
}

describe('update_plan', () => {
  const items = [
    { id: 'build', title: 'Build the page', status: 'in_progress' },
    { id: 'ship', title: 'Open a pull request', status: 'pending' },
  ] as const satisfies readonly BridgePlanItem[]

  test('is offered only to a turn that may write the plan', async () => {
    expect(await listTools(progressDir({ updatePlan: true }).dir)).toEqual([SHUTTLE_UPDATE_PLAN])
    expect(await listTools(progressDir({}).dir)).toEqual([])

    const refused = await call(progressDir({}).dir, { items }, SHUTTLE_UPDATE_PLAN)

    expect(refused.isError).toBe(true)
  })

  /** Calls the tool as the agent does, waiting for the session's word as long as `wait` says. */
  const write = (dir: string, wait: PlanWait = { intervalMs: 10, limitMs: 2_000 }) =>
    handleMcpMessage(
      dir,
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: SHUTTLE_UPDATE_PLAN, arguments: { items } },
      },
      quick,
      { intervalMs: 10 },
      undefined,
      wait,
    ).then(resultOf)

  test('leaves the whole plan for the bridge, once, and answers with the plan as recorded', async () => {
    const { dir } = progressDir({ updatePlan: true })
    const pending = write(dir)

    // The session keeps a step the agent left out: the host's, under the id the host gave it.
    const merged: BridgePlanItem[] = [
      { id: 'design', title: 'Agree the design', status: 'pending' },
      ...items,
    ]

    const plan = await recordPlan(dir, { kind: 'recorded', items: merged })
    const reply = await pending

    expect(plan.items).toEqual(items)
    expect(takePlans(dir)).toEqual([])
    expect(reply.isError).toBeUndefined()

    expect(firstText(reply)).toContain(
      [
        '- design (pending): Agree the design',
        '- build (in_progress): Build the page',
        '- ship (pending): Open a pull request',
      ].join('\n'),
    )
  })

  test('says why when the session refuses the plan it would leave', async () => {
    const { dir } = progressDir({ updatePlan: true })
    const pending = write(dir)

    await recordPlan(dir, { kind: 'refused', reason: 'A plan holds at most 50 items.' })

    const reply = await pending

    expect(reply.isError).toBe(true)
    expect(firstText(reply)).toContain('A plan holds at most 50 items.')
    expect(firstText(reply)).toContain('The plan stands as it was.')
  })

  test('does not wait for ever on a session that does not answer plans', async () => {
    const { dir } = progressDir({ updatePlan: true })
    const reply = await write(dir, { intervalMs: 5, limitMs: 30 })

    expect(reply.isError).toBeUndefined()
    expect(firstText(reply)).toContain('Plan sent: 2 steps')
    // The plan was still left for the bridge to pass on.
    expect(takePlans(dir)).toHaveLength(1)
  })

  test('stops waiting when the run is stopped', async () => {
    const { dir } = progressDir({ updatePlan: true })

    writeFileSync(join(dir, BRIDGE_STOPPED_FILE), '')

    const reply = await write(dir)

    expect(reply.isError).toBe(true)
    expect(firstText(reply)).toContain('stopped')
  })

  test('refuses a plan that breaks a rule and leaves nothing', async () => {
    const { dir } = progressDir({ updatePlan: true })
    const reply = await call(dir, { items: [...items, ...items.slice(0, 1)] }, SHUTTLE_UPDATE_PLAN)

    expect(reply.isError).toBe(true)
    expect(firstText(reply)).toContain('Two items')
    expect(takePlans(dir)).toEqual([])
  })
})

const answers: PortProbe = async () => true

const silent: PortProbe = async () => false

async function open(dir: string, args: JsonObject, probe: PortProbe): Promise<JsonObject> {
  return resultOf(
    await handleMcpMessage(
      dir,
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: SHUTTLE_OPEN_PREVIEW, arguments: args },
      },
      quick,
      { intervalMs: 10 },
      probe,
    ),
  )
}

describe('open_preview', () => {
  test('is offered only to a turn that may open pages', async () => {
    expect(await listTools(progressDir({ openPreview: true }).dir)).toEqual([SHUTTLE_OPEN_PREVIEW])
    expect((await open(progressDir({}).dir, { port: 3000 }, answers)).isError).toBe(true)
  })

  test('opens a port that answers, at the page asked for', async () => {
    const { dir } = progressDir({ openPreview: true })
    const asked: [number, string][] = []

    const probe: PortProbe = async (port, path) => {
      asked.push([port, path])

      return true
    }

    expect((await open(dir, { port: 5173 }, probe)).isError).toBeUndefined()
    expect((await open(dir, { port: 5173, path: '/settings' }, probe)).isError).toBeUndefined()

    expect(asked).toEqual([
      [5173, '/'],
      [5173, '/settings'],
    ])

    expect(takePreviews(dir).map((preview) => preview.target)).toEqual([
      { port: 5173 },
      { port: 5173, path: '/settings' },
    ])
  })

  test('opens nothing on a port where nothing answers, and says to start the server', async () => {
    const { dir } = progressDir({ openPreview: true })
    const reply = await open(dir, { port: 5173 }, silent)

    expect(reply.isError).toBe(true)
    expect(firstText(reply)).toContain('Nothing answers on port 5173')
    expect(takePreviews(dir)).toEqual([])
  })

  test('opens an HTML file that exists, named from the root of the worktree', async () => {
    const { dir, worktree } = progressDir({ openPreview: true })

    writeFileSync(join(worktree, 'shop', 'mock.html'), '<h1>Mock</h1>')

    expect((await open(dir, { file: 'mock.html' }, silent)).isError).toBeUndefined()

    expect(
      (await open(dir, { file: join(worktree, 'shop', 'mock.html') }, silent)).isError,
    ).toBeUndefined()

    expect(takePreviews(dir).map((preview) => preview.target)).toEqual([
      { file: 'shop/mock.html' },
      { file: 'shop/mock.html' },
    ])
  })

  test('refuses a file that is missing, outside the worktree or not HTML', async () => {
    const { dir, worktree } = progressDir({ openPreview: true })

    writeFileSync(join(worktree, 'shop', 'notes.md'), '# Notes')
    writeFileSync(join(worktree, '..', 'outside.html'), '<p>Out</p>')

    expect(firstText(await open(dir, { file: 'missing.html' }, answers))).toContain(
      'There is no file',
    )

    expect(firstText(await open(dir, { file: '../../outside.html' }, answers))).toContain('outside')

    expect(firstText(await open(dir, { file: 'notes.md' }, answers))).toContain('Only an HTML file')
    expect(takePreviews(dir)).toEqual([])
  })

  test('refuses both a port and a file, neither, and a turn with no worktree named', async () => {
    const { dir } = progressDir({ openPreview: true })

    expect((await open(dir, {}, answers)).isError).toBe(true)
    expect((await open(dir, { port: 3000, file: 'mock.html' }, answers)).isError).toBe(true)
    expect((await open(dir, { port: 'three' }, answers)).isError).toBe(true)
    expect((await open(dir, { file: 'mock.html', path: '/a' }, answers)).isError).toBe(true)

    const bare = progressDir({ openPreview: true, worktree: false })

    expect(firstText(await open(bare.dir, { file: 'mock.html' }, answers))).toContain(
      'cannot open files',
    )
  })
})

describe('plans and previews during a turn', () => {
  test('are reported to the Worker as they are written, not when the turn ends', async () => {
    const { dir } = progressDir({ updatePlan: true, openPreview: true })
    const events: BridgeEventBody[] = []
    const { emit, stop } = withProposals(dir, (event) => events.push(event))
    const planId = crypto.randomUUID()
    const previewId = crypto.randomUUID()

    writePlan(dir, {
      id: planId,
      items: [{ id: 'build', title: 'Build the page', status: 'in_progress' }],
    })

    await Bun.sleep(450)

    expect(events).toEqual([
      {
        type: 'plan_updated',
        id: planId,
        items: [{ id: 'build', title: 'Build the page', status: 'in_progress' }],
      },
    ])

    // One written as the turn ends is still reported, ahead of the turn's last event.
    writePreview(dir, { id: previewId, target: { port: 5173 } })
    emit({ type: 'turn_done', status: 'completed', text: 'done' })
    stop()

    expect(events.slice(1)).toEqual([
      { type: 'preview_opened', id: previewId, target: { port: 5173 } },
      { type: 'turn_done', status: 'completed', text: 'done' },
    ])
  })
})

function browserDir(enabled: boolean, allowedPorts?: readonly number[]) {
  const dir = mkdtempSync(join(tmpdir(), 'shuttle-mcp-browse-'))
  const screenshotDir = join(dir, 'shots')

  const previewBrowser = enabled
    ? allowedPorts === undefined
      ? { session: 'shuttle-qa-run', screenshotDir }
      : { session: 'shuttle-qa-run', screenshotDir, policy: { allowedPorts } }
    : undefined

  writeFileSync(
    join(dir, BRIDGE_REQUEST_FILE),
    JSON.stringify({
      harness: 'claude-code',
      prompt: 'Test the booking flow',
      cwd: '/workspace/sessions/qa',
      shuttleTools: enabled ? { browsePreview: true } : { browser: true },
      previewBrowser,
    }),
  )

  return { dir, screenshotDir }
}

describe('browse_preview over MCP', () => {
  test('lists browse_preview only when enabled and refuses it otherwise', async () => {
    const on = browserDir(true)
    const off = browserDir(false)

    expect(await listTools(on.dir)).toEqual([SHUTTLE_BROWSE_PREVIEW])
    expect(await listTools(off.dir)).toEqual([SHUTTLE_INSPECT_BROWSER])

    const refused = await handleMcpMessage(off.dir, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: SHUTTLE_BROWSE_PREVIEW,
        arguments: { action: 'open', url: 'http://127.0.0.1:4173/' },
      },
    })

    expect(isJsonObject(refused?.result) && refused.result.isError).toBe(true)
  })

  test('passes previewBrowser config to the runner and embeds PNG screenshots as image blocks', async () => {
    const { dir, screenshotDir } = browserDir(true, [4173])

    mkdirSync(screenshotDir, { recursive: true })
    const pngPath = join(screenshotDir, 'booking.png')
    const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])

    writeFileSync(pngPath, pngBytes)

    const seen: unknown[] = []

    const reply = await handleMcpMessage(
      dir,
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: SHUTTLE_BROWSE_PREVIEW,
          arguments: { action: 'screenshot', name: 'booking' },
        },
      },
      undefined,
      undefined,
      undefined,
      undefined,
      async (req) => {
        seen.push(req)

        return {
          ok: true,
          action: 'screenshot',
          url: 'http://127.0.0.1:4173/',
          title: 'Kayaks',
          screenshot: { path: pngPath, bytes: pngBytes.byteLength },
        }
      },
    )

    expect(seen).toEqual([
      {
        session: 'shuttle-qa-run',
        screenshotDir,
        policy: { allowedPorts: [4173] },
        input: { action: 'screenshot', name: 'booking' },
      },
    ])

    const result = isJsonObject(reply?.result) ? reply.result : undefined
    const content = result && Array.isArray(result.content) ? result.content : []
    const expectedBase64 = btoa(String.fromCharCode(...pngBytes))

    expect(result?.isError).toBeUndefined()
    expect(content).toHaveLength(2)
    expect(content[0]).toMatchObject({ type: 'text' })

    expect(content[1]).toEqual({
      type: 'image',
      mimeType: 'image/png',
      data: expectedBase64,
    })
  })
})
