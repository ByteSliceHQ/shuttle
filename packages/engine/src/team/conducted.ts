import { conductorAgent, narratorAgent, reviewerAgent, vendorAgents, workerAgent } from './agents'
import { solo } from './solo'
import { defineTeam, type SessionTeams, type ShuttleTeam } from './team'

/** The name of the team a session that reviews a pull request is on. */
export const REVIEW_TEAM = 'review'

/**
 * The name of the team every session ran on before a session recorded its team. A session with
 * none recorded is on this one while the host offers it.
 */
export const CONDUCTED_TEAM = 'conducted'

const conducted = defineTeam({
  name: CONDUCTED_TEAM,
  label: 'Conductor and workers',
  lead: conductorAgent,
  members: [
    workerAgent,
    vendorAgents.codex,
    vendorAgents.claudeCode,
    vendorAgents.cursor,
    vendorAgents.antigravity,
  ],
  messages: { kind: 'intake', answers: narratorAgent },
})

const review = defineTeam({
  name: REVIEW_TEAM,
  label: 'Reviewer',
  lead: reviewerAgent,
  members: [workerAgent],
  messages: { kind: 'intake', answers: narratorAgent },
})

/** The teams Shuttle declares itself. A host offers them beside, or instead of, its own. */
export const teams = {
  /**
   * A conductor that plans and delegates, workers and vendor agents that do the work, intake
   * that labels each message, and a narrator that answers questions beside the work.
   */
  conducted: (): ShuttleTeam => conducted,
  /**
   * A reviewer that reads a pull request and drafts comments, with workers to check things for
   * it. A session started on a pull request is on the team with this name.
   */
  review: (): ShuttleTeam => review,
  /**
   * One engineer that does the work itself and recruits its own helpers when the work calls for
   * it. Every message goes straight to the engineer, which decides what it is; one a person
   * marks as a question is answered beside the work by a read-only agent. A host offers it by
   * listing it in `teams`.
   */
  solo: (): ShuttleTeam => solo,
} as const

/**
 * The teams a host offers once Shuttle's own are filled in: the conducted team when the host
 * declares none, and Shuttle's review team unless the host declares one under that name.
 */
export function offeredTeams(
  declared: readonly ShuttleTeam[] | undefined,
  defaultTeam: string | undefined,
): SessionTeams {
  const own = declared === undefined || declared.length === 0 ? [teams.conducted()] : declared

  const offered = own.some((team) => team.name === REVIEW_TEAM) ? own : [...own, teams.review()]
  const first = own.find((team) => team.name !== REVIEW_TEAM) ?? own[0]
  const name = defaultTeam ?? first?.name ?? REVIEW_TEAM

  if (!offered.some((team) => team.name === name)) {
    throw new Error(`The default team, "${name}", is not one of the teams the host offers`)
  }

  return { offered, defaultTeam: name, reviewTeam: REVIEW_TEAM }
}

/** What a session runs on where no host said: in unit tests, and before a host is resolved. */
export const SHUTTLE_TEAMS: SessionTeams = offeredTeams(undefined, undefined)
