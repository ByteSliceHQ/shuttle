import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'

import {
  field,
  isJsonObject,
  isNumber,
  isString,
  nonEmpty,
  numberField,
  objectField,
  parseJson,
  stringField,
  type JsonObject,
  type JsonValue,
} from './json.ts'
import {
  ANTIGRAVITY_TOKEN_FILE,
  clipToolOutput,
  promptOf,
  type BridgeEmit,
  type BridgeModel,
  type BridgeToolKind,
  type BridgeTurnRequest,
  type BridgeTurnStatus,
} from './protocol.ts'

/**
 * Drives the unmodified Antigravity CLI (`agy`) in headless print mode
 * (`agy -p --output-format stream-json`), the way Google's terms allow it to be run from another
 * harness. Sign-in is the CLI's own Google OAuth flow: it prints a link, the user approves there
 * and pastes back the code the page shows. In a container `agy` keeps its sign-in in files under
 * the home directory, never in a keyring, and those files never pass through this program.
 */

/** A command line that runs a program on a terminal of its own. */
export interface TerminalCommand {
  readonly command: string
  readonly args: string[]
}

export interface AntigravityOptions {
  /** The `agy` binary. Tests point this at a fake. */
  readonly bin?: string
  /** Shuttle's MCP server for this turn, when the agent gets Shuttle's tools. */
  readonly mcp?: { readonly command: string; readonly args: readonly string[] }
  /** The home directory `agy` uses. Tests point this at a temporary directory. */
  readonly home?: string
  /** Runs `agy` on a terminal for sign-in. Tests run the fake directly instead. */
  readonly terminal?: (bin: string) => TerminalCommand
  /** How long the CLI's screen stays still before sign-in accepts its choice. Tests shorten it. */
  readonly loginQuietMs?: number
  /** How long sign-in waits for the CLI to show its link. Tests shorten it. */
  readonly loginPromptTimeoutMs?: number
  /** How long sign-in waits, once a code is pasted, for the sign-in file. Tests shorten it. */
  readonly loginSettleTimeoutMs?: number
}

/** Tells Shuttle's MCP server which turn it serves, when the agent cannot pass it arguments. */
const SHUTTLE_RUN_DIR_ENV = 'SHUTTLE_AGENT_RUN_DIR'

function antigravityBin(options: AntigravityOptions): string {
  return options.bin ?? (process.env.SHUTTLE_ANTIGRAVITY_BIN?.trim() || 'agy')
}

function antigravityEnv(runDir?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1' }

  if (runDir !== undefined) {
    env[SHUTTLE_RUN_DIR_ENV] = runDir
  }

  return env
}

/**
 * `agy` reads MCP servers only from its config files, so Shuttle's goes into the user config
 * beside any others. Several sessions can share a sandbox, so the entry names no turn: the
 * server learns its turn from the environment `agy` passes down. Returns false when it could not
 * be written, and the turn runs without Shuttle's tools.
 */
