import { Predicate } from 'effect'
import { z } from 'zod'

import { AgentMode } from '@shuttle/api'
import type { PreviewBrowserPolicy } from '@shuttle/sandbox/bridge/browser/protocol'
import { defineAgent, type AgentDefinition } from '@swirls/looms/agent'

import { AttachmentInputSchema } from '../agents/attachment-input'
import { vendorModel, type VendorMemberHarness } from '../agents/vendor-member'
import { isVendorHarness } from '../harness'
import { readAgentPolicy, taskMode } from '../session/agent-policy'
import { narrowToMode, teamTool, toolsOf, type TeamToolEntry } from './grant'
import { shuttleInstructions, type ShuttleInstructions } from './instructions'
import { helperDefinition, helperName, offeredRecruits, recruitTools } from './recruit'
import { createToolbox, type ShuttleToolbox, type TeamRun } from './toolbox'
import type { AgentTraits } from './traits'

/** What runs an agent's turns: Shuttle's own loop, or a vendor agent in the session's sandbox. */
export type AgentHarness = 'shuttle' | VendorMemberHarness

/**
 * An agent as a team declares it: what people see of it, what the session's permissions hold it
 * to, and how its Looms definition is built for one run. Made with `defineShuttleAgent`.
 */
export interface ShuttleAgent extends AgentTraits {
  /** The definition's name: what it is spawned by, and how a message is addressed to it. */
  readonly name: string
  /** What people see it called. */
  readonly label: string
  readonly description: string
  /** What runs its turns: Shuttle's own loop, or a vendor agent in the sandbox. */
  readonly harness: AgentHarness
  /**
   * Whether it stays open for the next message after it replies. Null for an agent declared
   * from a ready Looms definition, which says so itself.
   */
  readonly conversational: boolean | null
  /**
   * The helper it recruits, one task at a time: an agent of its own name with `-helper` after
   * it. Null for an agent that was not declared to recruit.
   */
  readonly helper: ShuttleAgent | null
  /**
   * Its Looms definition for one run. `mates` are the members of the team it leads: an agent
   * that recruits can hand each of them work.
   */
  define(run: TeamRun, mates?: readonly ShuttleAgent[]): AgentDefinition
}

interface Declared {
  readonly name: string
  /** What people see it called. Left out: its name. */
  readonly label?: string
  readonly description?: string
  /**
   * True for an agent that only ever reads: it keeps no tool that writes, and it is refused on a
   * vendor agent. Left out: false.
   */
  readonly readOnly?: boolean
  /**
   * Whether the session's limit on model turns for one handed-over task applies to it. A team's
   * lead is never limited. Left out: true.
   */
  readonly turnLimited?: boolean
  /**
   * Enables Shuttle's unattended headless preview browser (`browse_preview`) when this agent runs
   * on a vendor harness, optionally restricting loopback ports. Native agents opt in by including
   * `shuttle.previewBrowser` in `tools`.
   */
  readonly previewBrowser?: boolean | PreviewBrowserPolicy
}

/** What an agent's instructions are written from. */
export interface AgentInstructionsSource {
  /** Shuttle's standing instructions, to include instead of copying. */
  readonly shuttle: ShuttleInstructions
  /**
   * Whether the session has a repository to publish to, which is when an agent holds the pull
   * request tools. Say what is true of this session, not what would be true of another: a model
   * told both has to work out which one it is in, and acts on the wrong one.
   */
  readonly publishes: boolean
}

/** What an agent's tools are picked from. */
export interface AgentToolsSource {
  /** Shuttle's own tools for this run. */
  readonly shuttle: ShuttleToolbox
}

