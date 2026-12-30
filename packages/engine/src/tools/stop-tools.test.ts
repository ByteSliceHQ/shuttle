import { describe, expect, jest, test } from 'bun:test'

import type { ExecOptions } from '@shuttle/sandbox/workspace'
import { typeIds } from '@swirls/looms/core'

import type { EngineEnv } from '../env'
import { SANDBOX_BINDING_KEY } from '../session/bind-sandbox'
import { fakeEnv } from '../testing/fake-env'
import { memoryStorage } from '../testing/memory-storage'
import { createSandboxTools, STOP_ANSWER_MS } from './sandbox'

/** Stopping a turn stops the command its tool is running, and says so when it could not. */

function tools(kill: (execId: string) => Promise<{ stopped: boolean }>) {
  const execs: (string | undefined)[] = []
  const killed: string[] = []
  /** What the session's log was told. */
  const recorded: { readonly type: string; readonly payload: unknown }[] = []

  const sandbox = {
    ensureRepos: async () => ({ root: '/workspace/repos' }),
    hasWorktrees: async () => ({ here: true }),
    ensureWorktree: async () => ({ ok: true }),
    exec: (_command: string, options?: ExecOptions) => {
      execs.push(options?.execId)

      return new Promise(() => {})
    },
    readFile: () => new Promise(() => {}),
    kill: (execId: string) => {
      killed.push(execId)

      return kill(execId)
    },
  }

  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: the namespace answers getByName, and the sandbox the calls these tools make to one.
  const sandboxes = { getByName: () => sandbox } as unknown as EngineEnv['SANDBOX']

  const storage = memoryStorage([[SANDBOX_BINDING_KEY, { sandboxName: 'sb', repos: [] }]])

  const made = createSandboxTools(
    fakeEnv({
      SANDBOX: sandboxes,
      // SAFETY: the tools send their run events, and nothing else.
      LOOMS_RUN: {
        getByName: () => ({
          signal: async (events: typeof recorded) => {
            recorded.push(...events.map(({ type, payload }) => ({ type, payload })))
          },
        }),
      } as never,
    }),
    'o-org1-session_1',
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: the tools read and write storage only by key, which the memory storage answers.
    storage as unknown as DurableObjectStorage,
  )

  const stop = new AbortController()

  const context = {
    runId: 'o-org1-session_1',
    threadId: 'thr_1',
    turn: 1,
    attributes: {},
    secrets: {},
    toolCallId: 'call_1',
    effectId: 'thr_1:tool_call_1',
    ids: typeIds,
    progress: () => Promise.resolve(),
    signal: stop.signal,
  }

  return { made, context, stop, execs, killed, recorded }
}

/** What `running` rejects with once the turn is stopped. */
async function stoppedWith(running: Promise<unknown>, stop: AbortController): Promise<string> {
  setTimeout(() => stop.abort(), 20)

  return running.then(
    () => 'it finished',
    (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)),
  )
}

describe('stopping a turn in the middle of a command', () => {
  test('stops that command', async () => {
    const { made, context, stop, execs, killed, recorded } = tools(async () => ({ stopped: true }))
    const running = Promise.resolve(made.bash.handler({ command: 'make' }, context))

    expect(await stoppedWith(running, stop)).toBe('Aborted')
    expect(killed).toHaveLength(1)
    expect(killed).toEqual(execs.filter((id) => id !== undefined))
    expect(recorded).toEqual([])
  })

  test('says so when there was nothing to stop', async () => {
    const { made, context, stop } = tools(async () => ({ stopped: false }))
    const running = Promise.resolve(made.bash.handler({ command: 'make' }, context))

    expect(await stoppedWith(running, stop)).toContain('no command left to stop')
  })

  test('says it may still be running when it could not be stopped', async () => {
    const { made, context, stop, recorded } = tools(async () => {
      throw new Error('the machine is not answering')
    })

    const running = Promise.resolve(made.bash.handler({ command: 'make' }, context))
    const outcome = await stoppedWith(running, stop)

    expect(outcome).toContain('may still be running')
    expect(outcome).toContain('the machine is not answering')

    // Looms keeps nothing a stopped tool says, so the session is told on its own.
    expect(recorded).toEqual([
      {
        type: 'shuttle.command.left_running',
        payload: { command: 'make', reason: 'the machine is not answering' },
      },
    ])
  })

  test('does not wait for a sandbox that never answers', async () => {
    const { made, context, stop, execs, recorded } = tools(() => new Promise(() => {}))
    const running = Promise.resolve(made.bash.handler({ command: 'make' }, context))

    while (execs.length === 0) {
      await Bun.sleep(1)
    }

    jest.useFakeTimers()

    try {
      stop.abort()
      jest.advanceTimersByTime(STOP_ANSWER_MS)
    } finally {
      jest.useRealTimers()
    }

    const outcome = await running.then(
      () => 'it finished',
      (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)),
    )

    expect(outcome).toContain('may still be running')
    expect(outcome).toContain('did not answer in 10 seconds')
    expect(recorded).toMatchObject([{ type: 'shuttle.command.left_running' }])
  })

  test('has nothing to stop when it was only reading a file', async () => {
    const { made, context, stop, killed } = tools(async () => ({ stopped: true }))
    const running = Promise.resolve(made.readFile.handler({ path: 'README.md' }, context))

    expect(await stoppedWith(running, stop)).toBe('Aborted')
    expect(killed).toEqual([])
  })
})
