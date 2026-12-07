import { isSignInPath, PINNED_CONFIG_ENV } from './archil'
import {
  ProcessConnectionLost,
  type AttachOptions,
  type OutputHandler,
  type ProcessExit,
  type SandboxProcess,
  type StartOptions,
} from './archil-process'
import { shellQuote } from './exec-argv'
import type { HostChunk, HostExecOptions, HostOutput, SandboxHost } from './host'

/**
 * An Archil sandbox as a `SandboxHost`. Commands run over Archil's process protocol, so their
 * output reaches `onOutput` as it is printed and stdin is streamed in. Files are read and written
 * by running `cat` in the sandbox, as Archil's own SDK does.
 *
 * In a person's own sandbox the host refuses to read anything in the vendors' sign-in
 * directories, and every command runs with those directories pinned to the root disk.
 */

/** What this host needs of a sandbox's processes. `SandboxProcesses` satisfies it. */
export interface ProcessRunner {
  run(command: string, options?: StartOptions): Promise<SandboxProcess>
  /** Follows a running process again, on a new connection when the last one went away. */
  attach(processId: string, options: AttachOptions): Promise<SandboxProcess>
}

/**
 * How many times one command is followed again after its connection went away. Archil's process
 * connections do not outlive a quiet stretch of a few minutes, so a long build or test run is
 * followed across several.
 */
const MAX_REATTACHES = 100

/**
 * The exit of `process`, following it again from the output already taken each time its
 * connection goes away before it exits, so a command that runs for a long time is neither cut
 * off nor has its output repeated.
 */
async function exitOf(
  runner: ProcessRunner,
  started: SandboxProcess,
  onOutput: OutputHandler,
): Promise<ProcessExit> {
  let process = started

  for (let reattaches = 0; ; reattaches += 1) {
    try {
      return await process.wait()
    } catch (cause) {
      if (!(cause instanceof ProcessConnectionLost) || reattaches >= MAX_REATTACHES) {
        throw cause
      }

      process = await runner.attach(started.id, { offset: process.cursor(), onOutput })
    }
  }
}

export interface ArchilHostOptions {
  /** A person's own sandbox, with their sign-ins on its disk. */
  readonly personal: boolean
  /** Called when a command starts and when it ends, so the sandbox's idle timer can tell. */
  readonly activity?: (change: 'started' | 'ended') => void
}

function concat(chunks: readonly Uint8Array[]): ArrayBuffer {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
  const joined = new Uint8Array(total)
  let at = 0

  for (const chunk of chunks) {
    joined.set(chunk, at)
    at += chunk.byteLength
  }

  return joined.buffer
}

const encoder = new TextEncoder()

/** The exit code a process that did not exit on its own is reported with. */
function exitCodeOf(exit: ProcessExit): number {
  if (exit.exitCode !== null) {
    return exit.exitCode
  }

  // As `timeout` reports it, so callers that know that code read it the same way.
  return exit.status === 'timed_out' ? 124 : 1
}

export function archilHost(runner: ProcessRunner, options: ArchilHostOptions): SandboxHost {
  const refuseSignIn = (path: string) => {
    if (options.personal && isSignInPath(path)) {
      throw new Error(`EACCES: ${path} holds a sign-in, which Shuttle does not read`)
    }
  }

  const run = async (argv: readonly string[], exec?: HostExecOptions): Promise<HostOutput> => {
    const stdout: Uint8Array[] = []
    const stderr: Uint8Array[] = []

    const env = options.personal ? { ...exec?.env, ...PINNED_CONFIG_ENV } : { ...exec?.env }

    options.activity?.('started')

    try {
      const onOutput: OutputHandler = (chunk) => {
        ;(chunk.stream === 'stdout' ? stdout : stderr).push(chunk.data)

        const piece: HostChunk = { stream: chunk.stream, data: chunk.data }

        exec?.onOutput?.(piece)
      }

      const process = await runner.run(argv.map(shellQuote).join(' '), {
        cwd: exec?.cwd === '' ? undefined : exec?.cwd,
        env,
        onOutput,
      })

      if (exec?.stdin !== undefined) {
        await process.write(new Uint8Array(await new Response(exec.stdin).arrayBuffer()))
      }

      // A command reads end of input at once when it was given none, as from /dev/null.
      await process.closeStdin()

      const exit = await exitOf(runner, process, onOutput)

      if (exit.exitCode === null) {
        stderr.push(encoder.encode(`The sandbox ended the command (${exit.status}).\n`))
      }

      return { stdout: concat(stdout), stderr: concat(stderr), exitCode: exitCodeOf(exit) }
    } finally {
      options.activity?.('ended')
    }
  }

  const readBytes = async (path: string): Promise<Uint8Array> => {
    refuseSignIn(path)

    const read = await run(['cat', '--', path])

    if (read.exitCode !== 0) {
      // Callers tell a missing file from other failures by this prefix.
      throw new Error(`ENOENT: no such file or directory, open '${path}'`)
    }

    return new Uint8Array(read.stdout)
  }

  const writeBytes = async (path: string, content: Uint8Array): Promise<void> => {
    const written = await run(['bash', '-c', 'cat > "$1"', 'bash', path], {
      stdin: new Blob([new Uint8Array(content)]).stream(),
    })

    if (written.exitCode !== 0) {
      throw new Error(`could not write ${path}: ${new TextDecoder().decode(written.stderr).trim()}`)
    }
  }

  return {
    async exec(argv, exec) {
      // Started now, so a caller that never awaits the output still ran the command.
      const output = run(argv, exec)

      output.catch(() => {})

      return { output: () => output }
    },

    async readFile(path) {
      return new TextDecoder('utf-8', { ignoreBOM: true, fatal: false }).decode(
        await readBytes(path),
      )
    },

    async writeFile(path, content) {
      await writeBytes(path, encoder.encode(content))
    },

    readBytes,
    writeBytes,

    async mkdir(path) {
      const made = await run(['mkdir', '-p', '--', path])

      if (made.exitCode !== 0) {
        throw new Error(`could not create ${path}: ${new TextDecoder().decode(made.stderr).trim()}`)
      }
    },
  }
}
