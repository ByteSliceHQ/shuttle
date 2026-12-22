import { describe, expect, test } from 'bun:test'

import { reflectionRunId } from '@shuttle/api'

import type { EngineEnv } from '../env'
import { present } from '../present'
import { workAgentsForRead, workInitialState } from '../session/work-projection'
import { fakeEnv } from '../testing/fake-env'
import { createHistoryTools, eventFilter, readRecentEvents } from './history'

describe('session_status read helpers', () => {
  test('adds long-running tool elapsed at read time', () => {
    const startedAt = 1_000
    const now = startedAt + 120_000

    const agents = workAgentsForRead(
      {
        ...workInitialState,
        entries: [
          {
            threadId: 'thr_worker',
            label: 'worker 1',
            role: 'member',
            status: {
              kind: 'tool',
              name: 'bash',
              shortArgs: 'sleep 999',
              startedAt,
            },
            turnCount: 1,
            turnsSinceWrite: 0,
            recentToolCalls: [],
            recentArgSummaries: ['sleep 999'],
            filesWritten: [],
            filesEdited: [],
            stuckSignals: [],
            waitingChildren: [],
          },
        ],
      },
      now,
    )

    expect(agents[0]?.toolElapsedMs).toBe(120_000)
    expect(agents[0]?.stuckSignals).toContain('long_running_tool:bash')
  })
})

describe('eventFilter', () => {
  const types = ['agent.steered', 'shuttle.turn.billed', 'shuttle.turn.thinking_delta']

  test.each([
    { asked: { includeDeltas: false }, returned: ['agent.steered'] },
    {
      asked: { includeDeltas: true },
      returned: ['agent.steered', 'shuttle.turn.thinking_delta'],
    },
    { asked: { typePrefix: 'shuttle.turn.', includeDeltas: false }, returned: [] },
    {
      asked: { typePrefix: 'shuttle.turn.billed', includeDeltas: false },
      returned: ['shuttle.turn.billed'],
    },
  ])('$asked returns $returned', (expected) => {
    const returned: readonly string[] = expected.returned

    expect(types.filter(eventFilter(expected.asked))).toEqual([...returned])
  })
})

describe('readRecentEvents', () => {
  const log = Array.from({ length: 1_200 }, (_, index) => ({
    runId: 'run',
    seq: index + 1,
    ts: index,
    // Mostly deltas, as a working session's log is.
    type:
      index + 1 === 40 || index + 1 === 1_150 ? 'shuttle.pr.published' : 'agent.turn.text_delta',
  }))

  const readPage = async (fromSeq: number, limit: number) =>
    log.filter((event) => event.seq >= fromSeq && event.seq < fromSeq + limit)

  test('finds the newest matching events however far back they are', async () => {
    const read = await readRecentEvents({
      tail: log.length,
      limit: 5,
      keep: (event) => event.type.startsWith('shuttle.pr.'),
      readPage,
    })

    expect(read?.events.map((event) => event.seq)).toEqual([1_150, 40])
    expect(read?.complete).toBe(true)
  })

  test('stops once it has enough', async () => {
    let pages = 0

    const read = await readRecentEvents({
      tail: log.length,
      limit: 3,
      keep: () => true,
      readPage: (fromSeq, limit) => {
        pages += 1
        return readPage(fromSeq, limit)
      },
    })

    expect(read?.events.map((event) => event.seq)).toEqual([1_200, 1_199, 1_198])
    expect(pages).toBe(1)
  })

  test('says so when the log cannot be read', async () => {
    expect(
      await readRecentEvents({ tail: 10, limit: 3, keep: () => true, readPage: async () => null }),
    ).toBeNull()
  })
})

describe('whose history an agent reads', () => {
  const session = 'o-orgA-session_1'

  const context = {
    runId: session,
    threadId: 'thread_1',
    turn: 1,
    attributes: {},
    secrets: {},
    signal: new AbortController().signal,
    toolCallId: 'tc_1',
    effectId: 'effect_1',
    // SAFETY: the history tools never make ids.
    ids: undefined as never,
    progress: async () => {},
  }

  /** The tools of `session`, with every run they open and every id they ask the replica for. */
  function setup(options: { readonly replica: boolean }) {
    const opened: string[] = []
    const asked: unknown[] = []

    const stub = {
      getStreamTail: async () => 0,
      fetch: async () => Response.json({}),
    }

    const statement = {
      bind: (...params: unknown[]) => {
        asked.push(params[0])
        return statement
      },
      all: async () => ({ results: [] }),
    }

    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: the namespace answers getByName, and each stub the calls the history tools make to a run.
    const namespace = {
      getByName: (runId: string) => {
        opened.push(runId)
        return stub
      },
    } as unknown as EngineEnv['LOOMS_RUN']

    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: the history tools only prepare, bind and read all.
    const replica = { prepare: () => statement } as unknown as D1Database

    const env = options.replica
      ? fakeEnv({ LOOMS_RUN: namespace, REPLICA: replica })
      : fakeEnv({ LOOMS_RUN: namespace })

    return { tools: createHistoryTools(env, session), reached: () => [...opened, ...asked] }
  }

  type Tools = ReturnType<typeof setup>['tools']

  const reads = [
    [
      'session_status',
      (tools: Tools, runId?: string) => tools.sessionStatus.handler({ runId }, context),
    ],
    [
      'query_events',
      (tools: Tools, runId?: string) => tools.queryEvents.handler({ runId }, context),
    ],
    ['friction', (tools: Tools, runId?: string) => tools.friction.handler({ runId }, context)],
  ] as const

  const foreign = [
    'o-orgA-session_2',
    'o-orgB-session_1',
    'session_1',
    'o-orgA-workspace',
    reflectionRunId('o-orgA-session_2'),
    `${session} `,
  ]

  describe.each([{ replica: false }, { replica: true }])('with a replica: $replica', (from) => {
    test.each(reads)('%s refuses every other run, and never reaches it', async (_name, read) => {
      const { tools, reached } = setup(from)

      for (const runId of foreign) {
        expect(await read(tools, runId)).toMatchObject({ available: false, rows: [] })
      }

      expect(reached()).toEqual([])
    })

    test.each(reads)('%s reads the session and its reflection', async (_name, read) => {
      for (const runId of [undefined, '', session, reflectionRunId(session)]) {
        const { tools, reached } = setup(from)

        expect(await read(tools, runId)).toMatchObject({ available: true })
        expect(new Set(reached())).toEqual(new Set([present(runId) ?? session]))
      }
    })
  })

  test('run_tree lists this session', async () => {
    const { tools, reached } = setup({ replica: true })

    await tools.runTree.handler({}, context)

    expect(reached()).toEqual([session])
  })
})