/** An agent on Shuttle's own loop, or on a vendor agent, declared by what it is told and holds. */
export interface DeclaredAgent extends Declared {
  /**
   * What runs its turns. Left out: Shuttle's own loop. A vendor agent (`claude-code`, `codex`,
   * …) plans and runs tools of its own, so it is declared with no tools and never as read-only.
   */
  readonly harness?: AgentHarness
  /**
   * True for an agent that stays open for the next message: a team's lead. False for one that
   * finishes when it has answered the task it was handed: a member. Left out: false.
   */
  readonly conversational?: boolean
  /** Most model turns for one reply. Left out: 1000 for a conversational agent, 300 otherwise. */
  readonly maxTurns?: number
  /**
   * True for an agent that recruits its own help. It holds `recruit`, which has the session
   * start a helper with a fresh context for one task; as a team's lead it also holds one
   * `recruit_<member>` tool per member. The call answers at once and the helper works beside
   * the agent, which goes on reading what people say; the helper's report reaches it as a
   * message when the helper ends. A helper is told what the recruiter says it is for, holds
   * only tools its recruiter was declared with (never `ask_user` or the pull request tools), is
   * held to the session's permissions and cannot recruit. On Shuttle's own loop only. Left out:
   * false.
   */
  readonly recruit?: boolean
  /** Its instructions, as one text or as lines joined with a space. Empty lines are dropped. */
  readonly instructions: (source: AgentInstructionsSource) => string | readonly string[]
  /**
   * Its tools. The session's permissions are applied to them on every turn: in a plan or review,
   * or for a read-only agent, only tools that read are kept, and a host's own tool with no
   * `access` counts as one that writes. The pull request tools are kept only in a session that
   * has repositories to publish to.
   */
  readonly tools?: (
    source: AgentToolsSource,
  ) => readonly (TeamToolEntry | readonly TeamToolEntry[])[]
}

/**
 * An agent declared from a Looms definition a host (or Shuttle) already builds. The definition
 * applies the session's permissions to its own tools; `readOnly` and `turnLimited` here still
 * say what the engine holds it to.
 */
export interface WrappedAgent extends Declared {
  /** What the definition's `model` sends its turns to, when that is a vendor agent. */
  readonly harness?: AgentHarness
  readonly definition: (run: TeamRun) => AgentDefinition
}

/** What a declared agent on Shuttle's loop is handed: a task, and what came with it. */
const TaskInput = z.object({
  text: z.string(),
  mode: AgentMode.optional(),
  repos: z.array(z.string()).optional().describe('Full names of linked repositories'),
  attachments: z.array(AttachmentInputSchema).optional(),
  /**
   * The session's own thread, which starts the agents this one recruits. Only an agent the
   * session started itself is handed it.
   */
  sessionThreadId: z.string().optional(),
})

type TaskInput = z.infer<typeof TaskInput>

const COMPACT_AT = { inputTokens: 90_000 }

function linesOf(stated: string | readonly string[]): string {
  return (Predicate.isString(stated) ? [stated] : stated)
    .filter((line) => line.trim() !== '')
    .join(' ')
}

/** A session started before `repos` was part of an agent's input keeps the pull request tools. */
function hasRepos(input: { readonly repos?: readonly string[] }): boolean {
  return !Array.isArray(input.repos) || input.repos.length > 0
}

/** What a declared agent on Shuttle's loop is built from for one run. */
function declaredParts(declared: DeclaredAgent, run: TeamRun) {
  const shuttle = createToolbox(run)
  const standing = shuttleInstructions(run.env, run.runId)

  return {
    shuttle,
    standing,
    entries: (declared.tools?.({ shuttle }) ?? []).flat(),
  }
}

/** What a declared agent is told, which depends on whether its session can publish. */
function instructionsOf(declared: DeclaredAgent, standing: ShuttleInstructions) {
  return ({ input }: { readonly input: TaskInput }) =>
    linesOf(declared.instructions({ shuttle: standing, publishes: hasRepos(input) }))
}

function declaredHelper(declared: DeclaredAgent, label: string, run: TeamRun): AgentDefinition {
  const { shuttle, standing, entries } = declaredParts(declared, run)

  return helperDefinition(
    {
      recruiter: { name: declared.name, label, readOnly: declared.readOnly === true },
      entries,
      shuttle,
      standing,
      compactAt: COMPACT_AT,
    },
    run,
  )
}

