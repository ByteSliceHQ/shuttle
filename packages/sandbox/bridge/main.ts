import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { listAntigravityModels, runAntigravityLogin, runAntigravityTurn } from './antigravity'
import { runClaudeLogin, runClaudeTurn } from './claude'
import { listCodexModels, runCodexLogin, runCodexTurn } from './codex'
import { listCursorModels, runCursorLogin, runCursorTurn, SHUTTLE_RUN_DIR_ENV } from './cursor'
import { collectHomeFiles, decodeHomeFiles, seedHomeFiles } from './home'
import { parseJson } from './json'
import { serveMcp, shuttleMcpCommand, takeBrowserQueries, takeProposals } from './mcp'
import {
  BRIDGE_EVENTS_FILE,
  BRIDGE_INPUT_FILE,
  BRIDGE_PID_FILE,
  BRIDGE_REQUEST_FILE,
  decodeLoginRequest,
  decodeTurnRequest,
  isTerminalBridgeEvent,
  type BridgeEmit,
  type BridgeEventBody,
  type BridgeLoginRequest,
  type BridgeReadInput,
  type BridgeTurnRequest,
} from './protocol'

/**
 * shuttle-agent-bridge: runs one vendor agent turn, or one sign-in, inside the sandbox container.
 *
 *   node main.ts turn  --dir <dir>
 *   node main.ts login --dir <dir>
 *   node main.ts seed                 (sign-in files as JSON on stdin)
 *   node main.ts collect --paths a,b  (sign-in files as JSON on stdout)
 *   node main.ts models --harness codex  (the agent's models as JSON on stdout)
 *   node main.ts mcp   --dir <dir>   (Shuttle's tools for the agent, as a stdio MCP server)
 *
 * `<dir>` holds `request.json`. The bridge appends events to `events.jsonl` there and always ends
 * the file with a terminal event, so a reader never waits on a run that has died. SIGTERM
 * interrupts the run.
 */

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : undefined
}

export interface EventWriter {
  readonly emit: BridgeEmit
  readonly ended: () => boolean
}

/** Appends events synchronously so a reader sees every line whole, and none after the last. */
export function createEventWriter(dir: string): EventWriter {
  const path = join(dir, BRIDGE_EVENTS_FILE)
  let seq = 0
  let ended = false

  return {
    emit: (event: BridgeEventBody) => {
      if (ended) {
        return
      }

      seq += 1
      ended = isTerminalBridgeEvent(event)
      appendFileSync(path, `${JSON.stringify({ ...event, seq, at: Date.now() })}\n`)
    },
    ended: () => ended,
  }
}

/** Waits for the Worker to write the user's reply into the run directory. */
export function createInputReader(dir: string, signal: AbortSignal): BridgeReadInput {
  const path = join(dir, BRIDGE_INPUT_FILE)

  return () =>
    new Promise<string>((resolve, reject) => {
      const check = () => {
        if (signal.aborted) {
          clearInterval(timer)
          reject(new Error('aborted'))
          return
        }

        if (existsSync(path)) {
          clearInterval(timer)
          resolve(readFileSync(path, 'utf8'))
        }
      }

      const timer = setInterval(check, 250)
    })
}

export interface ProposalReporter {
  readonly emit: BridgeEmit
  readonly stop: () => void
}

/**
 * Reports what the agent asks of Shuttle's MCP server as events: pull requests it proposes and
 * questions for the browser. Proposals are reported once more just before the turn ends, so none
 * is lost to the timing of the last poll. A browser question is waiting on its answer, so it is
 * reported as soon as it is seen.
 */
export function withProposals(dir: string, emit: BridgeEmit): ProposalReporter {
  const flush = () => {
    for (const proposal of takeProposals(dir)) {
      emit({ type: 'pr_proposed', ...proposal })
    }

    for (const question of takeBrowserQueries(dir)) {
      emit({ type: 'browser_query', ...question })
    }
  }

  const timer = setInterval(flush, 200)

  return {
    emit: (event) => {
      if (isTerminalBridgeEvent(event)) {
        flush()
      }

      emit(event)
    },
    stop: () => clearInterval(timer),
  }
}

