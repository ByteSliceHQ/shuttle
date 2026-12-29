import { describe, expect, test } from 'bun:test'

import { Compass, Hammer, MessageCircleQuestion, Telescope, Workflow } from 'lucide-react'

import type { AgentTeam } from '@shuttle/api'
import type { ThreadNode } from '@swirls/looms/core'

import {
  agentIdentities,
  agentRole,
  isSystemAgent,
  nestRecruits,
  sessionIdentities,
  withVendorAgents,
  type AgentIdentity,
} from './agents'
import { threadParents, threadSpeaks } from './timeline'

function labels(result: ReadonlyMap<string, AgentIdentity>): Record<string, string> {
  return Object.fromEntries([...result].map(([threadId, entry]) => [threadId, entry.label]))
}

const whose = (userId: string) => (userId === 'me' ? 'your' : "Alice's")

const solo: AgentTeam = {
  name: 'solo',
  label: 'One engineer',
  aside: true,
  agents: [
    {
      name: 'engineer',
      label: 'Engineer',
      description: 'Does the work itself',
      role: 'lead',
      harness: 'shuttle',
      midRunSteer: true,
    },
    {
      name: 'aside',
      label: 'Aside',
      description: 'Answers beside the work',
      role: 'aside',
      harness: 'shuttle',
      midRunSteer: true,
    },
    {
      name: 'engineer-helper',
      label: 'Helper',
      description: 'Takes one task from the engineer',
      role: 'helper',
      harness: 'shuttle',
      midRunSteer: true,
    },
  ],
}

function node(threadId: string, definitionName: string, children: ThreadNode[] = []): ThreadNode {
  return {
    threadId,
    kind: definitionName === 'coding' ? 'shuttle-session' : 'agent',
    definitionName,
    definitionVersion: '1',
    status: 'running',
    parentThreadId: null,
    children,
  }
}

const soloTree = node('session', 'coding', [
  node('lead', 'engineer', [node('h1', 'engineer-helper'), node('h2', 'engineer-helper')]),
  node('answers', 'aside'),
  node('odd', 'surveyor'),
])

describe('withVendorAgents', () => {
  const identities = agentIdentities(
    node('session', 'coding', [node('lead', 'engineer'), node('answers', 'aside')]),
    solo,
  )

  const blurb = (billedTo?: string) =>
    withVendorAgents(
      identities,
      { lead: { label: 'Claude Code', billedTo } },
      'claude-code',
      whose,
      solo,
    ).get('lead')?.role.blurb

  test("names the team's lead after the session's vendor agent before its first step", () => {
    expect(labels(withVendorAgents(identities, {}, 'claude-code', undefined, solo))).toEqual({
      session: 'Session',
      lead: 'Claude Code',
      answers: 'Aside',
    })
  })

  test('leaves a Shuttle session alone', () => {
    expect(withVendorAgents(identities, {}, 'shuttle', undefined, solo)).toBe(identities)
  })

  test('what actually ran a thread wins over what the session is set to', () => {
    const result = withVendorAgents(
      identities,
      { lead: { label: 'Codex', model: 'gpt-test' } },
      'claude-code',
      undefined,
      solo,
    )

    expect(result.get('lead')?.label).toBe('Codex')
    expect(result.get('lead')?.role.blurb).toContain('gpt-test')
  })

  test('says whose subscription a turn ran on', () => {
    expect(blurb('me')).toBe('Claude Code on your subscription.')
    expect(blurb('alice')).toBe("Claude Code on Alice's subscription.")
    // A turn that names nobody ran on the viewer's own.
    expect(blurb()).toBe('Claude Code on your subscription.')
  })
})

describe('sessionIdentities', () => {
  const declared = agentIdentities(node('session', 'coding', [node('lead', 'engineer')]), solo)
  const codex = { turn: 1, label: 'Codex', billedTo: 'alice' }

  test("once Shuttle's own loop has run the thread, it is not the vendor agent's any more", () => {
    expect(
      sessionIdentities(declared, { lead: null }, 'shuttle', whose, solo).current.get('lead')
        ?.label,
    ).toBe('Engineer')
  })

  test('finished work goes by what ran it, whatever the thread is on now', () => {
    const { of } = sessionIdentities(declared, { lead: null }, 'claude-code', whose, solo)

    expect(of('lead')?.label).toBe('Claude Code')
    expect(of('lead', { ranBy: null })?.label).toBe('Engineer')
    expect(of('lead', { ranBy: codex })?.label).toBe('Codex')
    expect(of('lead', { ranBy: codex })?.role.blurb).toBe("Codex on Alice's subscription.")
    expect(of('nobody', { ranBy: codex })).toBeUndefined()
  })

  test('a turn that has begun goes by the agent the session is set to, not the last one', () => {
    const { of } = sessionIdentities(declared, { lead: codex }, 'shuttle', whose, solo)

    expect(of('lead', { turn: 1 })?.label).toBe('Codex')
    expect(of('lead', { turn: 2 })?.label).toBe('Engineer')
  })
})