function declaredDefinition(
  declared: DeclaredAgent,
  run: TeamRun,
  mates: readonly ShuttleAgent[],
): AgentDefinition {
  const harness = declared.harness ?? 'shuttle'
  const conversational = declared.conversational === true

  if (isVendorHarness(harness)) {
    return defineAgent({
      name: declared.name,
      description: declared.description,
      model: vendorModel(harness),
      conversational,
      maxTurns: declared.maxTurns ?? 3,
      input: TaskInput,
      instructions: instructionsOf(declared, shuttleInstructions(run.env, run.runId)),
      tools: [],
    })
  }

  const { shuttle, standing, entries } = declaredParts(declared, run)
  const readOnly = declared.readOnly === true
  const publishes = new Set(shuttle.pulls.map((entry) => entry.tool.name))

  return defineAgent({
    name: declared.name,
    description: declared.description,
    conversational,
    maxTurns: declared.maxTurns ?? (conversational ? 1000 : 300),
    compactAt: COMPACT_AT,
    input: TaskInput,
    instructions: instructionsOf(declared, standing),
    // The session's permissions can change between turns, and a task can narrow them.
    resolveTools: async ({ input }) => {
      const policy = await readAgentPolicy(run.storage)
      const mode = taskMode(policy, input.mode === undefined ? {} : { mode: input.mode })

      // With no repository linked there is nothing to publish to.
      const held = hasRepos(input)
        ? entries
        : entries.filter((entry) => !publishes.has(teamTool(entry).tool.name))

      // An agent recruits through the session that started it: its helpers are the session's to
      // start, so an agent nothing handed the session's thread holds no tool that recruits.
      const recruits =
        declared.recruit === true && input.sessionThreadId !== undefined
          ? recruitTools({ name: declared.name }, mates, input.sessionThreadId)
          : []

      return toolsOf(
        narrowToMode(
          [...held, ...(await offeredRecruits(recruits, run))],
          readOnly ? 'review' : mode,
        ),
      )
    },
  })
}

function isWrapped(input: DeclaredAgent | WrappedAgent): input is WrappedAgent {
  return 'definition' in input
}

/**
 * Declares an agent a team can name as its lead or as a member.
 *
 * A host's agent is declared by its instructions and tools, both written from what Shuttle
 * gives every agent (`shuttle`): its standing instructions and its own tools for the run.
 */
export function defineShuttleAgent(input: DeclaredAgent | WrappedAgent): ShuttleAgent {
  const { name } = input
  const harness = input.harness ?? 'shuttle'
  const readOnly = input.readOnly === true
  const label = input.label ?? name

  if (name.trim() === '') {
    throw new Error('An agent needs a name')
  }

  if (readOnly && isVendorHarness(harness)) {
    throw new Error(
      `Agent "${name}" cannot be read-only on ${harness}: a vendor agent runs tools of its own`,
    )
  }

  if (!isWrapped(input) && isVendorHarness(harness) && input.tools !== undefined) {
    throw new Error(
      `Agent "${name}" runs on ${harness}, which runs tools of its own: declare it with no tools`,
    )
  }

  if (!isWrapped(input) && isVendorHarness(harness) && input.recruit === true) {
    throw new Error(
      `Agent "${name}" runs on ${harness}, which runs tools of its own: it cannot recruit`,
    )
  }

  // One declaration per helper, so every team its recruiter is on shares it.
  const helper: ShuttleAgent | null =
    isWrapped(input) || input.recruit !== true
      ? null
      : {
          name: helperName(name),
          label: `${label} helper`,
          description: `Works one task ${label} hands it`,
          harness: 'shuttle',
          readOnly,
          turnLimited: true,
          instructsVendor: true,
          conversational: false,
          helper: null,
          define: (run) => declaredHelper(input, label, run),
        }

  return {
    name,
    label,
    description: input.description ?? '',
    harness,
    readOnly,
    turnLimited: input.turnLimited ?? true,
    instructsVendor: !isWrapped(input),
    previewBrowser: input.previewBrowser,
    conversational: isWrapped(input) ? null : input.conversational === true,
    helper,
    define: (run, mates = []) => {
      const definition = isWrapped(input)
        ? input.definition(run)
        : declaredDefinition(input, run, mates)

      if (definition.name !== name) {
        throw new Error(`Agent "${name}" was given a definition named "${definition.name}"`)
      }

      return definition
    },
  }
}
