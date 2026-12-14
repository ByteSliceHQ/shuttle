import { describe, expect, test } from 'bun:test'

import { defineShuttleAgent } from './agent'
import { offeredTeams, SHUTTLE_TEAMS, teams } from './conducted'
import { describeOffered, describeSessionTeam, describeTeam, startableTeams } from './describe'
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
  messages: { kind: 'direct' },
})

function roles(team: ReturnType<typeof describeTeam>): Record<string, string> {
  return Object.fromEntries(team.agents.map((agent) => [agent.name, agent.role]))
}

describe('describeTeam', () => {
  test('says what each agent of the conducted team is, and that intake labels its messages', () => {
    const described = describeTeam(teams.conducted())

    expect(described).toMatchObject({ name: 'conducted', router: 'intake', aside: true })

    expect(roles(described)).toEqual({
      conductor: 'lead',
      worker: 'member',
      codex: 'member',
      'claude-code': 'member',
      cursor: 'member',
      antigravity: 'member',
      narrator: 'aside',
    })

    expect(described.agents.find((agent) => agent.name === 'codex')?.harness).toBe('codex')
  })

  test('says a solo team has a lead, the helper it recruits and an aside, and no members', () => {
    const described = describeTeam(teams.solo())

    expect(described).toMatchObject({ name: 'solo', router: 'direct', aside: true })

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
    })
  })

  test("carries a host's own agent with the label and description it declared", () => {
    expect(describeTeam(survey)).toEqual({
      name: 'survey',
      label: 'One surveyor',
      router: 'direct',
      aside: false,
      agents: [
        {
          name: 'surveyor',
          label: 'Surveyor',
          description: 'Maps the code before anything changes',
          role: 'lead',
          harness: 'shuttle',
        },
      ],
    })
  })
})

describe('describeSessionTeam', () => {
  const offered = offeredTeams([teams.solo(), teams.conducted(), survey], 'solo')

  test('is the team the session was started on', () => {
    expect(describeSessionTeam(offered, { team: 'survey', review: false }).name).toBe('survey')
    expect(describeSessionTeam(offered, { team: 'solo', review: false }).name).toBe('solo')
  })

  test('keeps a session from before teams on the conducted team, whatever the default is now', () => {
    expect(describeSessionTeam(offered, { team: null, review: false }).name).toBe('conducted')
  })

  test('falls back to the default for a team the host no longer offers', () => {
    expect(describeSessionTeam(offered, { team: 'retired', review: false }).name).toBe('solo')

    const soloOnly = offeredTeams([teams.solo()], undefined)

    expect(describeSessionTeam(soloOnly, { team: null, review: false }).name).toBe('solo')
  })

  test('puts a session on a pull request on the review team, led by its reviewer', () => {
    const described = describeSessionTeam(offered, { team: 'solo', review: true })

    expect(described.name).toBe('review')
    expect(roles(described)).toMatchObject({ reviewer: 'reviewer', worker: 'member' })
  })
})

describe('describeOffered', () => {
  test('lists the teams a new session can start on, without the one that reviews', () => {
    const offered = offeredTeams([teams.solo(), teams.conducted()], 'conducted')

    expect(startableTeams(offered).map((team) => team.name)).toEqual(['solo', 'conducted'])

    expect(describeOffered(offered)).toMatchObject({
      defaultTeam: 'conducted',
      teams: [{ name: 'solo' }, { name: 'conducted' }],
    })
  })

  test('is the conducted team alone for a host that declares none', () => {
    const described = describeOffered(SHUTTLE_TEAMS)

    expect(described.defaultTeam).toBe('conducted')
    expect(described.teams.map((team) => team.name)).toEqual(['conducted'])
  })
})
