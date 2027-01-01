/**
 * The contract between the Worker and `shuttle-agent-bridge`, the program that drives a vendor
 * coding agent inside the sandbox container. The Worker writes a request file, the bridge appends
 * one JSON event per line to an events file, and the Worker tails that file by byte offset.
 *
 * This file is imported by both sides, so it must stay free of runtime imports other than
 * `json.ts`, which has none of its own. It decodes with hand-written guards, not a schema
 * library, because the bridge runs where no `node_modules` exist.
 */
import {
  decodePreviewBrowserPolicy,
  SHUTTLE_BROWSE_PREVIEW,
  type PreviewBrowserPolicy,
} from './browser/protocol.ts'
import {
  arrayField,
  booleanField,
  isJsonObject,
  isString,
  numberField,
  objectField,
  parseJson,
  stringField,
  type JsonObject,
  type JsonValue,
} from './json.ts'

export { SHUTTLE_BROWSE_PREVIEW }

/** Settings for the sandbox's unattended preview browser (`browse_preview`). */
export interface BridgePreviewBrowserConfig {
  readonly session: string
  readonly screenshotDir: string
  readonly policy?: PreviewBrowserPolicy
}

export type BridgeHarness = 'codex' | 'claude-code' | 'cursor' | 'antigravity' | `acp:${string}`

export interface BridgeTurnRequest {
  readonly harness: BridgeHarness
  readonly prompt: string
  /** Working directory for the agent, normally the session worktree. */
  readonly cwd: string
  readonly model?: string
  /** How hard the model should think, in the agent's own terms (`low`, `high`, ...). */
  readonly effort?: string
  /** The vendor's own conversation id from an earlier turn. Set to continue that conversation. */
  readonly vendorThreadId?: string
  /**
   * What was said in the session before `prompt`, for an agent that starts a conversation of its
   * own: the first of its kind in the session, or one whose earlier conversation is gone.
   */
  readonly recap?: string
  /** Extra standing instructions, such as playbook lessons. */
  readonly instructions?: string
  /**
   * Folders of plugins for the agent to load, each a bundle of the session's skills. Only an
   * agent that loads plugins itself reads them; the rest learn of the skills from `instructions`.
   */
  readonly plugins?: readonly string[]
  /** Shuttle's own tools the agent gets for this turn, served by the bridge's `mcp` mode. */
  readonly shuttleTools?: {
    /** The agent may propose a pull request; Shuttle publishes it once a person approves. */
    readonly proposePullRequest?: boolean
    /** The agent may ask the page a person has open in Shuttle's Browser tab about itself. */
    readonly browser?: boolean
    /** The agent may ask the person questions and wait for their answers. */
    readonly askUser?: boolean
    /** The agent may write the session's plan. */
    readonly updatePlan?: boolean
    /** The agent may open a page for the person: a port it serves, or an HTML file. */
    readonly openPreview?: boolean
    /** The agent may drive an unattended headless browser against the session's own loopback preview. */
    readonly browsePreview?: boolean
  }
  /**
   * The root of the session's worktree, which holds one directory per repository. A file the
   * agent opens as a page is named from here. Absent: the agent cannot open a file.
   */
  readonly worktree?: string
  /** The agent's own browser, screenshot directory and port allowlist for `browse_preview`. */
  readonly previewBrowser?: BridgePreviewBrowserConfig
}

/** The prompt as it is sent: opened by what was said before, unless the conversation has it. */
export function promptOf(request: BridgeTurnRequest, resumed: boolean): string {
  return resumed || request.recap === undefined || request.recap === ''
    ? request.prompt
    : `<shuttle_recap>\n${request.recap}\n</shuttle_recap>\n\n${request.prompt}`
}

/**
 * Where the Antigravity CLI keeps its Google sign-in when it has no keyring, as in a container,
 * relative to the home directory.
 */
export const ANTIGRAVITY_TOKEN_FILE = '.gemini/antigravity-cli/antigravity-oauth-token'

/** Written beside that sign-in by current versions of the CLI, which want it back with it. */
export const ANTIGRAVITY_COMPANION_FILES: readonly string[] = [
  '.config/antigravity/credential-user-scope',
]

/** The name of Shuttle's tool, for the vendor agent and for the session's lead alike. */
export const SHUTTLE_PROPOSE_PULL_REQUEST = 'propose_pull_request'

/** The name of Shuttle's tool for asking the page a person has open. */
export const SHUTTLE_INSPECT_BROWSER = 'inspect_browser'

