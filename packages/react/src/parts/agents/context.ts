import { createContext, useContext } from 'react'

import type { AgentIdentity } from '../../features/sessions/agents'
import type { ThreadActivityTone } from '../../features/sessions/session-activity'

/** One of the session's agents as a row of the list: who it is, where it stands and what it does. */
export interface AgentItem extends AgentIdentity {
  /** What sort of thread it runs in: `agent`, or `shuttle-session` for the session's own. */
  readonly kind: string
  /** How deep it is, from 1 for the session's own thread. */
  readonly level: number
  readonly activity: ThreadActivityTone
  /** Whether its timeline is the one that is open, or its events the ones that show. */
  readonly selected: boolean
  /** Whether there are agents under it, which `Agents.Toggle` folds away. */
  readonly expandable: boolean
  readonly expanded: boolean
  /** Whether it can be stopped: it has not ended, and the session is not only being watched. */
  readonly stoppable: boolean
}

/** The agents that keep the session's house: who answers beside the work, and who learns from it. */
export interface SystemAgents {
  /** They and what is under them, whether or not the group is open. */
  readonly agents: readonly AgentItem[]
  /** How many there are, not counting what is under them. */
  readonly count: number
  /** Whether they show. They do while one of them is selected, whatever the reader said. */
  readonly open: boolean
  readonly setOpen: (open: boolean) => void
}

export interface AgentsValue {
  /** The agents that show, in the tree's order: those under a folded one are left out. */
  readonly agents: readonly AgentItem[]
  readonly system: SystemAgents
  /** How many agents the session has, folded away or not. */
  readonly count: number
  /** The agent that is selected. Undefined for the session as a whole. */
  readonly selectedThreadId: string | undefined
  /** Opens an agent's timeline, and its events where those show. Undefined is the whole session's. */
  readonly pick: (threadId: string | undefined) => void
  /** Folds away what is under an agent, or brings it back. */
  readonly toggle: (threadId: string) => void
}

/** The agent of a row, with the means to stop it. */
export interface AgentValue extends AgentItem {
  /** Stops it and everything under it. */
  readonly stop: () => void
  readonly stopping: boolean
  /** Why it could not be stopped. */
  readonly stopError: string | undefined
}

export const AgentsContext = createContext<AgentsValue | null>(null)

/**
 * What the parts of a row do. It stays the same while the session goes on, so a row is drawn again
 * only for its own agent.
 */
export interface AgentActions extends Pick<AgentsValue, 'pick' | 'toggle'> {
  readonly runId: string
}

export const AgentActionsContext = createContext<AgentActions | null>(null)

export const AgentContext = createContext<AgentValue | null>(null)

function inside<Value>(value: Value | null, root: string): Value {
  if (value === null) {
    throw new Error(`Agents parts must be used inside <${root}>`)
  }

  return value
}

/** The agents of the nearest `Agents.Root`, which part is folded away and which one is selected. */
export function useAgents(): AgentsValue {
  return inside(useContext(AgentsContext), 'Agents.Root')
}

export function useAgentActions(): AgentActions {
  return inside(useContext(AgentActionsContext), 'Agents.Root')
}

/** The agent of the nearest `Agents.Row`, for a part of the host's own. */
export function useAgent(): AgentValue {
  return inside(useContext(AgentContext), 'Agents.Row')
}
