import { describe, expect, test } from 'bun:test'

import { Exit_Status, ServerFrameSchema } from '@archildata/api-types/process'
import { create, toBinary, type MessageInitShape } from '@bufbuild/protobuf'

import { personalSandboxRequest } from './archil'
import { ArchilClient } from './archil-client'
import { ArchilTimeoutError, type ArchilLimits } from './archil-deadline'
import { archilHost } from './archil-host'
import {
  openWebSocket,
  PROCESS_PROTOCOL,
  ProcessConnectionLost,
  SandboxProcesses,
  type ProcessSocket,
} from './archil-process'
import { ArchilMachine } from './providers/archil'
import { FakeArchil } from './testing/archil-fake'
import { fakeEnv } from './testing/fake-env'
import { machineStorage } from './testing/machine-storage'

/** Archil going quiet: a call it never answers ends in the time it is given, and only that call. */

const PERSON = 'user:org_1:user_1'

const LIMITS: ArchilLimits = {
  answerMs: 30,
  transitionMs: 60,
  openMs: 30,
  processMs: 30,
  prepareMs: 60,
}

const env = fakeEnv({
  SHUTTLE_WORKSPACE_MODE: 'archil',
  ARCHIL_API_KEY: 'archil-test-key',
  ARCHIL_REGION: 'aws-us-east-1',
  ARCHIL_IMAGE: `registry.example.com/shuttle-sandbox@sha256:${'a'.repeat(64)}`,
})

/** Long past every limit above, short of the test runner's own. */
const FOREVER_MS = 2000

const never = <T>() => new Promise<T>(() => {})

/** What a promise rejects with. Fails when it resolves, or is still waiting long after. */
async function rejection(promise: Promise<unknown>): Promise<Error> {
  const outcome = await Promise.race([
    promise.then(
      () => new Error('it resolved'),
      (cause: unknown) => (cause instanceof Error ? cause : new Error(String(cause))),
    ),
    new Promise<Error>((resolve) =>
      setTimeout(() => resolve(new Error('still waiting')), FOREVER_MS),
    ),
  ])

  return outcome
}

/** The fake's control plane, silent on the calls `silent` picks. */
function quietClient(
  fake: FakeArchil,
  silent: (request: Request, call: number) => 'answer' | 'drop' | 'lose',
) {
  const seen: string[] = []

  const client = new ArchilClient({
    apiKey: fake.apiKey,
    baseUrl: 'https://control.fake.archil.test',
    pollMs: 1,
    limits: LIMITS,
    openSocket: fake.openSocket,
    fetch: async (request) => {
      seen.push(`${request.method} ${new URL(request.url).pathname}`)

      switch (silent(request, seen.length)) {
        case 'answer':
          return fake.fetch(request)
        case 'drop':
          return never()
        case 'lose':
          // It did what was asked, and the answer never came back.
          await fake.fetch(request)

          return never()
      }
    },
  })

  return { client, seen }
}