/**
 * Where the agent's browser questions and their answers are left, in the run directory. A
 * question is `<id>.query.json`; the Worker writes the answer, once, as `<id>.answer.json`.
 */
export const BRIDGE_BROWSER_DIR = 'browser'

/** The id the MCP server gives a browser question: a UUID. Checked before it names a file. */
export function isBrowserRequestId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
}

/** The most an answer to a browser question may be, a screenshot included. */
export const BROWSER_ANSWER_MAX_BYTES = 4 * 1024 * 1024

/**
 * Where the Worker leaves a person's message for an agent that is working, in the run directory:
 * `<id>.steer.json`, with the message's id as `<id>`. The bridge takes each once, passes it to the
 * agent where the agent can take it at its next step, and reports whether it did
 * (`steer_delivered`) or the message waits for the next turn (`steer_held`).
 */
export const BRIDGE_STEER_DIR = 'steer'

/** A message's id as it names a steer file: what Shuttle's ids are made of, nothing a path reads. */
export function isSteerId(value: string): boolean {
  return /^[A-Za-z0-9_-]{1,120}$/.test(value)
}

/** The most a steer file may be. */
export const STEER_MAX_BYTES = 256 * 1024

/** A file that goes with a message, already in the sandbox. */
export interface BridgeSteerAttachment {
  readonly path: string
  readonly mediaType: string
  readonly name?: string
}

/** A message for an agent that is working. */
export interface BridgeSteer {
  /** The session's id for the message, reported back once the agent took it. */
  readonly messageId: string
  readonly text: string
  readonly attachments?: readonly BridgeSteerAttachment[]
}

/** Takes a message for the agent at its next step. Resolves false when it cannot right now. */
export type BridgeDeliverSteer = (steer: BridgeSteer) => Promise<boolean>

/**
 * Where a harness says it can take a person's message mid-run. It calls `accept` once the agent
 * can take one at its next step (a Codex turn has started, say), and the function `accept`
 * returns once it no longer can.
 */
export interface BridgeSteerInbox {
  readonly accept: (deliver: BridgeDeliverSteer) => () => void
}

/**
 * Where an agent's questions for the person (`ask_user` on Shuttle's MCP server) and their
 * answers are left, in the run directory. A question is `<id>.question.json`; the Worker writes
 * the answer, once, as `<id>.answer.json`. The ids are UUIDs, as a browser question's are.
 */
export const BRIDGE_ASK_DIR = 'ask'

/**
 * Written into the run directory once the run is asked to stop, so a tool call that waits on the
 * person (a question) gives up instead of holding the agent.
 */
export const BRIDGE_STOPPED_FILE = 'stopped'

/** The name of Shuttle's tool for asking the person, as the agent sees it. */
export const SHUTTLE_ASK_USER = 'ask_user'

/** One choice for a question. The person may always answer with text of their own instead. */
export interface BridgeQuestionOption {
  readonly label: string
  readonly description: string
}

/** A question the agent asked, in the shape `ask_user` takes everywhere in Shuttle. */
export interface BridgeQuestion {
  readonly header: string
  readonly question: string
  readonly options: readonly BridgeQuestionOption[]
  readonly multiSelect: boolean
}

/** The person's answer to one question. */
export interface BridgeQuestionAnswer {
  readonly question: string
  readonly selected: readonly string[]
  readonly other?: string
}

/**
 * What the Worker writes back for a set of questions: the person's answers, or that they left the
 * decision to the agent (`deferred`), or that nobody will answer because the question was given
 * up on (`cancelled`, with why).
 */
export type BridgeAskAnswer =
  | { readonly kind: 'answered'; readonly answers: readonly BridgeQuestionAnswer[] }
  | { readonly kind: 'deferred' }
  | { readonly kind: 'cancelled'; readonly reason: string }

/** The most an answer to the agent's questions may be. */
export const ASK_ANSWER_MAX_BYTES = 64 * 1024

/** The name of Shuttle's tool for writing the session's plan, as the agent sees it. */
export const SHUTTLE_UPDATE_PLAN = 'update_plan'

/** Shuttle's MCP server leaves each plan the agent writes here, one file each. */
export const BRIDGE_PLANS_DIR = 'plans'

/**
 * What a plan may hold. The same limits as the session's own (`PLAN_LIMITS` in Shuttle's core),
 * repeated here because the bridge runs with no packages to import.
 */
export const BRIDGE_PLAN_LIMITS = { items: 50, id: 64, title: 200, detail: 1_000 } as const

