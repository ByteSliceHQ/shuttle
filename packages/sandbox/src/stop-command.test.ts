import { afterAll, beforeAll, describe, expect, mock, setDefaultTimeout, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import {
  closeSync,
  constants,
  existsSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

import { z } from 'zod'

import { archilHost } from './archil-host'
import { ContainerWorkspace } from './container-workspace'
import { daytonaHost } from './daytona-host'
import { stoppableBashArgv } from './exec-argv'
import type { HostOutput, SandboxHost } from './host'
import { MemoryWorkspace } from './memory-workspace'
import { openLocalMachine } from './providers/local'
import { base64 } from './providers/local-frames'
import { microsandboxProvider } from './providers/microsandbox'
import { failureOf } from './test-failure'
import { FakeArchil } from './testing/archil-fake'
import { localDaytona } from './testing/daytona-fake'
import { fakeEnv } from './testing/fake-env'
import { ensureTimeoutProgram } from './testing/timeout-program'

/**
 * Stopping a command ends it, and what it started, on every host. Each host here is Shuttle's own
 * code for that provider, over a stand-in that really runs what it is given on this machine.
 */

// The package reads `cloudflare:workers`, which this runtime has not. No file is read here.
await mock.module('@cloudflare/sandbox', () => ({ Files: Object }))

const { cloudflareHost } = await import('./host')

let restorePath = () => {}

/** Each command starts a login shell, which is slow on a busy machine. */
setDefaultTimeout(20_000)

beforeAll(() => {
  restorePath = ensureTimeoutProgram()
})

afterAll(() => restorePath())

interface Ran {
  readonly stdout: Uint8Array
  readonly stderr: Uint8Array
  readonly exitCode: number
}

/** Starts `argv` on this machine. */
function startHere(argv: readonly string[]) {
  return Bun.spawn([...argv], {
    env: { ...process.env },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  })
}

/** Runs `argv` on this machine to its end, as each stand-in's machine would. */
async function runHere(argv: readonly string[]): Promise<Ran> {
  return finished(startHere(argv))
}

/** Waits for what `startHere` started. */
async function finished(child: ReturnType<typeof startHere>): Promise<Ran> {
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).bytes(),
    new Response(child.stderr).bytes(),
    child.exited,
  ])

  return { stdout, stderr, exitCode }
}

interface Machine {
  readonly host: SandboxHost
  close?(): void
}

async function archil(): Promise<Machine> {
  const fake = new FakeArchil()
  const client = fake.client()

  const sandbox = await client.createSandbox({
    name: 'stop-test',
    image: { kind: 'reference', reference: 'registry.example.com/shuttle@sha256:0' },
    vcpuCount: 1,
    memoryMib: 512,
    env: {},
    egress: { default: 'allow' },
    mounts: [],
    labels: {},
    maxTtlSeconds: 3600,
    idleTtlSeconds: 0,
    onTimeout: 'pause',
  })

  return { host: archilHost(client.processes(sandbox.id), { personal: false }) }
}

function cloudflare(): Machine {
  const container = {
    exec: async (argv: string[]) => {
      const child = startHere(argv)
      const ran = finished(child)

      return {
        // The real one: a kill sent to it runs on this machine.
        pid: child.pid,
        output: async (): Promise<HostOutput> => {
          const { stdout, stderr, exitCode } = await ran

          return {
            stdout: new Uint8Array(stdout).buffer,
            stderr: new Uint8Array(stderr).buffer,
            exitCode,
          }
        },
      }
    },
  }

  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: running a command asks a container for `exec` only.
  return { host: cloudflareHost(container as unknown as Parameters<typeof cloudflareHost>[0]) }
}

const execBody = z.object({ argv: z.array(z.string()) })

async function microsandbox(): Promise<Machine> {
  const server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const ran = await runHere(execBody.parse(await request.json()).argv)

      return Response.json({
        exitCode: ran.exitCode,
        stdoutBase64: base64(ran.stdout),
        stderrBase64: base64(ran.stderr),
      })
    },
  })

  const machine = microsandboxProvider.open({
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: microsandboxProvider does not touch DurableObjectState.
    ctx: {} as unknown as DurableObjectState,
    env: {
      SHUTTLE_WORKSPACE_MODE: 'microsandbox',
      MICROSANDBOX_URL: `http://127.0.0.1:${String(server.port)}`,
    },
    name: 'stop-test',
  })

  return { host: await machine.host(), close: () => void server.stop(true) }
}

