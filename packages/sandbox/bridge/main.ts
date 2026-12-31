import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { listAntigravityModels, runAntigravityLogin, runAntigravityTurn } from './antigravity.ts'
import { carryIn, carryOut, decodeCarryIn, decodeCarryOut } from './carry.ts'
import { runClaudeLogin, runClaudeTurn } from './claude.ts'
import { listCodexModels, runCodexLogin, runCodexTurn } from './codex.ts'
import { listCursorModels, runCursorLogin, runCursorTurn, SHUTTLE_RUN_DIR_ENV } from './cursor.ts'
import { collectHomeFiles, decodeHomeFiles, seedHomeFiles } from './home.ts'
import { parseJson } from './json.ts'
import {
  serveMcp,
  shuttleMcpCommand,
  takeBrowserQueries,
  takePlans,
  takePreviews,
  takeProposals,
  takeQuestions,
} from './mcp.ts'
import {
  BRIDGE_EVENTS_FILE,
  BRIDGE_INPUT_FILE,
  BRIDGE_PID_FILE,
  BRIDGE_REQUEST_FILE,
  BRIDGE_STEER_DIR,
  BRIDGE_STOPPED_FILE,
  decodeLoginRequest,
  decodeSteer,
  decodeTurnRequest,
  isSteerId,
  isTerminalBridgeEvent,
  STEER_MAX_BYTES,
  type BridgeDeliverSteer,
  type BridgeEmit,
  type BridgeEventBody,
  type BridgeLoginRequest,
  type BridgeReadInput,
  type BridgeSteer,
  type BridgeSteerInbox,
  type BridgeTurnRequest,
} from './protocol.ts'

/**
 * shuttle-agent-bridge: runs one vendor agent turn, or one sign-in, inside the sandbox container.
 *
 *   node main.ts turn  --dir <dir>
 *   node main.ts login --dir <dir>
 *   node main.ts seed                 (sign-in files as JSON on stdin)
 *   node main.ts collect --paths a,b  (sign-in files as JSON on stdout)
 *   node main.ts models --harness codex  (the agent's models as JSON on stdout)
 *   node main.ts carry-out --root / --port n  (serves a person's files once, to their next machine)
 *   node main.ts carry-in  --root /  (fetches them there)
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

/** Removes any reply left in the run directory, so a sign-in code never outlives its sign-in. */
export function removeInput(dir: string): void {
  rmSync(join(dir, BRIDGE_INPUT_FILE), { force: true })
  rmSync(join(dir, `${BRIDGE_INPUT_FILE}.tmp`), { force: true })
}

