import { describe, expect, test } from 'bun:test'

import {
  ClientFrameSchema,
  Exit_Status,
  Limits,
  ServerFrameSchema,
  type ClientFrame,
} from '@archildata/api-types/process'
import { create, fromBinary, toBinary, type MessageInitShape } from '@bufbuild/protobuf'

import {
  PROCESS_PROTOCOL,
  ProcessConnectionLost,
  SandboxProcesses,
  type ProcessSocket,
} from './archil-process'
import { failureOf } from './test-failure'

/**
 * The process protocol against a scripted runtime: each test says what Archil sends and reads
 * what the client sent back, as the scenarios in Archil's SDK do (`spec/scenarios/process/`).
 */

type ServerBody = NonNullable<MessageInitShape<typeof ServerFrameSchema>['body']>

function scripted() {
  const sent: ClientFrame[] = []
  const listeners: ((data: Uint8Array) => void)[] = []
  const state = { gone: false, opened: 0 }

  const socket: ProcessSocket = {
    protocol: PROCESS_PROTOCOL,
    send: (data) => {
      if (state.gone) {
        throw new Error('socket closed')
      }

      sent.push(fromBinary(ClientFrameSchema, data))
    },
    close: () => {},
    onMessage: (listener) => listeners.push(listener),
    onClose: () => {},
  }

  const processes = new SandboxProcesses(
    async () => ({ url: 'wss://sandbox.example.test/connect', token: 'tok' }),
    async () => {
      state.opened += 1
      state.gone = false

      return socket
    },
  )

  const receive = (channelId: number, body: ServerBody) => {
    const bytes = toBinary(ServerFrameSchema, create(ServerFrameSchema, { channelId, body }))

    for (const listener of listeners) {
      listener(bytes)
    }
  }

  const windowUpdates = () => sent.filter((frame) => frame.body.case === 'windowUpdate')

  /** Closes the socket with its close event yet to arrive: only a send can tell. */
  const goAway = () => {
    state.gone = true
  }

  return { processes, sent, receive, windowUpdates, goAway, opened: () => state.opened }
}

const WINDOW: number = Limits.INITIAL_WINDOW
const PIECE: number = Limits.MAX_DATA_BYTES

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('flow control', () => {
  test('credit goes back when the reader has taken the output, not when it arrives', async () => {
    const { processes, receive, windowUpdates } = scripted()
    const gate = Promise.withResolvers<void>()
    const taken: number[] = []

    const running = processes.run('cat big', {
      onOutput: async (chunk) => {
        taken.push(chunk.data.length)
        await gate.promise
      },
    })

    await settle()
    receive(1, { case: 'started', value: { processId: 'proc-1' } })

    const process = await running
    const piece = PIECE

    // The whole initial window, while the reader is still busy with the first piece.
    for (let at = 0; at < WINDOW; at += piece) {
      receive(1, { case: 'stdout', value: { offset: BigInt(at), data: new Uint8Array(piece) } })
    }

    await settle()

    expect(taken).toEqual([piece])
    expect(windowUpdates()).toEqual([])

    gate.resolve()
    await settle()

    expect(taken).toHaveLength(WINDOW / piece)

    expect(windowUpdates().map((frame) => frame.body.value)).toMatchObject([
      { bytes: WINDOW / 2 },
      { bytes: WINDOW / 2 },
    ])

    receive(1, {
      case: 'exit',
      value: { status: Exit_Status.COMPLETED, exitCode: 0, cursor: BigInt(WINDOW) },
    })

    expect(await process.wait()).toMatchObject({ status: 'completed', exitCode: 0 })
  })

  test('the exit waits for the output before it to be taken', async () => {
    const { processes, receive } = scripted()
    const gate = Promise.withResolvers<void>()
    const order: string[] = []

    const running = processes.run('echo', {
      onOutput: async () => {
        await gate.promise
        order.push('output')
      },
    })

    await settle()
    receive(1, { case: 'started', value: { processId: 'proc-1' } })

    const process = await running

    receive(1, { case: 'stdout', value: { offset: 0n, data: new Uint8Array([104, 105]) } })
    receive(1, { case: 'exit', value: { status: Exit_Status.COMPLETED, exitCode: 0, cursor: 2n } })

    const exited = process.wait().then(() => order.push('exit'))

    await settle()
    gate.resolve()
    await exited

    expect(order).toEqual(['output', 'exit'])
  })
})

