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
  conductor: {
    label: 'Conductor',
    icon: Compass,
    tone: 'text-route-task',
    blurb: 'Plans the work and delegates to workers.',
  },
  worker: {
    label: 'Worker',
    icon: Hammer,
    tone: 'text-route-idea',
    blurb: 'Edits code inside the sandbox.',
  },
  // Vendor agents the conductor delegates to in a hybrid session.
  codex: {
    label: 'Codex',
    icon: Bot,
    tone: 'text-route-idea',
    blurb: 'Codex on your subscription, taking tasks from the conductor.',
  },
  'claude-code': {
    label: 'Claude Code',
    icon: Bot,
    tone: 'text-route-question',
    blurb: 'Claude Code on your subscription, taking tasks from the conductor.',
  },
  cursor: {
    label: 'Cursor',
    icon: Bot,
    tone: 'text-route-idea',
    blurb: 'Cursor on your subscription, taking tasks from the conductor.',
  },
  antigravity: {
    label: 'Antigravity',
    icon: Bot,
    tone: 'text-route-constraint',
    blurb: 'Antigravity on your Google subscription, taking tasks from the conductor.',
  },
  narrator: {
    label: 'Narrator',
    icon: MessageCircleQuestion,
    tone: 'text-route-question',
    blurb: 'Answers questions without interrupting the work.',
  },
  intake: {
    label: 'Intake',
    icon: Filter,
    tone: 'text-route-constraint',
    blurb: 'Classifies each message before routing.',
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

/** Agents that keep the session running rather than doing the work someone asked for. */
const SYSTEM_DEFINITIONS = new Set(['intake', 'narrator', 'reflector'])

/** Whether a thread is one of the session's own housekeeping agents. */
export function isSystemAgent(definitionName: string | undefined): boolean {
  return definitionName !== undefined && SYSTEM_DEFINITIONS.has(definitionName)
}

export function agentRole(definitionName: string | undefined): AgentRole {
  return definitionName !== undefined && isRoleName(definitionName)
    ? roles[definitionName]
    : fallbackRole
}

export interface AgentIdentity {
  readonly threadId: string
  readonly definitionName: string
  readonly label: string
  readonly role: AgentRole
}

/** Repeated definitions get ordinal suffixes ("Worker 2") in tree order. */
export function agentIdentities(root: ThreadNode | null): ReadonlyMap<string, AgentIdentity> {
  const identities = new Map<string, AgentIdentity>()
  const seen = new Map<string, number>()

  function visit(node: ThreadNode) {
    const role = agentRole(node.definitionName)
    const count = (seen.get(node.definitionName) ?? 0) + 1
    seen.set(node.definitionName, count)

    const base =
      role === fallbackRole
        ? node.definitionName === ''
          ? 'thread'
          : node.definitionName
        : role.label

    identities.set(node.threadId, {
      threadId: node.threadId,
      definitionName: node.definitionName,
      label: count > 1 ? `${base} ${count}` : base,
      role,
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

/** Thread definitions whose turns run on the session's vendor agent. */
const VENDOR_RUN_DEFINITIONS = new Set(['conductor'])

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
 * through Shuttle's conductor thread, but it is that agent doing the work, so it carries its name.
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
    } else if (pendingLabel !== undefined && VENDOR_RUN_DEFINITIONS.has(identity.definitionName)) {
      next.set(threadId, renamed(identity, pendingLabel))
    } else {
      next.set(threadId, identity)
    }
  }

  return next
}
