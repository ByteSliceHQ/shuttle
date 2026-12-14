import type { AgentDefinition } from '@swirls/looms/agent'

import type { ShuttleAgent } from './agent'
import type { TeamRun } from './toolbox'
import type { AgentTraits, AgentTraitsOf } from './traits'

/**
 * How a message someone sends reaches the team. `intake` labels each message first: a question
 * goes to `answers`, which replies beside the work without interrupting it, and everything else
 * goes to the lead or to the member it concerns.
 */
export interface IntakeRouter {
  readonly kind: 'intake'
  /** The agent that answers a question about the session. */
  readonly answers: ShuttleAgent
}

/**
 * `direct` sends every message to the lead as the person wrote it, and the lead decides what it
 * is: a question, a correction or new work. Nothing labels a message first. A message arrives
 * without interrupting the lead's turn and waits for the lead while none is running; "stop"
 * still stops the work at once, and a message the person addressed to an agent, or marked as a
 * kind themselves, goes where they said.
 */
export interface DirectRouter {
  readonly kind: 'direct'
  /**
   * An agent that answers a message the person marked as a question, beside the work, so the
   * answer does not wait for the lead's turn. Left out: such a message goes to the lead too.
   */
  readonly aside?: ShuttleAgent
}

export type TeamRouter = IntakeRouter | DirectRouter

/** The agent that answers a question beside the work, or null where the lead takes them all. */
export function answersOf(team: Pick<ShuttleTeam, 'router'>): ShuttleAgent | null {
  return team.router.kind === 'intake' ? team.router.answers : (team.router.aside ?? null)
}

/** A session's agents: who leads it, who the lead can hand work to, and how messages arrive. */
export interface ShuttleTeam {
  /** What a session is pinned to. */
  readonly name: string
  /** What people see it called. */
  readonly label: string
  /** The agent every session on this team starts, and restarts when it ends. */
  readonly lead: ShuttleAgent
  /** The agents the lead can hand work to. */
  readonly members: readonly ShuttleAgent[]
  readonly router: TeamRouter
}

export interface TeamDeclaration {
  readonly name: string
  /** Left out: its name. */
  readonly label?: string
  readonly lead: ShuttleAgent
  /** Left out: none, and the lead does all the work itself. */
  readonly members?: readonly ShuttleAgent[]
  readonly messages: TeamRouter
}

/**
 * Every agent a team declares: its lead, its members, the one that answers questions when it has
 * one, and the helper of a lead that recruits.
 */
export function teamAgents(team: ShuttleTeam): ShuttleAgent[] {
  const answers = answersOf(team)
  const named = [team.lead, ...team.members, ...(answers === null ? [] : [answers])]

  return [...named, ...(team.lead.helper === null ? [] : [team.lead.helper])]
}

/** Declares a team a host can offer (`ShuttleHost.teams`). */
export function defineTeam(declaration: TeamDeclaration): ShuttleTeam {
  const { name, lead } = declaration
  const members = declaration.members ?? []

  if (name.trim() === '') {
    throw new Error('A team needs a name')
  }

  const team: ShuttleTeam = {
    name,
    label: declaration.label ?? name,
    lead,
    members,
    router: declaration.messages,
  }

  const declared = new Map<string, ShuttleAgent>()

  for (const agent of teamAgents(team)) {
    const earlier = declared.get(agent.name)

    if (earlier !== undefined && earlier !== agent) {
      throw new Error(`Team "${name}" declares two different agents named "${agent.name}"`)
    }

    declared.set(agent.name, agent)
  }

  if (members.includes(lead)) {
    throw new Error(`Team "${name}" lists its lead, "${lead.name}", as a member too`)
  }

  const recruiting = members.find((member) => member.helper !== null)

  // A lead's help is one step from it: a helper cannot recruit, and neither can a member.
  if (recruiting !== undefined) {
    throw new Error(
      `Team "${name}" lists "${recruiting.name}", which recruits, as a member: only a lead recruits`,
    )
  }

  const answers = answersOf(team)

  // Whoever answers a question ends with its answer, so nothing would be left to read what a
  // helper of its own reported.
  if (answers !== null && answers.helper !== null) {
    throw new Error(
      `Team "${name}" answers questions with "${answers.name}", which recruits: only a lead recruits`,
    )
  }

  return team
}

