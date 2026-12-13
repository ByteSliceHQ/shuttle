import { z } from 'zod'

import {
  BRIDGE_EVENTS_FILE,
  BRIDGE_INPUT_FILE,
  BRIDGE_LOG_FILE,
  BRIDGE_PID_FILE,
  BRIDGE_REQUEST_FILE,
  isTerminalBridgeEvent,
  parseBridgeEvents,
  type BridgeEvent,
  type BridgeLoginRequest,
  type BridgeModel,
  type BridgeTurnRequest,
} from '../bridge/protocol'

/**
 * Starts and follows `shuttle-agent-bridge` runs in the sandbox container.
 *
 * A run is detached from the call that starts it and writes its events to a file. Readers follow
 * that file by byte offset, so a vendor turn that lasts many minutes survives the Worker or its
 * Durable Objects restarting in the middle: the next read picks up where the last one stopped.
 */

const signInFiles = z.record(z.string(), z.string())

const modelList = z.object({
  models: z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        description: z.string(),
        efforts: z.array(z.string()),
        defaultEffort: z.string().optional(),
        isDefault: z.boolean().optional(),
      }),
    )
    .optional(),
})

/** The part of a Durable Object container that agent runs need. */
export interface AgentRunContainer {
  exec(
    argv: string[],
    options?: { env?: Record<string, string>; stdin?: ReadableStream },
  ): Promise<{
    output(): Promise<{ stdout: ArrayBuffer; stderr: ArrayBuffer; exitCode: number }>
  }>
}

export interface AgentRunOptions {
  /** Directory that holds one subdirectory per run. */
  readonly root?: string
  /** Path of the bridge entry point inside the container. */
  readonly bridge?: string
  /** Command that runs the bridge. */
  readonly runtime?: readonly string[]
}

export type AgentRunInput = {
  /** Stable id for the run. Starting the same key twice does not start a second run. */
  readonly runKey: string
  /** Environment for the agent, such as an API key. */
  readonly env?: Readonly<Record<string, string>>
  /** Sign-in files to place in the agent's home directory first, as base64 by relative path. */
  readonly files?: Readonly<Record<string, string>>
  /**
   * Gives the run a home directory of its own, for a sandbox whose runs are not all one
   * person's. Its sign-in files are placed there and the agent runs there, so two runs at once
   * never see or overwrite each other's. Read the files back with `collectAgentFiles` and remove
   * the directory with `removeAgentHome`, both by the run's key.
   */
  readonly ownHome?: boolean
} & (
  | { readonly mode: 'turn'; readonly request: BridgeTurnRequest }
  | { readonly mode: 'login'; readonly request: BridgeLoginRequest }
)

export type AgentRunState = 'starting' | 'running' | 'exited' | 'missing'

export interface AgentEventsPage {
  readonly events: BridgeEvent[]
  /** Pass this as `offset` on the next read. */
  readonly offset: number
  /** True once the run's terminal event has been read. Nothing follows it. */
  readonly done: boolean
}

const DEFAULTS = {
  root: '/workspace/.shuttle/agent',
  bridge: '/opt/shuttle-bridge/main.ts',
  runtime: ['node'],
} as const

/** Holds the pid the launcher saw for the bridge, before the bridge writes its own. */
const LAUNCH_PID_FILE = 'launch.pid'

/** Which boot of the machine a run started in, so a pid from before a restart is not taken as it. */
const BOOT_FILE = 'boot'

/** Shell that prints an id for this boot of the machine (Linux, else macOS). */
const BOOT_ID =
  '{ cat /proc/sys/kernel/random/boot_id 2>/dev/null || sysctl -n kern.boottime 2>/dev/null || echo unknown; }'

/**
 * Shell function `alive <pid file> <run dir>`: whether the process the file names is running, in
 * the boot the run started in. After a restart on a disk that persists, the same pid is someone
 * else's.
 */
const ALIVE = [
  'alive() {',
  '  [ -e "$1" ] && kill -0 "$(cat "$1")" 2>/dev/null || return 1',
  `  [ ! -e "$2/${BOOT_FILE}" ] || [ "$(cat "$2/${BOOT_FILE}")" = "$(${BOOT_ID})" ]`,
  '}',
].join('\n')

