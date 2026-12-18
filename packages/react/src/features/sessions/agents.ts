import {
  Bot,
  Compass,
  Filter,
  Hammer,
  MessageCircleQuestion,
  Orbit,
  Sparkles,
  Workflow,
  type LucideIcon,
} from 'lucide-react'

import type { AgentTeam, TeamAgent, TeamAgentRole } from '@shuttle/api'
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
  // Sessions from before hosts declared teams were led, answered and read by these.
  conductor: {
    label: 'Conductor',
    icon: Compass,
    tone: 'text-route-task',
    blurb: 'Planned the work and delegated to workers.',
  },
  narrator: {
    label: 'Narrator',
    icon: MessageCircleQuestion,
    tone: 'text-route-question',
    blurb: 'Answered questions without interrupting the work.',
  },
  intake: {
    label: 'Intake',
    icon: Filter,
    tone: 'text-route-constraint',
    blurb: 'Read each message before it was routed.',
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

/** The threads Shuttle runs itself in a session, whatever its team, or ran once: intake. */
const SHUTTLE_DEFINITIONS = new Set(['intake', 'reflector'])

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
 * answers a question beside the work. An agent its team does not name is one of a session from
 * before teams, where the narrator answered.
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

  const agent = teamAgent(team, definitionName)

  return agent === undefined ? definitionName === 'narrator' : agent.role === 'aside'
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

/** The agent that led a session from before teams. */
const CONDUCTOR = 'conductor'

/**
 * Whether a thread's turns run on the session's vendor agent: the lead of the session's team.
 * An agent its team does not name is one of a session from before teams, led by the conductor.
 */
function runsOnSessionHarness(definitionName: string, team: AgentTeam | null | undefined): boolean {
  const agent = teamAgent(team, definitionName)

  return agent === undefined ? definitionName === CONDUCTOR : agent.role === 'lead'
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

/**
 * Renames threads that a vendor agent runs. A Codex or Claude Code session is still driven
 * through the thread of its team's lead, but it is that agent doing the work, so it carries its
 * name.
 *
 * `vendorAgents` records what actually ran each thread. Before a thread's first step there is no
 * record yet, so `sessionHarness`, the agent the session is set to, names it in the meantime.
 */
export function withVendorAgents(
  identities: ReadonlyMap<string, AgentIdentity>,
  vendorAgents: Readonly<Record<string, { label: string; model?: string; billedTo?: string }>>,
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

    if (agent !== undefined) {
      next.set(
        threadId,
        renamed(
          identity,
          agent.label,
          agent.model,
          agent.billedTo !== undefined && agent.billedTo !== '' && whose !== undefined
            ? whose(agent.billedTo)
            : undefined,
        ),
      )
    } else if (pendingLabel !== undefined && runsOnSessionHarness(identity.definitionName, team)) {
      next.set(threadId, renamed(identity, pendingLabel))
    } else {
      next.set(threadId, identity)
    }
  }

  return next
}
