import { describe, expect, test } from 'bun:test'

import {
  ClientFrameSchema,
  Exit_Status,
  Limits,
  ServerFrameSchema,
  type ClientFrame,
} from '@archildata/api-types/process'
import { create, fromBinary, toBinary, type MessageInitShape } from '@bufbuild/protobuf'

import { PROCESS_PROTOCOL, SandboxProcesses, type ProcessSocket } from './archil-process'
import { failureOf } from './test-failure'

/**
 * The process protocol against a scripted runtime: each test says what Archil sends and reads
 * what the client sent back, as the scenarios in Archil's SDK do (`spec/scenarios/process/`).
 */

type ServerBody = NonNullable<MessageInitShape<typeof ServerFrameSchema>['body']>

function scripted() {
  const sent: ClientFrame[] = []
  const listeners: ((data: Uint8Array) => void)[] = []

  const socket: ProcessSocket = {
    protocol: PROCESS_PROTOCOL,
    send: (data) => {
      sent.push(fromBinary(ClientFrameSchema, data))
    },
    close: () => {},
    onMessage: (listener) => listeners.push(listener),
    onClose: () => {},
  }

  const processes = new SandboxProcesses(
    async () => ({ url: 'wss://sandbox.example.test/connect', token: 'tok' }),
    async () => socket,
  )

  const receive = (channelId: number, body: ServerBody) => {
    const bytes = toBinary(ServerFrameSchema, create(ServerFrameSchema, { channelId, body }))

    for (const listener of listeners) {
      listener(bytes)
    }
  }

  const windowUpdates = () => sent.filter((frame) => frame.body.case === 'windowUpdate')

  return { processes, sent, receive, windowUpdates }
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