describe('agentRole', () => {
  test("is what the session's team declares for the agent", () => {
    expect(agentRole('engineer', solo)).toEqual({
      label: 'Engineer',
      icon: Compass,
      tone: 'text-route-task',
      blurb: 'Does the work itself',
    })

    expect(agentRole('engineer-helper', solo)).toMatchObject({ label: 'Helper', icon: Hammer })
    expect(agentRole('aside', solo)).toMatchObject({ label: 'Aside', icon: MessageCircleQuestion })
  })

  test('is drawn the way the host says, for the agents it names', () => {
    const looks = {
      engineer: { icon: Telescope, tone: 'text-brand' },
      aside: { tone: 'text-brand' },
    }

    expect(agentRole('engineer', solo, looks)).toMatchObject({
      icon: Telescope,
      tone: 'text-brand',
    })

    // What the host leaves out stays as Shuttle draws that kind of agent.
    expect(agentRole('aside', solo, looks)).toMatchObject({
      icon: MessageCircleQuestion,
      tone: 'text-brand',
    })

    expect(agentRole('engineer-helper', solo, looks)).toMatchObject({ icon: Hammer })
  })

  test("falls back to Shuttle's own table without a team, and to a plain thread for a stranger", () => {
    expect(agentRole('worker')).toMatchObject({ label: 'Worker' })
    expect(agentRole('worker', null)).toMatchObject({ label: 'Worker' })
    // The session thread is Shuttle's own in every team.
    expect(agentRole('coding', solo)).toMatchObject({ label: 'Session' })
    expect(agentRole('surveyor', solo)).toMatchObject({ label: 'Thread', icon: Workflow })
    expect(agentRole(undefined, solo)).toMatchObject({ label: 'Thread' })
  })
})

describe('agentIdentities', () => {
  test('names each thread as its team declares it, numbering the ones that repeat', () => {
    expect(labels(agentIdentities(soloTree, solo))).toEqual({
      session: 'Session',
      lead: 'Engineer',
      h1: 'Helper',
      h2: 'Helper 2',
      answers: 'Aside',
      odd: 'surveyor',
    })
  })

  test('shows the definition name for an agent nobody declared', () => {
    expect(labels(agentIdentities(soloTree))).toMatchObject({
      lead: 'engineer',
      h1: 'engineer-helper',
      h2: 'engineer-helper 2',
      answers: 'aside',
    })
  })

  test("marks the team's aside as housekeeping", () => {
    const named = agentIdentities(soloTree, solo)

    expect(named.get('answers')?.system).toBe(true)
    expect(named.get('lead')?.system).toBe(false)
    expect(named.get('h1')?.system).toBe(false)
  })
})

describe('isSystemAgent', () => {
  test("is the team's aside, and the reflector", () => {
    expect(isSystemAgent('aside')).toBe(false)
    expect(isSystemAgent('aside', solo)).toBe(true)
    expect(isSystemAgent('engineer', solo)).toBe(false)
    expect(isSystemAgent('reflector', solo)).toBe(true)
    expect(isSystemAgent(undefined, solo)).toBe(false)
  })
})

describe('nestRecruits', () => {
  // The session starts a lead's helpers itself, so the run has them beside the lead.
  const flat = node('session', 'coding', [
    node('lead', 'engineer'),
    node('h1', 'engineer-helper'),
    node('answers', 'aside'),
    node('h2', 'engineer-helper'),
  ])

  test('puts each helper under the agent that asked for it', () => {
    const nested = nestRecruits(flat, { h1: 'lead', h2: 'lead' })

    expect(nested?.children.map((child) => child.threadId)).toEqual(['lead', 'answers'])

    const lead = nested?.children[0]

    expect(lead?.children.map((child) => [child.threadId, child.parentThreadId])).toEqual([
      ['h1', 'lead'],
      ['h2', 'lead'],
    ])

    // So the tree names and numbers them as the lead's, and a timeline folds them under it.
    expect(labels(agentIdentities(nested, solo))).toMatchObject({ h1: 'Helper', h2: 'Helper 2' })
    expect(threadParents(nested).get('h1')).toBe('lead')
    expect(threadSpeaks('h1', threadParents(nested))).toBe(false)
    expect(threadSpeaks('h1', threadParents(flat))).toBe(true)
  })

  test('leaves the tree alone when nobody was recruited, or the recruiter is not in it', () => {
    expect(nestRecruits(flat, {})).toBe(flat)
    expect(nestRecruits(flat, { h1: 'gone', h2: 'h2' })).toBe(flat)
    expect(nestRecruits(null, { h1: 'lead' })).toBeNull()
  })
})
