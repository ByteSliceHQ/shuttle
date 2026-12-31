import { z } from 'zod'

import { askUserGate, AskUserInput } from '@shuttle/api'
import { shuttleModule } from '@shuttle/core/session'
import {
  browserScreenshotDir,
  browserSessionKey,
  type PreviewBrowserPolicy,
} from '@shuttle/sandbox/bridge/browser/protocol'
import {
  SHUTTLE_ASK_USER,
  SHUTTLE_BROWSE_PREVIEW,
  SHUTTLE_INSPECT_BROWSER,
  SHUTTLE_OPEN_PREVIEW,
  SHUTTLE_PROPOSE_PULL_REQUEST,
  SHUTTLE_UPDATE_PLAN,
  type BridgeEvent,
  type BridgePlan,
  type BridgePlanAnswer,
  type BridgePreview,
  type BridgeQuestion,
  type BridgeTurnRequest,
  type BridgePullProposal,
  type BridgeToolKind,
} from '@shuttle/sandbox/bridge/protocol'
import { skillBundles, skillsInstructions, type PlacedSkill } from '@shuttle/sandbox/skills'
import { worktreeFilePath, worktreeRoot } from '@shuttle/sandbox/workspace'
import type { AgentTurnResult, LlmCompleteArgs } from '@swirls/looms/agent'
import type { EventInput } from '@swirls/looms/core'

import type { ShareResult } from '../assets/sandbox'
import type { CredentialPayload } from '../credentials/store'
import type { SessionSandboxStub } from '../env'
import type { VendorHarnessId } from '../harness'
import { getStepObserver, getThinkingObserver, getTurnThread, type VendorStep } from '../llm'
import { present } from '../present'
import { planUpdate, type PlanStore } from '../session/plan'
import { reportPlan, reportPreview } from '../session/signals'
import { BROWSE_PREVIEW_INSTRUCTIONS, resolvePreviewBrowserSetting } from '../tools/browse-preview'
import { SHARE_FILE_TOOL } from '../tools/share-file'
import { storedSignInFiles, vendorHarnessInfo } from './harnesses'
import type { VendorModelChoice } from './models'
import {
  forgetAskAnswer,
  readAskAnswer,
  registerLiveVendorRun,
  vendorAskApprovalId,
  type AskAnswerStorage,
  type LiveRunHandle,
} from './relay'
import { runKeyPrefix } from './run-key'

/**
 * Runs one agent turn on a vendor coding agent in the sandbox container, in place of a model
 * call. The vendor agent plans and edits with its own tools; this follows its event stream and
 * hands the result back to Looms as an ordinary assistant message.
 */

type SandboxForTurn = Pick<
  SessionSandboxStub,
  | 'startAgentRun'
  | 'readAgentEvents'
  | 'agentRunState'
  | 'stopAgentRun'
  | 'collectAgentFiles'
  | 'removeAgentHome'
  | 'sweepAgentHomes'
  | 'sendAgentSteer'
  | 'sendAskAnswer'
  | 'sendPlanAnswer'
>

type Writable<T> = { -readonly [K in keyof T]: T[K] }

type TurnStorage = AskAnswerStorage

export interface VendorTurnDeps {
  readonly harness: VendorHarnessId
  readonly runId: string
  readonly cwd: string
  readonly sandbox: SandboxForTurn
  readonly storage: TurnStorage
  readonly credentials: {
    get(harness: VendorHarnessId): Promise<CredentialPayload | null>
    put(harness: VendorHarnessId, payload: CredentialPayload): Promise<void>
    /**
     * False when nothing a turn signs in to is ever kept, as for a turn an organization pays for:
     * the sandbox's sign-in files are then never read back after the turn.
     */
    readonly keepsSignIn?: boolean
  }
  /**
   * Set when the agent is a member of a hybrid team, with the Looms thread running this task.
   * A member keeps one conversation for the whole session, so later tasks build on earlier ones.
   */
  readonly member?: { readonly threadId: string }
  /** The model and effort the developer picked for this agent. Absent parts are the agent's own. */
  readonly choice?: VendorModelChoice
  /** The person whose sign-in `credentials` holds, shown on the turn. */
  readonly billedTo?: string
  /**
   * True where the sandbox is the person's own and keeps their sign-in on its disk. Shuttle then
   * neither places sign-in files before a turn nor reads them back after it: `credentials` only
   * says whether the person has connected the agent.
   */
  readonly signInStaysInSandbox?: boolean
  /**
   * Where the sign-in stays in the sandbox, whether it is there. Being connected is recorded per
   * person, not per place, so a person signed in on the cloud can have a turn run on their
   * machine (or the other way round), where the agent has no sign-in.
   */
  readonly signInPresent?: () => Promise<boolean>
  /** Whether the sandbox is on the person's own machine, for saying where to sign in. */
  readonly onMachine?: boolean
  /**
   * The instructions of the agent whose turn this is, when it was declared by them: they go to
   * the vendor agent ahead of Shuttle's standing instructions. Absent for an agent built from a
   * ready definition, which is given only the standing ones.
   */
  readonly agentInstructions?: string
  /** Added to the agent's standing instructions: how to show a file to the people in the session. */
  readonly shareInstructions?: string
  /**
   * The session's skills as they stand in the sandbox. An agent that loads plugins is given
   * their bundles; every other agent is told of them in its standing instructions.
   */
  readonly skills?: readonly PlacedSkill[]
  /**
   * Whether the agent may ask about the page a person has open in the Browser tab. The browsers
   * following the session answer, so a host without Shuttle's Browser tab turns it off. On by
   * default.
   */
  readonly browser?: boolean
  /**
   * Enables Shuttle's unattended headless preview browser (`browse_preview`) on the shuttle MCP
   * server, restricted strictly to loopback preview URLs (and optional `allowedPorts`). Off by
   * default so standard sessions without a Chromium image do not advertise it.
   */
  readonly previewBrowser?: boolean | PreviewBrowserPolicy
  /** Shares the files the agent left to be shown, once its turn has ended. */
  readonly collectShared?: () => Promise<readonly { path: string; result: ShareResult }[]>
  readonly sleep?: (ms: number) => Promise<void>
  readonly newRunKey?: () => string
  /**
   * The session's environment values for this turn, asked of the host's port when the turn
   * starts. They reach the agent's process environment beside the credential's own keys, which
   * win on a clash, and are kept nowhere.
   */
  readonly environmentValues?: () => Promise<Readonly<Record<string, string>>>
  /**
   * Commits events to the session's own log while the turn runs, where an event the turn emits
   * would only go out live: the approval gate that asks the person the agent's questions. Without
   * it the agent is not given `ask_user`.
   */
  readonly signalRun?: (events: readonly EventInput[]) => Promise<void>
  /**
   * The session's plan. With it and `signalRun`, the agent that runs the session is given
   * `update_plan`, and what it writes is recorded while its turn runs. A member of a team is not:
   * each write is the whole plan, which is the lead's to keep.
   */
  readonly plan?: PlanStore
}

/**
 * Says which people's messages the agent took while it worked (`steer_delivered`), so Looms counts
 * them as read by this turn's call and does not wake the agent again for them.
 */
