import { z } from 'zod'

import { AgentMode } from '@shuttle/api'
import { asEffectsTool, defineAgent, type AgentDefinition } from '@swirls/looms/agent'
import { emit, isJsonString, type JsonValue } from '@swirls/looms/core'

import { isVendorHarness, readPinnedHarness, type VendorHarnessId } from '../harness'
import { readAgentPolicy, taskMode } from '../session/agent-policy'
import type { JsonObjectBuilder } from '../session/json-object'
import { shuttleModule } from '../session/scope'
import { frameTask, onTeam } from '../team'
import type { ShuttleAgent } from './agent'
import {
  accessOf,
  narrowToMode,
  narrowToRecruiter,
  teamTool,
  toolsOf,
  type TeamTool,
  type TeamToolEntry,
} from './grant'
import type { ShuttleInstructions } from './instructions'
import type { ShuttleToolbox, TeamRun } from './toolbox'
import { sessionTeam } from './vendor-team'

/** The name of the helper an agent recruits. */
export function helperName(recruiter: string): string {
  return `${recruiter}-helper`
}

const MODE =
  'build (default) changes code. review inspects the current changes without editing and reports findings. plan produces an implementation plan without editing.'

/** What a recruiter says to start a helper. */
const RecruitInput = z.object({
  task: z
    .string()
    .describe(
      'The whole task, self-contained: the helper sees nothing of this conversation, so name the files, the goal and what to report back',
    ),
  purpose: z
    .string()
    .optional()
    .describe('What this helper is for, in a sentence or two. It becomes its instructions'),
  tools: z
    .array(z.string())
    .optional()
    .describe(
      'Names of your own tools the helper gets. Left out: every tool of yours a helper may hold',
    ),
  read_only: z
    .boolean()
    .optional()
    .describe(
      'True: the helper can read files and diffs and nothing else. It cannot run commands, so it cannot run tests, and it cannot change files. Use it for a second opinion on code. Leave it out for anything that needs the shell',
    ),
})

/** What a recruiter says to hand a task to a member of its team. */
const MemberTaskInput = z.object({
  task: z.string().describe('The whole task, self-contained, with the context it needs'),
  mode: AgentMode.optional().describe(MODE),
})

/** What a helper is started with. */
const HelperInput = z.object({
  text: z.string(),
  purpose: z.string().optional(),
  tools: z.array(z.string()).optional(),
  mode: AgentMode.optional(),
})

type HelperRequest = z.infer<typeof HelperInput>

/** What an agent is handed when the call that started it could not be read. */
function unread(input: JsonValue): JsonValue {
  return { text: isJsonString(input) ? input : JSON.stringify(input) }
}

/** A member's task as it reads it, framed for its mode. */
function memberInput(input: JsonValue): JsonValue {
  const asked = MemberTaskInput.safeParse(input)

  if (!asked.success) {
    return unread(input)
  }

  const { task, mode } = asked.data
  const handed: JsonObjectBuilder = { text: frameTask(task, mode) }

  if (mode !== undefined) {
    handed.mode = mode
  }

  return handed
}

/**
 * What a helper is started with: its task in its recruiter's words, and what was said of it. A
 * helper asked to only read is started as a review, which is what holds it to reading; its task
 * is not reworded, since its recruiter wrote the task for it.
 */
function helperInput(input: JsonValue): JsonValue {
  const asked = RecruitInput.safeParse(input)

  if (!asked.success) {
    return unread(input)
  }

  const { task, purpose, tools } = asked.data
  const mode = asked.data.read_only === true ? 'review' : undefined
  const handed: JsonObjectBuilder = { text: task }

  if (purpose !== undefined) {
    handed.purpose = purpose
  }

  if (tools !== undefined) {
    handed.tools = tools
  }

  if (mode !== undefined) {
    handed.mode = mode
  }

  return handed
}

/**
 * The tools of its recruiter a helper may hold at all: never the ones that ask a person or write
 * the session's plan, which are the recruiter's to use, nor the ones that publish.
 */
export function helperEntries(
  recruiter: readonly TeamToolEntry[],
  shuttle: ShuttleToolbox,
): TeamTool[] {
  const withheld = new Set(
    [shuttle.ask, shuttle.plan, ...shuttle.pulls].map((entry) => entry.tool.name),
  )

  return recruiter.map(teamTool).filter((entry) => !withheld.has(entry.tool.name))
}