const PLAN_STATUSES = ['pending', 'in_progress', 'completed', 'cancelled'] as const

export type BridgePlanStatus = (typeof PLAN_STATUSES)[number]

/** One step of the plan, in the shape `update_plan` takes everywhere in Shuttle. */
export interface BridgePlanItem {
  readonly id: string
  readonly title: string
  readonly status: BridgePlanStatus
  readonly detail?: string
}

/** A plan the agent wrote: the whole list, in order. */
export interface BridgePlan {
  readonly id: string
  readonly items: readonly BridgePlanItem[]
}

/** The name of Shuttle's tool for opening a page for the person, as the agent sees it. */
export const SHUTTLE_OPEN_PREVIEW = 'open_preview'

/** Shuttle's MCP server leaves each page the agent opens here, one file each. */
export const BRIDGE_PREVIEWS_DIR = 'previews'

/**
 * A page for the person: a server listening on a port in the sandbox, at `path` when not its
 * root, or an HTML file named from the worktree's root (`<repository>/<path>`).
 */
export type BridgePreviewTarget =
  | { readonly port: number; readonly path?: string }
  | { readonly file: string }

/** A page the agent opened, after the MCP server checked that it is there. */
export interface BridgePreview {
  readonly id: string
  readonly target: BridgePreviewTarget
}

/** A question the agent put to the page, as the MCP server left it for the bridge. */
export interface BridgeBrowserQuery {
  readonly id: string
  /**
   * The tool's arguments as the agent gave them, as JSON text: whoever answers checks them. Text,
   * not an object, so the event stays a plain shape for the Worker's typed RPC.
   */
  readonly query: string
}

/** A pull request the agent proposed with Shuttle's tool. */
export interface BridgePullProposal {
  readonly id: string
  readonly title: string
  readonly body: string
  readonly draft: boolean
  readonly repo?: string
}

/** A model the agent offers, as the model picker shows it. */
export interface BridgeModel {
  /** What to pass back as `model` on a turn. */
  readonly id: string
  readonly label: string
  readonly description: string
  /** Reasoning efforts this model accepts, lowest first. Empty when it takes none. */
  readonly efforts: readonly string[]
  readonly defaultEffort?: string
  /** True for the model the agent uses when none is chosen. */
  readonly isDefault?: boolean
}

export interface BridgeLoginRequest {
  readonly harness: BridgeHarness
}

const TOOL_KINDS = ['command', 'file_change', 'web_search', 'mcp', 'other'] as const
const TOOL_STATUSES = ['completed', 'failed', 'declined'] as const
const TURN_STATUSES = ['completed', 'interrupted', 'failed'] as const

export type BridgeToolKind = (typeof TOOL_KINDS)[number]
export type BridgeToolStatus = (typeof TOOL_STATUSES)[number]
export type BridgeTurnStatus = (typeof TURN_STATUSES)[number]

export type BridgeEventBody =
  | {
      readonly type: 'thread'
      readonly vendorThreadId: string
      /** The model the agent is running, when it says. */
      readonly model?: string
    }
  | { readonly type: 'text_delta'; readonly delta: string }
  | { readonly type: 'thought_delta'; readonly delta: string }
  /** A finished stretch of reasoning. Its text has already streamed as `thought_delta`s. */
  | { readonly type: 'thought'; readonly text: string }
  | { readonly type: 'message'; readonly text: string }
  | {
      readonly type: 'tool_started'
      readonly id: string
      readonly kind: BridgeToolKind
      readonly title: string
    }
  | {
      readonly type: 'tool_finished'
      readonly id: string
      readonly kind: BridgeToolKind
      readonly title: string
      readonly status: BridgeToolStatus
      readonly output?: string
      readonly exitCode?: number
    }
  /** The agent proposed a pull request. The Worker opens the publish card when the turn ends. */
  | ({ readonly type: 'pr_proposed' } & BridgePullProposal)
  /** The agent asked about the page a person has open. The Worker passes it to their browser. */
  | ({ readonly type: 'browser_query' } & BridgeBrowserQuery)
  /** The agent took a person's message at its next step, while it went on working. */
  | { readonly type: 'steer_delivered'; readonly messageId: string }
  /** The agent could not take a person's message now. It waits for the agent's next turn. */
  | { readonly type: 'steer_held'; readonly messageId: string; readonly reason: string }
  /** The agent asked the person, and waits for their answer (`BRIDGE_ASK_DIR`). */
  | {
      readonly type: 'user_question'
      readonly id: string
      readonly questions: readonly BridgeQuestion[]
    }
  /** The agent wrote the session's plan. The Worker records it at once, not when the turn ends. */
  | ({ readonly type: 'plan_updated' } & BridgePlan)
  /** The agent opened a page for the person, which the MCP server checked is there. */
  | ({ readonly type: 'preview_opened' } & BridgePreview)
  | {
      readonly type: 'usage'
      readonly input: number
      readonly output: number
      readonly contextWindow?: number
    }
  | {
      readonly type: 'login_prompt'
      readonly url: string
      /** A code to enter at `url`. Empty when the agent expects a code back instead. */
      readonly code: string
      /** True when the user must paste a code from `url` back to the agent to finish. */
      readonly needsCode?: boolean
    }
  | { readonly type: 'login_done'; readonly success: boolean; readonly error?: string }
  | {
      readonly type: 'turn_done'
      readonly status: BridgeTurnStatus
      /** The agent's final message for the turn. */
      readonly text: string
      readonly error?: string
      /** The people's messages the agent took while it worked, in the order it took them. */
      readonly deliveredMessageIds?: readonly string[]
    }

