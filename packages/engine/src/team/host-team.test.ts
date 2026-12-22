import { describe, expect, test } from 'bun:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { Predicate } from 'effect'
import { z } from 'zod'

import { asAgentTool, defineAgent, defineTool, type Message } from '@swirls/looms/agent'
import { typeIds } from '@swirls/looms/core'
import { createLooms } from '@swirls/looms/runtime'

import { shuttleModules } from '../modules'
import { resolveHost } from '../ports/host'
import { agentRestriction } from '../session/agent-policy'
import { codingSession } from '../session/definitions'
import { routing, say } from '../session/module'
import { fakeEnv } from '../testing/fake-env'
import { defineShuttleAgent } from './agent'
import { asideAgent, engineerAgent, workerAgent } from './agents'
import { reviewTeam } from './offered'
import { declaredAgents, defineTeam, teamDefinitions, traitsOfTeams } from './team'

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs

  while (Date.now() < deadline) {
    if (await predicate()) {
      return
    }

    await sleep(20)
  }

  throw new Error('timed out waiting for condition')
}

function lastUserText(messages: readonly Message[]): string {
  return messages.findLast((message) => message.role === 'user')?.content ?? ''
}

const TaskInput = z.object({ text: z.string().optional() })

const AgentStarted = z.object({
  kind: z.literal('agent'),
  definitionName: z.string(),
  threadId: z.string(),
})

const AgentSpawned = z.object({ childThreadId: z.string(), agent: z.string(), role: z.string() })

/** A host's own agent, scripted so the test needs no model. `heard` is what reached it. */
function pilotOf(heard: string[]) {
  return defineShuttleAgent({
    name: 'pilot',
    label: 'Pilot',
    description: 'Does the whole job itself',
    definition: () =>
      defineAgent({
        name: 'pilot',
        input: TaskInput,
        instructions: 'Fly.',
        conversational: true,
        runTurn: ({ messages, input }) => {
          heard.push(lastUserText(messages) || (input.text ?? ''))

          return { message: { role: 'assistant', content: 'On it' }, done: true, output: {} }
        },
      }),
  })
}

/** A second agent of the host's, scripted, that answers questions beside the work. */
const guide = defineShuttleAgent({
  name: 'guide',
  readOnly: true,
  definition: () =>
    defineAgent({
      name: 'guide',
      input: TaskInput,
      instructions: 'Answer.',
      runTurn: () => ({
        message: { role: 'assistant', content: 'It is flying' },
        done: true,
        output: {},
      }),
    }),
})

describe('a host that declares no team', () => {
  test("offers Shuttle's own team, and the review team for pull requests", () => {
    const { teams: offered, defaultTeam } = resolveHost({ env: fakeEnv() })

    expect(offered.map((team) => team.name)).toEqual(['engineer', 'review'])
    expect(defaultTeam).toBe('engineer')

    expect(declaredAgents(offered).map((agent) => agent.name)).toEqual([
      'engineer',
      'codex',
      'claude-code',
      'cursor',
      'antigravity',
      'aside',
      'engineer-helper',
      'reviewer',
      'worker',
    ])
  })

  test('resolves to the same teams when its resolved host is resolved again', () => {
    const once = resolveHost({ env: fakeEnv() })
    const twice = resolveHost(once)

    expect(twice.teams).toEqual(once.teams)
    expect(twice.defaultTeam).toBe(once.defaultTeam)
  })
})