async function runTurn(
  request: BridgeTurnRequest,
  dir: string,
  emitEvent: BridgeEmit,
  signal: AbortSignal,
) {
  const tools = request.shuttleTools

  const mcp =
    tools?.proposePullRequest === true || tools?.browser === true
      ? shuttleMcpCommand(dir)
      : undefined

  const { emit, stop } = withProposals(dir, emitEvent)

  try {
    if (request.harness === 'codex') {
      return await runCodexTurn(request, emit, signal, mcp ? { mcp } : {})
    }

    if (request.harness === 'claude-code') {
      return await runClaudeTurn(request, emit, signal, mcp ? { mcp } : {})
    }

    if (request.harness === 'cursor') {
      return await runCursorTurn(request, emit, signal, mcp ? { mcp } : {})
    }

    if (request.harness === 'antigravity') {
      return await runAntigravityTurn(request, emit, signal, mcp ? { mcp } : {})
    }
  } finally {
    stop()
  }

  emit({
    type: 'turn_done',
    status: 'failed',
    text: '',
    error: `the ${request.harness} harness is not supported yet`,
  })
}

async function runLogin(
  request: BridgeLoginRequest,
  emit: BridgeEmit,
  signal: AbortSignal,
  readInput: BridgeReadInput,
) {
  if (request.harness === 'codex') {
    return runCodexLogin(emit, signal)
  }

  if (request.harness === 'claude-code') {
    return runClaudeLogin(emit, signal, readInput)
  }

  if (request.harness === 'cursor') {
    return runCursorLogin(emit, signal)
  }

  if (request.harness === 'antigravity') {
    return runAntigravityLogin(emit, signal, readInput)
  }

  emit({
    type: 'login_done',
    success: false,
    error: `sign-in for the ${request.harness} harness is not supported yet`,
  })
}

/** Writes to stdout and waits for it. Exiting first cuts a pipe off at its buffer size. */
function print(output: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    process.stdout.write(output, (error) => (error ? reject(error) : resolve()))
  })
}

async function main(): Promise<void> {
  const mode = process.argv[2]
  const dir = argument('dir')

  if (mode === 'seed') {
    seedHomeFiles(homedir(), decodeHomeFiles(parseJson(readFileSync(0, 'utf8'))))
    return
  }

  if (mode === 'collect') {
    const paths = (argument('paths') ?? '').split(',').filter(Boolean)

    await print(JSON.stringify(collectHomeFiles(homedir(), paths)))
    return
  }

  if (mode === 'models') {
    const harness = argument('harness')

    if (harness === 'codex') {
      await print(JSON.stringify({ models: await listCodexModels() }))
      return
    }

    if (harness === 'cursor') {
      await print(JSON.stringify({ models: await listCursorModels() }))
      return
    }

    if (harness === 'antigravity') {
      await print(JSON.stringify({ models: await listAntigravityModels() }))
      return
    }

    console.error('models: only the codex, cursor and antigravity harnesses list their models')
    process.exitCode = 2
    return
  }

  if (mode === 'mcp') {
    // Cursor and Antigravity cannot pass arguments per turn, so they pass the run directory in
    // the environment.
    const fromEnv = process.env[SHUTTLE_RUN_DIR_ENV]?.trim()

    await serveMcp(dir ?? (fromEnv && !fromEnv.startsWith('${') ? fromEnv : ''))
    return
  }

  if ((mode !== 'turn' && mode !== 'login') || !dir) {
    console.error('usage: shuttle-agent-bridge <turn|login> --dir <dir>')
    process.exitCode = 2
    return
  }

  const { emit, ended } = createEventWriter(dir)
  const controller = new AbortController()

  process.on('SIGTERM', () => controller.abort())
  process.on('SIGINT', () => controller.abort())
  writeFileSync(join(dir, BRIDGE_PID_FILE), String(process.pid))

  const failure = (message: string): BridgeEventBody =>
    mode === 'turn'
      ? { type: 'turn_done', status: 'failed', text: '', error: message }
      : { type: 'login_done', success: false, error: message }

  try {
    const request = parseJson(readFileSync(join(dir, BRIDGE_REQUEST_FILE), 'utf8'))

    if (mode === 'turn') {
      const turn = decodeTurnRequest(request)

      if (turn === undefined) {
        throw new Error(`${BRIDGE_REQUEST_FILE} is not a turn request`)
      }

      await runTurn(turn, dir, emit, controller.signal)
    } else {
      const login = decodeLoginRequest(request)

      if (login === undefined) {
        throw new Error(`${BRIDGE_REQUEST_FILE} is not a sign-in request`)
      }

      await runLogin(login, emit, controller.signal, createInputReader(dir, controller.signal))
    }
  } catch (cause) {
    emit(failure(cause instanceof Error ? cause.message : String(cause)))
  }

  if (!ended()) {
    emit(failure('the agent stopped without finishing'))
  }
}

if (import.meta.main) {
  await main()
  process.exit(process.exitCode ?? 0)
}