/** An event as it appears in the events file. `seq` starts at 1 and has no gaps. */
export type BridgeEvent = BridgeEventBody & { readonly seq: number; readonly at: number }

export type BridgeEmit = (event: BridgeEventBody) => void

/** Events after which the bridge writes nothing more. */
export function isTerminalBridgeEvent(event: BridgeEventBody): boolean {
  return event.type === 'turn_done' || event.type === 'login_done'
}

export const BRIDGE_REQUEST_FILE = 'request.json'
export const BRIDGE_EVENTS_FILE = 'events.jsonl'
export const BRIDGE_PID_FILE = 'pid'
export const BRIDGE_LOG_FILE = 'bridge.log'
/** Shuttle's MCP server leaves the agent's pull request proposals here, one file each. */
export const BRIDGE_PROPOSALS_DIR = 'proposals'
/**
 * The Worker writes the user's reply here when an agent asks for one, such as a sign-in code. The
 * bridge removes it once read.
 */
export const BRIDGE_INPUT_FILE = 'input'

/** Waits for the user's reply to a prompt. Rejects if the run is aborted first. */
export type BridgeReadInput = () => Promise<string>

/** Tool output kept on an event. Longer output is cut in the middle. */
export const BRIDGE_MAX_TOOL_OUTPUT = 8_000

export function clipToolOutput(output: string): string {
  if (output.length <= BRIDGE_MAX_TOOL_OUTPUT) {
    return output
  }

  const half = Math.floor(BRIDGE_MAX_TOOL_OUTPUT / 2)
  const dropped = output.length - half * 2

  return `${output.slice(0, half)}\n… ${dropped} characters omitted …\n${output.slice(-half)}`
}

function isToolKind(value: string | undefined): value is BridgeToolKind {
  return TOOL_KINDS.some((kind) => kind === value)
}

function isToolStatus(value: string | undefined): value is BridgeToolStatus {
  return TOOL_STATUSES.some((status) => status === value)
}

function isTurnStatus(value: string | undefined): value is BridgeTurnStatus {
  return TURN_STATUSES.some((status) => status === value)
}

function isHarness(value: string | undefined): value is BridgeHarness {
  return (
    value === 'codex' ||
    value === 'claude-code' ||
    value === 'cursor' ||
    value === 'antigravity' ||
    (value !== undefined && value.startsWith('acp:'))
  )
}

/** A pull request proposal as the MCP server wrote it, or undefined when it is not one. */
export function decodePullProposal(value: JsonValue | undefined): BridgePullProposal | undefined {
  if (!isJsonObject(value)) {
    return undefined
  }

  const id = stringField(value, 'id')
  const title = stringField(value, 'title')
  const body = stringField(value, 'body')
  const draft = booleanField(value, 'draft')

  if (id === undefined || title === undefined || body === undefined || draft === undefined) {
    return undefined
  }

  return { id, title, body, draft, repo: stringField(value, 'repo') }
}

function isPlanStatus(value: string | undefined): value is BridgePlanStatus {
  return PLAN_STATUSES.some((status) => status === value)
}

/** A plan's items as the agent wrote them, or what is wrong with them for the agent to fix. */
export type PlanItemsRead =
  | { readonly ok: true; readonly items: readonly BridgePlanItem[] }
  | { readonly ok: false; readonly problem: string }

