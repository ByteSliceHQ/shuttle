import { describe, expect, test } from 'bun:test'

import { DeploymentError } from './deployment'
import { readMarker, runInTerminal, terminalLine, TIMED_OUT, type TerminalSocket } from './terminal'

/** A terminal a test plays the far end of. */
function fakeTerminal() {
  const sent: string[] = []
  let data: ((text: string) => void) | null = null
  let closed: (() => void) | null = null
  let closes = 0

  const socket: TerminalSocket = {
    send: (text) => {
      sent.push(text)
    },
    close: () => {
      closes += 1
    },
    onData: (listener) => {
      data = listener
    },
    onClose: (listener) => {
      closed = listener
    },
  }

  return {
    socket,
    sent,
    closes: () => closes,
    print: (text: string) => data?.(text),
    hangUp: () => closed?.(),
  }
}

const request = { command: 'node --test', dir: 'demo', timeoutMs: 1000, nonce: 'abc123' }

describe('a command run in a session’s terminal', () => {
  test('travels where nothing in it is read by the shell that carries it', () => {
    const command = `echo "it's $HOME, naïvely" && exit 3`
    const line = terminalLine(command, "my repo's dir", 'abc123')
    const encoded = /printf %s '([A-Za-z0-9+/=]+)'/.exec(line)?.[1] ?? ''

    const decoded = new TextDecoder().decode(
      Uint8Array.from(atob(encoded), (byte) => byte.codePointAt(0) ?? 0),
    )

    expect(decoded).toBe(command)
    expect(line).toContain(`cd -- 'my repo'\\''s dir'`)
    expect(line).not.toContain('$HOME')
    expect(line).toEndWith('exit\n')
    // What the terminal echoes back as typed must not look like the command's exit code.
    expect(readMarker(line, 'abc123')).toBeNull()
  })

  test('sees no terminal itself, so nothing it runs colours its output', async () => {
    let heard: ((text: string) => void) | null = null
    const decoder = new TextDecoder()

    const shell = Bun.spawn(['bash', '--norc', '--noprofile'], {
      terminal: {
        data: (_terminal, bytes) => {
          heard?.(decoder.decode(bytes, { stream: true }))
        },
      },
    })

    const socket: TerminalSocket = {
      send: (text) => {
        shell.terminal?.write(text)
      },
      close: () => {
        shell.kill()
      },
      onData: (listener) => {
        heard = listener
      },
      onClose: () => undefined,
    }

    const command = '[ -t 0 ] || [ -t 1 ] || [ -t 2 ] || echo "in $(pwd)"; sleep 5 & exit 3'
    const result = await runInTerminal(socket, { ...request, command, dir: '/', timeoutMs: 4000 })

    expect(result.exitCode).toBe(3)
    expect(result.output).toEndWith('in /')
  })

  test('answers with its exit code and what it printed, however the output arrives', async () => {
    const terminal = fakeTerminal()
    const running = runInTerminal(terminal.socket, request)

    expect(terminal.sent).toEqual([terminalLine('node --test', 'demo', 'abc123')])

    terminal.print(terminal.sent[0] ?? '')
    terminal.print('\u001B[31mnot ok 1\u001B[0m - slugify\r\n')
    terminal.print('\n<<shuttle-eval:abc')
    terminal.print('123:1>>\nlogout\n')

    const result = await running

    expect(result.exitCode).toBe(1)
    expect(result.output).toEndWith('not ok 1 - slugify')
    expect(terminal.closes()).toBe(1)
  })

  test('is not finished by another command’s marker', async () => {
    const terminal = fakeTerminal()
    const running = runInTerminal(terminal.socket, request)

    terminal.print('<<shuttle-eval:someoneelse:0>>\n')
    terminal.print('<<shuttle-eval:abc123:0>>\n')

    expect((await running).exitCode).toBe(0)
  })

  test('that outlives its time limit answers as timeout(1) would', async () => {
    const terminal = fakeTerminal()
    const result = await runInTerminal(terminal.socket, { ...request, timeoutMs: 5 })

    expect(result).toEqual({ exitCode: TIMED_OUT, output: 'no exit after 0s' })
    expect(terminal.closes()).toBe(1)
  })

  test('is the sandbox’s failure, not the command’s, when the terminal goes away', () => {
    const terminal = fakeTerminal()
    const running = runInTerminal(terminal.socket, request)

    terminal.print('half an out')
    terminal.hangUp()

    expect(running).rejects.toThrow(DeploymentError)
    expect(running).rejects.toThrow('the sandbox terminal closed before the command finished')
  })
})