describe('a host that declares a team of one agent', () => {
  test('has it registered by shuttleModules and leading its sessions', async () => {
    const heard: string[] = []
    const pilot = pilotOf(heard)

    const solo = defineTeam({
      name: 'solo',
      lead: pilot,
      aside: guide,
    })

    const host = { env: fakeEnv(), teams: [solo] }

    const resolved = resolveHost(host)

    expect(resolved.teams.map((team) => team.name)).toEqual(['solo', 'review'])
    expect(resolved.defaultTeam).toBe('solo')

    // Shuttle's engineer is not on any team this host offers, so no run has it.
    expect(
      teamDefinitions(resolved.teams, { env: resolved.env, runId: 'run_1' }).map(
        (definition) => definition.name,
      ),
    ).toEqual(['pilot', 'guide', 'reviewer', 'worker', 'aside'])

    const looms = createLooms({ modules: shuttleModules(host, 'run_1') })

    try {
      const { runId } = await looms.launch(codingSession, {
        goal: 'Build a todo app',
        lessons: [],
        playbookVersion: 0,
      })

      await waitFor(() => heard.some((text) => text.includes('Build a todo app')))

      const events = await looms.getEvents(runId)

      const started = events
        .filter((event) => event.type === 'runtime.thread.started')
        .map((event) => AgentStarted.safeParse(event.payload))
        .flatMap((parsed) => (parsed.success ? [parsed.data] : []))

      const lead = events
        .filter((event) => event.type === 'shuttle.agent.spawned')
        .map((event) => AgentSpawned.parse(event.payload))
        .filter((spawned) => spawned.role === 'lead')

      expect(lead).toHaveLength(1)
      // The session records who it started under the name the host declared.
      expect(lead[0]?.agent).toBe('pilot')
      expect(started.map((agent) => agent.definitionName)).toEqual(['pilot'])
      expect(started[0]?.threadId).toBe(lead[0]?.childThreadId)

      // A follow-up reaches the same lead, and a question goes to whoever the team has answer.
      await looms.signal(runId, [
        say({ messageId: 'm1', text: 'add dark mode', forceKind: 'task' }),
      ])

      await waitFor(() => heard.some((text) => text.includes('add dark mode')))

      await looms.signal(runId, [
        say({ messageId: 'm2', text: 'What is happening?', forceKind: 'question' }),
      ])

      await waitFor(async () => (await looms.project(runId, routing)).chips.length === 2)

      const chips = (await looms.project(runId, routing)).chips

      expect(chips.map((chip) => chip.summary)).toEqual(['steered pilot', 'answered by guide'])
    } finally {
      await looms.stop()
    }
  })

  test('is refused a default team it does not offer', () => {
    const solo = defineTeam({
      name: 'solo',
      lead: pilotOf([]),
      aside: guide,
    })

    expect(() => resolveHost({ env: fakeEnv(), teams: [solo], defaultTeam: 'crew' })).toThrow(
      'The default team, "crew", is not one of the teams the host offers',
    )
  })
})

describe('a host that declares a lead with a member', () => {
  test('has the session follow the member, whatever it is called', async () => {
    let release: (() => void) | undefined
    let mateStarted = false

    const mateDefinition = defineAgent({
      name: 'mate',
      input: TaskInput,
      instructions: 'Help.',
      maxTurns: 500,
      runTurn: async ({ turn }) => {
        if (turn === 1) {
          mateStarted = true

          await new Promise<void>((resolve) => {
            release = resolve
          })
        }

        return { message: { role: 'assistant', content: 'Done' }, done: true, output: {} }
      },
    })

    const mate = defineShuttleAgent({ name: 'mate', definition: () => mateDefinition })
    const handOver = { id: 'call_mate', name: 'hand_over', arguments: { text: 'Paint it' } }

    const captain = defineShuttleAgent({
      name: 'captain',
      definition: () =>
        defineAgent({
          name: 'captain',
          input: TaskInput,
          instructions: 'Lead.',
          conversational: true,
          tools: [
            asAgentTool({
              name: 'hand_over',
              description: 'Hands a task to the mate',
              input: z.object({ text: z.string() }),
              agent: mateDefinition,
            }),
          ],
          runTurn: ({ turn }) =>
            turn === 1
              ? {
                  message: { role: 'assistant', content: '', toolCalls: [handOver] },
                  toolCalls: [handOver],
                }
              : { message: { role: 'assistant', content: 'Waiting' }, done: true, output: {} },
        }),
    })

    const crew = defineTeam({
      name: 'crew',
      lead: captain,
      members: [mate],
      aside: guide,
    })

    const looms = createLooms({
      modules: shuttleModules({ env: fakeEnv(), teams: [crew] }, 'run_1'),
    })

    try {
      const { runId } = await looms.launch(codingSession, {
        goal: 'Paint the hull',
        lessons: [],
        playbookVersion: 0,
      })

      await waitFor(() => mateStarted)

      // An idea someone marked as one reaches the lead and the member it handed work to. Not awaited:
      // the signal joins the wake that is waiting on the member's turn.
      void looms
        .signal(runId, [say({ messageId: 'm1', text: 'make it red', forceKind: 'idea' })])
        .catch(() => undefined)

      await waitFor(async () => (await looms.project(runId, routing)).chips.length === 1)

      expect((await looms.project(runId, routing)).chips[0]?.summary).toBe('idea to 2 agents')
    } finally {
      release?.()
      await looms.stop()
    }
  })
})