function readPlanItem(
  value: JsonValue,
  seen: ReadonlySet<string>,
): BridgePlanItem | { readonly problem: string } {
  if (!isJsonObject(value)) {
    return { problem: 'Each item is an object with an id, a title and a status.' }
  }

  const id = stringField(value, 'id') ?? ''
  const title = stringField(value, 'title')?.trim() ?? ''
  const status = stringField(value, 'status')
  const detail = stringField(value, 'detail')

  if (id === '' || id.length > BRIDGE_PLAN_LIMITS.id || !/^[A-Za-z0-9._-]+$/.test(id)) {
    return {
      problem: `"${id}" is not an item id: use up to ${BRIDGE_PLAN_LIMITS.id} letters, digits, ".", "_" or "-".`,
    }
  }

  if (seen.has(id)) {
    return { problem: `Two items have the id "${id}".` }
  }

  if (title === '' || title.length > BRIDGE_PLAN_LIMITS.title) {
    return { problem: `The title of "${id}" must be 1 to ${BRIDGE_PLAN_LIMITS.title} characters.` }
  }

  if (!isPlanStatus(status)) {
    return {
      problem: `The status of "${id}" must be pending, in_progress, completed or cancelled.`,
    }
  }

  if (detail !== undefined && detail.length > BRIDGE_PLAN_LIMITS.detail) {
    return {
      problem: `The detail of "${id}" is longer than ${BRIDGE_PLAN_LIMITS.detail} characters.`,
    }
  }

  return detail === undefined || detail === ''
    ? { id, title, status }
    : { id, title, status, detail }
}

/**
 * The items of an `update_plan` call. A list that breaks a rule is refused whole, with what is
 * wrong, so the agent writes it again rather than half its plan being kept.
 */
export function readPlanItems(value: JsonValue | undefined): PlanItemsRead {
  const list = isJsonObject(value) ? arrayField(value, 'items') : undefined

  if (list === undefined) {
    return { ok: false, problem: 'Give the whole plan as items, in order.' }
  }

  if (list.length > BRIDGE_PLAN_LIMITS.items) {
    return { ok: false, problem: `A plan holds at most ${BRIDGE_PLAN_LIMITS.items} items.` }
  }

  const items: BridgePlanItem[] = []
  const seen = new Set<string>()

  for (const entry of list) {
    const item = readPlanItem(entry, seen)

    if ('problem' in item) {
      return { ok: false, problem: item.problem }
    }

    seen.add(item.id)
    items.push(item)
  }

  return { ok: true, items }
}

/** A plan as the MCP server wrote it, or undefined when it is not one. */
export function decodePlan(value: JsonValue | undefined): BridgePlan | undefined {
  const id = isJsonObject(value) ? stringField(value, 'id') : undefined
  const read = readPlanItems(value)

  return id !== undefined && isBrowserRequestId(id) && read.ok
    ? { id, items: read.items }
    : undefined
}

/**
 * What the session made of a plan its agent wrote: the plan as it was recorded, with the steps
 * the agent may not remove put back, or why the write was refused. The Worker writes it as
 * `<id>.answer.json` in `BRIDGE_PLAN_ANSWERS_DIR`, and the agent's call is answered with it.
 */
export type BridgePlanAnswer =
  | { readonly kind: 'recorded'; readonly items: readonly BridgePlanItem[] }
  | { readonly kind: 'refused'; readonly reason: string }

/**
 * Where the Worker leaves what the session made of each plan. A folder of its own: everything
 * in `BRIDGE_PLANS_DIR` is taken by the bridge as a plan the agent wrote.
 */
export const BRIDGE_PLAN_ANSWERS_DIR = 'plan-answers'

/** The most the answer to a plan may be: a full plan, with room to spare. */
export const PLAN_ANSWER_MAX_BYTES = 128 * 1024

/** The answer the Worker wrote for a plan, or undefined when it is not one. */
export function decodePlanAnswer(value: JsonValue | undefined): BridgePlanAnswer | undefined {
  if (!isJsonObject(value)) {
    return undefined
  }

  switch (stringField(value, 'kind')) {
    case 'recorded': {
      const read = readPlanItems(value)

      return read.ok ? { kind: 'recorded', items: read.items } : undefined
    }

    case 'refused': {
      const reason = stringField(value, 'reason')

      return reason === undefined ? undefined : { kind: 'refused', reason }
    }

    case undefined:

    default: {
      return undefined
    }
  }
}

