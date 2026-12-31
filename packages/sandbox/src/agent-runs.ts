import { z } from 'zod'

import {
  ASK_ANSWER_MAX_BYTES,
  BRIDGE_ASK_DIR,
  BRIDGE_BROWSER_DIR,
  BRIDGE_EVENTS_FILE,
  BRIDGE_INPUT_FILE,
  BRIDGE_LOG_FILE,
  BRIDGE_PID_FILE,
  BRIDGE_PLAN_ANSWERS_DIR,
  BRIDGE_REQUEST_FILE,
  BRIDGE_STEER_DIR,
  BROWSER_ANSWER_MAX_BYTES,
  isBrowserRequestId,
  isSteerId,
  isTerminalBridgeEvent,
  parseBridgeEvents,
  PLAN_ANSWER_MAX_BYTES,
  STEER_MAX_BYTES,
  type BridgeAskAnswer,
  type BridgeEvent,
  type BridgeLoginRequest,
  type BridgeModel,
  type BridgePlanAnswer,
  type BridgeSteer,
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
  /**
   * For a run with a home of its own: the name its agent's conversations are kept under in the
   * sandbox. Runs given the same name go on from each other's; without one they go with the home.
   */
  readonly conversations?: string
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

/**
 * Holds `<pid> <start time>` for the launched bridge: its start in clock ticks since boot (field
 * 22 of `/proc/<pid>/stat`). Written only where `/proc` has it.
 */
const LAUNCH_START_FILE = 'launch.start'

/**
 * Holds the process group the bridge leads. Written when the launch gave it a group of its own,
 * so stopping the run also stops what the bridge started (the vendor's command line).
 */
const GROUP_FILE = 'group'

/** Which boot of the machine a run started in, so a pid from before a restart is not taken as it. */
const BOOT_FILE = 'boot'

/** Shell that prints an id for this boot of the machine (Linux, else macOS). */
const BOOT_ID =
  '{ cat /proc/sys/kernel/random/boot_id 2>/dev/null || sysctl -n kern.boottime 2>/dev/null || echo unknown; }'

/**
 * Shell functions `start_time <pid>`, when the process started (clock ticks since boot, from
 * `/proc`; fails where there is none, as on macOS), and `group_of <pid>`, its process group. The
 * command name in `stat` may hold spaces and parentheses, so fields are counted from after its
 * last `) `.
 */
const PROC_FIELDS = [
  'proc_field() {',
  '  local stat fields',
  '  stat="$(cat "/proc/$1/stat" 2>/dev/null)" || return 1',
  '  read -r -a fields <<< "${stat##*) }"',
  '  [ -n "${fields[$2]:-}" ] || return 1',
  '  echo "${fields[$2]}"',
  '}',
  // Fields 22 and 5 of `stat`; the array starts at field 3.
  'start_time() { proc_field "$1" 19; }',
  'group_of() { proc_field "$1" 2 || ps -o pgid= -p "$1" 2>/dev/null | tr -d " "; }',
].join('\n')

/**
 * Shell function `alive <pid file> <run dir>`: whether the process the file names is running, and
 * is the one the run started. After a restart on a disk that persists, the same pid is someone
 * else's: a machine's restart changes its boot id, and a container's (which keeps the host's
 * boot id) changes the start time recorded beside the pid. A run without a recorded start time
 * is checked by the boot id alone.
 */
const ALIVE = [
  PROC_FIELDS,
  'alive() {',
  '  local pid recorded started now',
  '  [ -e "$1" ] || return 1',
  '  pid="$(cat "$1")"',
  // Not a process of its own: 0 and -1 would name a whole group or every process, 1 is init.
  '  [ "$pid" -gt 1 ] 2>/dev/null || return 1',
  '  kill -0 "$pid" 2>/dev/null || return 1',
  `  [ ! -e "$2/${BOOT_FILE}" ] || [ "$(cat "$2/${BOOT_FILE}")" = "$(${BOOT_ID})" ] || return 1`,
  `  [ -e "$2/${LAUNCH_START_FILE}" ] || return 0`,
  // Read whole, not with `read`: that fails on a last line with no newline, and the check would
  // then be skipped.
  `  recorded="$(cat "$2/${LAUNCH_START_FILE}")" || return 0`,
  '  started="${recorded#* }"',
  '  recorded="${recorded%% *}"',
  '  [ "$recorded" = "$pid" ] || return 0',
  '  now="$(start_time "$pid")" || return 0',
  '  [ "$now" = "$started" ]',
  '}',
].join('\n')

/**
 * Shell that makes the vendors' config directories, when the environment names one that is
 * missing, readable only by the owner. A vendor refuses to start when its directory is not there
 * (Codex: "CODEX_HOME points to ..., but that path does not exist").
 */
const CONFIG_DIRS = [
  'for name in CLAUDE_CONFIG_DIR CODEX_HOME; do',
  '  value="${!name:-}"',
  '  if [ -n "$value" ] && [ ! -d "$value" ]; then mkdir -p -- "$value" && chmod 700 "$value"; fi',
  'done',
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
 * Where the vendors keep their conversations, under a home directory. A run's own home goes when
 * its turn ends, so these are kept in the sandbox and linked into the next: without them the
 * agent begins every turn having forgotten the session. None of them holds a sign-in.
 */
const CONVERSATION_DIRS = ['.codex/sessions', '.claude/projects'] as const

/**
 * Where a sandbox keeps the conversations of runs with homes of their own, under its home: a
 * directory for each name runs were given.
 */
const CONVERSATIONS_DIR = '.shuttle/conversations'

/** How long conversations nobody goes on with are kept. */
const CONVERSATION_DAYS = 30

/**
 * Runs `command` with `$HOME` set to the run's own home, made if it is missing. The tools
 * installed under the sandbox's `~/.local` stay reachable from it, and so do the conversations
 * kept under the name `conversations`; no sign-in is kept there. An agent whose conversations
 * cannot be kept works without them.
 */
function inOwnHome(runKey: string, command: readonly string[], conversations?: string): string[] {
  if (!RUN_KEY.test(runKey) || (conversations !== undefined && !RUN_KEY.test(conversations))) {
    throw new Error('invalid agent run key')
  }

  const keep =
    conversations === undefined
      ? []
      : [
          `kept="$old/${CONVERSATIONS_DIR}/${conversations}"`,
          `for dir in ${CONVERSATION_DIRS.join(' ')}; do`,
          '  [ -e "$new/$dir" ] && continue',
          '  mkdir -p "$kept/$dir" "$(dirname "$new/$dir")" &&',
          '    chmod 700 "$kept" "$kept/$dir" "$(dirname "$new/$dir")" &&',
          '    touch "$kept" &&',
          '    ln -s "$kept/$dir" "$new/$dir" || true',
          'done',
        ]

  const script = [
    'set -e',
    'old="$HOME"',
    `new="$HOME/${AGENT_HOMES_DIR}/$1"`,
    'shift',
    'mkdir -p "$new"',
    'chmod 700 "$new"',
    '[ -e "$old/.local" ] && [ ! -e "$new/.local" ] && ln -s "$old/.local" "$new/.local"',
    ...keep,
    `for name in ${HOME_VARIABLES.join(' ')}; do`,
    '  value="${!name:-}"',
    '  case "$value" in "$old" | "$old"/*) export "$name=$new${value#"$old"}" ;; esac',
    'done',
    'export HOME="$new"',
    CONFIG_DIRS,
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
    input.ownHome === true ? inOwnHome(input.runKey, command, input.conversations) : command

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
  //
  // `set -m` starts the bridge in a process group of its own, made before the shell moves on.
  // Some sandboxes (Archil) end the process group of a command when the command returns, which
  // left in it would kill the bridge before it wrote anything. `setsid` would race that end: it
  // leaves the group only once it runs.
  const script = [
    'set -e',
    'set -m',
    PROC_FIELDS,
    'dir="$1"; shift',
    'mkdir -p "$dir"',
    `if [ -e "$dir/${BRIDGE_REQUEST_FILE}" ]; then echo existing; exit 0; fi`,
    `cat > "$dir/${BRIDGE_REQUEST_FILE}.tmp"`,
    `mv "$dir/${BRIDGE_REQUEST_FILE}.tmp" "$dir/${BRIDGE_REQUEST_FILE}"`,
    `${BOOT_ID} > "$dir/${BOOT_FILE}"`,
    CONFIG_DIRS,
    `nohup "$@" >> "$dir/${BRIDGE_LOG_FILE}" 2>&1 < /dev/null &`,
    'pid=$!',
    // Its start time tells it from a later process given the same pid, after a restart that
    // keeps the boot id (a container's).
    `if started="$(start_time "$pid")"; then echo "$pid $started" > "$dir/${LAUNCH_START_FILE}"; fi`,
    `if [ "$(group_of "$pid" || true)" = "$pid" ]; then echo "$pid" > "$dir/${GROUP_FILE}"; fi`,
    // The bridge records its own pid once it is up. Until then this is how a bridge that died
    // on the way up (a missing entry point, say) is told from one that is still starting.
    `echo "$pid" > "$dir/${LAUNCH_PID_FILE}"`,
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

/**
 * The runs whose agent is working right now. They run on their own, apart from any command, so
 * nothing else that counts commands knows of them. Throws when the sandbox could not be asked.
 */
export async function liveAgentRuns(
  container: AgentRunContainer,
  options: AgentRunOptions = {},
): Promise<string[]> {
  const script = [
    ALIVE,
    'for dir in "$1"/*; do',
    `  if [ -e "$dir/${BRIDGE_PID_FILE}" ]; then pid="$dir/${BRIDGE_PID_FILE}"; else pid="$dir/${LAUNCH_PID_FILE}"; fi`,
    '  if alive "$pid" "$dir"; then basename "$dir"; fi',
    'done',
    'exit 0',
  ].join('\n')

  const listed = await run(container, ['bash', '-c', script, 'bash', options.root ?? DEFAULTS.root])

  if (listed.exitCode !== 0) {
    throw new Error(`could not ask which agents are working: ${listed.stderr.trim()}`)
  }

  return new TextDecoder()
    .decode(listed.stdout)
    .split('\n')
    .filter((key) => key !== '')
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

/** How long a stopped bridge has to end what it started before the rest of its group is killed. */
const STOP_GRACE_SECONDS = 10

/**
 * Asks a run to stop. The bridge interrupts the agent and still writes its terminal event. A
 * bridge that leads a process group of its own gets `graceSeconds` to finish, after which
 * whatever is left in its group (the vendor's command line, and anything it started there) is
 * killed, the bridge too if it is still up. Returns without waiting for that.
 */
export async function stopAgentRun(
  container: AgentRunContainer,
  runKey: string,
  options: AgentRunOptions & { readonly graceSeconds?: number } = {},
): Promise<void> {
  const grace = Math.max(0, Math.floor(options.graceSeconds ?? STOP_GRACE_SECONDS))

  // A pid from before a restart is someone else's process now, and is left alone.
  const script = [
    ALIVE,
    // A bridge still on its way up is known by the pid it was launched with.
    `if [ -e "$1/${BRIDGE_PID_FILE}" ]; then file="$1/${BRIDGE_PID_FILE}"; else file="$1/${LAUNCH_PID_FILE}"; fi`,
    'alive "$file" "$1" || exit 0',
    'pid="$(cat "$file")"',
    '[ "$pid" -gt 1 ] 2>/dev/null || exit 0',
    'kill -TERM "$pid" 2>/dev/null || true',
    `[ -e "$1/${GROUP_FILE}" ] && [ "$(cat "$1/${GROUP_FILE}")" = "$pid" ] || exit 0`,
    // The waiting is done in a group of its own, so it outlives this command on a sandbox that
    // ends the command's group when it returns.
    'set -m',
    '(',
    '  ticks=$(( $2 * 4 ))',
    '  while [ "$ticks" -gt 0 ] && kill -0 "$pid" 2>/dev/null; do sleep 0.25; ticks=$(( ticks - 1 )); done',
    '  kill -KILL -- "-$pid" 2>/dev/null',
    ') > /dev/null 2>&1 < /dev/null &',
  ].join('\n')

  await run(container, ['bash', '-c', script, 'bash', runDir(runKey, options), String(grace)])
}

/**
 * Hands the run the user's reply to a prompt, such as a sign-in code. It travels on stdin. The
 * bridge removes the file once it has read it; for a run that has ended, it is removed here.
 */
export async function sendAgentInput(
  container: AgentRunContainer,
  runKey: string,
  text: string,
  options: AgentRunOptions = {},
): Promise<void> {
  const script = [
    ALIVE,
    'set -e',
    `cat > "$1/${BRIDGE_INPUT_FILE}.tmp"`,
    `mv "$1/${BRIDGE_INPUT_FILE}.tmp" "$1/${BRIDGE_INPUT_FILE}"`,
    `alive "$1/${BRIDGE_PID_FILE}" "$1" || rm -f "$1/${BRIDGE_INPUT_FILE}"`,
  ].join('\n')

  const sent = await run(container, ['bash', '-c', script, 'bash', runDir(runKey, options)], {
    stdin: textStream(text),
  })

  if (sent.exitCode !== 0) {
    throw new Error(`could not pass the reply to the agent: ${sent.stderr.trim()}`)
  }
}

/**
 * Hands a run the answer to the agent's browser question. Only the first answer is kept: several
 * browsers may have the page open, and a later one never replaces what the agent was told. Says
 * whether this was the answer kept; false also when the run has gone, as the question has then.
 */
export async function sendBrowserAnswer(
  container: AgentRunContainer,
  runKey: string,
  requestId: string,
  answer: string,
  options: AgentRunOptions = {},
): Promise<{ delivered: boolean }> {
  if (!isBrowserRequestId(requestId)) {
    throw new Error('invalid browser request id')
  }

  if (new TextEncoder().encode(answer).byteLength > BROWSER_ANSWER_MAX_BYTES) {
    throw new Error('the browser answer is too large')
  }

  // A hard link fails when the answer is there already, which makes the first one win.
  const script = [
    '[ -d "$1" ] || exit 3',
    `folder="$1/${BRIDGE_BROWSER_DIR}"`,
    'mkdir -p "$folder"',
    'tmp="$folder/$2.answer.$$.tmp"',
    'cat > "$tmp"',
    'if ln "$tmp" "$folder/$2.answer.json" 2>/dev/null; then rm -f "$tmp"; exit 0; fi',
    'rm -f "$tmp"',
    'exit 4',
  ].join('\n')

  const sent = await run(
    container,
    ['bash', '-c', script, 'bash', runDir(runKey, options), requestId],
    {
      stdin: textStream(answer),
    },
  )

  if (sent.exitCode === 3 || sent.exitCode === 4) {
    return { delivered: false }
  }

  if (sent.exitCode !== 0) {
    throw new Error(`could not pass the browser answer to the agent: ${sent.stderr.trim()}`)
  }

  return { delivered: true }
}

/**
 * Writes `text` to `<run dir>/<folder>/<name>` whole, once: a hard link fails when the file is
 * there already (or was, and has been taken), which makes the first write win. Exit 3 means the
 * run is gone, 4 that the file was written before.
 */
const WRITE_ONCE = [
  '[ -d "$1" ] || exit 3',
  'folder="$1/$2"',
  'mkdir -p "$folder"',
  '[ -e "$folder/$3.taken" ] && exit 4',
  'tmp="$folder/$3.$$.tmp"',
  'cat > "$tmp"',
  'if ln "$tmp" "$folder/$3" 2>/dev/null; then rm -f "$tmp"; exit 0; fi',
  'rm -f "$tmp"',
  'exit 4',
].join('\n')

/**
 * Leaves a person's message for the agent of a run that is working. The bridge hands it to the
 * agent at its next step where the agent can take one, and reports whether it did. A message is
 * left once: the same message offered again is not written again. Says whether it was written
 * now; false also when the run has gone.
 */
export async function sendAgentSteer(
  container: AgentRunContainer,
  runKey: string,
  steer: BridgeSteer,
  options: AgentRunOptions = {},
): Promise<{ written: boolean }> {
  if (!isSteerId(steer.messageId)) {
    throw new Error('invalid message id')
  }

  const text = JSON.stringify(steer)

  if (new TextEncoder().encode(text).byteLength > STEER_MAX_BYTES) {
    throw new Error('the message is too large to pass to the agent')
  }

  const sent = await run(
    container,
    [
      'bash',
      '-c',
      WRITE_ONCE,
      'bash',
      runDir(runKey, options),
      BRIDGE_STEER_DIR,
      `${steer.messageId}.steer.json`,
    ],
    { stdin: textStream(text) },
  )

  if (sent.exitCode === 3 || sent.exitCode === 4) {
    return { written: false }
  }

  if (sent.exitCode !== 0) {
    throw new Error(`could not pass the message to the agent: ${sent.stderr.trim()}`)
  }

  return { written: true }
}

/**
 * Hands a run the person's answer to the questions its agent asked with `ask_user`. Only the
 * first answer is kept. Says whether this was it; false also when the run has gone.
 */
export async function sendAskAnswer(
  container: AgentRunContainer,
  runKey: string,
  questionId: string,
  answer: BridgeAskAnswer,
  options: AgentRunOptions = {},
): Promise<{ delivered: boolean }> {
  if (!isBrowserRequestId(questionId)) {
    throw new Error('invalid question id')
  }

  const text = JSON.stringify(answer)

  if (new TextEncoder().encode(text).byteLength > ASK_ANSWER_MAX_BYTES) {
    throw new Error('the answer is too large to pass to the agent')
  }

  const sent = await run(
    container,
    [
      'bash',
      '-c',
      WRITE_ONCE,
      'bash',
      runDir(runKey, options),
      BRIDGE_ASK_DIR,
      `${questionId}.answer.json`,
    ],
    { stdin: textStream(text) },
  )

  if (sent.exitCode === 3 || sent.exitCode === 4) {
    return { delivered: false }
  }

  if (sent.exitCode !== 0) {
    throw new Error(`could not pass the answer to the agent: ${sent.stderr.trim()}`)
  }

  return { delivered: true }
}

/**
 * Hands a run what the session made of a plan its agent wrote with `update_plan`: the plan as
 * recorded, or why it was refused. The agent's call is answered with it. Says whether it was
 * written; false also when the run has gone.
 */
export async function sendPlanAnswer(
  container: AgentRunContainer,
  runKey: string,
  planId: string,
  answer: BridgePlanAnswer,
  options: AgentRunOptions = {},
): Promise<{ delivered: boolean }> {
  if (!isBrowserRequestId(planId)) {
    throw new Error('invalid plan id')
  }

  const text = JSON.stringify(answer)

  if (new TextEncoder().encode(text).byteLength > PLAN_ANSWER_MAX_BYTES) {
    throw new Error('the plan is too large to pass to the agent')
  }

  const sent = await run(
    container,
    [
      'bash',
      '-c',
      WRITE_ONCE,
      'bash',
      runDir(runKey, options),
      BRIDGE_PLAN_ANSWERS_DIR,
      `${planId}.answer.json`,
    ],
    { stdin: textStream(text) },
  )

  if (sent.exitCode === 3 || sent.exitCode === 4) {
    return { delivered: false }
  }

  if (sent.exitCode !== 0) {
    throw new Error(`could not pass the plan to the agent: ${sent.stderr.trim()}`)
  }

  return { delivered: true }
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
 * Conversations no run has gone on with for `CONVERSATION_DAYS` go too.
 */
export async function sweepAgentHomes(
  container: AgentRunContainer,
  options: AgentRunOptions & { readonly quietMinutes?: number } = {},
): Promise<void> {
  const script = [
    ALIVE,
    'root="$1"; quiet="$2"; homes="$HOME/' + AGENT_HOMES_DIR + '"',
    `old="$HOME/${CONVERSATIONS_DIR}"`,
    `[ -d "$old" ] && [ ! -L "$old" ] && find "$old" -mindepth 1 -maxdepth 1 -type d -mtime +${CONVERSATION_DAYS} -exec rm -rf -- {} +`,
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