/** The teams a host offers, and which of them a session is on when it does not say. */
export interface SessionTeams {
  readonly offered: readonly ShuttleTeam[]
  /** The name of the team a session starts on. */
  readonly defaultTeam: string
  /** The name of the team a session that reviews a pull request is on. */
  readonly reviewTeam: string
}

/** Names Shuttle's own definitions go by, which no team's agent may take. */
const RESERVED = ['reflector', 'intake']

/** Every agent the teams declare, once each. Two different agents under one name are refused. */
export function declaredAgents(teams: readonly ShuttleTeam[]): ShuttleAgent[] {
  const declared = new Map<string, ShuttleAgent>()
  const seen = new Set<string>()

  for (const team of teams) {
    if (seen.has(team.name)) {
      throw new Error(`Two teams are named "${team.name}"`)
    }

    seen.add(team.name)

    for (const agent of teamAgents(team)) {
      const earlier = declared.get(agent.name)

      if (RESERVED.includes(agent.name)) {
        throw new Error(`Team "${team.name}" names an agent "${agent.name}", which Shuttle uses`)
      }

      if (earlier !== undefined && earlier !== agent) {
        throw new Error(
          `Two different agents are named "${agent.name}". Teams that share an agent must share its declaration`,
        )
      }

      declared.set(agent.name, agent)
    }
  }

  return [...declared.values()]
}

/**
 * The members each recruiting lead can hand work to. An agent has one definition for a run, so
 * one that recruits and leads two teams must lead the same members in both.
 */
function matesOfLeads(teams: readonly ShuttleTeam[]): Map<string, readonly ShuttleAgent[]> {
  const mates = new Map<string, readonly ShuttleAgent[]>()

  for (const team of teams) {
    const { lead, members } = team
    const earlier = mates.get(lead.name)

    if (lead.helper === null) {
      continue
    }

    if (
      earlier !== undefined &&
      (earlier.length !== members.length || members.some((member) => !earlier.includes(member)))
    ) {
      throw new Error(
        `"${lead.name}" recruits and leads two teams with different members. Give each team a lead of its own`,
      )
    }

    mates.set(lead.name, members)
  }

  return mates
}

/** The Looms definition of every agent the teams declare, for one run. */
export function teamDefinitions(teams: readonly ShuttleTeam[], run: TeamRun): AgentDefinition[] {
  const mates = matesOfLeads(teams)

  return declaredAgents(teams).map((agent) => agent.define(run, mates.get(agent.name)))
}

/** The team a session is on: the one it names when the host offers it, else the default. */
export function teamNamed(teams: SessionTeams, name: string | null | undefined): ShuttleTeam {
  const wanted = name ?? teams.defaultTeam

  const team =
    teams.offered.find((offered) => offered.name === wanted) ??
    teams.offered.find((offered) => offered.name === teams.defaultTeam)

  if (team === undefined) {
    throw new Error(`No team is named "${teams.defaultTeam}"`)
  }

  return team
}

/**
 * The names of a team's working members: the agents whose threads the session follows, steers
 * with a change to the brief and stops. The lead is tracked on its own, and the agent that
 * answers questions is too. Only members on Shuttle's own loop, and the helpers the lead
 * recruits: a vendor agent keeps its own conversation, and a steer it did not ask for would
 * start another turn of it.
 */
export function workingMembers(team: ShuttleTeam): string[] {
  const members = team.members.filter((member) => member.harness === 'shuttle')

  return [...members, ...(team.lead.helper === null ? [] : [team.lead.helper])].map(
    (agent) => agent.name,
  )
}

/**
 * What the session's permissions hold each declared agent to. A team's lead is never held to the
 * limit on model turns for one handed-over task: nothing was handed to it.
 */
export function traitsOfTeams(teams: readonly ShuttleTeam[]): AgentTraitsOf {
  const leads = new Set(teams.map((team) => team.lead.name))

  const traits = new Map<string, AgentTraits>(
    declaredAgents(teams).map((agent) => [
      agent.name,
      {
        readOnly: agent.readOnly,
        turnLimited: agent.turnLimited && !leads.has(agent.name),
        instructsVendor: agent.instructsVendor,
      },
    ]),
  )

  return (agent) => traits.get(agent) ?? null
}
