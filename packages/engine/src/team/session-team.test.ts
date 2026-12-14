import { describe, expect, test } from 'bun:test'

import { teamOfSession } from '../session/thread'
import { defineShuttleAgent } from './agent'
import { offeredTeams, teams } from './conducted'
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

const own = defineTeam({ name: 'own', lead: coder, messages: { kind: 'intake', answers: guide } })

describe('the team a session is on', () => {
  test('a session keeps the team it recorded when it started', () => {
    const offered = offeredTeams([own, teams.conducted()], 'own')

    expect(teamOfSession(offered, { pull: null, team: 'conducted' }).name).toBe('conducted')
    expect(teamOfSession(offered, { pull: null, team: 'own' }).name).toBe('own')
  })

  test('a session with no team recorded stays on the conducted team when the default moves', () => {
    const offered = offeredTeams([own, teams.conducted()], 'own')

    expect(teamOfSession(offered, { pull: null, team: null }).name).toBe('conducted')
    expect(teamOfSession(offered, { pull: null }).name).toBe('conducted')
  })

  test('a team the host no longer offers falls back to its default', () => {
    const offered = offeredTeams([own], 'own')

    expect(teamOfSession(offered, { pull: null, team: null }).name).toBe('own')
    expect(teamOfSession(offered, { pull: null, team: 'gone' }).name).toBe('own')
  })
})

describe('the members a session follows', () => {
  test('vendor agents on the conducted team are handed work but not followed', () => {
    expect(workingMembers(teams.conducted())).toEqual(['worker'])
  })
})