export function installAntigravityMcp(
  home: string,
  mcp: { readonly command: string; readonly args: readonly string[] },
): boolean {
  const path = join(home, '.gemini', 'config', 'mcp_config.json')
  // The run directory is passed down in the environment instead.
  const args = mcp.args.filter((arg, index, all) => arg !== '--dir' && all[index - 1] !== '--dir')

  try {
    const text = existsSync(path) ? readFileSync(path, 'utf8') : ''
    // `agy` creates the file empty on its first run.
    const parsed = text.trim() === '' ? {} : parseJson(text)

    // A config that is not JSON is left alone: the turn runs without Shuttle's tools.
    if (parsed === undefined) {
      return false
    }

    const existing: JsonObject = isJsonObject(parsed) ? parsed : {}

    const next = {
      ...existing,
      mcpServers: {
        ...objectField(existing, 'mcpServers'),
        shuttle: { command: mcp.command, args },
      },
    }

    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`)
    return true
  } catch {
    return false
  }
}

/** The run directory from Shuttle's MCP arguments. */
function mcpRunDir(mcp: AntigravityOptions['mcp']): string | undefined {
  const index = mcp?.args.indexOf('--dir') ?? -1

  return index >= 0 ? mcp?.args[index + 1] : undefined
}

/**
 * Print mode takes no system prompt, so standing instructions open the first message of a
 * conversation. A resumed conversation already has them.
 */
function antigravityPrompt(request: BridgeTurnRequest, resume: string | undefined): string {
  const prompt = promptOf(request, resume !== undefined)

  if (resume !== undefined || request.instructions === undefined || request.instructions === '') {
    return prompt
  }

  return `<shuttle_instructions>\n${request.instructions}\n</shuttle_instructions>\n\n${prompt}`
}

/** What `agy` reports about a tool call on a `tool` step. */
interface ToolInfo {
  readonly name?: string
  readonly parameters?: JsonObject
  readonly output?: string
  readonly error?: string
}

/** One `step_update` from the stream. */
interface StepUpdate {
  readonly conversationId?: string
  readonly stepIndex?: number
  readonly state?: string
  readonly stepType?: string
  readonly toolName?: string
  readonly textDelta?: string
  readonly toolInfo?: ToolInfo
}

/** The `result` that ends a turn: the same fields as `--output-format json` prints. */
interface TurnResult {
  readonly conversationId?: string
  readonly status?: string
  readonly response?: string
  readonly error?: string
  readonly inputTokens?: number
  readonly outputTokens?: number
}

type StreamLine =
  | { readonly event: 'init'; readonly conversationId?: string; readonly model?: string }
  | { readonly event: 'step_update'; readonly step: StepUpdate }
  | { readonly event: 'result'; readonly result: TurnResult }

/** An error `agy` may report as text or as `{ type, message }`. */
function errorText(value: JsonValue | undefined): string | undefined {
  if (isString(value)) {
    return nonEmpty(value)
  }

  if (isJsonObject(value)) {
    return nonEmpty(stringField(value, 'message')) ?? nonEmpty(stringField(value, 'type'))
  }

  return undefined
}

/** Tool parameters arrive as an object, or as that object written out as JSON. */
function parameters(value: JsonValue | undefined): JsonObject | undefined {
  if (isJsonObject(value)) {
    return value
  }

  if (isString(value)) {
    const parsed = parseJson(value)

    return isJsonObject(parsed) ? parsed : undefined
  }

  return undefined
}

function decodeToolInfo(value: JsonValue | undefined): ToolInfo | undefined {
  if (!isJsonObject(value)) {
    return undefined
  }

  const output = field(value, 'output')

  return {
    name: stringField(value, 'name'),
    parameters: parameters(field(value, 'parameters')),
    output: isString(output) ? output : output === undefined ? undefined : JSON.stringify(output),
    error: errorText(field(value, 'error')),
  }
}

/** One line of the stream, or undefined when it is not one this program reads. */
export function decodeAntigravityLine(value: JsonValue | undefined): StreamLine | undefined {
  if (!isJsonObject(value)) {
    return undefined
  }

  const event = stringField(value, 'event')

  if (event === 'init') {
    const init = objectField(value, 'init') ?? {}

    return {
      event,
      conversationId:
        nonEmpty(stringField(value, 'conversation_id')) ??
        nonEmpty(stringField(init, 'conversation_id')),
      model: nonEmpty(stringField(init, 'model')),
    }
  }

  if (event === 'step_update') {
    const step = objectField(value, 'step_update')

    if (step === undefined) {
      return undefined
    }

    return {
      event,
      step: {
        conversationId:
          nonEmpty(stringField(step, 'conversation_id')) ??
          nonEmpty(stringField(value, 'conversation_id')),
        stepIndex: numberField(step, 'step_index'),
        state: stringField(step, 'state'),
        stepType: stringField(step, 'step_type'),
        toolName: stringField(step, 'tool_name'),
        textDelta: stringField(step, 'text_delta'),
        toolInfo: decodeToolInfo(field(step, 'tool_info')),
      },
    }
  }

  if (event === 'result') {
    const result = objectField(value, 'result')

    if (result === undefined) {
      return undefined
    }

    const usage = objectField(result, 'usage') ?? {}

    return {
      event,
      result: {
        conversationId:
          nonEmpty(stringField(result, 'conversation_id')) ??
          nonEmpty(stringField(value, 'conversation_id')),
        status: stringField(result, 'status'),
        response: stringField(result, 'response'),
        error: errorText(field(result, 'error')),
        inputTokens: numberField(usage, 'input_tokens'),
        outputTokens: numberField(usage, 'output_tokens'),
      },
    }
  }

  return undefined
}

/** The first non-empty text among `keys` of a tool's parameters. */
function parameter(params: JsonObject | undefined, keys: readonly string[]): string | undefined {
  if (params === undefined) {
    return undefined
  }

  for (const key of keys) {
    const value = field(params, key)

    if (isString(value) && value.trim() !== '') {
      return value.trim()
    }
  }

  return undefined
}

const COMMAND_KEYS = ['CommandLine', 'commandLine', 'command', 'cmd'] as const

// `agy` 1.5 names the file `Path` on `read_file`, `edit_file` and `write_file`.
const PATH_KEYS = [
  'Path',
  'TargetFile',
  'targetFile',
  'AbsolutePath',
  'absolutePath',
  'file_path',
  'filePath',
  'path',
] as const

const QUERY_KEYS = ['Query', 'query', 'Url', 'url'] as const

// Not yet seen in a stream: the likely names for the server and tool on `call_mcp_tool`.
const MCP_SERVER_KEYS = ['ServerName', 'serverName', 'server_name', 'Server', 'server'] as const
const MCP_TOOL_KEYS = ['ToolName', 'toolName', 'tool_name', 'Tool', 'tool'] as const

interface ToolView {
  readonly kind: BridgeToolKind
  readonly title: string
}

/** How a tool call is shown, from its name and parameters. */
export function antigravityToolView(name: string, params: JsonObject | undefined): ToolView {
  // `agy` 1.5 calls every MCP tool through one tool of its own.
  if (name === 'call_mcp_tool') {
    const server = parameter(params, MCP_SERVER_KEYS)
    const tool = parameter(params, MCP_TOOL_KEYS)

    return {
      kind: 'mcp',
      title:
        server !== undefined && tool !== undefined ? `${server}/${tool}` : (tool ?? 'MCP tool'),
    }
  }

  if (/command|shell|terminal|bash/i.test(name)) {
    return { kind: 'command', title: parameter(params, COMMAND_KEYS) ?? name }
  }

  if (/write|edit|replace|patch|create_file|delete_file/i.test(name)) {
    const path = parameter(params, PATH_KEYS)

    return { kind: 'file_change', title: path === undefined ? name : `Edit ${path}` }
  }

  if (/search_web|web_search|read_url|fetch|browser/i.test(name)) {
    const query = parameter(params, QUERY_KEYS)

    return { kind: 'web_search', title: query ?? name }
  }

  if (/^mcp|\//i.test(name)) {
    return { kind: 'mcp', title: name }
  }

  if (/view|read/i.test(name)) {
    const path = parameter(params, PATH_KEYS)

    return { kind: 'other', title: path === undefined ? name : `Read ${path}` }
  }

  return { kind: 'other', title: name }
}

/** Turn statuses `agy` reports that end a turn without its work being done. */
const STOPPED = new Set(['CANCELED', 'CANCELLED', 'INTERRUPTED'])

interface Attempt {
  readonly status: BridgeTurnStatus
  readonly text: string
  readonly error?: string
  readonly lostConversation: boolean
}

/** What `agy` says when it has no sign-in to run a turn on. */
const NOT_SIGNED_IN = /^authentication (failed|required|interrupted)/i

/** What `agy` says when the conversation to resume is not on this machine any more. */
const LOST_CONVERSATION = /conversation.*(not found|does not exist|no such)|unknown conversation/i

function runAttempt(
  request: BridgeTurnRequest,
  resume: string | undefined,
  emit: BridgeEmit,
  signal: AbortSignal,
  options: AntigravityOptions,
): Promise<Attempt> {
  const runDir = mcpRunDir(options.mcp)

  const withMcp =
    options.mcp !== undefined &&
    runDir !== undefined &&
    installAntigravityMcp(options.home ?? homedir(), options.mcp)

  // Flags first and the prompt last, so it parses whether or not `--print` takes a value.
  const args = [
    '--output-format',
    'stream-json',
    // The sandbox is the boundary. Without this, tools that need approval are refused and the
    // turn carries on without them.
    '--dangerously-skip-permissions',
    ...(resume === undefined ? [] : ['--conversation', resume]),
    ...(request.model === undefined ? [] : ['--model', request.model]),
    ...(request.effort === undefined ? [] : ['--effort', request.effort]),
    '--print',
    antigravityPrompt(request, resume),
  ]

  return new Promise<Attempt>((resolve) => {
    let child: ChildProcessWithoutNullStreams

    try {
      child = spawn(antigravityBin(options), args, {
        cwd: request.cwd,
        env: antigravityEnv(withMcp ? runDir : undefined),
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (cause) {
      resolve({ status: 'failed', text: '', error: String(cause), lostConversation: false })
      return
    }

    const tools = new Map<string, ToolView>()
    /** Text of each response step so far, to send whole once the step is done. */
    const responses = new Map<string, string>()
    let conversationId = resume
    let sawInit = false
    let result: TurnResult | undefined
    let stderr = ''
    let interrupted = false

    const interrupt = () => {
      interrupted = true
      child.kill('SIGINT')
      setTimeout(() => child.kill('SIGKILL'), 5_000).unref()
    }

    signal.addEventListener('abort', interrupt, { once: true })

    child.stderr.on('data', (data: Buffer) => {
      stderr = `${stderr}${data.toString()}`.slice(-2_000)
      process.stderr.write(data)
    })

    const announce = (id: string | undefined, model?: string) => {
      if (id === undefined || sawInit) {
        return
      }

      sawInit = true
      conversationId = id
      emit({ type: 'thread', vendorThreadId: id, model })
    }

    const onStep = (step: StepUpdate) => {
      announce(step.conversationId ?? conversationId)

      const key = `${step.conversationId ?? conversationId ?? ''}:${step.stepIndex ?? -1}`
      const done = step.state === 'DONE'

      if (step.stepType === 'agent_response') {
        const delta = step.textDelta ?? ''

        if (delta !== '') {
          responses.set(key, `${responses.get(key) ?? ''}${delta}`)
          emit({ type: 'text_delta', delta })
        }

        const text = responses.get(key)

        if (done && text !== undefined) {
          responses.delete(key)
          emit({ type: 'message', text })
        }

        return
      }

      if (step.stepType !== 'tool') {
        return
      }

      const name = step.toolInfo?.name ?? step.toolName ?? 'tool'

      if (!tools.has(key)) {
        const view = antigravityToolView(name, step.toolInfo?.parameters)

        tools.set(key, view)
        emit({ type: 'tool_started', id: key, ...view })
      }

      if (!done) {
        return
      }

      const view = tools.get(key) ?? antigravityToolView(name, step.toolInfo?.parameters)
      const error = step.toolInfo?.error
      const output = error ?? step.toolInfo?.output

      emit({
        type: 'tool_finished',
        id: key,
        ...view,
        status: error === undefined ? 'completed' : 'failed',
        output: output === undefined ? undefined : nonEmpty(clipToolOutput(output)),
      })
    }

    createInterface({ input: child.stdout }).on('line', (raw) => {
      const line = decodeAntigravityLine(parseJson(raw))

      if (line === undefined) {
        return
      }

      if (line.event === 'init') {
        announce(line.conversationId, line.model)
        return
      }

      if (line.event === 'step_update') {
        onStep(line.step)
        return
      }

      result = line.result
      announce(line.result.conversationId)

      if (isNumber(line.result.inputTokens) || isNumber(line.result.outputTokens)) {
        emit({
          type: 'usage',
          input: line.result.inputTokens ?? 0,
          output: line.result.outputTokens ?? 0,
        })
      }
    })

    child.once('error', (cause) => {
      signal.removeEventListener('abort', interrupt)
      resolve({ status: 'failed', text: '', error: cause.message, lostConversation: false })
    })

    child.once('close', (code) => {
      signal.removeEventListener('abort', interrupt)

      const text = result?.response ?? ''

      if (interrupted || (result?.status !== undefined && STOPPED.has(result.status))) {
        resolve({ status: 'interrupted', text, lostConversation: false })
        return
      }

      if (result?.status === 'SUCCESS' && code === 0) {
        resolve({ status: 'completed', text, lostConversation: false })
        return
      }

      const error =
        (result?.error !== undefined && NOT_SIGNED_IN.test(result.error)
          ? 'Antigravity is not signed in here. Connect it again from the Connections page.'
          : result?.error) ??
        nonEmpty(stderr.trim()) ??
        (result?.status === undefined
          ? `agy exited with code ${code}`
          : `agy ended the turn with status ${result.status}`)

      resolve({
        status: 'failed',
        text: '',
        error,
        lostConversation: resume !== undefined && !sawInit && LOST_CONVERSATION.test(error),
      })
    })

    // The prompt is on argv; close stdin so the CLI does not wait for input.
    child.stdin.end()
  })
}

export async function runAntigravityTurn(
  request: BridgeTurnRequest,
  emit: BridgeEmit,
  signal: AbortSignal,
  options: AntigravityOptions = {},
): Promise<void> {
  let attempt = await runAttempt(request, request.vendorThreadId, emit, signal, options)

  // `agy` keeps conversations on the container disk. After the container is replaced the old one
  // is gone, so carry on in a new one instead of failing the turn.
  if (attempt.lostConversation) {
    attempt = await runAttempt(request, undefined, emit, signal, options)
  }

  emit({
    type: 'turn_done',
    status: attempt.status,
    text: attempt.text,
    error: nonEmpty(attempt.error),
  })
}

/** Whether `agy` has left a sign-in in the home directory. Reads none of it. */
export function antigravitySignedIn(options: AntigravityOptions = {}): boolean {
  try {
    return statSync(join(options.home ?? homedir(), ANTIGRAVITY_TOKEN_FILE)).size > 0
  } catch {
    return false
  }
}

const SIGN_IN_URL = /https:\/\/\S+/

/** Terminal escape sequences, which the CLI's interactive screens are full of. */
// oxlint-disable-next-line no-control-regex -- SAFETY: matching ESC is the point of this pattern
const ESCAPES = /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\)|[@-Z\\-_])/g

/** How long the CLI's screen stays still before sign-in accepts what it offers. */
const QUIET_MS = 1_500

/** How the CLI's screen says it refused a code: `Got an error: token exchange failed: ...`. */
const REFUSED = /Got an error:\s*([^\r\n]+)/

/** Lines from `script` and the CLI's key hints, never the reason a sign-in failed. */
const TERMINAL_NOISE = /^(Session terminated|press ctrl\+d|Press any key)/i

/** How many of the CLI's first-run choices sign-in accepts before giving up on a link. */
const MAX_DEFAULTS = 8

/**
 * `agy` signs in only from its interactive screen, so sign-in runs it on a terminal of its own
 * (`script`, from util-linux). Detected as a remote machine, the CLI prints a link and asks for
 * the code the page shows instead of opening a browser.
 */
export function onTerminal(bin: string): TerminalCommand {
  const quoted = `'${bin.replaceAll("'", String.raw`'\''`)}'`

  return {
    command: 'script',
    // Wide enough that the sign-in link (about 700 characters) is never wrapped across lines.
    args: ['-qfec', `stty cols 4000 rows 50 2>/dev/null; exec ${quoted}`, '/dev/null'],
  }
}

/**
 * Signs in with `agy`'s own Google OAuth flow. Until the CLI shows a link, sign-in accepts each
 * first-run choice it offers (colours, trusting the folder, a personal Google account) by
 * pressing Enter once its screen goes quiet. Then it passes the link on, writes the code the user
 * pastes back, and waits for the CLI to store its sign-in.
 */
export async function runAntigravityLogin(
  emit: BridgeEmit,
  signal: AbortSignal,
  readInput: () => Promise<string>,
  options: AntigravityOptions = {},
): Promise<void> {
  const bin = antigravityBin(options)
  const { command, args } = (options.terminal ?? onTerminal)(bin)
  let child: ChildProcessWithoutNullStreams

  try {
    child = spawn(command, args, {
      env: {
        ...antigravityEnv(),
        TERM: 'xterm-256color',
        // The CLI's remote sign-in prints a link and reads a code, which is what a sandbox needs.
        SSH_CONNECTION: process.env.SSH_CONNECTION ?? '127.0.0.1 1 127.0.0.1 22',
        SSH_TTY: process.env.SSH_TTY ?? '/dev/pts/0',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
  } catch (cause) {
    emit({
      type: 'login_done',
      success: false,
      error: `could not start the Antigravity CLI (${bin}): ${String(cause)}`,
    })

    return
  }

  let exited = false
  let spawnError: string | undefined

  const closed = new Promise<number | null>((resolve) => {
    child.once('error', (cause) => {
      spawnError = cause.message
      exited = true
      resolve(null)
    })

    child.once('close', (code) => {
      exited = true
      resolve(code)
    })
  })

  const stop = () => {
    if (!exited) {
      child.kill('SIGTERM')
      setTimeout(() => child.kill('SIGKILL'), 2_000).unref()
    }
  }

  signal.addEventListener('abort', stop, { once: true })

  let output = ''
  /** What the CLI has said since the code went in. */
  let afterCode: string | undefined
  /** The CLI's own words when it refused the code. */
  let refusal: string | undefined
  let prompted = false
  let defaults = 0
  let quiet: ReturnType<typeof setTimeout> | undefined
  const { promise: outcome, resolve: finish } = Promise.withResolvers<'signed-in' | 'failed'>()

  // The CLI shows its link within a minute or so, or not at all.
  const promptDeadline = setTimeout(() => {
    if (!prompted) {
      finish('failed')
    }
  }, options.loginPromptTimeoutMs ?? 90_000)

  // Once the code is in, the CLI stores its sign-in within moments, or has refused the code.
  const awaitSignIn = () => {
    const settleDeadline = Date.now() + (options.loginSettleTimeoutMs ?? 60_000)

    const poll = setInterval(() => {
      if (antigravitySignedIn(options)) {
        clearInterval(poll)
        // The companion file is written just after the token.
        setTimeout(() => finish('signed-in'), 1_000)
      } else if (exited || Date.now() > settleDeadline) {
        clearInterval(poll)
        finish('failed')
      }
    }, 250)
  }

  void closed.then(() => finish(antigravitySignedIn(options) ? 'signed-in' : 'failed'))

  const acceptDefault = () => {
    if (!prompted && !exited && defaults < MAX_DEFAULTS) {
      defaults += 1
      child.stdin.write('\r')
    }
  }

  const onOutput = (data: Buffer) => {
    const text = data.toString().replaceAll(ESCAPES, '')

    output = `${output}${text}`.slice(-8_000)

    if (afterCode !== undefined) {
      afterCode = `${afterCode}${text}`.slice(-4_000)
      // A refused code leaves the CLI waiting for a key, so it is read off the screen.
      refusal = REFUSED.exec(afterCode)?.[1]?.trim()

      if (refusal !== undefined) {
        finish('failed')
      }
    }

    if (prompted) {
      return
    }

    const url = SIGN_IN_URL.exec(output)?.[0]

    if (url === undefined) {
      clearTimeout(quiet)
      quiet = setTimeout(acceptDefault, options.loginQuietMs ?? QUIET_MS)
      return
    }

    prompted = true
    clearTimeout(quiet)
    emit({ type: 'login_prompt', url, code: '', needsCode: true })

    // The person takes as long as they take; cancelling the sign-in ends the wait.
    readInput().then(
      (code) => {
        afterCode = ''
        child.stdin.write(`${code.trim()}\r`)
        awaitSignIn()
      },
      () => {},
    )
  }

  child.stdout.on('data', onOutput)
  child.stderr.on('data', onOutput)

  try {
    const result = await outcome

    clearTimeout(quiet)
    clearTimeout(promptDeadline)
    stop()
    await closed

    if (signal.aborted) {
      emit({ type: 'login_done', success: false, error: 'sign-in was cancelled' })
      return
    }

    if (spawnError !== undefined) {
      emit({
        type: 'login_done',
        success: false,
        error: `could not start the Antigravity CLI (${bin}): ${spawnError}`,
      })

      return
    }

    if (result === 'signed-in') {
      emit({ type: 'login_done', success: true })
      return
    }

    const lastLine =
      refusal ??
      output
        .split(/[\r\n]/)
        .map((line) => line.trim())
        .findLast((line) => line !== '' && !TERMINAL_NOISE.test(line)) ??
      ''

    emit({
      type: 'login_done',
      success: false,
      error: prompted
        ? `Antigravity did not accept the sign-in. ${lastLine}`.trim()
        : `Antigravity did not offer a sign-in link. ${lastLine}`.trim(),
    })
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

function runToEnd(bin: string, args: string[]): Promise<{ stdout: string; code: number | null }> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { env: antigravityEnv(), stdio: ['ignore', 'pipe', 'ignore'] })
    let stdout = ''

    child.stdout.on('data', (data: Buffer) => {
      stdout += data.toString()
    })

    child.once('error', () => resolve({ stdout, code: null }))
    child.once('close', (code) => resolve({ stdout, code }))
  })
}

/**
 * The models this account may use, from `agy models`, which prints one `slug<TAB>Display name`
 * per line. A slug already names the reasoning level (`gemini-4-neon-high`), so each is offered
 * as a model of its own with no separate effort.
 */
export function parseAntigravityModels(stdout: string): BridgeModel[] {
  return stdout.split('\n').flatMap((line): BridgeModel[] => {
    const match = /^([A-Za-z0-9][A-Za-z0-9._:/-]*)\t+(.+)$/.exec(line.trim())

    if (match?.[1] === undefined || match[2] === undefined) {
      return []
    }

    return [{ id: match[1], label: match[2].trim(), description: '', efforts: [] }]
  })
}

/** The models Antigravity offers for this account. */
export async function listAntigravityModels(
  options: AntigravityOptions = {},
): Promise<BridgeModel[]> {
  const listed = await runToEnd(antigravityBin(options), ['models'])

  return listed.code === 0 ? parseAntigravityModels(listed.stdout) : []
}