const execFrame = z.object({ id: z.string(), op: z.literal('exec'), argv: z.array(z.string()) })

/** A person's own machine, with a runner that runs what it is asked to. */
async function local(): Promise<Machine> {
  // Workers has this; the test runtime does not.
  Object.assign(globalThis, { WebSocketRequestResponsePair: Object })

  const sockets: WebSocket[] = []

  const machine = openLocalMachine(
    {
      setWebSocketAutoResponse: () => {},
      getWebSockets: () => sockets,
      acceptWebSocket: () => {},
      hello: { read: async () => null, write: async () => {} },
    },
    fakeEnv({}),
    'local:org:alice:laptop-1',
  )

  // SAFETY: the machine reads only these three of a runner's socket.
  const socket = {
    readyState: WebSocket.OPEN,
    deserializeAttachment: () => ({ at: 1 }),
    send: (text: string) => {
      const frame = execFrame.parse(JSON.parse(text))

      void runHere(frame.argv).then((ran) =>
        machine.webSocketMessage?.(
          socket,
          JSON.stringify({
            type: 'res',
            id: frame.id,
            ok: true,
            result: {
              stdout: base64(ran.stdout),
              stderr: base64(ran.stderr),
              exitCode: ran.exitCode,
            },
          }),
        ),
      )
    },
  } as WebSocket

  sockets.push(socket)

  return { host: await machine.host() }
}

const HOSTS: [string, () => Machine | Promise<Machine>][] = [
  ['archil', archil],
  ['cloudflare', cloudflare],
  ['daytona', () => ({ host: daytonaHost(localDaytona().sandbox) })],
  ['local', local],
  ['microsandbox', microsandbox],
]

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)

    return true
  } catch {
    return false
  }
}

/** Waits for `check` to hold. */
async function eventually(check: () => boolean): Promise<boolean> {
  for (const end = Date.now() + 5000; Date.now() < end; await Bun.sleep(20)) {
    if (check()) {
      return true
    }
  }

  return check()
}

const notes = (execId: string) => readdirSync('/tmp').filter((name) => name.includes(execId))

describe.each(HOSTS)('stopping a command on %s', (_name, open) => {
  test('ends it and what it started, and says so', async () => {
    const machine = await open()
    const workspace = new ContainerWorkspace(async () => machine.host, fakeEnv({}))
    const dir = mkdtempSync(join(tmpdir(), 'shuttle-stop-'))
    const pids = join(dir, 'pids')
    const execId = crypto.randomUUID()

    try {
      const running = workspace.exec(
        `echo "$$" > '${pids}'; sleep 30 & echo "$!" >> '${pids}'; wait; echo went-on > '${dir}/after'`,
        { execId },
      )

      const written = () =>
        existsSync(pids) ? readFileSync(pids, 'utf8').trim().split('\n').map(Number) : []

      expect(await eventually(() => written().length === 2)).toBe(true)
      expect(written().every(alive)).toBe(true)

      expect(await workspace.kill(execId)).toBe(true)
      expect((await running).exitCode).not.toBe(0)
      expect(await eventually(() => !written().some(alive))).toBe(true)
      expect(existsSync(join(dir, 'after'))).toBe(false)

      // It has ended, so there is nothing left to stop, and nothing left behind.
      expect(await workspace.kill(execId)).toBe(false)
      expect(await eventually(() => notes(execId).length === 0)).toBe(true)
    } finally {
      machine.close?.()
    }
  })

  test('leaves the other commands running', async () => {
    const machine = await open()
    const workspace = new ContainerWorkspace(async () => machine.host, fakeEnv({}))
    const [first, second] = [crypto.randomUUID(), crypto.randomUUID()]

    try {
      const stopped = workspace.exec('sleep 30', { execId: first })
      const kept = workspace.exec('sleep 1; echo done', { execId: second })

      // At once: the command may not have started yet, and is stopped all the same.
      expect(await workspace.kill(first)).toBe(true)
      expect((await stopped).exitCode).not.toBe(0)
      expect(await kept).toMatchObject({ stdout: 'done\n', exitCode: 0 })
      expect(notes(second)).toEqual([])
    } finally {
      machine.close?.()
    }
  })
})

