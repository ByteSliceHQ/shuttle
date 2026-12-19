import type { AgentTeam, OfferedTeams, TeamAgent, TeamAgentRole } from '@shuttle/api'

import { takesMessagesMidRun } from '../vendor/harnesses'
import type { ShuttleAgent } from './agent'
import { teamNamed, type SessionTeams, type ShuttleTeam } from './team'

function describeAgent(agent: ShuttleAgent, role: TeamAgentRole): TeamAgent {
  return {
    name: agent.name,
    label: agent.label,
    description: agent.description,
    role,
    harness: agent.harness,
    midRunSteer: takesMessagesMidRun(agent.harness),
  }
}

/**
 * A team as people are shown it: its agents with what each is on the team. `reviews` is true for the team a session on a pull request runs on, whose lead
 * is its reviewer.
 */
export function describeTeam(team: ShuttleTeam, reviews = false): AgentTeam {
  const { aside, lead } = team

  const named: readonly (readonly [ShuttleAgent, TeamAgentRole])[] = [
    [lead, reviews ? 'reviewer' : 'lead'],
    ...team.members.map((member) => [member, 'member'] as const),
    ...(aside === null ? [] : [[aside, 'aside'] as const]),
  ]

  const helpers = named.flatMap(([agent]) =>
    agent.helper === null ? [] : [[agent.helper, 'helper'] as const],
  )

  return {
    name: team.name,
    label: team.label,
    aside: aside !== null,
    agents: [...named, ...helpers].map(([agent, role]) => describeAgent(agent, role)),
  }
}

/** The teams a host offers for a new session: all of them but the one that reviews. */
export function startableTeams(teams: SessionTeams): ShuttleTeam[] {
  return teams.offered.filter((team) => team.name !== teams.reviewTeam)
}

/** What a page is told of the teams a new session can start on. */
export function describeOffered(teams: SessionTeams): OfferedTeams {
  return {
    teams: startableTeams(teams).map((team) => describeTeam(team)),
    defaultTeam: teams.defaultTeam,
  }
}

/** What a session was started with, as far as its team goes. */
export interface SessionLaunch {
  /** The team it named. Null: the host's default. */
  readonly team: string | null
  /** True for a session on a pull request. */
  readonly review: boolean
}

/**
 * The team a session runs on: the review team for one on a pull request, else the team it was
 * started on. A session with no team recorded, or one on a team the host no longer offers, is on
 * the host's default.
 */
export function teamOfLaunch(teams: SessionTeams, launch: SessionLaunch): ShuttleTeam {
  return teamNamed(teams, launch.review ? teams.reviewTeam : launch.team)
}

/** The team a session runs on, as people are shown it. */
export function describeSessionTeam(teams: SessionTeams, launch: SessionLaunch): AgentTeam {
  const team = teamOfLaunch(teams, launch)

  return describeTeam(team, team.name === teams.reviewTeam)
}