describe('detach', () => {
  test("Archil's detached after a detach ends the stream cleanly", async () => {
    const { processes, receive, sent } = scripted()
    const seen: string[] = []

    const running = processes.run('sleep 30', {
      onOutput: (chunk) => {
        seen.push(new TextDecoder().decode(chunk.data))
      },
    })

    await settle()
    receive(1, { case: 'started', value: { processId: 'proc-1' } })

    const process = await running

    receive(1, { case: 'stdout', value: { offset: 0n, data: new Uint8Array([97]) } })
    process.detach()
    receive(1, { case: 'detached', value: {} })

    expect(sent.at(-1)?.body.case).toBe('detach')
    // It did not exit, so there is no exit to report; it was let go, not failed.
    expect(await failureOf(process.wait())).toBe('Process is disconnected')
    expect(seen).toEqual(['a'])
    expect(process.cursor()).toBe(1)
  })

  test('a detached nobody asked for loses the process before its exit', async () => {
    const { processes, receive } = scripted()
    const running = processes.run('sleep 30')

    await settle()
    receive(1, { case: 'started', value: { processId: 'proc-1' } })

    const process = await running

    receive(1, { case: 'detached', value: {} })

    expect(await failureOf(process.wait())).toBe('Process connection closed before exit')
  })

  test('a detached before started fails the start', async () => {
    const { processes, receive } = scripted()
    const running = processes.run('cat')

    await settle()
    receive(1, { case: 'detached', value: {} })

    expect(await failureOf(running)).toBe('Process connection closed before ready')
  })
})

/** What a promise rejects with, or null when it resolves. */
async function reasonOf(promise: Promise<unknown>): Promise<Error | null> {
  try {
    await promise

    return null
  } catch (cause) {
    return cause instanceof Error ? cause : new Error(String(cause))
  }
}

/** A process that has started, on a scripted runtime. */
async function started(onOutput?: () => Promise<void>) {
  const runtime = scripted()
  const running = runtime.processes.run('cat', { onOutput })

  await settle()
  runtime.receive(1, { case: 'started', value: { processId: 'proc-1' } })

  return { ...runtime, process: await running }
}

describe('a connection that is gone before its close event', () => {
  const input = new Uint8Array([104, 105])

  test('a send that finds it gone loses the connection, and the next process gets a new one', async () => {
    const { process, processes, goAway, opened } = await started()

    goAway()

    expect(await reasonOf(process.closeStdin())).toBeInstanceOf(ProcessConnectionLost)
    expect(await reasonOf(process.wait())).toBeInstanceOf(ProcessConnectionLost)
    // Asking again does not turn into a success.
    expect(await reasonOf(process.closeStdin())).toBeInstanceOf(ProcessConnectionLost)
    expect(await reasonOf(process.write(input))).toBeInstanceOf(ProcessConnectionLost)

    void processes.run('next').catch(() => {})
    await settle()

    expect(opened()).toBe(2)
  })

  test('a write is reported sent only when it was', async () => {
    const { process, goAway } = await started()

    goAway()

    expect(await reasonOf(process.write(input))).toBeInstanceOf(ProcessConnectionLost)
  })

  test('once some input has gone out, the rest is not reported as safe to send again', async () => {
    const { process, goAway } = await started()

    await process.write(input)
    goAway()

    const failure = await reasonOf(process.closeStdin())

    expect(failure).toBeInstanceOf(Error)
    expect(failure).not.toBeInstanceOf(ProcessConnectionLost)
    expect(await reasonOf(process.wait())).toBeInstanceOf(ProcessConnectionLost)
  })

  test('an output handler that failed is still the reason the process is given up', async () => {
    const { process, receive, goAway } = await started(async () => {
      throw new Error('no room')
    })

    goAway()
    receive(1, { case: 'stdout', value: { offset: 0n, data: input } })

    expect(await failureOf(process.wait())).toBe('no room')
    expect(await failureOf(process.closeStdin())).toBe('no room')
  })
})
