import { defineShuttleAgent } from '../team/agent'
import { asideAgent, engineerAgent } from '../team/agents'
import { defineTeam } from '../team/team'

/**
 * A team of one: Shuttle's engineer with its aside and no members, as a host declares it from
 * Shuttle's agents. Tests use it where the vendor members of Shuttle's own team would only add
 * agents nobody connected.
 */
export const solo = defineTeam({
  name: 'solo',
  label: 'One engineer',
  lead: engineerAgent,
  aside: asideAgent,
})

/** A team of one with a lead of its own, to offer beside `solo`: no agent leads two teams. */
export const survey = defineTeam({
  name: 'survey',
  label: 'One surveyor',
  lead: defineShuttleAgent({
    name: 'surveyor',
    conversational: true,
    instructions: () => 'You map the code before anything changes.',
  }),
})
