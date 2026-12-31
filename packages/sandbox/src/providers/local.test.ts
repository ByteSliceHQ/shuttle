import { describe, expect, test } from 'bun:test'

import type { RunnerInbound, RunnerOutbound } from '@shuttle/runner-protocol'

import { ContainerWorkspace } from '../container-workspace'
import { failureOf } from '../test-failure'
import { fakeEnv } from '../testing/fake-env'
import { isSandboxOffline, openLocalMachine } from './local'
import { base64, fromBase64 } from './local-frames'

// Workers has this; the test runtime does not.
Object.assign(globalThis, { WebSocketRequestResponsePair: function pair() {} })

/** A Durable Object with one hibernatable socket slot, and a runner that answers through it. */
function sandbox(answer: (frame: RunnerInbound, reply: (frame: RunnerOutbound) => void) => void) {
  const sockets: WebSocket[] = []

  const ctx = {
    setWebSocketAutoResponse: () => {},
    getWebSockets: () => sockets,
    acceptWebSocket: () => {},
    hello: { read: async () => null, write: async () => {} },
  }

  const machine = openLocalMachine(ctx, fakeEnv({}), 'local:org:alice:laptop-1')

  const connect = (at = 1) => {
    // SAFETY: the machine only touches `readyState`, `deserializeAttachment` and `send` of a runner's
    // socket, and every frame it sends is one the machine itself serialised from a RunnerInbound.
    const socket = {
      readyState: WebSocket.OPEN,
      deserializeAttachment: () => ({ at }),
      send: (text: string) =>
        answer(JSON.parse(text) as RunnerInbound, (frame) => {
          void machine.webSocketMessage?.(socket, JSON.stringify(frame))
        }),
    } as WebSocket

    sockets.push(socket)

    return socket
  }

  return { machine, connect, sockets }
}

const b64 = (text: string) => base64(new TextEncoder().encode(text))

describe("a sandbox on a person's machine", () => {
  test('runs a command through the runner', async () => {
    const { machine, connect } = sandbox((frame, reply) => {
      if (frame.type === 'req' && frame.op === 'exec') {
        expect(frame.argv).toEqual(['echo', 'hi'])
        expect(frame.cwd).toBe('/workspace')
        expect(new TextDecoder().decode(fromBase64(frame.stdin ?? ''))).toBe('input')

        reply({
          type: 'res',
          id: frame.id,
          ok: true,
          result: { stdout: b64('hi\n'), stderr: b64(''), exitCode: 0 },
        })
      }
    })

    connect()

    const process = await (
      await machine.host()
    ).exec(['echo', 'hi'], { cwd: '/workspace', stdin: new Blob(['input']).stream() })

    const output = await process.output()

    expect(new TextDecoder().decode(output.stdout)).toBe('hi\n')
    expect(output.exitCode).toBe(0)
  })

  test('sends the runner a stop for a command it is running', async () => {
    const asked: string[][] = []
    let first = ''

    const { machine, connect } = sandbox((frame, reply) => {
      if (frame.type !== 'req' || frame.op !== 'exec') {
        return
      }

      asked.push([...frame.argv])

      // The command goes on until it is stopped, and the runner says nothing of it until then.
      if (asked.length === 2) {
        for (const [id, exitCode] of [
          [frame.id, 0],
          [first, 143],
        ] as const) {
          reply({ type: 'res', id, ok: true, result: { stdout: '', stderr: '', exitCode } })
        }
      } else {
        first = frame.id
      }
    })

    connect()

    const workspace = new ContainerWorkspace(() => machine.host(), fakeEnv({}))
    const running = workspace.exec('make', { execId: 'local-stop' })

    while (asked.length === 0) {
      await Bun.sleep(1)
    }

    await workspace.kill('local-stop')

    expect(asked).toHaveLength(2)
    // Both name the command the same way, so the stop finds it.
    expect(asked[1]?.at(-1)).toContain('local-stop')
    expect(asked[0]).toContain(asked[1]?.at(-1) ?? '')
    expect((await running).exitCode).toBe(143)
  })

  test('reads and writes files as bytes, and says when one is missing', async () => {
    const files = new Map<string, string>()

    const { machine, connect } = sandbox((frame, reply) => {
      if (frame.type !== 'req') {
        return
      }

      if (frame.op === 'writeBytes') {
        files.set(frame.path, frame.data)
        reply({ type: 'res', id: frame.id, ok: true, result: {} })
      } else if (frame.op === 'readBytes') {
        const data = files.get(frame.path)

        reply(
          data === undefined
            ? { type: 'res', id: frame.id, ok: false, error: 'no such file', code: 'ENOENT' }
            : { type: 'res', id: frame.id, ok: true, result: { data } },
        )
      }
    })

    connect()

    const host = await machine.host()

    await host.writeFile('/workspace/a.txt', 'héllo')
    expect(await host.readFile('/workspace/a.txt')).toBe('héllo')
    expect(await failureOf(host.readFile('/workspace/missing'))).toMatch(/^ENOENT/)
  })

  test('is offline, in a way callers can recognise, until a runner connects', async () => {
    const { machine, connect } = sandbox(() => {})

    expect(await machine.isAwake()).toBe(false)
    expect(isSandboxOffline(await machine.host().catch((cause: unknown) => cause))).toBe(true)

    connect()
    expect(await machine.isAwake()).toBe(true)
  })

  test('speaks to the newest open socket after a reconnect, not the one it replaced', async () => {
    const heard: number[] = []
    const { machine, connect, sockets } = sandbox(() => {})

    const old = connect(1)
    const current = connect(2)

    old.send = () => heard.push(1)
    current.send = () => heard.push(2)
    // Still listed while it finishes closing, and listed last.
    Object.assign(old, { readyState: WebSocket.CLOSING })
    sockets.reverse()

    void (await machine.host()).mkdir('/workspace/x').catch(() => {})

    expect(heard).toEqual([2])
  })

  test('fails what was waiting when the runner goes away', async () => {
    const { machine, connect } = sandbox(() => {})
    const socket = connect()
    const pending = (await machine.host()).mkdir('/workspace/x')

    Object.assign(socket, { readyState: WebSocket.CLOSED })
    await machine.webSocketClose?.(socket)

    expect(isSandboxOffline(await pending.catch((cause: unknown) => cause))).toBe(true)
  })
})