export function withDeliveredMessages(
  result: AgentTurnResult,
  messageIds: readonly string[],
): AgentTurnResult {
  return messageIds.length === 0
    ? result
    : { ...result, deliveredMessageIds: [...new Set(messageIds)] }
}

/** What a conversation remembers between turns, and across a restart in the middle of one. */
interface VendorConversation {
  /** The vendor's own conversation id, so the next turn continues it. */
  readonly vendorThreadId?: string
  /**
   * The mark (see `marksOf`) of the last person's message the agent was prompted with. The next
   * prompt is what came after it: a message that arrived while the agent worked sits before the
   * agent's reply in the Looms history, so "after the last reply" would miss it.
   */
  readonly promptedThrough?: string
  /**
   * The ids of the messages the agent took while it worked (the `messageId` of their lines), which
   * it is not sent again.
   */
  readonly deliveredMidRun?: readonly string[]
  /** What Shuttle has to tell the agent at the start of its next turn, such as a PR's fate. */
  readonly notes?: readonly string[]
  /**
   * The pull requests the agent proposed, one for each repository, in the order it did. A session
   * publishes one at a time, so each becomes the lead's own call once the one before it is settled.
   */
  readonly proposals?: readonly BridgePullProposal[]
  /** The id of the proposal that was made a call last. */
  readonly raisedProposal?: string
  /**
   * What the conversation held before the prompt of the run it is in, until the agent shows it
   * took that prompt. A run that was stopped or died before then goes back to it, so the person's
   * words and Shuttle's notes go out again with the next prompt instead of being lost.
   */
  readonly unheard?: Pick<VendorConversation, 'promptedThrough' | 'deliveredMidRun' | 'notes'>
  /** A turn that has started but whose result has not been returned yet. */
  readonly pending?: {
    readonly runKey: string
    readonly offset: number
    /** The Looms thread that started this turn, for a team member's shared conversation. */
    readonly owner?: string
    /** When the run was started, so a run that can no longer be asked about stops holding. */
    readonly startedAt?: number
    /** The questions the agent asked the person in this run and that are not answered yet. */
    readonly questions?: readonly string[]
  }
}

/** Added to the standing instructions when the agent may propose pull requests. */
export const PULL_REQUEST_INSTRUCTIONS = [
  'To ship the work as a GitHub pull request, call propose_pull_request, the tool from the shuttle MCP server, with a title and a short description. Do it whenever the user asks for a PR.',
  'Shuttle commits anything uncommitted, pushes, and opens or updates the pull request with its own GitHub access once the user approves it in Shuttle. You have no GitHub credentials here and need none: never push, run gh, or ask for a token.',
  'Commit on the branch you are on, or leave the changes uncommitted. Do not create or switch branches.',
  'git fetch and git pull have no credential either. When you are told something landed on the default branch, Shuttle has fetched it: git merge origin/<default branch> brings it in.',
  'A pull request is for one repository. When you changed several, call propose_pull_request once for each and name it in repo. Calling it again for the same one replaces what you proposed for it.',
  'If propose_pull_request is not available, tell the user to press Open pull request at the top of the session instead.',
].join('\n')

/** Added to the standing instructions when the agent may drive the unattended preview browser. */
export const PREVIEW_BROWSER_INSTRUCTIONS = `${BROWSE_PREVIEW_INSTRUCTIONS} (${SHUTTLE_BROWSE_PREVIEW} from the shuttle MCP server.)`

/** Added to the standing instructions when the agent may ask about the browser preview. */
export const BROWSER_INSTRUCTIONS = [
  `When working on a UI, or on something the user sees in the browser, call ${SHUTTLE_INSPECT_BROWSER} (from the shuttle MCP server) instead of guessing: it reads the page the user has open in Shuttle's Browser tab, with its console, network requests, elements and their source, screenshots, and the marks and notes the user pinned. Start with a summary and narrow down.`,
].join('\n')

/**
 * Standing instructions for a vendor agent working inside Shuttle's sandbox. The agent's process
 * tree is stopped when its turn ends, so anything meant to keep running has to be detached.
 */
export const SANDBOX_INSTRUCTIONS = [
  'You are working inside Shuttle, in a Linux sandbox container. Your working directory is the worktree for this session.',
  'Create and edit files only inside that directory. Work anywhere else in the sandbox is not shown to the people in the session, not saved, and not shared with teammates.',
  'Any process you start is stopped when your turn ends, unless you detach it. To run a dev server or anything else that must keep running, start it in a process group of its own and return immediately:',
  '  (set -m; nohup <command> > /tmp/<name>.log 2>&1 < /dev/null &)',
  'Then confirm it is listening (for example with curl) and read its log if it is not. Never leave a server running in the foreground.',
  'Servers must listen on 0.0.0.0, not only localhost. A localhost URL does not work for the user, and a server on 127.0.0.1 cannot be previewed: say so to the user rather than offering it.',
  'A preview is served over https at its own address, so a page must open WebSockets with wss (or follow location.protocol), never a hard-coded ws://.',
].join('\n')

/** Added to the standing instructions when the agent may open a page for the person itself. */
export const OPEN_PREVIEW_INSTRUCTIONS = `When there is something for the user to look at in a browser, call ${SHUTTLE_OPEN_PREVIEW} (from the shuttle MCP server) to show it to them: a server you started, by its port, once it is listening, or an HTML file in the worktree that needs no server. Do not tell the user to open a port themselves.`

/** Added in its place when it may not: the person opens a server themselves, by its port. */
export const PORT_INSTRUCTIONS =
  'The user opens a server in the Browser tab of Shuttle by port number. When a server is running, tell the user to press "Open preview on port N" under your message, with its port as N.'

/** Added to the standing instructions when the agent may write the session's plan. */
export const UPDATE_PLAN_INSTRUCTIONS = `Keep the session's plan current with ${SHUTTLE_UPDATE_PLAN} (from the shuttle MCP server): write the steps when you start on work of more than one step, and call it again as each step starts, finishes or is dropped. If the session was given a plan, move those steps along under the ids they have. Skip it for a question or a one-step change.`

/** Added to the standing instructions when the agent may ask the person. */
export const ASK_USER_INSTRUCTIONS = `When you cannot go on without the person's decision (a choice between approaches with real trade-offs, an unclear requirement, something only they know), call ${SHUTTLE_ASK_USER} from the shuttle MCP server instead of guessing or stopping. Ask one to four short questions, each with two to four options. It waits for their answer. Never use it for status updates or routine permission.`

/** Added to the standing instructions of an agent that takes messages while it works. */
export const MID_RUN_MESSAGES_INSTRUCTIONS =
  'People may send you messages while you work. They arrive as a new user message, or beside a tool result. Read each one and take it into account straight away.'

const POLL_MS = 400
/** Consecutive reads with no events from a dead process before the turn is given up. */
const DEAD_READS = 3
const STOP_WAIT_MS = 15_000

