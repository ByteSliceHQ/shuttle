import { defineShuttleAgent, type ShuttleAgent } from '../team/agent'
import { offeredTeams } from '../team/offered'
import { defineTeam, type SessionTeams } from '../team/team'

/** An agent known by name only: the test registers its Looms definition itself. */
function named(name: string, conversational = false): ShuttleAgent {
  return defineShuttleAgent({
    name,
    conversational,
    instructions: () => `The test's own ${name}.`,
  })
}

/**
 * The teams of a session whose agents a test registers itself, by name: a lead, the members it
 * hands work to and an aside. Only what the session goes by is declared here.
 */
export function stubTeams(names: {
  readonly lead: string
  readonly members?: readonly string[]
  readonly aside: string
}): SessionTeams {
  const team = defineTeam({
    name: 'stub',
    lead: named(names.lead, true),
    members: (names.members ?? []).map((member) => named(member)),
    aside: named(names.aside),
  })

  return offeredTeams([team], team.name)
}

/** A lead named `conductor` that hands work to `worker`, and a `narrator` beside the work. */
export const CONDUCTOR_TEAMS = stubTeams({
  lead: 'conductor',
  members: ['worker'],
  aside: 'narrator',
})