/** A page for the person as it was written, or undefined when it is not one. */
export function decodePreviewTarget(value: JsonValue | undefined): BridgePreviewTarget | undefined {
  if (!isJsonObject(value)) {
    return undefined
  }

  const port = numberField(value, 'port')
  const path = stringField(value, 'path')
  const file = stringField(value, 'file')

  if (port !== undefined) {
    if (file !== undefined || !Number.isInteger(port) || port < 1 || port > 65_535) {
      return undefined
    }

    if (path === undefined || path === '' || path === '/') {
      return { port }
    }

    return path.startsWith('/') && path.length <= 1_000 ? { port, path } : undefined
  }

  // A file is named from the worktree's root, so it never starts at the filesystem's or climbs.
  return file !== undefined &&
    file.length <= 1_000 &&
    /\.html?$/i.test(file) &&
    !file.startsWith('/') &&
    !file.split('/').includes('..')
    ? { file }
    : undefined
}

/** A page the agent opened as the MCP server wrote it, or undefined when it is not one. */
export function decodePreview(value: JsonValue | undefined): BridgePreview | undefined {
  const id = isJsonObject(value) ? stringField(value, 'id') : undefined
  const target = isJsonObject(value) ? decodePreviewTarget(objectField(value, 'target')) : undefined

  return id !== undefined && isBrowserRequestId(id) && target !== undefined
    ? { id, target }
    : undefined
}

function decodeSteerAttachment(value: JsonValue): BridgeSteerAttachment | undefined {
  if (!isJsonObject(value)) {
    return undefined
  }

  const path = stringField(value, 'path')
  const mediaType = stringField(value, 'mediaType')
  const name = stringField(value, 'name')

  if (path === undefined || mediaType === undefined) {
    return undefined
  }

  return name === undefined ? { path, mediaType } : { path, mediaType, name }
}

/** A message from a steer file, or undefined when it is not one. */
export function decodeSteer(value: JsonValue | undefined): BridgeSteer | undefined {
  if (!isJsonObject(value)) {
    return undefined
  }

  const messageId = stringField(value, 'messageId')
  const text = stringField(value, 'text')

  if (messageId === undefined || !isSteerId(messageId) || text === undefined) {
    return undefined
  }

  const attachments = arrayField(value, 'attachments')

  return attachments === undefined
    ? { messageId, text }
    : {
        messageId,
        text,
        attachments: attachments.flatMap((item) => decodeSteerAttachment(item) ?? []),
      }
}

function decodeQuestionOption(value: JsonValue): BridgeQuestionOption | undefined {
  if (!isJsonObject(value)) {
    return undefined
  }

  const label = stringField(value, 'label')?.trim()

  return label === undefined || label === ''
    ? undefined
    : {
        label: label.slice(0, 80),
        description: (stringField(value, 'description') ?? '').slice(0, 500),
      }
}

function decodeQuestion(value: JsonValue): BridgeQuestion | undefined {
  if (!isJsonObject(value)) {
    return undefined
  }

  const header = stringField(value, 'header')?.trim()
  const question = stringField(value, 'question')?.trim()

  const options = (arrayField(value, 'options') ?? []).flatMap(
    (item) => decodeQuestionOption(item) ?? [],
  )

  if (
    header === undefined ||
    header === '' ||
    question === undefined ||
    question === '' ||
    options.length < 2 ||
    options.length > 4
  ) {
    return undefined
  }

  return {
    header: header.slice(0, 30),
    question: question.slice(0, 1_000),
    options,
    multiSelect: booleanField(value, 'multiSelect') === true,
  }
}

/**
 * The questions of an `ask_user` call: one to four, each with two to four options. Undefined when
 * any of them is not a question, so the agent is told to ask again rather than half its questions
 * reaching the person.
 */
export function decodeQuestions(value: JsonValue | undefined): BridgeQuestion[] | undefined {
  const items = isJsonObject(value) ? arrayField(value, 'questions') : undefined

  if (items === undefined || items.length === 0 || items.length > 4) {
    return undefined
  }

  const questions = items.flatMap((item) => decodeQuestion(item) ?? [])

  return questions.length === items.length ? questions : undefined
}

function decodeQuestionAnswer(value: JsonValue): BridgeQuestionAnswer | undefined {
  if (!isJsonObject(value)) {
    return undefined
  }

  const question = stringField(value, 'question')
  const selected = (arrayField(value, 'selected') ?? []).filter(isString)
  const other = stringField(value, 'other')

  if (question === undefined) {
    return undefined
  }

  return other === undefined ? { question, selected } : { question, selected, other }
}