describe('a team', () => {
  test('is refused two different agents under one name', () => {
    const other = defineShuttleAgent({
      name: 'worker',
      instructions: () => 'Work.',
    })

    expect(() =>
      defineTeam({
        name: 'crew',
        lead: engineerAgent,
        members: [workerAgent, other],
        aside: asideAgent,
      }),
    ).toThrow('Team "crew" declares two different agents named "worker"')

    const crew = defineTeam({
      name: 'crew',
      lead: engineerAgent,
      members: [other],
      aside: asideAgent,
    })

    expect(() => declaredAgents([reviewTeam, crew])).toThrow(
      'Two different agents are named "worker"',
    )
  })
})

/** A builder's first turn, in the mode it was started with. */
const turnOf = (mode: 'build' | 'plan') => ({
  runId: 'run_1',
  threadId: 'thr_builder',
  turn: 1,
  ids: typeIds,
  attributes: {},
  secrets: {},
  input: { text: 'go', mode },
})

describe('the session permissions, for agents a host declared', () => {
  const builder = defineShuttleAgent({ name: 'builder', instructions: () => 'Build.' })

  const auditor = defineShuttleAgent({
    name: 'auditor',
    readOnly: true,
    instructions: () => 'Read.',
  })

  const crew = defineTeam({
    name: 'crew',
    lead: pilotOf([]),
    members: [builder, auditor],
    aside: guide,
  })

  const traitsOf = traitsOfTeams([crew])
  const limited = { mode: 'build', workerTurns: 2 } as const

  test('hold a member to the turn limit and never its lead', () => {
    expect(agentRestriction(limited, 'builder', {}, 3, false, traitsOf)).toContain('limit of 2')
    expect(agentRestriction(limited, 'builder', {}, 2, false, traitsOf)).toBeNull()
    expect(agentRestriction(limited, 'pilot', {}, 30, false, traitsOf)).toBeNull()
  })

  test('refuse a read-only agent on a vendor agent, whatever it is called', () => {
    expect(agentRestriction(limited, 'auditor', {}, 1, true, traitsOf)).toContain('read-only')
    expect(agentRestriction(limited, 'builder', {}, 1, true, traitsOf)).toBeNull()
  })

  test('refuse a read-only agent declared on a vendor agent', () => {
    expect(() =>
      defineShuttleAgent({
        name: 'auditor',
        harness: 'codex',
        readOnly: true,
        instructions: () => 'Read.',
      }),
    ).toThrow('cannot be read-only on codex')
  })

  test('narrow a declared agent to its reading tools in a plan, and always when read-only', async () => {
    const deploy = defineTool({
      name: 'deploy',
      description: 'Deploys',
      input: z.object({}),
      handler: () => ({ ok: true }),
    })

    const declare = (readOnly: boolean) =>
      defineShuttleAgent({
        name: 'builder',
        readOnly,
        instructions: ({ shuttle }) => ['Build.', shuttle.sandbox, shuttle.skills],
        tools: ({ shuttle }) => [shuttle.files, shuttle.shell, deploy],
      }).define({ env: fakeEnv(), runId: 'run_1' })

    const toolsFor = async (readOnly: boolean, mode: 'build' | 'plan') => {
      const resolved = await declare(readOnly).resolveTools?.(turnOf(mode))

      return (resolved ?? []).map((tool) => tool.name)
    }

    const reading = ['read_file', 'grep', 'git_diff']

    expect(await toolsFor(false, 'build')).toEqual([
      'read_file',
      'write_file',
      'edit_file',
      'grep',
      'git_diff',
      'bash',
      'deploy',
    ])

    expect(await toolsFor(false, 'plan')).toEqual(reading)
    expect(await toolsFor(true, 'build')).toEqual(reading)

    const { instructions } = declare(false)

    if (Predicate.isString(instructions)) {
      throw new Error('expected instructions built from what the agent was started with')
    }

    const told = await instructions(turnOf('build'))

    expect(told).toStartWith('Build. Your tools start in the session worktree.')
    expect(told).not.toEndWith(' ')
  })
})
