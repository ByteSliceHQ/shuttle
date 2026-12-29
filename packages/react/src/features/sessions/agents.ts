import {
  Bot,
  Compass,
  Hammer,
  MessageCircleQuestion,
  Orbit,
  Sparkles,
  Workflow,
  type LucideIcon,
} from 'lucide-react'

import type { AgentTeam, HarnessId, TeamAgent, TeamAgentRole } from '@shuttle/api'
import type { ThreadNode } from '@swirls/looms/core'

export interface AgentRole {
  readonly label: string
  readonly icon: LucideIcon
  /** Tailwind text color class; backgrounds derive from `currentColor`. */
  readonly tone: string
  readonly blurb: string
}

const roles = {
  coding: {
    label: 'Session',
    icon: Orbit,
    tone: 'text-brand',
    blurb: 'Root mailbox that routes every interjection.',
  },
  worker: {
    label: 'Worker',
    icon: Hammer,
    tone: 'text-route-idea',
    blurb: 'Edits code inside the sandbox.',
  },
  // Vendor agents a session's lead hands work to.
  codex: {
    label: 'Codex',
    icon: Bot,
    tone: 'text-route-idea',
    blurb: 'Codex on your subscription, taking tasks from the lead.',
  },
  'claude-code': {
    label: 'Claude Code',
    icon: Bot,
    tone: 'text-route-question',
    blurb: 'Claude Code on your subscription, taking tasks from the lead.',
  },
  cursor: {
    label: 'Cursor',
    icon: Bot,
    tone: 'text-route-idea',
    blurb: 'Cursor on your subscription, taking tasks from the lead.',
  },
  antigravity: {
    label: 'Antigravity',
    icon: Bot,
    tone: 'text-route-constraint',
    blurb: 'Antigravity on your Google subscription, taking tasks from the lead.',
  },
  reflector: {
    label: 'Reflector',
    icon: Sparkles,
    tone: 'text-route-constraint',
    blurb: 'Mines the event history for lessons.',
  },
} satisfies Record<string, AgentRole>

function isRoleName(name: string): name is keyof typeof roles {
  return Object.hasOwn(roles, name)
}

const fallbackRole: AgentRole = {
  label: 'Thread',
  icon: Workflow,
  tone: 'text-muted-foreground',
  blurb: 'Looms thread.',
}

/**
 * How a host draws one of its agents: an icon and a colour of its own. What it leaves out is
 * what Shuttle draws an agent of that kind with.
 */
export interface AgentLook {
  readonly icon?: LucideIcon
  /** Tailwind text color class; backgrounds derive from `currentColor`. */
  readonly tone?: string
}

/** A host's looks for its agents, by the name each was declared with. */
export type AgentLooks = Readonly<Record<string, AgentLook>>

/** How an agent is drawn when neither the host nor Shuttle's own table says, by what it is. */
const looksByRole = {
  lead: { icon: Compass, tone: 'text-route-task' },
  reviewer: { icon: Compass, tone: 'text-route-task' },
  member: { icon: Hammer, tone: 'text-route-idea' },
  helper: { icon: Hammer, tone: 'text-route-idea' },
  aside: { icon: MessageCircleQuestion, tone: 'text-route-question' },
} satisfies Record<TeamAgentRole, Required<AgentLook>>

/** The threads Shuttle runs itself in a session, whatever its team. */
const SHUTTLE_DEFINITIONS = new Set(['reflector'])

/** The agent of a team that a thread runs as. */
export function teamAgent(
  team: AgentTeam | null | undefined,
  definitionName: string | undefined,
): TeamAgent | undefined {
  return definitionName === undefined
    ? undefined
    : team?.agents.find((agent) => agent.name === definitionName)
}

/**
 * Whether a thread is one of the session's own housekeeping agents: the reflector, and whoever
 * answers a question beside the work.
 */
export function isSystemAgent(
  definitionName: string | undefined,
  team?: AgentTeam | null,
): boolean {
  if (definitionName === undefined) {
    return false
  }

  if (SHUTTLE_DEFINITIONS.has(definitionName)) {
    return true
  }

  return teamAgent(team, definitionName)?.role === 'aside'
}

/** The look Shuttle's own table gives a name, when it knows it. */
function ownLook(definitionName: string): AgentRole | undefined {
  return isRoleName(definitionName) ? roles[definitionName] : undefined
}

/**
 * How a thread is shown, from the definition it runs: as the session's team declares that
 * agent, drawn as the host says (`looks`), else as Shuttle's own table draws that name, else
 * by what it is on the team. A name neither the team nor the table knows is a plain thread.
 */
