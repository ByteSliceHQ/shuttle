import { DeploymentError, type CommandResult } from './deployment'

/** A session's terminal, as the harness uses it: text in, text out, until it closes. */
export interface TerminalSocket {
  readonly send: (text: string) => void
  readonly close: () => void
  /** Called with each piece of output, in order. */
  readonly onData: (listener: (text: string) => void) => void
  /** Called once, when the terminal is gone. */
  readonly onClose: (listener: () => void) => void
}

/** The most of a command's output that is kept: its end, where a failure says why. */
const MAX_OUTPUT = 4000

/** The exit code a command that ran out of time is given, as `timeout(1)` gives it. */
export const TIMED_OUT = 124

/**
 * What to type into a login shell to run `command` in `dir`. The command travels as base64, so
 * nothing in it is read by the terminal, and its exit code is printed in a marker the echo of
 * this line cannot contain: the echo shows `%s` where the marker has the code.
 *
 * The command itself sees no terminal, as an agent's own commands do not. In one, `node --test`
 * colours what a test's child processes print, and a test that reads it fails for that alone. Its
 * output goes to a file, not a pipe, which a server it leaves running would hold open.
 */
export function terminalLine(command: string, dir: string, nonce: string): string {
  const encoded = btoa(String.fromCodePoint(...new TextEncoder().encode(command)))
  const quoted = `'${dir.replaceAll("'", `'\\''`)}'`

  return (
    ` (out="$(mktemp)"; (cd -- ${quoted} && bash -c "$(printf %s '${encoded}' | base64 -d)")` +
    ` </dev/null >"$out" 2>&1; code=$?; cat "$out"; rm -f "$out"; exit $code);` +
    ` printf '\\n<<shuttle-eval:%s:%s>>\\n' '${nonce}' "$?"; exit\n`
  )
}

/** The exit code in `output`'s marker for `nonce`, and the output before it. Null: not there yet. */
export function readMarker(output: string, nonce: string): CommandResult | null {
  const marker = new RegExp(`<<shuttle-eval:${nonce}:(\\d+)>>`).exec(output)

  if (marker === null) {
    return null
  }

  // A terminal's output carries colour codes and carriage returns no reader of a report wants.
  const printed = Bun.stripANSI(output.slice(0, marker.index)).replaceAll('\r', '').trim()

  return {
    exitCode: Number(marker[1]),
    output: printed.length > MAX_OUTPUT ? printed.slice(-MAX_OUTPUT) : printed,
  }
}

export interface TerminalCommand {
  readonly command: string
  readonly dir: string
  readonly timeoutMs: number
  /** Letters and digits that mark this command's exit code in the output. */
  readonly nonce: string
}

/**
 * Runs one command in a terminal and closes it. A command still running at its time limit
 * answers with exit code {@link TIMED_OUT}; a terminal that closes before the command's exit code
 * is seen is a sandbox that failed, not a command that did.
 */
export function runInTerminal(
  socket: TerminalSocket,
  request: TerminalCommand,
): Promise<CommandResult> {
  return new Promise<CommandResult>((resolve, reject) => {
    let output = ''
    let settled = false

    const finish = (settle: () => void) => {
      if (settled) {
        return
      }

      settled = true
      clearTimeout(timer)
      settle()
      socket.close()
    }

    const timer = setTimeout(() => {
      finish(() => {
        resolve({
          exitCode: TIMED_OUT,
          output: `no exit after ${Math.round(request.timeoutMs / 1000)}s`,
        })
      })
    }, request.timeoutMs)

    socket.onData((text) => {
      output += text

      const result = readMarker(output, request.nonce)

      if (result !== null) {
        finish(() => {
          resolve(result)
        })
      }
    })

    socket.onClose(() => {
      finish(() => {
        reject(new DeploymentError('the sandbox terminal closed before the command finished'))
      })
    })

    socket.send(terminalLine(request.command, request.dir, request.nonce))
  })
}