/** What a helper was asked to hold of `entries`: the tools named, or all of them. */
function requestedOf(entries: readonly TeamTool[], names: readonly string[] | undefined) {
  return names === undefined || names.length === 0 ? entries : narrowToRecruiter(names, entries)
}

/** Shuttle's standing instructions for the tools a helper holds, and no others. */
function standingFor(
  held: readonly TeamTool[],
  shuttle: ShuttleToolbox,
  standing: ShuttleInstructions,
): string[] {
  const names = new Set(held.map((entry) => entry.tool.name))
  const writes = held.some((entry) => accessOf(entry) === 'write')

  return [
    standing.sandbox,
    names.has(shuttle.share.tool.name) ? standing.sharing : '',
    names.has(shuttle.shell.tool.name)
      ? names.has(shuttle.preview.tool.name)
        ? standing.openPreview
        : standing.previews
      : '',
    names.has(shuttle.browser.tool.name) ? standing.browser : '',
    names.has(shuttle.previewBrowser.tool.name) ? standing.previewBrowser : '',
    writes ? standing.uncommitted : '',
    standing.skills,
  ]
}

export interface HelperSource {
  /** The agent the helper works for. */
  readonly recruiter: Pick<ShuttleAgent, 'name' | 'label' | 'readOnly'>
  /** The tools the recruiter was declared with. */
  readonly entries: readonly TeamToolEntry[]
  readonly shuttle: ShuttleToolbox
  readonly standing: ShuttleInstructions
  readonly compactAt: { readonly inputTokens: number }
}

/**
 * The one definition every helper of an agent runs on. What a helper is told and holds comes
 * from what it was started with, so the same start always gives the same helper: its purpose
 * and Shuttle's standing instructions, and those of its recruiter's tools it was asked to hold,
 * under the session's permissions. It has no tool that recruits.
 */
export function helperDefinition(source: HelperSource, run: TeamRun): AgentDefinition {
  const { recruiter, shuttle, standing } = source
  const entries = helperEntries(source.entries, shuttle)

  return defineAgent({
    name: helperName(recruiter.name),
    description: `Works one task ${recruiter.label} hands it, in the shared session worktree`,
    conversational: false,
    maxTurns: 300,
    compactAt: source.compactAt,
    input: HelperInput,
    instructions: ({ input }: { readonly input: HelperRequest }) =>
      [
        `You are a helper ${recruiter.label} recruited for one task in a coding session.`,
        input.purpose === undefined || input.purpose.trim() === ''
          ? ''
          : `Your purpose: ${input.purpose.trim()}`,
        'You see only the task you were handed, none of the conversation it came from. Do that task and nothing beyond it, then reply with what you did or found: the files, what you ran and what it showed, and anything left open. Your reply is all your recruiter sees of your work, and people in the session do not read it.',
        input.mode === 'plan' || input.mode === 'review'
          ? 'You can read files and diffs and nothing else: you cannot run commands or change files.'
          : 'Others may be working in the same worktree: change only what your task covers.',
        'When the task needs a tool you do not hold, say which in your reply and stop there. Never write a tool call out as text.',
        ...standingFor(requestedOf(entries, input.tools), shuttle, standing),
      ]
        .filter((line) => line !== '')
        .join(' '),
    // The session's permissions can change between turns, and the task can narrow them.
    resolveTools: async ({ input }) => {
      const policy = await readAgentPolicy(run.storage)
      const mode = taskMode(policy, input.mode === undefined ? {} : { mode: input.mode })

      return toolsOf(
        narrowToMode(requestedOf(entries, input.tools), recruiter.readOnly ? 'review' : mode),
      )
    },
  })
}

/** A tool that recruits, and the vendor agent it hands work to when it is one. */
export interface RecruitTool extends TeamTool {
  readonly vendor: VendorHarnessId | null
}

/** `recruit_<member>`, with what a tool name cannot hold replaced. */
export function recruitToolName(member: string): string {
  return `recruit_${member.replaceAll(/[^A-Za-z0-9_]/g, '_')}`
}

/** How every report from an agent someone recruited begins, so the one who asked knows it. */
export const REPORT_OPENING = '[Report from'

/** What the session answers a recruiting call with once the agent has started. */
export function startedAnswer(childThreadId: string) {
  return {
    status: 'started' as const,
    thread: childThreadId,
    report: `It works beside you. Its report reaches you as a message that begins "${REPORT_OPENING}" when it ends, and wakes you if your turn is over.`,
  }
}