export function agentRole(
  definitionName: string | undefined,
  team?: AgentTeam | null,
  looks: AgentLooks = {},
): AgentRole {
  if (definitionName === undefined) {
    return fallbackRole
  }

  const agent = teamAgent(team, definitionName)
  const own = ownLook(definitionName)
  const look = looks[definitionName]

  if (agent === undefined) {
    const known = own ?? fallbackRole

    return look === undefined
      ? known
      : { ...known, icon: look.icon ?? known.icon, tone: look.tone ?? known.tone }
  }

  const drawn =
    agent.harness === 'shuttle' ? looksByRole[agent.role] : { ...looksByRole.member, icon: Bot }

  return {
    label: agent.label,
    icon: look?.icon ?? own?.icon ?? drawn.icon,
    tone: look?.tone ?? own?.tone ?? drawn.tone,
    blurb: agent.description !== '' ? agent.description : (own?.blurb ?? fallbackRole.blurb),
  }
}

/**
 * The session's threads with each agent the session started for another put under the agent
 * that asked for it. The session starts such an agent itself, so the run's own tree has it
 * beside its recruiter; `recruiters` says, by the agent's thread, whose it is.
 */
export function nestRecruits(
  root: ThreadNode | null,
  recruiters: Readonly<Record<string, string>>,
): ThreadNode | null {
  if (root === null) {
    return null
  }

  const beside = new Set(root.children.map((child) => child.threadId))

  // Only one whose recruiter is there to be put under, and never one under itself.
  const recruiterOf = (node: ThreadNode): string | undefined => {
    const recruiter = recruiters[node.threadId]

    return recruiter !== undefined && recruiter !== node.threadId && beside.has(recruiter)
      ? recruiter
      : undefined
  }

  if (!root.children.some((child) => recruiterOf(child) !== undefined)) {
    return root
  }

  const children = root.children
    .filter((child) => recruiterOf(child) === undefined)
    .map((child) => {
      const recruited = root.children
        .filter((other) => recruiterOf(other) === child.threadId)
        .map((other) => ({ ...other, parentThreadId: child.threadId }))

      return recruited.length === 0
        ? child
        : { ...child, children: [...child.children, ...recruited] }
    })

  return { ...root, children }
}

export interface AgentIdentity {
  readonly threadId: string
  readonly definitionName: string
  readonly label: string
  readonly role: AgentRole
  /** True for one of the session's own housekeeping agents. Absent: decided by its name. */
  readonly system?: boolean
}

/**
 * Repeated definitions get ordinal suffixes ("Worker 2") in tree order. With the session's
 * `team`, each thread is named and drawn as the team declares its agent.
 */
export function agentIdentities(
  root: ThreadNode | null,
  team?: AgentTeam | null,
  looks: AgentLooks = {},
): ReadonlyMap<string, AgentIdentity> {
  const identities = new Map<string, AgentIdentity>()
  const seen = new Map<string, number>()

  function visit(node: ThreadNode) {
    const role = agentRole(node.definitionName, team, looks)
    const count = (seen.get(node.definitionName) ?? 0) + 1
    seen.set(node.definitionName, count)

    const known =
      teamAgent(team, node.definitionName) !== undefined ||
      ownLook(node.definitionName) !== undefined

    const base = known ? role.label : node.definitionName === '' ? 'thread' : node.definitionName

    identities.set(node.threadId, {
      threadId: node.threadId,
      definitionName: node.definitionName,
      label: count > 1 ? `${base} ${count}` : base,
      role,
      system: isSystemAgent(node.definitionName, team),
    })

    for (const child of node.children) {
      visit(child)
    }
  }

  if (root !== null) {
    visit(root)
  }

  return identities
}

const HARNESS_LABELS = {
  codex: 'Codex',
  'claude-code': 'Claude Code',
  cursor: 'Cursor',
  antigravity: 'Antigravity',
} satisfies Readonly<Record<string, string>>

function isHarnessName(name: string): name is keyof typeof HARNESS_LABELS {
  return Object.hasOwn(HARNESS_LABELS, name)
}

/** What a person calls the agent a harness runs: its product's name, or an ACP agent's own. */
export function harnessName(harness: HarnessId): string {
  if (harness === 'shuttle') {
    return 'Shuttle'
  }

  return isHarnessName(harness) ? HARNESS_LABELS[harness] : harness.slice('acp:'.length)
}

/** Whether a thread's turns run on the session's vendor agent: the lead of the session's team. */
function runsOnSessionHarness(definitionName: string, team: AgentTeam | null | undefined): boolean {
  return teamAgent(team, definitionName)?.role === 'lead'
}

