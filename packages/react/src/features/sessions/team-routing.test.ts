import { describe, expect, test } from 'bun:test'

import type { AgentTeam, TeamAgent } from '@shuttle/api'

import {
  addressedPattern,
  composerAffordances,
  directRecipient,
  forcedKindOf,
  isAddressed,
  isSteerable,
  routerOf,
  teamSummary,
} from './team-routing'

function agent(name: string, role: TeamAgent['role'], harness = 'shuttle'): TeamAgent {
  const label = `${name.charAt(0).toUpperCase()}${name.slice(1)}`

  return { name, label, description: `${label} of the team`, role, harness }
}

const conducted: AgentTeam = {
  name: 'conducted',
  label: 'Conductor and workers',
  router: 'intake',
  aside: true,
  agents: [
    agent('conductor', 'lead'),
    agent('worker', 'member'),
    agent('codex', 'member', 'codex'),
    agent('claude-code', 'member', 'claude-code'),
    agent('narrator', 'aside'),
  ],
}

const solo: AgentTeam = {
  name: 'solo',
  label: 'One engineer',
  router: 'direct',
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
  router: 'direct',
  aside: false,
  agents: [agent('surveyor', 'lead')],
}

describe('addressed names', () => {
  test("come from the team's members, by name or by the first word of one", () => {
    expect(isAddressed('@worker fix the build', conducted)).toBe(true)
    expect(isAddressed('@Codex take the tests', conducted)).toBe(true)
    expect(isAddressed('@claude look at the router', conducted)).toBe(true)
    expect(isAddressed('@claude-code look at the router', conducted)).toBe(true)
    expect(isAddressed('  @worker fix the build', conducted)).toBe(true)
  })

  test('do not match the lead, the aside, a longer word, or a mention further in', () => {
    expect(isAddressed('@conductor plan it', conducted)).toBe(false)
    expect(isAddressed('@narrator what changed?', conducted)).toBe(false)
    expect(isAddressed('@workers of the world', conducted)).toBe(false)
    expect(isAddressed('@worker-pool is down', conducted)).toBe(false)
    expect(isAddressed('ask @worker to fix it', conducted)).toBe(false)
    // Cursor is not on this team.
    expect(isAddressed('@cursor fix it', conducted)).toBe(false)
  })

  test('are nobody on a team whose lead has no members', () => {
    expect(addressedPattern(solo)).toBeNull()
    expect(isAddressed('@worker fix the build', solo)).toBe(false)
    expect(isAddressed('@engineer fix the build', solo)).toBe(false)
  })

  test("are Shuttle's conducted members for a session from before teams", () => {
    for (const name of ['worker', 'codex', 'claude', 'cursor', 'antigravity']) {
      expect(isAddressed(`@${name} fix it`, null)).toBe(true)
    }

    expect(isAddressed('@engineer fix it', null)).toBe(false)
  })

  test("escape a host's own names", () => {
    const dotted: AgentTeam = { ...conducted, agents: [agent('qa.bot', 'member')] }

    expect(isAddressed('@qa.bot check it', dotted)).toBe(true)
    expect(isAddressed('@qaXbot check it', dotted)).toBe(false)
  })
})

describe('what the message box offers', () => {
  test('is kinds to pick and no aside button where intake labels each message', () => {
    for (const team of [conducted, null, undefined]) {
      const offers = composerAffordances(team)

      expect(routerOf(team)).toBe('intake')
      expect(offers).toMatchObject({ kinds: true, askAside: false })
      expect(offers.placeholder).toContain("Questions don't interrupt the agents")
    }
  })

  test('is asking beside the work, and no kinds, where the lead takes every message', () => {
    const offers = composerAffordances(solo)

    expect(offers).toMatchObject({ kinds: false, askAside: true })
    // Every message reaches the engineer, so the box does not promise that a question will not.
    expect(offers.placeholder).not.toContain("don't interrupt")
    expect(offers.placeholder).toContain('Message the engineer')
    expect(composerAffordances(solo, true).placeholder).toContain('does not see the question')
  })

  test('is neither where the lead takes every message and nobody answers beside it', () => {
    expect(composerAffordances(alone)).toMatchObject({ kinds: false, askAside: false })

    // Asking is not on offer, so the box never says it is.
    expect(composerAffordances(alone, true).placeholder).toBe(
      composerAffordances(alone).placeholder,
    )
  })
})

describe('the kind a message is sent with', () => {
  const plain = { asking: false, addressed: false, kind: undefined }

  test('is a question when asked beside the work, and nothing otherwise, on a direct team', () => {
    expect(forcedKindOf(solo, plain)).toBeUndefined()
    expect(forcedKindOf(solo, { ...plain, asking: true })).toBe('question')
    // A kind left over from another session's box says nothing here.
    expect(forcedKindOf(solo, { ...plain, kind: 'idea' })).toBeUndefined()
    // Nobody answers beside the work on this team, so nothing is forced.
    expect(forcedKindOf(alone, { ...plain, asking: true })).toBeUndefined()
  })

  test('is the kind picked, or a task for an addressed member, where intake labels messages', () => {
    expect(forcedKindOf(conducted, plain)).toBeUndefined()
    expect(forcedKindOf(conducted, { ...plain, kind: 'constraint' })).toBe('constraint')
    expect(forcedKindOf(conducted, { ...plain, addressed: true, kind: 'question' })).toBe('task')
    expect(forcedKindOf(null, { ...plain, asking: true, kind: 'idea' })).toBe('idea')
  })
})

describe('who can be aimed at', () => {
  test("is the team's working agents on Shuttle's own loop", () => {
    expect(isSteerable('engineer', solo)).toBe(true)
    expect(isSteerable('engineer-helper', solo)).toBe(true)
    expect(isSteerable('aside', solo)).toBe(false)
    expect(isSteerable('worker', solo)).toBe(false)
    expect(isSteerable('codex', conducted)).toBe(false)
  })

  test('is the conductor and its workers for a session from before teams', () => {
    expect(isSteerable('conductor', null)).toBe(true)
    expect(isSteerable('worker', null)).toBe(true)
    expect(isSteerable('narrator', null)).toBe(false)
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
  test('describes the conducted team as intake, a lead and who it hands work to', () => {
    expect(teamSummary(conducted)).toEqual({
      messages:
        'Intake classifies each message as a question, idea, constraint, correction, task, or stop.',
      agents:
        "A conductor hands work to Worker, Codex or Claude-code in the session's sandbox. Every thread is inspectable.",
    })
  })

  test('describes a solo team without intake, a conductor or workers', () => {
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