/** The answer the Worker wrote for a set of questions, or undefined when it is not one. */
export function decodeAskAnswer(value: JsonValue | undefined): BridgeAskAnswer | undefined {
  if (!isJsonObject(value)) {
    return undefined
  }

  switch (stringField(value, 'kind')) {
    case 'answered': {
      return {
        kind: 'answered',
        answers: (arrayField(value, 'answers') ?? []).flatMap(
          (item) => decodeQuestionAnswer(item) ?? [],
        ),
      }
    }

    case 'deferred': {
      return { kind: 'deferred' }
    }

    case 'cancelled': {
      return {
        kind: 'cancelled',
        reason: stringField(value, 'reason') ?? 'the question was cancelled',
      }
    }

    case undefined:

    default: {
      return undefined
    }
  }
}

function decodeEventBody(object: JsonObject): BridgeEventBody | undefined {
  const type = stringField(object, 'type')
  const text = stringField(object, 'text')
  const delta = stringField(object, 'delta')
  const id = stringField(object, 'id')
  const kind = stringField(object, 'kind')
  const title = stringField(object, 'title')
  const status = stringField(object, 'status')

  switch (type) {
    case 'thread': {
      const vendorThreadId = stringField(object, 'vendorThreadId')

      return vendorThreadId === undefined
        ? undefined
        : { type, vendorThreadId, model: stringField(object, 'model') }
    }

    case 'text_delta':

    case 'thought_delta': {
      return delta === undefined ? undefined : { type, delta }
    }

    case 'thought':

    case 'message': {
      return text === undefined ? undefined : { type, text }
    }

    case 'tool_started': {
      return id !== undefined && isToolKind(kind) && title !== undefined
        ? { type, id, kind, title }
        : undefined
    }

    case 'tool_finished': {
      return id !== undefined && isToolKind(kind) && title !== undefined && isToolStatus(status)
        ? {
            type,
            id,
            kind,
            title,
            status,
            output: stringField(object, 'output'),
            exitCode: numberField(object, 'exitCode'),
          }
        : undefined
    }

    case 'pr_proposed': {
      const proposal = decodePullProposal(object)

      return proposal === undefined ? undefined : { type, ...proposal }
    }

    case 'browser_query': {
      const query = stringField(object, 'query')

      return id !== undefined && isBrowserRequestId(id) && query !== undefined
        ? { type, id, query: query.slice(0, 4000) }
        : undefined
    }

    case 'steer_delivered': {
      const messageId = stringField(object, 'messageId')

      return messageId !== undefined && isSteerId(messageId) ? { type, messageId } : undefined
    }

    case 'steer_held': {
      const messageId = stringField(object, 'messageId')

      return messageId !== undefined && isSteerId(messageId)
        ? { type, messageId, reason: stringField(object, 'reason') ?? '' }
        : undefined
    }

    case 'user_question': {
      const questions = decodeQuestions(object)

      return id !== undefined && isBrowserRequestId(id) && questions !== undefined
        ? { type, id, questions }
        : undefined
    }

    case 'plan_updated': {
      const plan = decodePlan(object)

      return plan === undefined ? undefined : { type, ...plan }
    }

    case 'preview_opened': {
      const preview = decodePreview(object)

      return preview === undefined ? undefined : { type, ...preview }
    }

    case 'usage': {
      const input = numberField(object, 'input')
      const output = numberField(object, 'output')

      return input === undefined || output === undefined
        ? undefined
        : { type, input, output, contextWindow: numberField(object, 'contextWindow') }
    }

    case 'login_prompt': {
      const url = stringField(object, 'url')
      const code = stringField(object, 'code')

      return url === undefined || code === undefined
        ? undefined
        : { type, url, code, needsCode: booleanField(object, 'needsCode') }
    }

    case 'login_done': {
      const success = booleanField(object, 'success')

      return success === undefined
        ? undefined
        : { type, success, error: stringField(object, 'error') }
    }

    case 'turn_done': {
      const delivered = arrayField(object, 'deliveredMessageIds')
        ?.filter(isString)
        .filter(isSteerId)

      return isTurnStatus(status)
        ? {
            type,
            status,
            text: text ?? '',
            error: stringField(object, 'error'),
            deliveredMessageIds: delivered,
          }
        : undefined
    }

    case undefined:

    default: {
      return undefined
    }
  }
}

