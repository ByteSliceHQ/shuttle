import { describe, expect, test } from 'bun:test'

import type { AgentTeam, TeamAgent } from '@shuttle/api'

import {
  addressedPattern,
  composerAffordances,
  directRecipient,
  forcedKindOf,
  isAddressed,
  isSteerable,
  teamSummary,
} from './team-routing'

function agent(name: string, role: TeamAgent['role'], harness = 'shuttle'): TeamAgent {
  const label = `${name.charAt(0).toUpperCase()}${name.slice(1)}`

  return { name, label, description: `${label} of the team`, role, harness, midRunSteer: true }
}

/** A lead that hands work to members, one of them on Shuttle's loop, with an aside. */
const crew: AgentTeam = {
  name: 'crew',
  label: 'Engineer and members',
  aside: true,
  agents: [
    agent('engineer', 'lead'),
    agent('worker', 'member'),
    agent('codex', 'member', 'codex'),
    agent('claude-code', 'member', 'claude-code'),
    agent('aside', 'aside'),
    { ...agent('engineer-helper', 'helper'), label: 'Helper' },
  ],
}

const solo: AgentTeam = {
  name: 'solo',
  label: 'One engineer',
  aside: true,
  agents: [
    agent('engineer', 'lead'),
    agent('aside', 'aside'),
    { ...agent('engineer-helper', 'helper'), label: 'Helper' },
  ],
}

/** A host's own team: one lead that takes every message, and nobody who answers beside it. */
const alone: AgentTeam = {
  name: 'survey',
  label: 'One surveyor',
  aside: false,
  agents: [agent('surveyor', 'lead')],
}

describe('addressed names', () => {
  test("come from the team's members, by name or by the first word of one", () => {
    expect(isAddressed('@worker fix the build', crew)).toBe(true)
    expect(isAddressed('@Codex take the tests', crew)).toBe(true)
    expect(isAddressed('@claude look at the router', crew)).toBe(true)
    expect(isAddressed('@claude-code look at the router', crew)).toBe(true)
    expect(isAddressed('  @worker fix the build', crew)).toBe(true)
  })

  test('do not match the lead, the aside, a longer word, or a mention further in', () => {
    expect(isAddressed('@engineer plan it', crew)).toBe(false)
    expect(isAddressed('@aside what changed?', crew)).toBe(false)
    expect(isAddressed('@workers of the world', crew)).toBe(false)
    expect(isAddressed('@worker-pool is down', crew)).toBe(false)
    expect(isAddressed('ask @worker to fix it', crew)).toBe(false)
    // Cursor is not on this team.
    expect(isAddressed('@cursor fix it', crew)).toBe(false)
  })

  test('are nobody on a team whose lead has no members', () => {
    expect(addressedPattern(solo)).toBeNull()
    expect(isAddressed('@worker fix the build', solo)).toBe(false)
    expect(isAddressed('@engineer fix the build', solo)).toBe(false)
  })

  test('are nobody until the team is known', () => {
    expect(isAddressed('@worker fix it', null)).toBe(false)
    expect(isAddressed('@codex fix it', undefined)).toBe(false)
  })

  test("escape a host's own names", () => {
    const dotted: AgentTeam = { ...crew, agents: [agent('qa.bot', 'member')] }

    expect(isAddressed('@qa.bot check it', dotted)).toBe(true)
    expect(isAddressed('@qaXbot check it', dotted)).toBe(false)
  })
})

describe('what the message box offers', () => {
  test('is asking beside the work where the team has an aside', () => {
    const offers = composerAffordances(solo)

    expect(offers).toMatchObject({ askAside: true })
    // Every message reaches the engineer, so the box does not promise that a question will not.
    expect(offers.placeholder).not.toContain("don't interrupt")
    expect(offers.placeholder).toContain('Message the engineer')
    expect(composerAffordances(solo, true).placeholder).toContain('does not see the question')
  })

  test('is no asking where nobody answers beside the work, or the team is not known yet', () => {
    expect(composerAffordances(alone)).toMatchObject({ askAside: false })
    expect(composerAffordances(null)).toMatchObject({ askAside: false })

    // Asking is not on offer, so the box never says it is.
    expect(composerAffordances(alone, true).placeholder).toBe(
      composerAffordances(alone).placeholder,
    )
  })
})

describe('the kind a message is sent with', () => {
  const plain = { asking: false, addressed: false }

  test('is a question when asked beside the work, and nothing otherwise', () => {
    expect(forcedKindOf(solo, plain)).toBeUndefined()
    expect(forcedKindOf(solo, { ...plain, asking: true })).toBe('question')
    // Nobody answers beside the work on this team, so nothing is forced.
    expect(forcedKindOf(alone, { ...plain, asking: true })).toBeUndefined()
  })

  test('is a task for a member the message addresses', () => {
    expect(forcedKindOf(crew, { ...plain, addressed: true })).toBe('task')
  })
})

describe('who can be aimed at', () => {
  test("is the team's working agents on Shuttle's own loop", () => {
    expect(isSteerable('engineer', solo)).toBe(true)
    expect(isSteerable('engineer-helper', solo)).toBe(true)
    expect(isSteerable('aside', solo)).toBe(false)
    expect(isSteerable('worker', solo)).toBe(false)
    expect(isSteerable('codex', crew)).toBe(false)
  })

  test('is nobody until the team is known', () => {
    expect(isSteerable('engineer', null)).toBe(false)
  })
})

describe('who a direct message went to', () => {
  test('is the lead, or the aside for one asked beside the work', () => {
    expect(directRecipient(solo, undefined)?.name).toBe('engineer')
    expect(directRecipient(solo, 'task')?.name).toBe('engineer')
    expect(directRecipient(solo, 'question')?.name).toBe('aside')
    expect(directRecipient(alone, 'question')?.name).toBe('surveyor')
  })
})

describe('teamSummary', () => {
  test('describes a team with members as a lead and who it hands work to', () => {
    expect(teamSummary(crew).agents).toBe(
      "The engineer works in the session's sandbox and hands work to Worker, Codex or Claude-code, and recruits helpers when the work calls for it. Every thread is inspectable.",
    )
  })

  test('describes a team of one engineer without a conductor or workers', () => {
    const summary = teamSummary(solo)

    expect(summary.messages).toBe(
      'Every message goes straight to the engineer, which reads it before its next step. Ask without interrupting and it is answered beside the work.',
    )

    expect(summary.agents).toBe(
      "One engineer does the work itself in the session's sandbox, and recruits helpers when the work calls for it. Every thread is inspectable.",
    )

    expect(`${summary.messages} ${summary.agents}`).not.toMatch(/intake|conductor|worker/i)
  })

  test('promises neither an aside nor helpers to a team that has neither', () => {
    const summary = teamSummary(alone)

    expect(summary.messages).not.toContain('without interrupting')
    expect(summary.agents).not.toContain('recruits')
  })
})