const RUN_KEY = /^[A-Za-z0-9_-]{1,120}$/
const MAX_READ_BYTES = 1024 * 1024

function runDir(runKey: string, options: AgentRunOptions): string {
  if (!RUN_KEY.test(runKey)) {
    throw new Error('invalid agent run key')
  }

  return `${options.root ?? DEFAULTS.root}/${runKey}`
}

function bridgeArgv(options: AgentRunOptions, ...args: string[]): string[] {
  return [...(options.runtime ?? DEFAULTS.runtime), options.bridge ?? DEFAULTS.bridge, ...args]
}

/** Where a run with a home of its own keeps it, under the sandbox's home directory. */
export const AGENT_HOMES_DIR = '.shuttle/homes'

/**
 * Variables the vendors read their sign-in and settings from. One that points into the
 * sandbox's home is moved into the run's own, so the agent keeps its files beside the rest.
 */
const HOME_VARIABLES = [
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'XDG_CACHE_HOME',
] as const

/**
 * Runs `command` with `$HOME` set to the run's own home, made if it is missing. The tools
 * installed under the sandbox's `~/.local` stay reachable from it; no sign-in is kept there.
 */
function inOwnHome(runKey: string, command: readonly string[]): string[] {
  if (!RUN_KEY.test(runKey)) {
    throw new Error('invalid agent run key')
  }

  const script = [
    'set -e',
    'old="$HOME"',
    `new="$HOME/${AGENT_HOMES_DIR}/$1"`,
    'shift',
    'mkdir -p "$new"',
    'chmod 700 "$new"',
    '[ -e "$old/.local" ] && [ ! -e "$new/.local" ] && ln -s "$old/.local" "$new/.local"',
    `for name in ${HOME_VARIABLES.join(' ')}; do`,
    '  value="${!name:-}"',
    '  case "$value" in "$old" | "$old"/*) export "$name=$new${value#"$old"}" ;; esac',
    'done',
    'export HOME="$new"',
    'exec "$@"',
  ].join('\n')

  return ['bash', '-c', script, 'bash', runKey, ...command]
}

function textStream(text: string): ReadableStream {
  return new Blob([text]).stream()
}

async function run(
  container: AgentRunContainer,
  argv: string[],
  options?: { env?: Record<string, string>; stdin?: ReadableStream },
) {
  const output = await (await container.exec(argv, options)).output()

  return {
    stdout: new Uint8Array(output.stdout),
    stderr: new TextDecoder().decode(output.stderr),
    exitCode: output.exitCode,
  }
}

/**
 * Starts a bridge run and returns without waiting for it. The request travels on stdin and the
 * sign-in files through the bridge's `seed` mode, so no secret appears in a command line.
 */
export async function startAgentRun(
  container: AgentRunContainer,
  input: AgentRunInput,
  options: AgentRunOptions = {},
): Promise<{ started: boolean }> {
  const dir = runDir(input.runKey, options)

  const at = (command: string[]) =>
    input.ownHome === true ? inOwnHome(input.runKey, command) : command

  if (input.files && Object.keys(input.files).length > 0) {
    const seeded = await run(container, at(bridgeArgv(options, 'seed')), {
      stdin: textStream(JSON.stringify(input.files)),
    })

    if (seeded.exitCode !== 0) {
      throw new Error(`could not place agent sign-in files: ${seeded.stderr.trim()}`)
    }
  }

  // The request file marks the run as started. Looms may retry the effect that starts a turn,
  // and a second agent working the same prompt in the same worktree would corrupt it.
  const script = [
    'set -e',
    'dir="$1"; shift',
    'mkdir -p "$dir"',
    `if [ -e "$dir/${BRIDGE_REQUEST_FILE}" ]; then echo existing; exit 0; fi`,
    `cat > "$dir/${BRIDGE_REQUEST_FILE}.tmp"`,
    `mv "$dir/${BRIDGE_REQUEST_FILE}.tmp" "$dir/${BRIDGE_REQUEST_FILE}"`,
    `${BOOT_ID} > "$dir/${BOOT_FILE}"`,
    `nohup "$@" >> "$dir/${BRIDGE_LOG_FILE}" 2>&1 < /dev/null &`,
    // The bridge records its own pid once it is up. Until then this is how a bridge that died
    // on the way up (a missing entry point, say) is told from one that is still starting.
    `echo $! > "$dir/${LAUNCH_PID_FILE}"`,
    'echo started',
  ].join('\n')

  const launched = await run(
    container,
    ['bash', '-c', script, 'bash', dir, ...at(bridgeArgv(options, input.mode, '--dir', dir))],
    {
      env: input.env === undefined ? undefined : { ...input.env },
      stdin: textStream(JSON.stringify(input.request)),
    },
  )

  if (launched.exitCode !== 0) {
    throw new Error(`could not start the agent: ${launched.stderr.trim()}`)
  }

  return { started: new TextDecoder().decode(launched.stdout).trim() === 'started' }
}