/** An event line from the events file, or undefined when it is not one. */
export function decodeBridgeEvent(value: JsonValue | undefined): BridgeEvent | undefined {
  if (!isJsonObject(value)) {
    return undefined
  }

  const body = decodeEventBody(value)

  // The bridge always numbers and times its events. A line without them is still an event.
  // Fields this version does not know are kept, so a newer bridge can say more than it did.
  return body === undefined
    ? undefined
    : { ...value, ...body, seq: numberField(value, 'seq') ?? 0, at: numberField(value, 'at') ?? 0 }
}

/**
 * The turn the Worker asked for, from `request.json`, or undefined when it is not one. Fields
 * the bridge does not know are left out.
 */
export function decodeTurnRequest(value: JsonValue | undefined): BridgeTurnRequest | undefined {
  if (!isJsonObject(value)) {
    return undefined
  }

  const harness = stringField(value, 'harness')
  const prompt = stringField(value, 'prompt')
  const cwd = stringField(value, 'cwd')

  if (!isHarness(harness) || prompt === undefined || cwd === undefined) {
    return undefined
  }

  const tools = objectField(value, 'shuttleTools')
  const rawPreviewBrowser = objectField(value, 'previewBrowser')

  const pbSession =
    rawPreviewBrowser === undefined ? undefined : stringField(rawPreviewBrowser, 'session')

  const pbScreenshotDir =
    rawPreviewBrowser === undefined ? undefined : stringField(rawPreviewBrowser, 'screenshotDir')

  const pbPolicy =
    rawPreviewBrowser === undefined || rawPreviewBrowser.policy === undefined
      ? undefined
      : decodePreviewBrowserPolicy(rawPreviewBrowser.policy)

  let previewBrowser: BridgePreviewBrowserConfig | undefined

  if (
    pbSession !== undefined &&
    pbSession !== '' &&
    pbScreenshotDir !== undefined &&
    pbScreenshotDir !== ''
  ) {
    previewBrowser =
      pbPolicy === undefined
        ? { session: pbSession, screenshotDir: pbScreenshotDir }
        : { session: pbSession, screenshotDir: pbScreenshotDir, policy: pbPolicy }
  }

  return {
    harness,
    prompt,
    cwd,
    model: stringField(value, 'model'),
    effort: stringField(value, 'effort'),
    vendorThreadId: stringField(value, 'vendorThreadId'),
    recap: stringField(value, 'recap'),
    instructions: stringField(value, 'instructions'),
    plugins: arrayField(value, 'plugins')?.filter(isString),
    shuttleTools:
      tools === undefined
        ? undefined
        : {
            proposePullRequest: booleanField(tools, 'proposePullRequest'),
            browser: booleanField(tools, 'browser'),
            askUser: booleanField(tools, 'askUser'),
            updatePlan: booleanField(tools, 'updatePlan'),
            openPreview: booleanField(tools, 'openPreview'),
            browsePreview: booleanField(tools, 'browsePreview'),
          },
    worktree: stringField(value, 'worktree'),
    previewBrowser,
  }
}

/** The sign-in the Worker asked for, from `request.json`, or undefined when it is not one. */
export function decodeLoginRequest(value: JsonValue | undefined): BridgeLoginRequest | undefined {
  if (!isJsonObject(value)) {
    return undefined
  }

  const harness = stringField(value, 'harness')

  return isHarness(harness) ? { harness } : undefined
}

/**
 * Splits a chunk read from the events file into whole events. A trailing partial line is left
 * for the next read: `consumed` is how many bytes of `chunk` the returned events cover.
 */
export function parseBridgeEvents(chunk: Uint8Array): ParsedBridgeEvents {
  const lastNewline = chunk.lastIndexOf(0x0a)

  if (lastNewline < 0) {
    return { events: [], consumed: 0 }
  }

  const text = new TextDecoder().decode(chunk.subarray(0, lastNewline))
  const events: BridgeEvent[] = []

  for (const line of text.split('\n')) {
    if (line.trim()) {
      const parsed = parseJson(line)

      if (parsed === undefined) {
        throw new Error(`the bridge wrote a line that is not JSON: ${line.slice(0, 200)}`)
      }

      const event = decodeBridgeEvent(parsed)

      // An event of a kind this version does not know is passed over, so a newer bridge can say
      // more than this Worker reads without stalling the turn.
      if (event !== undefined) {
        events.push(event)
      }
    }
  }

  return { events, consumed: lastNewline + 1 }
}

export interface ParsedBridgeEvents {
  readonly events: BridgeEvent[]
  readonly consumed: number
}