function renamed(
  identity: AgentIdentity,
  label: string,
  model?: string,
  whose = 'your',
): AgentIdentity {
  return {
    ...identity,
    label,
    role: {
      ...identity.role,
      label,
      blurb:
        model !== undefined && model !== ''
          ? `${label} on ${whose} subscription, running ${model}.`
          : `${label} on ${whose} subscription.`,
    },
  }
}

/** What the log says of the vendor agent that ran a turn. */
interface RanVendor {
  readonly label: string
  readonly model?: string
  readonly billedTo?: string
}

/** The identity of a thread for the work a vendor agent did on it. */
function renamedFor(
  identity: AgentIdentity,
  agent: RanVendor,
  whose?: (userId: string) => string,
): AgentIdentity {
  return renamed(
    identity,
    agent.label,
    agent.model,
    agent.billedTo !== undefined && agent.billedTo !== '' && whose !== undefined
      ? whose(agent.billedTo)
      : undefined,
  )
}

/**
 * Renames threads that a vendor agent runs. A Codex or Claude Code session is still driven
 * through the thread of its team's lead, but it is that agent doing the work, so it carries its
 * name.
 *
 * `vendorAgents` records what actually ran each thread. Before a thread's first step there is no
 * record yet, and on Shuttle's own loop there is none to go by, so `sessionHarness`, the agent the
 * session is set to, names it then.
 */
export function withVendorAgents(
  identities: ReadonlyMap<string, AgentIdentity>,
  vendorAgents: Readonly<Record<string, RanVendor | null>>,
  sessionHarness?: string,
  /** Says whose subscription a turn ran on, such as "your" or "Alice's". */
  whose?: (userId: string) => string,
  /** The session's team, whose lead the session's own agent runs. */
  team?: AgentTeam | null,
): ReadonlyMap<string, AgentIdentity> {
  const pendingLabel =
    sessionHarness !== undefined && isHarnessName(sessionHarness)
      ? HARNESS_LABELS[sessionHarness]
      : undefined

  if (Object.keys(vendorAgents).length === 0 && pendingLabel === undefined) {
    return identities
  }

  const next = new Map<string, AgentIdentity>()

  for (const [threadId, identity] of identities) {
    const agent = vendorAgents[threadId]

    if (agent !== undefined && agent !== null) {
      next.set(threadId, renamedFor(identity, agent, whose))
    } else if (pendingLabel !== undefined && runsOnSessionHarness(identity.definitionName, team)) {
      next.set(threadId, renamed(identity, pendingLabel))
    } else {
      next.set(threadId, identity)
    }
  }

  return next
}

/** A piece of an agent's work, as far as it says what ran it. */
export interface AgentWork {
  /** What ran it, for work the log has: a vendor agent, or null for Shuttle's own loop. */
  readonly ranBy?: RanVendor | null | undefined
  /** The turn it belongs to, for work still going on. */
  readonly turn?: number
}

export interface SessionIdentities {
  /** Each thread as it stands: by the agent that ran it last. */
  readonly current: ReadonlyMap<string, AgentIdentity>
  /**
   * Who did a piece of a thread's work, and with no work given, who the thread is now. A session
   * can be switched to another agent, whose turns are then on the same thread, so work goes by the
   * agent that ran it.
   */
  readonly of: (threadId: string, work?: AgentWork) => AgentIdentity | undefined
}

/** The session's agents, from how their team declares them (`agentIdentities`) and what ran them. */
export function sessionIdentities(
  declared: ReadonlyMap<string, AgentIdentity>,
  vendorAgents: Readonly<Record<string, (RanVendor & { readonly turn: number }) | null>>,
  sessionHarness?: string,
  whose?: (userId: string) => string,
  team?: AgentTeam | null,
): SessionIdentities {
  const current = withVendorAgents(declared, vendorAgents, sessionHarness, whose, team)
  // A turn that has only begun is run by the agent the session is set to, whatever ran the last.
  const starting = withVendorAgents(declared, {}, sessionHarness, whose, team)

  return {
    current,
    of: (threadId, work) => {
      const own = declared.get(threadId)

      if (own === undefined || work === undefined) {
        return current.get(threadId)
      }

      if (work.ranBy !== undefined) {
        return work.ranBy === null ? own : renamedFor(own, work.ranBy, whose)
      }

      const last = vendorAgents[threadId]

      return work.turn !== undefined && last?.turn !== work.turn
        ? starting.get(threadId)
        : current.get(threadId)
    },
  }
}