/**
 * Waits for the Worker to write the user's reply into the run directory. The reply is a secret
 * (a sign-in code), so its file is removed as soon as it is read.
 */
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

          const reply = readFileSync(path, 'utf8')

          removeInput(dir)
          resolve(reply)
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

    for (const asked of takeQuestions(dir)) {
      emit({ type: 'user_question', ...asked })
    }

    for (const plan of takePlans(dir)) {
      emit({ type: 'plan_updated', ...plan })
    }

    for (const preview of takePreviews(dir)) {
      emit({ type: 'preview_opened', ...preview })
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

export interface SteerWatcher {
  readonly inbox: BridgeSteerInbox
  /** Passes on events, adding the messages the agent took to its `turn_done`. */
  readonly emit: BridgeEmit
  readonly stop: () => void
}

/** Messages the Worker left that have not been taken yet, oldest first. Each is returned once. */
export function takeSteers(dir: string): BridgeSteer[] {
  const folder = join(dir, BRIDGE_STEER_DIR)

  if (!existsSync(folder)) {
    return []
  }

  return readdirSync(folder)
    .filter((name) => name.endsWith('.steer.json'))
    .map((name) => {
      const path = join(folder, name)

      try {
        return { name, path, at: statSync(path).mtimeMs }
      } catch {
        return { name, path, at: Number.POSITIVE_INFINITY }
      }
    })
    .toSorted((left, right) => left.at - right.at || left.name.localeCompare(right.name))
    .flatMap(({ name, path }) => {
      const id = name.slice(0, -'.steer.json'.length)

      try {
        // Taken before it is read, so a message is passed on once even if this runs twice.
        renameSync(path, `${path}.taken`)

        const text = readFileSync(`${path}.taken`, 'utf8')

        const steer =
          isSteerId(id) && text.length <= STEER_MAX_BYTES ? decodeSteer(parseJson(text)) : undefined

        return steer !== undefined && steer.messageId === id ? [steer] : []
      } catch {
        return []
      }
    })
}

/**
 * Follows the messages the Worker leaves for the agent while it works and hands them to the
 * harness, one at a time and in order, once it can take them. A message the agent cannot take is
 * reported as held; it waits for the next turn, which Shuttle starts with it. Whatever is still
 * waiting when the turn ends is held too.
 */
export function watchSteers(dir: string, emitEvent: BridgeEmit, intervalMs = 200): SteerWatcher {
  const queue: BridgeSteer[] = []
  const delivered: string[] = []
  let deliver: BridgeDeliverSteer | undefined
  let stopped = false

  const settle = (steer: BridgeSteer, taken: boolean) => {
    if (taken) {
      delivered.push(steer.messageId)
      emitEvent({ type: 'steer_delivered', messageId: steer.messageId })
    } else {
      emitEvent({
        type: 'steer_held',
        messageId: steer.messageId,
        reason: stopped
          ? 'the run ended before the agent could take it'
          : 'the agent could not take it while it worked',
      })
    }
  }

  // Each message is handed on as soon as it is seen, in order. The harness says later whether
  // the agent took it: Claude Code, say, only at the agent's next step.
  const pump = () => {
    if (stopped) {
      return
    }

    queue.push(...takeSteers(dir))

    const handOn = deliver

    if (handOn === undefined) {
      return
    }

    for (const steer of queue.splice(0)) {
      handOn(steer).then(
        (taken) => settle(steer, taken),
        () => settle(steer, false),
      )
    }
  }

  const timer = setInterval(pump, intervalMs)

  const stop = () => {
    if (stopped) {
      return
    }

    stopped = true
    clearInterval(timer)

    for (const steer of [...queue.splice(0), ...takeSteers(dir)]) {
      settle(steer, false)
    }
  }

  return {
    inbox: {
      accept: (next) => {
        deliver = next
        pump()

        return () => {
          if (deliver === next) {
            deliver = undefined
          }
        }
      },
    },
    emit: (event) => {
      if (event.type !== 'turn_done') {
        emitEvent(event)
        return
      }

      stop()
      emitEvent(delivered.length === 0 ? event : { ...event, deliveredMessageIds: [...delivered] })
    },
    stop,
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
    tools?.proposePullRequest === true ||
    tools?.browser === true ||
    tools?.askUser === true ||
    tools?.updatePlan === true ||
    tools?.openPreview === true ||
    tools?.browsePreview === true
      ? shuttleMcpCommand(dir)
      : undefined

  const steering = watchSteers(dir, emitEvent)
  const { emit, stop } = withProposals(dir, steering.emit)
  const options = mcp ? { mcp, steers: steering.inbox } : { steers: steering.inbox }

  try {
    if (request.harness === 'codex') {
      return await runCodexTurn(request, emit, signal, options)
    }

    if (request.harness === 'claude-code') {
      return await runClaudeTurn(request, emit, signal, options)
    }

    if (request.harness === 'cursor') {
      return await runCursorTurn(request, emit, signal, mcp ? { mcp } : {})
    }

    if (request.harness === 'antigravity') {
      return await runAntigravityTurn(request, emit, signal, mcp ? { mcp } : {})
    }
  } finally {
    stop()
    steering.stop()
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

  if (mode === 'carry-out') {
    const request = decodeCarryOut(parseJson(readFileSync(0, 'utf8')))
    const report = await carryOut(argument('root') ?? '/', Number(argument('port')), request)

    await print(JSON.stringify(report))
    return
  }

  if (mode === 'carry-in') {
    const request = decodeCarryIn(parseJson(readFileSync(0, 'utf8')))

    await print(JSON.stringify(await carryIn(argument('root') ?? '/', request)))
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

  // A tool call waiting on the person (a question) sees this and gives up, so the agent stops.
  const stopRun = () => {
    try {
      writeFileSync(join(dir, BRIDGE_STOPPED_FILE), String(Date.now()))
    } catch {
      // The run directory is gone; nothing waits in it.
    }

    controller.abort()
  }

  process.on('SIGTERM', stopRun)
  process.on('SIGINT', stopRun)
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

      try {
        await runLogin(login, emit, controller.signal, createInputReader(dir, controller.signal))
      } finally {
        // A reply nobody read: sent twice, or as the sign-in was cancelled.
        removeInput(dir)
      }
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