async function shortHash(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))

  return [...new Uint8Array(digest).slice(0, 8)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

/** What a person's message is known by in a conversation's memory. */
interface MessageMark {
  readonly mark: string
  /** A hash of its text alone: what conversations stored before messages had marks remember. */
  readonly print: string
}

/**
 * The mark of each person's message, and nothing for the other lines. A mark says which message
 * it was, not what it said: people send the same words twice ("continue"). A message sent to an
 * agent has an id. The line its thread opened on has none, so it is known by its thread, its text
 * and how many such lines with that text came before it.
 */
async function marksOf({
  messages,
  run,
}: Pick<LlmCompleteArgs, 'messages' | 'run'>): Promise<(MessageMark | undefined)[]> {
  const prints = await Promise.all(
    messages.map(async ({ role, content }) => (role === 'user' ? shortHash(content) : undefined)),
  )

  const repeats = new Map<string, number>()

  return messages.map(({ messageId }, index) => {
    const print = prints[index]

    if (print === undefined) {
      return undefined
    }

    if (messageId !== undefined) {
      return { mark: `id:${messageId}`, print }
    }

    const repeat = repeats.get(print) ?? 0

    repeats.set(print, repeat + 1)

    return { mark: `line:${run.threadId}:${print}:${repeat}`, print }
  })
}

/**
 * Where the message a conversation was last prompted with is, or -1. A conversation stored with
 * only a hash of the text cannot say which of several messages with that text it was. It takes the
 * last one the agent has replied after: one with no reply after it is most likely new, and reading
 * a message twice is better than not reading it.
 */
function promptedIndex(
  messages: LlmCompleteArgs['messages'],
  marks: readonly (MessageMark | undefined)[],
  promptedThrough: string,
): number {
  const marked = marks.findLastIndex((known) => known?.mark === promptedThrough)

  if (marked >= 0) {
    return marked
  }

  const lastReply = messages.findLastIndex((message) => message.role === 'assistant')

  const answered = marks.findLastIndex(
    (known, index) => index < lastReply && known?.print === promptedThrough,
  )

  return answered >= 0 ? answered : marks.findLastIndex((known) => known?.print === promptedThrough)
}

/** The mark of the last person's message among `marks`. */
function lastMark(marks: readonly (MessageMark | undefined)[]): string | undefined {
  return marks.findLast((known) => known !== undefined)?.mark
}

/** Kept as `promptedThrough` when nothing came before what the agent has not read. */
const NOTHING_HEARD = 'nothing'

/**
 * What the agent has not read yet, with the mark of the last of it (`through`) and of the
 * person's message just before it (`since`), and a recap of the rest. Unread is every person's
 * message after the last one it was prompted with, less those it took while it worked (by their
 * lines' `messageId`). Messages
 * that arrive while a turn runs wait for the next one, so a turn often has several. With no
 * record of the last prompt (a conversation from before one was kept, or one compacted away),
 * it is every message since the agent's last reply.
 */
export async function unreadUserText(
  args: Pick<LlmCompleteArgs, 'messages' | 'run'>,
  heard: Pick<VendorConversation, 'promptedThrough' | 'deliveredMidRun'> = {},
): Promise<{
  readonly text: string
  readonly since: string
  readonly through?: string
  readonly before: string
}> {
  const { messages } = args
  const marks = await marksOf(args)

  const prompted =
    heard.promptedThrough === undefined ? -1 : promptedIndex(messages, marks, heard.promptedThrough)

  const start =
    prompted >= 0 || heard.promptedThrough === NOTHING_HEARD
      ? prompted + 1
      : messages.findLastIndex((message) => message.role === 'assistant') + 1

  const taken = new Set(heard.deliveredMidRun ?? [])
  const unread: string[] = []
  const before: LlmCompleteArgs['messages'][number][] = []

  for (const [index, message] of messages.entries()) {
    const known = marks[index]

    // The first line is the agent's standing instructions, which it is given anyway.
    if (index === 0 && message.role === 'system') {
      continue
    }

    if (
      index < start ||
      known === undefined ||
      (message.messageId !== undefined && taken.has(message.messageId))
    ) {
      before.push(message)
      continue
    }

    unread.push(message.content)
  }

  const text = unread.join('\n\n')

  // Past the messages it took while it worked too, which the next turn no longer has the ids of.
  const through = unread.length === 0 ? undefined : lastMark(marks)
  const since = lastMark(marks.slice(0, start)) ?? NOTHING_HEARD

  const said = { text, since, before: recapOf(before) }

  return through === undefined ? said : { ...said, through }
}

/** The most of one message a recap holds, and the most of them all, in characters. */
const RECAP_MESSAGE_MAX = 6000
const RECAP_MAX = 24_000

/**
 * What was said in a session, for an agent that was not there: what it was first asked for, the
 * summary Looms keeps in place of older messages (its only `system` line), then as much of the
 * newest as fits. Empty when nothing was.
 */
export function recapOf(messages: LlmCompleteArgs['messages']): string {
  const said = messages.filter(({ role, content }) => role !== 'tool' && content.trim() !== '')

  if (said.length === 0) {
    return ''
  }

  const lines = said.map(({ role, content }) => {
    const text = content.trim().slice(0, RECAP_MESSAGE_MAX)

    return role === 'system' ? text : `${role === 'user' ? 'The person' : 'You'}: ${text}`
  })

  const opening =
    Math.max(
      0,
      said.findLastIndex(({ role }) => role === 'system'),
    ) + 1

  const first = lines.slice(0, opening)
  const kept: string[] = []
  let left = RECAP_MAX - first.join('').length

  for (const line of lines.slice(opening).toReversed()) {
    left -= line.length

    if (left < 0) {
      kept.unshift('(Some of what was said is left out here.)')
      break
    }

    kept.unshift(line)
  }

  return [
    'What was said in this session so far, oldest first. The work it led to is in the worktree. Go on from here.',
    ...first,
    ...kept,
  ]
    .join('\n\n')
    .replaceAll('</shuttle_recap>', '')
}

/**
 * Turns of this isolate still following a run, by conversation. A person who interrupts a run and
 * sends a message ends the turn's model call at once, and Looms makes the next call while the old
 * turn is still stopping its run. The new turn waits for that, so it starts a run with the new
 * message instead of rejoining the one being stopped.
 */
const following = new Map<string, { readonly signal?: AbortSignal; readonly over: Promise<void> }>()

/** The most a turn waits for an interrupted turn of its conversation to stop. */
const INTERRUPTED_WAIT_MS = 20_000

/** Waits for `done`, or `ms` at most. A real timer: polling's `sleep` may be stubbed in tests. */
async function waitAtMost(done: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined

  try {
    await Promise.race([
      done,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

export interface VendorToolCall {
  readonly id: string
  readonly name: string
  readonly arguments: Record<string, string>
}

/** Shapes a vendor tool like one of Shuttle's own so the session view renders it the same way. */
export function vendorToolCall(
  tool: { id: string; kind: BridgeToolKind; title: string },
  cwd = '',
): VendorToolCall {
  if (tool.kind === 'command') {
    return { id: tool.id, name: 'bash', arguments: { command: tool.title } }
  }

  if (tool.kind === 'file_change') {
    // Agents report absolute paths. Inside the session's worktree the prefix is only noise.
    const path = cwd === '' ? tool.title : tool.title.replaceAll(`${cwd.replace(/\/$/, '')}/`, '')

    return { id: tool.id, name: 'edit_file', arguments: { path } }
  }

  if (tool.kind === 'web_search') {
    return { id: tool.id, name: 'web_search', arguments: { query: tool.title } }
  }

  return { id: tool.id, name: tool.title, arguments: {} }
}

function sameFiles(
  left: Readonly<Record<string, string>> | undefined,
  right: Readonly<Record<string, string>>,
): boolean {
  const keys = Object.keys(right)

  return (
    Object.keys(left ?? {}).length === keys.length &&
    keys.every((key) => left?.[key] === right[key])
  )
}

export async function runVendorTurn(
  deps: VendorTurnDeps,
  args: LlmCompleteArgs,
): Promise<AgentTurnResult> {
  const { harness, sandbox, storage } = deps
  const info = vendorHarnessInfo(harness)
  const sleep = deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)))

  // Each Looms agent keeps its own vendor conversation: the lead's work must not share a
  // context with, say, the aside answering a side question.
  // A vendor conversation lives in the home directory of the person who ran it. In a session
  // that moves between people's sandboxes, each person's turns continue their own.
  const billedTo = present(deps.billedTo)

  const whose =
    deps.signInStaysInSandbox === true && billedTo !== undefined ? `:for:${billedTo}` : ''

  let conversationKey = deps.member
    ? `shuttle:vendor:${harness}${whose}:member`
    : `shuttle:vendor:${harness}${whose}:${await shortHash(args.instructions)}`

  let conversation = (await storage.get<VendorConversation>(conversationKey)) ?? {}
  const owner = deps.member?.threadId

  // The member's conversation is in use by another task (the lead ran two at once). An
  // agent cannot take two prompts in one conversation, so this task gets one of its own. A turn
  // whose process is gone was abandoned, and its conversation is free again.
  if (deps.member && conversation.pending && conversation.pending.owner !== owner) {
    const { state } = await sandbox.agentRunState(conversation.pending.runKey)

    if (state === 'exited' || state === 'missing') {
      conversation = resumable(conversation)
    } else {
      conversationKey = `shuttle:vendor:${harness}${whose}:thread:${owner}`
      conversation = (await storage.get<VendorConversation>(conversationKey)) ?? {}
    }
  }

  // A turn of this conversation that was interrupted may still be stopping its run. Wait for it,
  // then go on from what it left: its run is over, and this turn starts one of its own.
  const followKey = `${deps.runId}\n${conversationKey}`
  const before = following.get(followKey)

  if (before !== undefined && before.signal?.aborted === true) {
    await waitAtMost(before.over, INTERRUPTED_WAIT_MS)
    conversation = (await storage.get<VendorConversation>(conversationKey)) ?? {}
  }

  const save = async (next: VendorConversation) => {
    conversation = next
    await storage.put(conversationKey, next)
  }

  // Only the agent running the session proposes pull requests, and only where the session has a
  // repository to open them on: then the lead has the tool this hands the proposal to.
  const canPropose =
    !deps.member && args.tools.some((tool) => tool.name === SHUTTLE_PROPOSE_PULL_REQUEST)

  // Shuttle ran the pull request the agent proposed, and the person approved, published or
  // discarded it. The next one it proposed follows. With none left that is the end of this turn:
  // the agent hears how it went next time. A message that came while it worked is the exception:
  // Looms counts it as answered by this turn, so the agent reads it now, with how it went. A turn
  // that began to and was cut short has its run already, and rejoins it.
  const settled = conversation.pending === undefined ? proposalToolResult(args) : null

  if (settled !== null) {
    const outcome = describeProposalOutcome(settled.result)

    const proposals = (conversation.proposals ?? []).filter(
      (proposal) => proposal.id !== settled.proposalId,
    )

    const next = canPropose ? proposals[0] : undefined

    const told = {
      ...withoutProposals(conversation),
      // Once, however often this is asked again: an agent that could not start is told later.
      notes: [...new Set([...(conversation.notes ?? []), outcome.forAgent])],
    }

    await save(next === undefined ? told : { ...told, proposals, raisedProposal: next.id })

    const waiting = next === undefined && (await unreadUserText(args, told)).text.trim()

    if (waiting === false || waiting === '') {
      return withProposal(
        {
          message: { role: 'assistant', content: outcome.forPerson },
          usage: { input: 0, output: 0 },
        },
        next,
      )
    }
  }

  const inspects = deps.browser !== false
  const previewBrowser = resolvePreviewBrowserSetting(deps.previewBrowser)
  // The agent asks through a gate on the session's log, which only a turn that can write to it
  // raises.
  const asks = deps.signalRun !== undefined
  // A page the agent opens, and the plan it writes, are recorded on the session's log too.
  const previews = deps.signalRun !== undefined

  // Only an agent that holds the plan tool writes the plan, as only one that holds the pull
  // request tool proposes: an agent answering beside the work, or one handed a task, does not.
  const plans =
    deps.signalRun !== undefined &&
    deps.plan !== undefined &&
    !deps.member &&
    args.tools.some((tool) => tool.name === SHUTTLE_UPDATE_PLAN)

  const stored = await deps.credentials.get(harness)
  const ownSandbox = deps.signInStaysInSandbox === true

  // A sandbox that is not the person's own is shared, and several people's turns can run in it
  // at once. Each turn of an agent that signs in with files runs in a home directory of its own:
  // its sign-in is placed there, read back from there, and removed with it when the turn ends.
  const signsInWithFiles = info.credentialFiles.length > 0
  const ownHome = !ownSandbox && signsInWithFiles
  const seeded = ownHome && Object.keys(stored?.files ?? {}).length > 0

  // With no sign-in of its own, a turn in a shared sandbox stops before the agent starts: the
  // agent would only find an empty home and be refused by its vendor.
  if (!ownSandbox && conversation.pending === undefined && signsInWithFiles && stored === null) {
    return notConnected(info.label)
  }

  if (ownSandbox && conversation.pending === undefined) {
    // The work never falls back to someone else's sign-in. The person it is for has to connect.
    // On a machine, the sign-in is a file there and is never recorded, so only the file counts.
    if (stored === null && deps.onMachine !== true) {
      return notConnected(info.label)
    }

    // Connected somewhere, but not where this turn runs. Starting the agent would only end in
    // the vendor refusing it for want of a sign-in.
    if (deps.signInPresent && !(await deps.signInPresent().catch(() => true))) {
      return {
        message: {
          role: 'assistant',
          content:
            deps.onMachine === true
              ? `${info.label} is not signed in on this machine, where this session runs. Sign in from the message box, or move the session to the cloud, then send the message again.`
              : `${info.label} is not signed in in the cloud, where this session runs. Sign in from the message box, or move the session to your machine, then send the message again.`,
        },
        usage: { input: 0, output: 0 },
      }
    }
  }

  let pending = conversation.pending
  /** The run whose home of its own goes when the turn is over. */
  let homeOf = ownHome ? pending?.runKey : undefined
  let done: Extract<BridgeEvent, { type: 'turn_done' }> | undefined
  /** The agent's run was followed to its end, or stopped. */
  let ended = false
  /** The agent could not be started, after its sign-in may have been placed. */
  let startFailed = false
  /** The run this turn follows, where the session's messages and answers find it. */
  let live: LiveRunHandle | undefined
  const { promise: over, resolve: markOver } = Promise.withResolvers<void>()

  following.set(followKey, { signal: args.signal, over })

  try {
    if (!pending) {
      const unread = await unreadUserText(args, conversation)

      // Everything new was taken while the agent worked, so it has answered it already. Looms
      // does not wake the agent for messages its turn reported delivered; this is for a turn whose
      // result was lost, as when the Durable Object restarted as the run ended.
      if (unread.text.trim() === '' && (conversation.deliveredMidRun ?? []).length > 0) {
        ended = true
        await save({ ...conversation, deliveredMidRun: [] })

        return { message: { role: 'assistant', content: '' }, usage: { input: 0, output: 0 } }
      }

      const runKey = runKeyPrefix(deps.runId) + (deps.newRunKey?.() ?? crypto.randomUUID())

      // Recorded before the agent starts, so a restart mid-turn rejoins this run and never
      // starts a second agent on the same prompt.
      pending = { runKey, offset: 0, owner: present(owner), startedAt: Date.now() }
      // Shuttle's notes go out with this prompt, once.
      const prompt = withNotes(conversation.notes, unread.text)
      const shared = present(deps.shareInstructions)
      const declared = present(deps.agentInstructions)
      const placed = deps.skills ?? []
      const loadsPlugins = harness === 'claude-code'
      const skills = present(skillsInstructions(placed, { loaded: loadsPlugins }))
      const through = unread.through ?? present(conversation.promptedThrough)

      const prompted: Writable<VendorConversation> = {
        ...withoutNotes(withoutProposals(conversation)),
        pending,
        deliveredMidRun: [],
        unheard: beforePrompt(conversation, unread.since),
      }

      // A person wrote before the agent's other proposals had their turn. They still stand.
      const unraised = (conversation.proposals ?? []).filter(
        (proposal) => proposal.id !== conversation.raisedProposal,
      )

      if (unraised.length > 0) {
        prompted.proposals = unraised
      }

      if (through !== undefined) {
        prompted.promptedThrough = through
      }

      await save(prompted)

      const request: Writable<BridgeTurnRequest> = {
        harness,
        prompt,
        cwd: deps.cwd,
        instructions: [
          ...(declared === undefined ? [] : [declared]),
          SANDBOX_INSTRUCTIONS,
          previews ? OPEN_PREVIEW_INSTRUCTIONS : PORT_INSTRUCTIONS,
          ...(canPropose ? [PULL_REQUEST_INSTRUCTIONS] : []),
          ...(inspects ? [BROWSER_INSTRUCTIONS] : []),
          ...(previewBrowser.enabled ? [PREVIEW_BROWSER_INSTRUCTIONS] : []),
          ...(asks ? [ASK_USER_INSTRUCTIONS] : []),
          ...(plans ? [UPDATE_PLAN_INSTRUCTIONS] : []),
          ...(info.midRunSteer ? [MID_RUN_MESSAGES_INSTRUCTIONS] : []),
          ...(shared === undefined ? [] : [shared]),
          ...(skills === undefined ? [] : [skills]),
        ].join('\n'),
      }

      const model = present(deps.choice?.model)
      const effort = present(deps.choice?.effort)
      const vendorThreadId = present(conversation.vendorThreadId)

      if (canPropose || inspects || previewBrowser.enabled || asks || previews) {
        const tools: Writable<NonNullable<BridgeTurnRequest['shuttleTools']>> = {
          proposePullRequest: canPropose,
          browser: inspects,
        }

        if (previewBrowser.enabled) {
          tools.browsePreview = true

          request.previewBrowser =
            previewBrowser.policy === undefined
              ? {
                  session: browserSessionKey(deps.runId, args.run.threadId),
                  screenshotDir: browserScreenshotDir(deps.runId),
                }
              : {
                  session: browserSessionKey(deps.runId, args.run.threadId),
                  screenshotDir: browserScreenshotDir(deps.runId),
                  policy: previewBrowser.policy,
                }
        }

        if (asks) {
          tools.askUser = true
        }

        if (plans) {
          tools.updatePlan = true
        }

        if (previews) {
          tools.openPreview = true
          // A file the agent opens as a page is named from here.
          request.worktree = worktreeRoot(deps.runId)
        }

        request.shuttleTools = tools
      }

      if (loadsPlugins && placed.length > 0) {
        request.plugins = skillBundles(deps.runId, placed).map((bundle) => bundle.path)
      }

      if (model !== undefined) {
        request.model = model
      }

      if (effort !== undefined) {
        request.effort = effort
      }

      if (vendorThreadId !== undefined) {
        request.vendorThreadId = vendorThreadId
      }

      if (unread.before !== '') {
        request.recap = unread.before
      }

      const started = { runKey, mode: 'turn' as const, request }
      const sessionValues = (await deps.environmentValues?.()) ?? {}
      const processEnv = { ...sessionValues, ...stored?.env }

      const withEnv =
        Object.keys(processEnv).length === 0 ? started : { ...started, env: processEnv }

      // Kept for the session and the person paying: an agent can neither go on with a conversation
      // held on someone else's sign-in, nor read one from another session in the sandbox.
      const conversations = await shortHash(`${deps.runId}\n${billedTo ?? ''}`)
      const run = ownHome ? { ...withEnv, ownHome: true, conversations } : withEnv

      homeOf = ownHome ? runKey : undefined

      // Homes that runs which died without a word left behind, a restart included, go first.
      if (ownHome) {
        await sandbox.sweepAgentHomes().catch(() => {})
      }

      try {
        await sandbox.startAgentRun(
          seeded && stored?.files !== undefined ? { ...run, files: stored.files } : run,
        )
      } catch (cause) {
        startFailed = true
        throw cause
      }
    }

    const { runKey } = pending
    const followed = pending
    let offset = pending.offset
    const signal = args.signal
    const threadId = getTurnThread(signal)
    /** The messages the agent took while it worked, in order. */
    const delivered: string[] = []
    let questions = [...(followed.questions ?? [])]

    // The session's messages for this thread reach the run while this turn follows it.
    if (threadId !== undefined) {
      live = registerLiveVendorRun(deps.runId, threadId, {
        runKey,
        midRunSteer: info.midRunSteer,
        since: followed.startedAt ?? Date.now(),
        steer: async (steer) => (await sandbox.sendAgentSteer(runKey, steer)).written,
      })
    }

    /**
     * Hands the agent the answers people have given to its questions since the last look. One that
     * could not be left in the sandbox is tried again at the next.
     */
    const passOnAnswers = async () => {
      for (const questionId of questions) {
        const answer = await readAskAnswer(storage, questionId)

        const left =
          answer !== undefined &&
          (await sandbox.sendAskAnswer(runKey, questionId, answer).then(
            () => true,
            () => false,
          ))

        if (left) {
          questions = questions.filter((open) => open !== questionId)
          await save({ ...conversation, pending: { ...followed, offset, questions } })
          await forgetAskAnswer(storage, questionId)
        }
      }
    }

    /** Raises the gate that asks the person the agent's questions, on the session's log. */
    const ask = async (questionId: string, asked: readonly BridgeQuestion[]): Promise<boolean> => {
      const input = AskUserInput.safeParse({ questions: asked })

      if (deps.signalRun === undefined || threadId === undefined || !input.success) {
        return false
      }

      const gate = askUserGate(input.data)

      // The gate is the one Shuttle's own agents raise; only its id is the vendor agent's.
      const payload = { approvalId: vendorAskApprovalId(questionId), ...gate }

      return deps
        .signalRun([{ type: 'approval.requested', payload, threadId }])
        .then(() => true)
        .catch(() => false)
    }

    /**
     * Closes the gates of questions nobody answered before the run ended: the agent no longer
     * waits on them, so an answer would reach no one.
     */
    const closeQuestions = async () => {
      const open: string[] = []

      for (const questionId of questions) {
        // One answered as the run ended is decided already.
        if ((await readAskAnswer(storage, questionId)) === undefined) {
          open.push(questionId)
        }

        await forgetAskAnswer(storage, questionId)
      }

      if (deps.signalRun === undefined || threadId === undefined || open.length === 0) {
        return
      }

      await deps
        .signalRun(
          open.map((questionId) => ({
            type: 'approval.timed_out',
            payload: { approvalId: vendorAskApprovalId(questionId) },
            threadId,
          })),
        )
        .catch(() => {})
    }

    /**
     * Tells the session that the agent read a message, at once rather than when the turn ends:
     * the message box shows it read, and the session refuses to withdraw it from then on.
     */
    const markRead = async (messageId: string) => {
      await deps
        .signalRun?.([
          shuttleModule.input(
            'steer.delivered',
            { messageId },
            { idempotencyKey: `shuttle-steer-delivered:${messageId}` },
          ),
        ])
        .catch(() => {})
    }

    /**
     * Writes the plan the agent sent and records it on the session's log at once, so whoever
     * follows the session sees it while the agent works. The agent's call is answered with the
     * plan as it was recorded, the host's steps it left out put back, or with why it was
     * refused: its own list is checked by its tool, and the plan it would leave is checked here.
     */
    const writePlan = async (plan: BridgePlan) => {
      if (deps.plan === undefined || deps.signalRun === undefined || !plans) {
        return
      }

      const written = await deps.plan.write({ source: 'agent', items: plan.items })

      const answer: BridgePlanAnswer = written.ok
        ? { kind: 'recorded', items: written.record.items }
        : { kind: 'refused', reason: written.problem }

      // An agent whose run has gone is not waiting for it.
      await sandbox.sendPlanAnswer(runKey, plan.id, answer).catch(() => {})

      if (!written.ok) {
        return
      }

      await deps
        .signalRun([
          reportPlan(planUpdate(written.record, { source: 'agent', by: threadId ?? harness })),
        ])
        .catch(() => {})
    }

    /** Records a page the agent opened, once for each call of its tool. */
    const openPreview = async (preview: BridgePreview) => {
      const { target } = preview

      // The agent's tool names a file from the worktree's root. One that is not is dropped.
      if (
        !('port' in target) &&
        worktreeFilePath(deps.runId, `${worktreeRoot(deps.runId)}/${target.file}`) !== target.file
      ) {
        return
      }

      await deps
        .signalRun?.([reportPreview({ key: preview.id, by: threadId ?? harness, target })])
        .catch(() => {})
    }

    const thinking = signal ? getThinkingObserver(signal) : undefined
    const steps = signal ? getStepObserver(signal) : undefined
    /**
     * The agent's latest message, not yet shown as a step. A turn usually has several: each is
     * recorded as its own step once something follows it, and the last becomes the turn's reply.
     */
    let heldMessage: string | undefined
    let thinkingStartedAt: number | undefined
    let usage = { input: 0, output: 0 }
    let quietReads = 0
    let stopRequestedAt: number | undefined
    let announced = false

    thinking?.reset()

    /** Says which agent is working before its first step, so the session can name it. */
    const announce = async (model?: string) => {
      if (!announced) {
        announced = true

        await steps?.onStep({
          type: 'started',
          harness,
          label: info.label,
          model: present(model),
          billedTo,
        })
      }
    }

    const step = async (next: VendorStep) => {
      await announce()
      await steps?.onStep(next)
    }

    const releaseHeldMessage = async () => {
      if (heldMessage !== undefined) {
        const text = heldMessage

        heldMessage = undefined
        await step({ type: 'message', text })
      }
    }

    const handle = async (event: BridgeEvent) => {
      if (conversation.unheard !== undefined && showsPromptTaken(event)) {
        await save(withoutUnheard(conversation))
      }

      switch (event.type) {
        case 'thread': {
          await save({ ...conversation, vendorThreadId: event.vendorThreadId })
          await announce(event.model)
          break
        }

        case 'text_delta': {
          await releaseHeldMessage()
          await args.onTextDelta?.(event.delta)
          break
        }

        case 'thought_delta': {
          await releaseHeldMessage()
          thinkingStartedAt ??= Date.now()
          thinking?.onDelta(event.delta)
          await args.onThinkingDelta?.(event.delta)
          break
        }

        case 'thought': {
          await releaseHeldMessage()

          await step({
            type: 'thought',
            text: event.text,
            durationMs:
              thinkingStartedAt === undefined
                ? undefined
                : Math.max(0, Date.now() - thinkingStartedAt),
          })

          thinkingStartedAt = undefined
          break
        }

        case 'message': {
          await releaseHeldMessage()
          heldMessage = event.text
          break
        }

        case 'tool_started': {
          await releaseHeldMessage()
          await step({ type: 'tool_started', toolCall: vendorToolCall(event, deps.cwd) })
          break
        }

        case 'tool_finished': {
          await step({
            type: 'tool_finished',
            toolCallId: event.id,
            result: event.output ?? '',
            // The output stays the result. The error only says how it ended.
            error:
              event.status === 'completed'
                ? undefined
                : event.exitCode === undefined
                  ? event.status
                  : `exit code ${event.exitCode}`,
          })

          break
        }

        case 'usage': {
          usage = { input: event.input, output: event.output }
          break
        }

        case 'steer_delivered': {
          delivered.push(event.messageId)

          await save({
            ...conversation,
            deliveredMidRun: [...(conversation.deliveredMidRun ?? []), event.messageId],
          })

          await markRead(event.messageId)
          break
        }

        // The message waits: Looms keeps it for the thread's next turn, which prompts with it.
        case 'steer_held':
          break

        // The agent waits on the person's answer, which the session's gate collects.
        case 'user_question': {
          if (await ask(event.id, event.questions)) {
            questions = [...questions, event.id]
            await save({ ...conversation, pending: { ...followed, offset, questions } })
          } else {
            await sandbox
              .sendAskAnswer(runKey, event.id, {
                kind: 'cancelled',
                reason: 'nobody can be asked in this session',
              })
              .catch(() => {})
          }

          break
        }

        // The agent is waiting on an answer from a browser that has the page open.
        case 'browser_query': {
          await steps?.onStep({
            type: 'browser_query',
            runKey,
            requestId: event.id,
            query: event.query,
          })

          break
        }

        case 'plan_updated': {
          await writePlan(event)
          break
        }

        case 'preview_opened': {
          await openPreview(event)
          break
        }

        case 'pr_proposed': {
          const { type: _type, seq: _seq, at: _at, ...proposed } = event

          // Kept with the conversation, so a turn that rejoins its run still has it.
          await save({
            ...conversation,
            proposals: [
              ...(conversation.proposals ?? []).filter((other) => other.repo !== proposed.repo),
              proposed,
            ],
          })

          break
        }

        case 'turn_done': {
          done = event
          delivered.push(...(event.deliveredMessageIds ?? []))
          break
        }

        case 'login_prompt':
        case 'login_done':
          break
      }
    }

    while (!done) {
      if (signal?.aborted === true && stopRequestedAt === undefined) {
        stopRequestedAt = Date.now()
        await sandbox.stopAgentRun(runKey)
      }

      await passOnAnswers()

      const page = await sandbox.readAgentEvents(runKey, offset)

      for (const event of page.events) {
        await handle(event)
      }

      if (page.offset !== offset) {
        offset = page.offset
        quietReads = 0
        await save({ ...conversation, pending: { ...followed, offset, questions } })
        continue
      }

      if (stopRequestedAt !== undefined && Date.now() - stopRequestedAt > STOP_WAIT_MS) {
        break
      }

      const { state } = await sandbox.agentRunState(runKey)

      quietReads = state === 'exited' || state === 'missing' ? quietReads + 1 : 0

      if (quietReads >= DEAD_READS) {
        done = {
          type: 'turn_done',
          status: 'failed',
          text: '',
          error: `the ${info.label} agent stopped without finishing`,
          seq: 0,
          at: Date.now(),
        }

        break
      }

      await sleep(POLL_MS)
    }

    live?.release()
    await closeQuestions()

    // A turn that failed or was stopped proposes nothing.
    const proposals =
      canPropose && done?.status !== 'failed' && signal?.aborted !== true
        ? (conversation.proposals ?? [])
        : []

    const proposal = proposals[0]

    const kept = resumable(conversation)

    await save(proposal === undefined ? kept : { ...kept, proposals, raisedProposal: proposal.id })

    ended = true

    // Agents refresh their sign-in while they work. Keep the newest copy, or the next container
    // would start from a stale one. It is read from this run's own home, where only this turn's
    // sign-in has ever been.
    if (seeded && deps.credentials.keepsSignIn !== false) {
      try {
        const { files } = await sandbox.collectAgentFiles(storedSignInFiles(info), runKey)

        if (Object.keys(files).length > 0 && !sameFiles(stored?.files, files)) {
          await deps.credentials.put(harness, { ...stored, files })
        }
      } catch {
        // Saving the refreshed sign-in is best effort; the turn's result still stands.
      }
    }

    if (signal?.aborted === true) {
      // What the agent had already said still belongs in the history of a stopped turn.
      await releaseHeldMessage()
      throw new Error('Aborted')
    }

    await announce()

    // Shown as a share_file call, so the session renders a vendor agent's files like a worker's.
    try {
      for (const { path, result } of (await deps.collectShared?.()) ?? []) {
        const id = `share_${crypto.randomUUID()}`

        await step({
          type: 'tool_started',
          toolCall: { id, name: SHARE_FILE_TOOL, arguments: { path } },
        })

        await step({
          type: 'tool_finished',
          toolCallId: id,
          result: JSON.stringify(result.ok ? { ok: true, path, asset: result.asset } : result),
          error: result.ok ? undefined : result.error,
        })
      }
    } catch {
      // Showing files is best effort; the turn's result still stands.
    }

    const text = present(heldMessage?.trim()) ?? present(done?.text.trim()) ?? ''

    if (done?.status === 'failed') {
      const reason = done.error ?? 'unknown error'

      const hint = /401|unauthorized|not logged in|login|authenticat/i.test(reason)
        ? ` Connect ${info.label} under Connections, then send your message again.`
        : ''

      const failure = `${info.label} could not finish this turn: ${reason}.${hint}`

      return withDeliveredMessages(
        {
          message: {
            role: 'assistant',
            content: text === '' ? failure : `${text}\n\n${failure}`,
          },
          usage,
        },
        delivered,
      )
    }

    const content = text === '' ? `${info.label} finished without a message.` : text

    return withDeliveredMessages(
      withProposal({ message: { role: 'assistant', content }, usage }, proposal),
      delivered,
    )
  } finally {
    live?.release()

    // The turn is over when its run was followed to the end, could not start, or was asked to
    // stop. A read that failed part way is not: the agent keeps working, and the call Looms
    // retries rejoins it, its home included, through the conversation's pending run.
    const turnOver = ended || startFailed || args.signal?.aborted === true

    if (turnOver && !ended) {
      if (pending !== undefined && done === undefined) {
        await sandbox.stopAgentRun(pending.runKey).catch(() => {})
      }

      // Nothing is left to rejoin, so no one waits on it.
      await save(resumable(conversation)).catch(() => {})
    }

    // A shared sandbox keeps no one's sign-in once their turn is over.
    if (turnOver && homeOf !== undefined) {
      await sandbox.removeAgentHome(homeOf).catch(() => {})
    }

    markOver()

    if (following.get(followKey)?.over === over) {
      following.delete(followKey)
    }
  }
}

/**
 * What a conversation keeps when its turn is over: the agent's thread, and what it has heard of
 * the session's messages.
 */
function resumable(conversation: VendorConversation): VendorConversation {
  const vendorThreadId = present(conversation.vendorThreadId)

  const {
    notes,
    promptedThrough,
    deliveredMidRun = [],
  } = conversation.unheard ?? {
    promptedThrough: present(conversation.promptedThrough),
    deliveredMidRun: conversation.deliveredMidRun,
  }

  const kept: Writable<VendorConversation> = {}

  if (vendorThreadId !== undefined) {
    kept.vendorThreadId = vendorThreadId
  }

  if (promptedThrough !== undefined) {
    kept.promptedThrough = promptedThrough
  }

  if (notes !== undefined) {
    kept.notes = notes
  }

  if (deliveredMidRun.length > 0) {
    kept.deliveredMidRun = deliveredMidRun
  }

  return kept
}

/**
 * What a conversation goes back to when the prompt about to be sent never reaches the agent.
 * `since` is the last message before that prompt, which an agent new to the session has no record
 * of: what another agent answered before it is not its to answer again.
 */
function beforePrompt(
  conversation: VendorConversation,
  since: string,
): NonNullable<VendorConversation['unheard']> {
  const before: Writable<NonNullable<VendorConversation['unheard']>> = { promptedThrough: since }

  if (conversation.deliveredMidRun !== undefined) {
    before.deliveredMidRun = conversation.deliveredMidRun
  }

  if (conversation.notes !== undefined) {
    before.notes = conversation.notes
  }

  return before
}

/** Whether an event could only follow the agent reading its prompt. */
function showsPromptTaken(event: BridgeEvent): boolean {
  switch (event.type) {
    case 'thread':
    case 'usage':
    case 'steer_held':
    case 'login_prompt':
    case 'login_done':
      return false
    case 'turn_done':
      return event.status === 'completed'
    case 'text_delta':
    case 'thought_delta':
    case 'thought':
    case 'message':
    case 'tool_started':
    case 'tool_finished':
    case 'pr_proposed':
    case 'browser_query':
    case 'steer_delivered':
    case 'user_question':
    case 'plan_updated':
    case 'preview_opened':
      return true
  }
}

function withoutUnheard(conversation: VendorConversation): VendorConversation {
  const { unheard: _unheard, ...rest } = conversation

  return rest
}

function withoutNotes(conversation: VendorConversation): VendorConversation {
  const { notes: _notes, ...rest } = conversation

  return rest
}

function withoutProposals(conversation: VendorConversation): VendorConversation {
  const { proposals: _proposals, raisedProposal: _raised, ...rest } = conversation

  return rest
}

const PROPOSAL_CALL_PREFIX = 'vendor_pr_'

/**
 * Hands Looms the agent's proposal as the lead's own call, so the person gets the same publish
 * card a Shuttle agent's proposal makes, and Shuttle publishes it the same way.
 */
function withProposal(
  result: AgentTurnResult,
  proposal: BridgePullProposal | undefined,
): AgentTurnResult {
  if (proposal === undefined) {
    return result
  }

  const base = { title: proposal.title, body: proposal.body, draft: proposal.draft }
  const repo = present(proposal.repo)

  const toolCalls = [
    {
      id: `${PROPOSAL_CALL_PREFIX}${proposal.id}`,
      name: SHUTTLE_PROPOSE_PULL_REQUEST,
      arguments: repo === undefined ? base : { ...base, repo },
    },
  ]

  return { ...result, message: { ...result.message, toolCalls }, toolCalls }
}

/** Puts what Shuttle has to tell the agent ahead of the person's words. */
export function withNotes(notes: readonly string[] | undefined, prompt: string): string {
  if (!notes || notes.length === 0) {
    return prompt
  }

  const told = notes.map((note) => `- ${note}`).join('\n')

  return `<shuttle_update>\n${told}\n</shuttle_update>\n\n${prompt}`
}

/**
 * The result of the pull request this agent proposed, when the conversation ends with it: Looms
 * calls the model again with the tool's result. Null for any other turn.
 */
export function proposalToolResult(
  args: Pick<LlmCompleteArgs, 'messages'>,
): { readonly proposalId: string; readonly result: string } | null {
  const last = args.messages.at(-1)

  if (last?.role !== 'tool' || last.toolCallId === undefined || last.toolCallId === '') {
    return null
  }

  const call = args.messages
    .findLast(
      (message) =>
        message.role === 'assistant' &&
        message.toolCalls !== undefined &&
        message.toolCalls.length > 0,
    )
    ?.toolCalls?.find((entry) => entry.id === last.toolCallId)

  return call?.name === SHUTTLE_PROPOSE_PULL_REQUEST && call.id.startsWith(PROPOSAL_CALL_PREFIX)
    ? { proposalId: call.id.slice(PROPOSAL_CALL_PREFIX.length), result: last.content }
    : null
}

export interface ProposalOutcome {
  readonly forPerson: string
  readonly forAgent: string
}

/** What a proposal's result says. A part that is missing or the wrong type counts as absent. */
const ProposalResultSchema = z.object({
  pulls: z
    .array(
      z.object({
        fullName: z.string().optional().catch(undefined),
        number: z.number().optional().catch(undefined),
        url: z.string().catch(''),
        outcome: z.string().optional().catch(undefined),
      }),
    )
    .catch([]),
  /** What was published, layer by layer: a branch where the repository has no pull requests. */
  layers: z
    .array(
      z.object({
        branch: z.string().catch(''),
        remoteSha: z.string().catch(''),
        /** Absent for a layer this publish did not touch. */
        outcome: z.string().optional().catch(undefined),
        review: z.object({ kind: z.string() }).nullish().catch(undefined),
      }),
    )
    .catch([]),
  repoLabel: z.string().catch(''),
  error: z.string().catch(''),
  message: z.string().catch(''),
})

const NO_PROPOSAL_RESULT = { pulls: [], layers: [], repoLabel: '', error: '', message: '' }

/** What became of a proposed pull request, for the person and for the agent. */
export function describeProposalOutcome(result: string): ProposalOutcome {
  const value = readProposalResult(result)

  const pulls = value.pulls.filter((pull) => pull.url !== '')

  if (pulls.length > 0) {
    const list = pulls
      .map((pull) => {
        const verb =
          pull.outcome === 'updated'
            ? 'Updated'
            : pull.outcome === 'unchanged'
              ? 'No change to'
              : 'Opened'

        return `${verb} ${pull.fullName}#${pull.number}: ${pull.url}`
      })
      .join('\n')

    return {
      forPerson: list,
      forAgent: `The pull request you proposed was published. ${list.replaceAll('\n', '; ')}`,
    }
  }

  const branches = value.layers.filter(
    (layer) =>
      layer.review?.kind === 'branch' && layer.outcome !== undefined && layer.branch !== '',
  )

  if (branches.length > 0) {
    const repository = value.repoLabel === '' ? '' : ` of ${value.repoLabel}`

    const list = branches
      .map(({ branch, remoteSha, outcome }) => {
        const verb =
          outcome === 'updated' ? 'Updated' : outcome === 'unchanged' ? 'No change to' : 'Published'

        const at = remoteSha === '' ? '' : ` at ${remoteSha.slice(0, 7)}`

        return `${verb} the branch \`${branch}\`${repository}${at}.`
      })
      .join('\n')

    return {
      forPerson: list,
      forAgent: `The change you proposed was published for review. ${list.replaceAll('\n', ' ')}`,
    }
  }

  if (value.error !== '') {
    return {
      forPerson: `The pull request could not be published: ${value.error}`,
      forAgent: `Publishing the pull request you proposed failed: ${value.error}. Fix the cause if it is in the code, then propose it again.`,
    }
  }

  if (value.message !== '' || /discard/i.test(result)) {
    return {
      forPerson: 'The pull request was discarded. Nothing was published.',
      forAgent: 'The user discarded the pull request you proposed; nothing was published.',
    }
  }

  // Data is for the agent to read, not for the person.
  const said = isJson(result) ? '' : result.trim().slice(0, 500)

  return {
    forPerson: said === '' ? 'The pull request proposal ended.' : said,
    forAgent: `Your pull request proposal ended: ${result.trim().slice(0, 500)}`,
  }
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

function readProposalResult(result: string): z.infer<typeof ProposalResultSchema> {
  try {
    return ProposalResultSchema.catch(NO_PROPOSAL_RESULT).parse(JSON.parse(result))
  } catch {
    // Not JSON: say what it says.
    return NO_PROPOSAL_RESULT
  }
}

/** What a turn says instead of running when the person it is for has not connected the agent. */
function notConnected(label: string): AgentTurnResult {
  return {
    message: {
      role: 'assistant',
      content: `${label} is not connected for the person this work is for. They can connect it on the Connections page, then send the message again.`,
    },
    usage: { input: 0, output: 0 },
  }
}