describe('stopping a command', () => {
  test('whose machine is still starting means it never runs', async () => {
    const ready = Promise.withResolvers<SandboxHost>()
    const workspace = new ContainerWorkspace(() => ready.promise, fakeEnv({}))
    const dir = mkdtempSync(join(tmpdir(), 'shuttle-stop-'))
    const execId = crypto.randomUUID()
    const running = workspace.exec(`touch '${dir}/ran'`, { execId })

    expect(await workspace.kill(execId)).toBe(true)
    ready.resolve(daytonaHost(localDaytona().sandbox))

    expect(await running).toMatchObject({ exitCode: 143 })
    expect(existsSync(join(dir, 'ran'))).toBe(false)
  })

  test('nobody is running says there was nothing to stop', async () => {
    const workspace = new ContainerWorkspace(
      async () => daytonaHost(localDaytona().sandbox),
      fakeEnv({}),
    )

    expect(await workspace.kill('unknown')).toBe(false)
  })

  test('that cannot be reached is a failure, not a stop', async () => {
    const { host } = await archil()
    let reachable = true

    const workspace = new ContainerWorkspace(
      async () => ({
        ...host,
        exec: async (argv, options) => {
          if (!reachable) {
            throw new Error('the machine is not answering')
          }

          return host.exec(argv, options)
        },
      }),
      fakeEnv({}),
    )

    const execId = crypto.randomUUID()
    const running = workspace.exec('sleep 2', { execId })

    await Bun.sleep(50)
    reachable = false
    expect(await failureOf(workspace.kill(execId))).toBe('the machine is not answering')
    await running
  })

  test('has nothing to do where no processes run', async () => {
    expect(await new MemoryWorkspace().kill()).toBe(false)
  })
})

test('a command signalled again while it removes its note still removes it', async () => {
  const execId = crypto.randomUUID()
  const dir = mkdtempSync(join(tmpdir(), 'shuttle-slow-rm-'))
  const began = join(dir, 'began')

  // Slow enough for the second signal to arrive while it runs.
  writeFileSync(join(dir, 'rm'), `#!/bin/bash\n: > '${began}'\nsleep 0.5\nexec /bin/rm "$@"\n`, {
    mode: 0o755,
  })

  const child = Bun.spawn(stoppableBashArgv(execId, 'sleep 30', 60), {
    env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH ?? ''}` },
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'ignore',
  })

  expect(child.pid).toBeGreaterThan(1)
  expect(await eventually(() => notes(execId).length === 1)).toBe(true)

  // `child` leads a group of its own, so this reaches the command and nothing else.
  process.kill(-child.pid, 'SIGTERM')
  expect(await eventually(() => existsSync(began))).toBe(true)
  process.kill(-child.pid, 'SIGTERM')

  await child.exited
  expect(notes(execId)).toEqual([])
})

test('a command stopped before it has started never runs', async () => {
  const execId = crypto.randomUUID()
  const ran = join(mkdtempSync(join(tmpdir(), 'shuttle-early-stop-')), 'ran')
  const argv = stoppableBashArgv(execId, `: > '${ran}'; sleep 30`, 60)
  const note = argv.find((part) => part.endsWith(execId)) ?? ''

  // The shell waits to write its note until something reads it, so the signal comes before it has.
  execFileSync('mkfifo', [note])

  const child = startHere(argv)

  expect(child.pid).toBeGreaterThan(1)
  await Bun.sleep(300)
  process.kill(-child.pid, 'SIGTERM')

  // Without waiting for a writer: the shell may have gone already.
  const reader = openSync(note, constants.O_RDONLY | constants.O_NONBLOCK)

  expect(await child.exited).toBe(143)
  closeSync(reader)
  expect(existsSync(ran)).toBe(false)
  expect(notes(execId)).toEqual([])
})
