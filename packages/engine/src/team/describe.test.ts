import { describe, expect, test } from 'bun:test'

import { defineShuttleAgent } from './agent'
import { asideAgent, engineerAgent } from './agents'
import { describeOffered, describeSessionTeam, describeTeam, startableTeams } from './describe'
import { offeredTeams, SHUTTLE_TEAMS, shuttleTeam } from './offered'
import { defineTeam } from './team'

const surveyor = defineShuttleAgent({
  name: 'surveyor',
  label: 'Surveyor',
  description: 'Maps the code before anything changes',
  conversational: true,
  instructions: () => ['You map the code.'],
  tools: () => [],
})

const survey = defineTeam({
  name: 'survey',
  label: 'One surveyor',
  lead: surveyor,
})

/** A team of one engineer, as a host declares it from Shuttle's agents. */
const solo = defineTeam({
  name: 'solo',
  label: 'One engineer',
  lead: engineerAgent,
  aside: asideAgent,
})

function roles(team: ReturnType<typeof describeTeam>): Record<string, string> {
  return Object.fromEntries(team.agents.map((agent) => [agent.name, agent.role]))
}

describe('describeTeam', () => {
  test("says what each agent of Shuttle's own team is", () => {
    const described = describeTeam(shuttleTeam)

    expect(described).toMatchObject({ name: 'engineer', aside: true })

    expect(roles(described)).toEqual({
      engineer: 'lead',
      codex: 'member',
      'claude-code': 'member',
      cursor: 'member',
      antigravity: 'member',
      aside: 'aside',
      'engineer-helper': 'helper',
    })

    expect(described.agents.find((agent) => agent.name === 'codex')?.harness).toBe('codex')
  })

  test('says a team of one has a lead, the helper it recruits and an aside, and no members', () => {
    const described = describeTeam(solo)

    expect(described).toMatchObject({ name: 'solo', aside: true })

    expect(roles(described)).toEqual({
      engineer: 'lead',
      'engineer-helper': 'helper',
      aside: 'aside',
    })

    expect(described.agents.find((agent) => agent.name === 'engineer')).toEqual({
      name: 'engineer',
      label: 'Engineer',
      description: 'Does the work itself, and recruits help when the work calls for it',
      role: 'lead',
      harness: 'shuttle',
      midRunSteer: true,
    })
  })

  test("carries a host's own agent with the label and description it declared", () => {
    expect(describeTeam(survey)).toEqual({
      name: 'survey',
      label: 'One surveyor',
      aside: false,
      agents: [
        {
          name: 'surveyor',
          label: 'Surveyor',
          description: 'Maps the code before anything changes',
          role: 'lead',
          harness: 'shuttle',
          midRunSteer: true,
        },
      ],
    })
  })
})

describe('describeSessionTeam', () => {
  const offered = offeredTeams([solo, survey], 'solo')

  test('is the team the session was started on', () => {
    expect(describeSessionTeam(offered, { team: 'survey', review: false }).name).toBe('survey')
    expect(describeSessionTeam(offered, { team: 'solo', review: false }).name).toBe('solo')
  })

  test('puts a session with no team recorded on the default', () => {
    expect(describeSessionTeam(offered, { team: null, review: false }).name).toBe('solo')
  })

  test('falls back to the default for a team the host no longer offers', () => {
    expect(describeSessionTeam(offered, { team: 'retired', review: false }).name).toBe('solo')
  })

  test('puts a session on a pull request on the review team, led by its reviewer', () => {
    const described = describeSessionTeam(offered, { team: 'solo', review: true })

    expect(described.name).toBe('review')

    expect(roles(described)).toMatchObject({
      reviewer: 'reviewer',
      worker: 'member',
      aside: 'aside',
    })
  })
})

describe('describeOffered', () => {
  test('lists the teams a new session can start on, without the one that reviews', () => {
    const offered = offeredTeams([solo, survey], 'survey')

    expect(startableTeams(offered).map((team) => team.name)).toEqual(['solo', 'survey'])

    expect(describeOffered(offered)).toMatchObject({
      defaultTeam: 'survey',
      teams: [{ name: 'solo' }, { name: 'survey' }],
    })
  })

  test("is Shuttle's own team alone for a host that declares none", () => {
    const described = describeOffered(SHUTTLE_TEAMS)

    expect(described.defaultTeam).toBe('engineer')
    expect(described.teams.map((team) => team.name)).toEqual(['engineer'])
  })
})