describe('the control plane', () => {
  test('a read that is never answered is tried again', async () => {
    const { client, seen } = quietClient(new FakeArchil(), (_request, call) =>
      call === 1 ? 'drop' : 'answer',
    )

    expect(await client.findSandbox('missing')).toBeNull()
    expect(seen).toHaveLength(2)
  })

  test('a read that is never answered fails in the end', async () => {
    const { client } = quietClient(new FakeArchil(), () => 'drop')
    const cause = await rejection(client.findSandbox('missing'))

    expect(cause).toBeInstanceOf(ArchilTimeoutError)
    expect(cause.message).toContain('GET /api/sandboxes')
  })

  test('an answer that stops half way is one that never came', async () => {
    const client = new ArchilClient({
      apiKey: 'key',
      baseUrl: 'https://control.fake.archil.test',
      pollMs: 1,
      limits: LIMITS,
      fetch: async () => new Response(new ReadableStream({ start: () => {} })),
    })

    expect(await rejection(client.deleteSandbox('sbx'))).toBeInstanceOf(ArchilTimeoutError)
    expect(await rejection(client.findSandbox('missing'))).toBeInstanceOf(ArchilTimeoutError)
  })

  test('a call that changes something is not sent twice', async () => {
    const { client, seen } = quietClient(new FakeArchil(), () => 'drop')

    expect(await rejection(client.stopSandbox('sbx'))).toBeInstanceOf(ArchilTimeoutError)
    expect(seen).toHaveLength(1)
  })

  test('the request is let go of', async () => {
    let signal: AbortSignal | undefined

    const client = new ArchilClient({
      apiKey: 'key',
      baseUrl: 'https://control.fake.archil.test',
      limits: LIMITS,
      fetch: (request) => {
        signal = request.signal

        return never()
      },
    })

    await rejection(client.deleteSandbox('sbx'))
    expect(signal?.aborted).toBe(true)
  })

  test('a sandbox whose making was never confirmed is found by its name', async () => {
    const fake = new FakeArchil()

    const { client, seen } = quietClient(fake, (request) =>
      request.method === 'POST' ? 'lose' : 'answer',
    )

    const made = await client.createSandbox(personalSandboxRequest(env, PERSON))

    expect(made.status).toBe('running')
    expect(fake.sandboxes.size).toBe(1)
    expect(seen.filter((call) => call.startsWith('POST'))).toHaveLength(1)
  })

  test('a sandbox that was never made says Archil did not answer', async () => {
    const { client } = quietClient(new FakeArchil(), (request) =>
      request.method === 'POST' ? 'drop' : 'answer',
    )

    expect(
      await rejection(client.createSandbox(personalSandboxRequest(env, PERSON))),
    ).toBeInstanceOf(ArchilTimeoutError)
  })
})

type ServerBody = NonNullable<MessageInitShape<typeof ServerFrameSchema>['body']>

/** A process connection that says only what the test tells it to. */
function silentRuntime(options: { opens?: (attempt: number) => boolean } = {}) {
  const sockets: { closed: boolean; receive(channelId: number, body: ServerBody): void }[] = []
  let attempts = 0

  const processes = new SandboxProcesses(
    async () => ({ url: 'wss://sandbox.example.test/connect', token: 'tok' }),
    async () => {
      attempts += 1

      if (options.opens?.(attempts) === false) {
        return never<ProcessSocket>()
      }

      const listeners: ((data: Uint8Array) => void)[] = []

      const socket = {
        closed: false,
        receive: (channelId: number, body: ServerBody) => {
          const bytes = toBinary(ServerFrameSchema, create(ServerFrameSchema, { channelId, body }))

          for (const listener of listeners) {
            listener(bytes)
          }
        },
      }

      sockets.push(socket)

      return {
        protocol: PROCESS_PROTOCOL,
        send: () => {},
        close: () => {
          socket.closed = true
        },
        onMessage: (listener) => listeners.push(listener),
        onClose: () => {},
      }
    },
    LIMITS,
  )

  return { processes, sockets, attempts: () => attempts }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 1))