/** Reads the events written since `offset`. Only whole events are returned. */
export async function readAgentEvents(
  container: AgentRunContainer,
  runKey: string,
  offset: number,
  options: AgentRunOptions = {},
): Promise<AgentEventsPage> {
  const script = `f="$1/${BRIDGE_EVENTS_FILE}"; [ -e "$f" ] || exit 0; tail -c +"$2" "$f" | head -c "$3"`

  const read = await run(container, [
    'bash',
    '-c',
    script,
    'bash',
    runDir(runKey, options),
    String(Math.max(0, Math.floor(offset)) + 1),
    String(MAX_READ_BYTES),
  ])

  const { events, consumed } = parseBridgeEvents(read.stdout)

  return { events, offset: offset + consumed, done: events.some(isTerminalBridgeEvent) }
}

/** Whether the bridge process for a run is still alive. */
export async function agentRunState(
  container: AgentRunContainer,
  runKey: string,
  options: AgentRunOptions = {},
): Promise<AgentRunState> {
  const script = [
    ALIVE,
    `[ -e "$1/${BRIDGE_REQUEST_FILE}" ] || { echo missing; exit 0; }`,
    `if [ -e "$1/${BRIDGE_PID_FILE}" ]; then`,
    `  if alive "$1/${BRIDGE_PID_FILE}" "$1"; then echo running; else echo exited; fi`,
    `elif [ -e "$1/${LAUNCH_PID_FILE}" ] && ! alive "$1/${LAUNCH_PID_FILE}" "$1"; then`,
    // It was launched and is gone without ever reporting in.
    '  echo exited',
    'else',
    '  echo starting',
    'fi',
  ].join('\n')

  const result = await run(container, ['bash', '-c', script, 'bash', runDir(runKey, options)])
  const state = new TextDecoder().decode(result.stdout).trim()

  return state === 'running' || state === 'starting' || state === 'missing' ? state : 'exited'
}

/** The end of what the bridge process printed, for saying why a run that died did. */
export async function readAgentLog(
  container: AgentRunContainer,
  runKey: string,
  options: AgentRunOptions = {},
): Promise<string> {
  const read = await run(container, [
    'bash',
    '-c',
    `tail -c 4000 "$1/${BRIDGE_LOG_FILE}" 2>/dev/null || true`,
    'bash',
    runDir(runKey, options),
  ])

  return new TextDecoder().decode(read.stdout)
}

/** Asks a run to stop. The bridge interrupts the agent and still writes its terminal event. */
export async function stopAgentRun(
  container: AgentRunContainer,
  runKey: string,
  options: AgentRunOptions = {},
): Promise<void> {
  // A pid from before a restart is someone else's process now, and is left alone.
  const script = [
    ALIVE,
    `alive "$1/${BRIDGE_PID_FILE}" "$1" && kill -TERM "$(cat "$1/${BRIDGE_PID_FILE}")" 2>/dev/null; true`,
  ].join('\n')

  await run(container, ['bash', '-c', script, 'bash', runDir(runKey, options)])
}

/** Hands the run the user's reply to a prompt, such as a sign-in code. It travels on stdin. */
export async function sendAgentInput(
  container: AgentRunContainer,
  runKey: string,
  text: string,
  options: AgentRunOptions = {},
): Promise<void> {
  const script = `cat > "$1/${BRIDGE_INPUT_FILE}.tmp" && mv "$1/${BRIDGE_INPUT_FILE}.tmp" "$1/${BRIDGE_INPUT_FILE}"`

  const sent = await run(container, ['bash', '-c', script, 'bash', runDir(runKey, options)], {
    stdin: textStream(text),
  })

  if (sent.exitCode !== 0) {
    throw new Error(`could not pass the reply to the agent: ${sent.stderr.trim()}`)
  }
}