const ANSWERS_AT_ONCE = `The call answers at once, as soon as it has started, and does not wait for it: it works beside you. Its report reaches you later as a message that begins "${REPORT_OPENING}", and wakes you if your turn has ended. Until then carry on with work that does not depend on it, or end your turn. Do not poll for it and do not redo its task.`

/** The task of a call that hands one over, in the words of whoever made the call. */
const Handed = z.object({ task: z.string() })

function taskAsked(input: JsonValue): string {
  const handed = Handed.safeParse(input)

  return handed.success ? handed.data.task : ''
}

/**
 * A tool that asks the session to start an agent. It answers as soon as the session has, with
 * the thread the agent works in or with why it was refused: the agent's report comes later, as a
 * message, so whoever asked reads what people say in the meantime.
 */
function askingTool(asked: {
  readonly name: string
  readonly description: string
  readonly input: z.ZodType
  /** The name the agent to start is declared under. */
  readonly agent: string
  readonly mapInput: (input: JsonValue) => JsonValue
  readonly sessionThreadId: string
}) {
  return asEffectsTool({
    name: asked.name,
    description: asked.description,
    input: asked.input,
    // Addressed to the session's own thread, which takes it as it comes: a request is never
    // left for a wait to catch.
    effects: (input, ctx) => [
      emit({
        ...shuttleModule.input('helper.requested', {
          toolCallId: ctx.toolCallId,
          recruiter: ctx.threadId,
          agent: asked.agent,
          task: taskAsked(input),
          input: asked.mapInput(input),
        }),
        threadId: asked.sessionThreadId,
      }),
    ],
    waitOn: (ctx) => ({
      type: ['shuttle.agent.spawned', 'shuttle.helper.refused'],
      match: { toolCallId: ctx.toolCallId, recruiter: ctx.threadId },
    }),
  })
}

/**
 * The tools an agent recruits with: `recruit`, which starts a helper of its own, and one
 * `recruit_<member>` per member of the team it leads. Each asks the session, on the thread
 * `sessionThreadId`, to start the agent, and answers at once. Each counts as reading where the
 * agent it starts is held to the session's permissions itself; a vendor agent is not, so its
 * tool writes.
 */
export function recruitTools(
  recruiter: Pick<ShuttleAgent, 'name'>,
  mates: readonly ShuttleAgent[],
  sessionThreadId: string,
): RecruitTool[] {
  const own: RecruitTool = {
    tool: askingTool({
      name: 'recruit',
      description: `Starts a helper with a fresh context for one task. ${ANSWERS_AT_ONCE} The helper holds only tools of yours, cannot ask the person anything and cannot recruit. Use it for work that is independent of what you are doing or would flood your context, and for a second opinion from someone who has not seen your reasoning. Start several at once only for tasks that touch different files.`,
      input: RecruitInput,
      agent: helperName(recruiter.name),
      mapInput: helperInput,
      sessionThreadId,
    }),
    access: 'read',
    vendor: null,
  }

  const members = mates.map((member): RecruitTool => {
    const vendor = isVendorHarness(member.harness) ? member.harness : null

    return {
      tool: askingTool({
        name: recruitToolName(member.name),
        description: [
          `Hands a task to ${member.label}, a member of your team. ${ANSWERS_AT_ONCE}`,
          member.description,
          vendor === null
            ? ''
            : 'It is a full coding agent that plans and runs its own tools and remembers its earlier tasks in this session, so give it a goal and the context rather than step-by-step edits. It cannot take a plan or review task.',
        ]
          .filter((line) => line !== '')
          .join(' '),
        input: MemberTaskInput,
        agent: member.name,
        mapInput: memberInput,
        sessionThreadId,
      }),
      access: vendor === null ? 'read' : 'write',
      vendor,
    }
  })

  return [own, ...members]
}

/**
 * The recruiting tools offered this turn. None where the session's own turns run on a vendor
 * agent, which plans and runs tools of its own; and a vendor member only while it is on the
 * session's team and the person the session works for has connected it.
 */
export async function offeredRecruits(
  tools: readonly RecruitTool[],
  run: TeamRun,
): Promise<RecruitTool[]> {
  if (tools.length === 0) {
    return []
  }

  const harness = run.storage === undefined ? null : await readPinnedHarness(run.storage)

  if (harness !== null && isVendorHarness(harness)) {
    return []
  }

  if (tools.every((tool) => tool.vendor === null)) {
    return [...tools]
  }

  const team = await sessionTeam(run.env, run.runId, run.storage)

  return tools.filter((tool) => tool.vendor === null || onTeam(team, tool.vendor))
}
