import { afterAll, beforeEach, describe, expect, test } from 'bun:test'

import { z } from 'zod'

import { emptyRunState, type JsonValue, type RunState } from '@swirls/looms/core'

import { DeploymentError } from './deployment'
import { httpDeployment, type Connect } from './http'
import type { TerminalSocket } from './terminal'

/** One request the stub deployment received. */
interface Received {
  readonly method: string
  readonly path: string
  readonly cookie: string | null
  readonly body: JsonValue | null
}

const received: Received[] = []

/** What the stub answers, by "METHOD /path". Anything else is a 404 as the API words one. */
const answers = new Map<string, () => Response>()

const json =
  (body: JsonValue, status = 200) =>
  () =>
    Response.json(body, { status })

const server = Bun.serve({
  port: 0,
  fetch: async (request) => {
    const url = new URL(request.url)
    const text = await request.text()

    received.push({
      method: request.method,
      path: `${url.pathname}${url.search}`,
      cookie: request.headers.get('cookie'),
      body: text === '' ? null : z.json().parse(JSON.parse(text)),
    })

    const answer =
      answers.get(`${request.method} ${url.pathname}${url.search}`) ??
      answers.get(`${request.method} ${url.pathname}`)

    return answer?.() ?? Response.json({ code: 'NOT_FOUND', message: 'Not found' }, { status: 404 })
  },
})

const baseUrl = `http://localhost:${server.port}`

/** A terminal that runs nothing: it answers every command with `exitCode`. */
function terminal(exitCode: number, opened: string[]): Connect {
  return (url, headers) => {
    let data: ((text: string) => void) | null = null

    opened.push(`${url} as ${headers.cookie ?? 'nobody'}`)

    const socket: TerminalSocket = {
      send: (line) => {
        const nonce = /'([0-9a-f]{32})'/.exec(line)?.[1] ?? ''

        data?.(`${line}ran\n<<shuttle-eval:${nonce}:${exitCode}>>\n`)
      },
      close: () => undefined,
      onData: (listener) => {
        data = listener
      },
      onClose: () => undefined,
    }

    return Promise.resolve(socket)
  }
}

const deployment = (connect?: Connect) =>
  httpDeployment({ baseUrl, headers: { cookie: 'session=abc' }, connect })

/** A run as `GET /runs/{id}` answers with one. */
function run(over: Partial<RunState>): JsonValue {
  return z
    .json()
    .parse(
      JSON.parse(JSON.stringify({ runId: 'run_1', state: { ...emptyRunState('run_1'), ...over } })),
    )
}

const startedOn = (team: string): RunState['startIdentity'] => ({
  kind: 'workflow',
  definitionName: 'session',
  definitionVersion: '1',
  input: { goal: 'Fix it.', team },
  requestedThreadId: null,
  idempotencyKey: null,
  rootThreadId: 'thread_root',
  startedAt: 1,
  launchedBy: null,
  correlationId: null,
  attributes: {},
  trace: null,
})

/** An event as the log route answers with one: more on it than the harness reads. */
const event = (seq: number) => ({
  seq,
  ts: 1000 + seq,
  type: 'agent.turn.started',
  threadId: 'thread_lead',
  payload: { turn: seq },
  eventId: `event_${seq}`,
})

const page = (from: number, count: number) =>
  json({ events: Array.from({ length: count }, (_, index) => event(from + index)) })

const spawned = (seq: number, childThreadId: string, role: string) => ({
  ...event(seq),
  type: 'shuttle.agent.spawned',
  payload: { childThreadId, role },
})

beforeEach(() => {
  received.length = 0
  answers.clear()
})

afterAll(async () => {
  await server.stop(true)
})

