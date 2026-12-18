import { describe, expect, test } from 'bun:test'

import { teamOfSession } from '../session/thread'
import { defineShuttleAgent } from './agent'
import { offeredTeams, shuttleTeam } from './offered'
import { defineTeam, workingMembers } from './team'

const coder = defineShuttleAgent({
  name: 'coder',
  conversational: true,
  instructions: () => 'Do the work yourself.',
})

const guide = defineShuttleAgent({
  name: 'guide',
  readOnly: true,
  instructions: () => 'Answer questions about this session.',
})

const own = defineTeam({ name: 'own', lead: coder, aside: guide })

describe('the team a session is on', () => {
  test('a session keeps the team it recorded when it started', () => {
    const offered = offeredTeams([own, shuttleTeam], 'own')

    expect(teamOfSession(offered, { pull: null, team: 'engineer' }).name).toBe('engineer')
    expect(teamOfSession(offered, { pull: null, team: 'own' }).name).toBe('own')
  })

  test('a session with no team recorded, or on one no longer offered, is on the default', () => {
    const offered = offeredTeams([own, shuttleTeam], 'own')

    expect(teamOfSession(offered, { pull: null, team: null }).name).toBe('own')
    expect(teamOfSession(offered, { pull: null }).name).toBe('own')
    expect(teamOfSession(offered, { pull: null, team: 'conducted' }).name).toBe('own')
  })
})

describe('the members a session follows', () => {
  test("vendor agents on Shuttle's team are handed work but not followed; its helper is", () => {
    expect(workingMembers(shuttleTeam)).toEqual(['engineer-helper'])
  })
})
