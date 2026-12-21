import { asideAgent, engineerAgent, reviewerAgent, vendorAgents, workerAgent } from './agents'
import { defineTeam, type SessionTeams, type ShuttleTeam } from './team'

/** The name of the team a session runs on when its host declares none. */
export const SHUTTLE_TEAM = 'engineer'

/** The name of the team a session that reviews a pull request is on. */
export const REVIEW_TEAM = 'review'

/**
 * The team a session runs on when its host declares none: one engineer that does the work itself
 * and recruits its own help, and hands work to the vendor agents the person has connected. A
 * message marked as a question is answered beside the work.
 */
export const shuttleTeam = defineTeam({
  name: SHUTTLE_TEAM,
  label: 'Engineer',
  lead: engineerAgent,
  members: [
    vendorAgents.codex,
    vendorAgents.claudeCode,
    vendorAgents.cursor,
    vendorAgents.antigravity,
  ],
  aside: asideAgent,
})

/**
 * A reviewer that reads a pull request and drafts comments, with workers to check things for it.
 * A session started on a pull request is on the team with this name, unless the host declares a
 * team of its own under it.
 */
export const reviewTeam = defineTeam({
  name: REVIEW_TEAM,
  label: 'Reviewer',
  lead: reviewerAgent,
  members: [workerAgent],
  aside: asideAgent,
})

/**
 * The teams a host offers once Shuttle's own are filled in: Shuttle's team when the host declares
 * none, and Shuttle's review team unless the host declares one under that name.
 */
export function offeredTeams(
  declared: readonly ShuttleTeam[] | undefined,
  defaultTeam: string | undefined,
): SessionTeams {
  const own = declared === undefined || declared.length === 0 ? [shuttleTeam] : declared

  const offered = own.some((team) => team.name === REVIEW_TEAM) ? own : [...own, reviewTeam]
  const first = own.find((team) => team.name !== REVIEW_TEAM) ?? own[0]
  const name = defaultTeam ?? first?.name ?? REVIEW_TEAM

  if (!offered.some((team) => team.name === name)) {
    throw new Error(`The default team, "${name}", is not one of the teams the host offers`)
  }

  return { offered, defaultTeam: name, reviewTeam: REVIEW_TEAM }
}

/** What a session runs on where no host said: in unit tests, and before a host is resolved. */
export const SHUTTLE_TEAMS: SessionTeams = offeredTeams(undefined, undefined)