describe('a deployment driven over its API', () => {
  test('starts a session on a named team, in a folder with no repository', async () => {
    answers.set(
      'GET /workspace',
      json({
        tree: {
          folderOrder: ['folder_app', 'folder_scratch', 'folder_old'],
          folders: {
            folder_old: { folderId: 'folder_old', name: 'Old', archived: true, repos: [] },
            folder_scratch: { folderId: 'folder_scratch', name: 'Scratch', archived: false },
            folder_app: {
              folderId: 'folder_app',
              name: 'App',
              archived: false,
              repos: [{ id: 'repo_1' }],
            },
          },
        },
      }),
    )

    answers.set('POST /workspace/sessions', json({ runId: 'run_9' }))

    const api = deployment()

    expect(await api.folder(null)).toBe('folder_scratch')
    expect(await api.folder('App')).toBe('folder_app')
    expect(await api.folder('folder_app')).toBe('folder_app')
    expect(api.folder('Nowhere')).rejects.toThrow('the deployment has no folder called "Nowhere"')

    expect(await api.start({ team: 'solo', goal: 'Fix it.', folderId: 'folder_scratch' })).toBe(
      'run_9',
    )

    expect(received.at(-1)).toEqual({
      method: 'POST',
      path: '/workspace/sessions',
      cookie: 'session=abc',
      body: { folderId: 'folder_scratch', goal: 'Fix it.', team: 'solo' },
    })
  })

  test('says which teams it offers, or that it does not say', async () => {
    const api = deployment()

    expect(await api.offeredTeams()).toBeNull()

    answers.set(
      'GET /workspace/teams',
      json({ teams: [{ name: 'conducted' }, { name: 'solo' }], defaultTeam: 'conducted' }),
    )

    expect(await api.offeredTeams()).toEqual(['conducted', 'solo'])
    expect(await api.cheapestModel()).toBeNull()
  })

  test('reads where a session stands, and the team it was started on', async () => {
    const api = deployment()

    // Not launched yet.
    expect(await api.session('run_1')).toEqual({ team: null, standing: { state: 'working' } })

    answers.set('GET /runs/run_1', json(run({ startIdentity: startedOn('solo') })))
    expect(await api.session('run_1')).toEqual({ team: 'solo', standing: { state: 'working' } })

    answers.set('GET /runs/run_1', json(run({ status: 'failed' })))

    expect(await api.session('run_1')).toEqual({
      team: null,
      standing: { state: 'failed', error: null },
    })

    answers.set('GET /runs/run_1', json({ runId: 'run_1', state: 'not a run' }))
    expect(api.session('run_1')).rejects.toThrow('/runs/run_1 did not answer with a run')
  })

  test('reads a log a page at a time, from where it left off', async () => {
    answers.set('GET /runs/run_1/events?fromSeq=8&limit=1000', page(8, 1000))
    answers.set('GET /runs/run_1/events?fromSeq=1008&limit=1000', page(1008, 2))

    const events = await deployment().events('run_1', 7)

    expect(events).toHaveLength(1002)

    expect(events[0]).toEqual({
      seq: 8,
      ts: 1008,
      type: 'agent.turn.started',
      threadId: 'thread_lead',
      payload: { turn: 8 },
    })

    expect(events.at(-1)?.seq).toBe(1009)
    expect(await deployment().events('run_2', 0)).toEqual([])
  })

  test('speaks to a session the way the app does', async () => {
    answers.set('POST /sessions/run_1/say', json({ ok: true }))
    answers.set('PUT /sessions/run_1/llm-model', json({ model: 'cheap/model' }))
    answers.set('POST /runs/run_1/signals/approval/decision', json({ ok: true }))

    const api = deployment()

    await api.say('run_1', 'Change of plan.')
    await api.setModel('run_1', 'cheap/model')
    await api.answer('run_1', 'approval_1', 'The page size.')
    await api.answer('run_1', 'approval_2', null)

    const said = z.object({ messageId: z.uuid(), text: z.string() }).parse(received[0]?.body)

    expect(said.text).toBe('Change of plan.')

    expect(
      received.slice(1).map((request) => [request.method, request.path, request.body]),
    ).toEqual([
      ['PUT', '/sessions/run_1/llm-model', { model: 'cheap/model' }],
      [
        'POST',
        '/runs/run_1/signals/approval/decision',
        {
          input: {
            approvalId: 'approval_1',
            choice: {
              actionId: 'answer',
              outcome: 'approve',
              payload: { answer: 'The page size.' },
            },
          },
        },
      ],
      [
        'POST',
        '/runs/run_1/signals/approval/decision',
        { input: { approvalId: 'approval_2', choice: { actionId: 'defer', outcome: 'reject' } } },
      ],
    ])
  })

  test('stops each agent the session started, and leaves its helpers to it', async () => {
    answers.set(
      'GET /runs/run_1/events?fromSeq=1&limit=1000',
      json({ events: [spawned(1, 'thr_lead', 'lead'), spawned(2, 'thr_helper', 'helper')] }),
    )

    answers.set('POST /sessions/run_1/stop', json({ ok: true, threadId: 'thr_lead' }))

    await deployment().stop('run_1')

    expect(received.filter((request) => request.method === 'POST')).toMatchObject([
      { path: '/sessions/run_1/stop', body: { threadId: 'thr_lead' } },
    ])
  })

  test('reads and writes a session’s repository', async () => {
    answers.set(
      'GET /sessions/run_1/sandbox/workspace',
      json({
        repos: [
          {
            name: 'demo',
            files: ['README.md', 'src/a.js'],
            changes: [{ path: 'src/a.js', status: 'added' }],
            head: { branch: 'shuttle/run_1/demo', sha: 'abc123', tree: 'def456' },
          },
          // A repository the session has no worktree of yet.
          { name: 'docs', files: [], changes: [], head: null },
        ],
        strays: [],
      }),
    )

    answers.set(
      'GET /sessions/run_1/sandbox/file?path=demo%2Fsrc%2Fa.js',
      json({ path: 'demo/src/a.js', content: 'export {}\n' }),
    )

    answers.set('POST /sessions/run_1/sandbox/write', json({ ok: true }))

    const api = deployment()

    expect(await api.repositories('run_1')).toEqual([
      { dir: 'demo', files: ['README.md', 'src/a.js'], changed: ['src/a.js'], worktree: true },
      { dir: 'docs', files: [], changed: [], worktree: false },
    ])

    expect(await api.readFile('run_1', 'demo/src/a.js')).toBe('export {}\n')
    expect(await api.readFile('run_1', 'demo/src/missing.js')).toBeNull()

    await api.writeFile('run_1', 'demo/src/b.js', 'export {}\n')
    expect(received.at(-1)?.body).toEqual({ path: 'demo/src/b.js', content: 'export {}\n' })
  })

  test('reports a refusal in the deployment’s own words', async () => {
    answers.set(
      'POST /sessions/run_1/sandbox/write',
      json({ code: 'CONFLICT', message: 'An agent is working in this session' }, 409),
    )

    const refused = deployment().writeFile('run_1', 'demo/a.js', '')

    expect(refused).rejects.toThrow(DeploymentError)

    expect(refused).rejects.toThrow(
      'POST /sessions/run_1/sandbox/write answered 409: An agent is working in this session',
    )
  })

  test('is unreachable as a deployment failure, not a crash', async () => {
    const gone = httpDeployment({
      baseUrl,
      headers: {},
      fetch: () => Promise.reject(new Error('connection refused')),
    })

    expect(gone.session('run_1')).rejects.toThrow(
      'GET /runs/run_1 could not be sent: connection refused',
    )
  })

  test('runs a command in the terminal a person would open', async () => {
    const opened: string[] = []

    const result = await deployment(terminal(2, opened)).exec('run_1', 'node --test', {
      dir: 'demo',
      timeoutMs: 1000,
    })

    expect(result.exitCode).toBe(2)
    expect(result.output).toEndWith('ran')

    expect(opened).toEqual([
      `ws://localhost:${server.port}/sessions/run_1/sandbox/terminal?cols=200&rows=50 as session=abc`,
    ])
  })
})