describe('process connections', () => {
  test('a connection that never opens fails, and the next call opens another', async () => {
    const { processes, sockets, attempts } = silentRuntime({ opens: (attempt) => attempt > 1 })

    expect(await rejection(processes.run('true'))).toBeInstanceOf(ArchilTimeoutError)

    const running = processes.run('true')

    await settle()
    sockets[0]?.receive(1, { case: 'started', value: { processId: 'proc-1' } })

    expect((await running).id).toBe('proc-1')
    expect(attempts()).toBe(2)
  })

  test('a start that is never answered fails, and drops the connection', async () => {
    const { processes, sockets, attempts } = silentRuntime()

    expect(await rejection(processes.run('make'))).toBeInstanceOf(ArchilTimeoutError)
    // Sent once: it may have started, and running it twice is not Shuttle's to decide.
    expect(attempts()).toBe(1)
    expect(sockets[0]?.closed).toBe(true)

    const next = processes.run('true')

    await settle()
    sockets[1]?.receive(1, { case: 'started', value: { processId: 'proc-2' } })
    expect((await next).id).toBe('proc-2')
  })

  test('a kill or a resize that is never answered fails, and drops the connection', async () => {
    const { processes, sockets } = silentRuntime()

    expect(await rejection(processes.kill('proc-1'))).toBeInstanceOf(ArchilTimeoutError)
    expect(await rejection(processes.resize('proc-1', 80, 24))).toBeInstanceOf(ArchilTimeoutError)
    expect(sockets.map((socket) => socket.closed)).toEqual([true, true])
  })

  test('other processes on a dropped connection can be followed again', async () => {
    const { processes, sockets } = silentRuntime()
    const running = processes.run('sleep 30')

    await settle()
    sockets[0]?.receive(1, { case: 'started', value: { processId: 'proc-1' } })

    const process = await running

    await rejection(processes.kill('proc-2'))
    expect(await rejection(process.wait())).toBeInstanceOf(ProcessConnectionLost)
  })

  test('a command is followed again when the first try to is not answered', async () => {
    const { processes, sockets } = silentRuntime()
    const host = archilHost(processes, { personal: false })
    const running = await host.exec(['sleep', '30'])

    await settle()
    sockets[0]?.receive(1, { case: 'started', value: { processId: 'proc-1' } })
    await settle()
    // The connection goes, and the next one takes the attach and says nothing.
    sockets[0]?.receive(1, { case: 'detached', value: {} })
    await Bun.sleep(LIMITS.processMs + 10)
    sockets[1]?.receive(1, { case: 'attached', value: { processId: 'proc-1' } })

    sockets[1]?.receive(1, {
      case: 'exit',
      value: { status: Exit_Status.COMPLETED, exitCode: 0, cursor: 0n },
    })

    expect((await running.output()).exitCode).toBe(0)
  })

  test('a command nobody can follow again fails', async () => {
    const { processes, sockets } = silentRuntime()
    const running = await archilHost(processes, { personal: false }).exec(['sleep', '30'])

    await settle()
    sockets[0]?.receive(1, { case: 'started', value: { processId: 'proc-1' } })
    await settle()
    sockets[0]?.receive(1, { case: 'detached', value: {} })

    expect(await rejection(running.output())).toBeInstanceOf(ArchilTimeoutError)
  })

  test('a real socket nobody answers is closed when its time is up', async () => {
    let gone = false

    // Takes the connection and never says a word of HTTP.
    const server = Bun.listen({
      hostname: '127.0.0.1',
      port: 0,
      socket: {
        data: () => {},
        close: () => {
          gone = true
        },
      },
    })

    try {
      const processes = new SandboxProcesses(
        async () => ({ url: `ws://127.0.0.1:${String(server.port)}/`, token: 'tok' }),
        openWebSocket,
        LIMITS,
      )

      expect(await rejection(processes.run('true'))).toBeInstanceOf(ArchilTimeoutError)
      await Bun.sleep(50)
      expect(gone).toBe(true)
    } finally {
      server.stop(true)
    }
  })
})

describe('a machine', () => {
  test('one lookup Archil never answers does not hold up the next', async () => {
    let quiet = true
    const { client } = quietClient(new FakeArchil(), () => (quiet ? 'drop' : 'answer'))
    const machine = new ArchilMachine(machineStorage(), env, PERSON, () => client, null)

    expect(await rejection(machine.host())).toBeInstanceOf(ArchilTimeoutError)
    quiet = false

    const said = await (await (await machine.host()).exec(['echo', 'ran'])).output()

    expect(new TextDecoder().decode(said.stdout)).toBe('ran\n')
  })

  test('getting a sandbox ready that never ends does not hold up commands for good', async () => {
    const fake = new FakeArchil()
    const { client } = quietClient(fake, () => 'answer')
    const processes = client.processes.bind(client)
    let first = true

    client.processes = (id) => {
      const real = processes(id)
      const run = real.run.bind(real)

      real.run = async (command, options) => {
        const process = await run(command, options)

        if (first) {
          first = false
          process.wait = never
        }

        return process
      }

      return real
    }

    const machine = new ArchilMachine(machineStorage(), env, PERSON, () => client, null)
    const host = await machine.host()

    const said = await Promise.race([
      host.exec(['echo', 'ran']).then((running) => running.output()),
      Bun.sleep(FOREVER_MS).then(() => null),
    ])

    expect(said === null ? null : new TextDecoder().decode(said.stdout)).toBe('ran\n')
  })
})