/**
 * Reads sign-in files back out of the agent's home directory, as base64 by relative path. With
 * `ownHomeOf`, out of the home of its own that run was given.
 */
export async function collectAgentFiles(
  container: AgentRunContainer,
  paths: readonly string[],
  options: AgentRunOptions & { readonly ownHomeOf?: string } = {},
): Promise<Record<string, string>> {
  if (paths.length === 0) {
    return {}
  }

  const collect = bridgeArgv(options, 'collect', '--paths', paths.join(','))

  const collected = await run(
    container,
    options.ownHomeOf === undefined ? collect : inOwnHome(options.ownHomeOf, collect),
  )

  if (collected.exitCode !== 0) {
    throw new Error(`could not read agent sign-in files: ${collected.stderr.trim()}`)
  }

  return signInFiles.parse(JSON.parse(new TextDecoder().decode(collected.stdout)))
}

/** Removes the home of its own a run was given, sign-in files and all. */
export async function removeAgentHome(container: AgentRunContainer, runKey: string): Promise<void> {
  if (!RUN_KEY.test(runKey)) {
    throw new Error('invalid agent run key')
  }

  const removed = await run(container, [
    'bash',
    '-c',
    `rm -rf -- "$HOME/${AGENT_HOMES_DIR}/$1"`,
    'bash',
    runKey,
  ])

  if (removed.exitCode !== 0) {
    throw new Error(`could not remove the agent's home: ${removed.stderr.trim()}`)
  }
}

/** How long a run's home is kept once the run has stopped, for a retried turn to rejoin it. */
const QUIET_MINUTES = 30

/**
 * Removes the homes of their own that runs left behind: a run that has stopped and gone quiet
 * for `quietMinutes`, or a home with no run at all that old (one whose run never started).
 * A home whose run is alive, or stopped only lately, is kept: a turn whose reading failed comes
 * back to it. Covers a Worker or Durable Object that went away in the middle of a turn.
 */
export async function sweepAgentHomes(
  container: AgentRunContainer,
  options: AgentRunOptions & { readonly quietMinutes?: number } = {},
): Promise<void> {
  const script = [
    ALIVE,
    'root="$1"; quiet="$2"; homes="$HOME/' + AGENT_HOMES_DIR + '"',
    // Removing through a link would remove whatever it points at.
    '[ -L "$homes" ] && exit 0',
    '[ -d "$homes" ] || exit 0',
    'for home in "$homes"/*; do',
    '  [ -d "$home" ] && [ ! -L "$home" ] || continue',
    '  dir="$root/$(basename "$home")"',
    `  if [ -e "$dir/${BRIDGE_PID_FILE}" ]; then pid="$dir/${BRIDGE_PID_FILE}"; else pid="$dir/${LAUNCH_PID_FILE}"; fi`,
    '  if alive "$pid" "$dir"; then continue; fi',
    `  if [ -e "$dir/${BRIDGE_REQUEST_FILE}" ]; then recent="$(find "$dir" -maxdepth 1 -mmin -"$quiet" | head -n 1)"`,
    '  else recent="$(find "$home" -maxdepth 0 -mmin -"$quiet")"; fi',
    '  [ -n "$recent" ] && continue',
    '  rm -rf -- "$home"',
    'done',
  ].join('\n')

  await run(container, [
    'bash',
    '-c',
    script,
    'bash',
    options.root ?? DEFAULTS.root,
    String(Math.max(0, Math.floor(options.quietMinutes ?? QUIET_MINUTES))),
  ])
}

/**
 * Asks an agent which models it offers. Throws when it cannot say, which includes a sandbox image
 * built before the bridge could ask.
 */
export async function listAgentModels(
  container: AgentRunContainer,
  harness: string,
  options: AgentRunOptions = {},
): Promise<BridgeModel[]> {
  const listed = await run(container, bridgeArgv(options, 'models', '--harness', harness))

  if (listed.exitCode !== 0) {
    throw new Error(`could not list ${harness} models: ${listed.stderr.trim()}`)
  }

  const parsed = modelList.parse(JSON.parse(new TextDecoder().decode(listed.stdout)))

  return parsed.models ?? []
}
