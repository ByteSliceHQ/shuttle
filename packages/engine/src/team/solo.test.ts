import { describe, expect, test } from 'bun:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { Predicate } from 'effect'
import { z } from 'zod'

import {
  defineTool,
  type AgentDefinition,
  type LlmAdapter,
  type LlmCompleteArgs,
} from '@swirls/looms/agent'
import { typeIds } from '@swirls/looms/core'
import { createLooms } from '@swirls/looms/runtime'

import { HARNESS_STORAGE_KEY } from '../harness'
import { shuttleModules } from '../modules'
import { resolveHost } from '../ports/host'
import { agentRestriction } from '../session/agent-policy'
import { codingSession } from '../session/definitions'
import { routing, say } from '../session/module'
import { fakeEnv } from '../testing/fake-env'
import { memoryStorage } from '../testing/memory-storage'
import { requestSession, workspaceDefinition } from '../workspace/module'
import { NO_FOLDER } from '../workspace/scope'
import { defineShuttleAgent } from './agent'
import { vendorAgents, workerAgent } from './agents'
import { teams } from './conducted'
import { asideAgent, engineerAgent } from './solo'
import { declaredAgents, defineTeam, teamDefinitions, traitsOfTeams, workingMembers } from './team'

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

const run = { env: fakeEnv(), runId: 'run_1' }

/** What a definition is asked with before a turn, for a run with no storage. */
function turnOf<TInput>(input: TInput) {
  return {
    runId: 'run_1',
    threadId: 'thr_1',
    turn: 1,
    ids: typeIds,
    attributes: {},
    secrets: {},
    input,
  }
}

/** What an agent or a helper is started with, in these tests. */
type Asked = {
  readonly text: string
  readonly mode?: 'build' | 'plan' | 'review'
  readonly repos?: readonly string[]
  readonly tools?: readonly string[]
  /** The session's own thread, which an agent the session started is handed. */
  readonly sessionThreadId?: string
}

/** What the session hands the agents it starts: its own thread, which starts their helpers. */
const SESSION = { sessionThreadId: 'thr_session' }

/** The names of the tools a definition holds for one input. */
async function toolsFor(definition: AgentDefinition, input: Asked) {
  const resolved = await definition.resolveTools?.(turnOf(z.json().parse(input)))

  return (resolved ?? []).map((tool) => tool.name)
}

function helperOf(agent: { readonly helper: typeof engineerAgent.helper }) {
  const { helper } = agent

  if (helper === null) {
    throw new Error('expected an agent that recruits')
  }

  return helper
}

const PUBLISHING = ['stack_layer', 'propose_pull_request']
const READING = ['read_file', 'grep', 'git_diff']

describe('the solo team', () => {
  test('is one engineer that recruits, an aside, and no intake', () => {
    const solo = teams.solo()

    expect(solo.lead).toBe(engineerAgent)
    expect(solo.members).toEqual([])
    expect(solo.router).toEqual({ kind: 'direct', aside: asideAgent })

    expect(declaredAgents([solo]).map((agent) => agent.name)).toEqual([
      'engineer',
      'aside',
      'engineer-helper',
    ])

    // The session follows the helpers the engineer recruits the way it follows a worker.
    expect(workingMembers(solo)).toEqual(['engineer-helper'])
  })

  test('is offered only by a host that lists it', () => {
    expect(resolveHost({ env: fakeEnv() }).teams.map((team) => team.name)).toEqual([
      'conducted',
      'review',
    ])

    const listed = resolveHost({ env: fakeEnv(), teams: [teams.conducted(), teams.solo()] })

    expect(listed.teams.map((team) => team.name)).toEqual(['conducted', 'solo', 'review'])
    expect(listed.defaultTeam).toBe('conducted')
  })

  test('gives its engineer the pull request tools only where there is a repository', async () => {
    const [engineer] = teamDefinitions([teams.solo()], run)

    if (engineer === undefined) {
      throw new Error('expected the engineer')
    }

    const linked = await toolsFor(engineer, { text: 'go', repos: ['acme/app'], ...SESSION })
    const unlinked = await toolsFor(engineer, { text: 'go', repos: [], ...SESSION })

    expect(linked).toEqual([
      'read_file',
      'write_file',
      'edit_file',
      'grep',
      'git_diff',
      'bash',
      'inspect_browser',
      'share_file',
      'ask_user',
      'session_status',
      'query_events',
      'run_tree',
      'friction',
      ...PUBLISHING,
      'recruit',
    ])

    expect(unlinked).toEqual(linked.filter((name) => !PUBLISHING.includes(name)))

    // It recruits through the session that started it: started by nothing, it has nobody to ask.
    expect(await toolsFor(engineer, { text: 'go', repos: [] })).not.toContain('recruit')
  })

  test('gives its engineer no tool that recruits where a vendor agent runs its turns', async () => {
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: a definition only gets keys from the run's storage before a turn, which the fake answers.
    const storage = memoryStorage([
      [HARNESS_STORAGE_KEY, 'codex'],
    ]) as unknown as DurableObjectStorage

    const engineer = engineerAgent.define({ ...run, storage })

    const held = await toolsFor(engineer, { text: 'go', repos: [], ...SESSION })

    expect(held).not.toContain('recruit')
    expect(held).toContain('bash')
  })

  test('holds its helpers to the turn limit, and never its engineer', () => {
    const traitsOf = traitsOfTeams([teams.solo()])
    const limited = { mode: 'build', workerTurns: 2 } as const

    expect(agentRestriction(limited, 'engineer-helper', {}, 3, false, traitsOf)).toContain(
      'limit of 2',
    )

    expect(agentRestriction(limited, 'engineer', {}, 30, false, traitsOf)).toBeNull()
    expect(agentRestriction(limited, 'aside', {}, 30, false, traitsOf)).toBeNull()
  })

  test('keeps its aside to reading', async () => {
    const aside = asideAgent.define(run)

    expect(await toolsFor(aside, { text: 'What is happening?' })).toEqual([
      'session_status',
      'query_events',
      'run_tree',
      'friction',
      ...READING,
    ])
  })
})

describe('a helper', () => {
  const helper = helperOf(engineerAgent).define(run)

  test('holds what its recruiter holds, less asking a person, publishing and recruiting', async () => {
    const engineer = await toolsFor(engineerAgent.define(run), { text: 'go', ...SESSION })
    const held = await toolsFor(helper, { text: 'Count the tests' })

    expect(held).toEqual(
      engineer.filter((name) => !['ask_user', 'recruit', ...PUBLISHING].includes(name)),
    )

    expect(held).toContain('bash')
  })

  test('holds only the tools asked for it, and none its recruiter lacks', async () => {
    const asked = ['grep', 'bash', 'ask_user', 'propose_pull_request', 'recruit', 'deploy']

    expect(await toolsFor(helper, { text: 'Count the tests', tools: asked })).toEqual([
      'grep',
      'bash',
    ])

    const deploy = defineTool({
      name: 'deploy',
      description: 'Deploys',
      input: z.object({}),
      handler: () => ({ ok: true }),
    })

    // A recruiter with fewer tools: its helper cannot be asked into more.
    const reader = defineShuttleAgent({
      name: 'reader',
      recruit: true,
      instructions: () => 'Read.',
      tools: ({ shuttle }) => [shuttle.files, shuttle.ask, deploy],
    })

    const readerHelper = helperOf(reader).define(run)

    expect(await toolsFor(readerHelper, { text: 'go', tools: ['bash', 'deploy', 'grep'] })).toEqual(
      ['deploy', 'grep'],
    )

    expect(await toolsFor(readerHelper, { text: 'go' })).toEqual([
      'read_file',
      'write_file',
      'edit_file',
      'grep',
      'git_diff',
      'deploy',
    ])
  })

  test('is left only tools that read by a plan or a review', async () => {
    expect(await toolsFor(helper, { text: 'Plan it', mode: 'plan' })).toEqual([
      ...READING,
      'inspect_browser',
      'session_status',
      'query_events',
      'run_tree',
      'friction',
    ])

    expect(
      await toolsFor(helper, { text: 'Review it', mode: 'review', tools: ['bash', 'read_file'] }),
    ).toEqual(['read_file'])
  })

  test('only ever reads for a recruiter that only ever reads', async () => {
    const auditor = defineShuttleAgent({
      name: 'auditor',
      readOnly: true,
      recruit: true,
      instructions: () => 'Audit.',
      tools: ({ shuttle }) => [shuttle.files, shuttle.shell],
    })

    expect(helperOf(auditor).readOnly).toBe(true)
    expect(await toolsFor(helperOf(auditor).define(run), { text: 'go' })).toEqual(READING)
  })

  test('is told what it is for, and of the sandbox it works in', async () => {
    const { instructions } = helper

    if (Predicate.isString(instructions)) {
      throw new Error('expected instructions built from what the helper was started with')
    }

    const told = await instructions(
      turnOf({ text: 'Count the tests', purpose: 'You count tests.', tools: ['grep'] }),
    )

    expect(told).toStartWith('You are a helper Engineer recruited for one task')
    expect(told).toContain('Your purpose: You count tests.')
    expect(told).toContain('Your tools start in the session worktree.')
    // Nothing about a tool it does not hold: it was asked to hold one that only reads.
    expect(told).not.toContain('share_file')
    expect(told).not.toContain('Never git push')

    const everything = await instructions(turnOf({ text: 'Fix it', purpose: 'You fix.' }))

    expect(everything).toContain('share_file')
    expect(everything).toContain('Never git push')
  })
})

describe('an agent that recruits', () => {
  test('holds a tool for each member of the team it leads', async () => {
    const chief = defineShuttleAgent({
      name: 'chief',
      conversational: true,
      recruit: true,
      instructions: () => 'Lead.',
      tools: ({ shuttle }) => [shuttle.files],
    })

    const crew = defineTeam({
      name: 'crew',
      lead: chief,
      members: [workerAgent, vendorAgents.claudeCode],
      messages: { kind: 'direct' },
    })

    const [definition] = teamDefinitions([crew], run)

    if (definition === undefined) {
      throw new Error('expected the lead')
    }

    // A vendor agent is offered only while it is on the session's team and connected.
    expect(await toolsFor(definition, { text: 'go', ...SESSION })).toEqual([
      'read_file',
      'write_file',
      'edit_file',
      'grep',
      'git_diff',
      'recruit',
      'recruit_worker',
    ])

    // In a plan it can still recruit: whoever it starts is held to the plan too.
    expect(await toolsFor(definition, { text: 'go', mode: 'plan', ...SESSION })).toEqual([
      ...READING,
      'recruit',
      'recruit_worker',
    ])

    expect(workingMembers(crew)).toEqual(['worker', 'chief-helper'])
  })

  test('cannot be a member, answer questions, run on a vendor agent, or lead two different crews', () => {
    const chief = defineShuttleAgent({ name: 'chief', recruit: true, instructions: () => 'Lead.' })
    const other = defineShuttleAgent({ name: 'other', instructions: () => 'Lead.' })

    expect(() =>
      defineTeam({ name: 'crew', lead: other, members: [chief], messages: { kind: 'direct' } }),
    ).toThrow('Team "crew" lists "chief", which recruits, as a member: only a lead recruits')

    // Whoever answers a question ends with its answer, and would never read a helper's report.
    expect(() =>
      defineTeam({ name: 'crew', lead: other, messages: { kind: 'direct', aside: chief } }),
    ).toThrow('Team "crew" answers questions with "chief", which recruits: only a lead recruits')

    expect(() =>
      defineShuttleAgent({
        name: 'chief',
        harness: 'codex',
        recruit: true,
        instructions: () => 'Lead.',
      }),
    ).toThrow('it cannot recruit')

    const one = defineTeam({ name: 'one', lead: chief, messages: { kind: 'direct' } })

    const two = defineTeam({
      name: 'two',
      lead: chief,
      members: [workerAgent],
      messages: { kind: 'direct' },
    })

    expect(() => teamDefinitions([one, two], run)).toThrow(
      '"chief" recruits and leads two teams with different members',
    )
  })
})

const Started = z.object({ kind: z.string(), definitionName: z.string(), threadId: z.string() })

const AgentSpawned = z.object({ childThreadId: z.string(), agent: z.string(), role: z.string() })

/** Every thread a run has started, by what it runs. */
async function startedIn(looms: ReturnType<typeof createLooms>, runId: string) {
  return (await looms.getEvents(runId))
    .filter((event) => event.type === 'runtime.thread.started')
    .map((event) => Started.safeParse(event.payload))
    .flatMap((parsed) => (parsed.success ? [parsed.data] : []))
}

interface Call {
  readonly agent: string
  readonly turn: number
  readonly tools: readonly string[]
  readonly instructions: string
  readonly heard: string
}

function callOf(args: LlmCompleteArgs): Call {
  return {
    agent: args.agent.name,
    turn: args.turn,
    tools: args.tools.map((tool) => tool.name),
    instructions: args.instructions,
    heard: args.messages.map((message) => message.content).join('\n'),
  }
}

function reply(content: string) {
  return { message: { role: 'assistant' as const, content }, done: true }
}

describe('a session on the solo team', () => {
  test('sends every message straight to its engineer, with no intake', async () => {
    const calls: Call[] = []

    // The host's own model port stands in for a model: each agent says what it heard.
    const model: LlmAdapter = {
      complete: async (args) => {
        const call = callOf(args)

        calls.push(call)

        return reply(`${call.agent} heard it`)
      },
    }

    const host = {
      env: fakeEnv(),
      teams: [teams.conducted(), teams.solo()],
      ports: { llm: { resolve: () => model } },
    }

    const looms = createLooms({ modules: shuttleModules(host, 'run_1') })

    const heardBy = (agent: string, text: string) =>
      calls.some((call) => call.agent === agent && call.heard.includes(text))

    try {
      const { runId } = await looms.launch(codingSession, {
        goal: 'Build a todo app',
        lessons: [],
        playbookVersion: 0,
        team: 'solo',
      })

      await waitFor(() => heardBy('engineer', 'Build a todo app'))

      const lead = (await looms.getEvents(runId))
        .filter((event) => event.type === 'shuttle.agent.spawned')
        .map((event) => AgentSpawned.parse(event.payload))
        .filter((spawned) => spawned.role === 'lead')

      expect(lead).toHaveLength(1)
      expect(lead[0]?.agent).toBe('engineer')

      expect(await startedIn(looms, runId)).toMatchObject([
        { kind: 'shuttle-session' },
        { kind: 'agent', definitionName: 'engineer', threadId: lead[0]?.childThreadId },
      ])

      const chips = async () => (await looms.project(runId, routing)).chips

      // A question nobody marked as one is the engineer's to recognise and answer.
      await looms.signal(runId, [say({ messageId: 'm1', text: 'is the build passing?' })])
      await waitFor(() => heardBy('engineer', 'is the build passing?'))

      await looms.signal(runId, [say({ messageId: 'm2', text: 'add dark mode' })])
      await waitFor(() => heardBy('engineer', 'add dark mode'))

      // One the person marked as a question is answered beside the work.
      await looms.signal(runId, [
        say({ messageId: 'm3', text: 'What is happening?', forceKind: 'question' }),
      ])

      await waitFor(() => heardBy('aside', 'What is happening?'))

      await looms.signal(runId, [say({ messageId: 'm4', text: 'stop' })])
      await waitFor(async () => (await chips()).length === 4)

      expect((await chips()).map((chip) => [chip.kind, chip.summary])).toEqual([
        ['task', 'steered engineer'],
        ['task', 'steered engineer'],
        ['question', 'answered by aside'],
        ['stop', 'stopped engineer and its helpers'],
      ])

      expect(heardBy('engineer', 'What is happening?')).toBe(false)

      const started = await startedIn(looms, runId)

      expect(started.filter((thread) => thread.kind === 'evaluator')).toEqual([])

      expect(started.map((thread) => thread.definitionName)).toEqual([
        'coding',
        'engineer',
        'aside',
      ])

      const events = await looms.getEvents(runId)

      // The session records each agent it started by name and by what it is to the session.
      expect(
        events
          .filter((event) => event.type === 'shuttle.agent.spawned')
          .map((event) => AgentSpawned.parse(event.payload))
          .map((spawned) => [spawned.agent, spawned.role]),
      ).toEqual([
        ['engineer', 'lead'],
        ['aside', 'aside'],
      ])

      expect(events.some((event) => event.type === 'shuttle.conductor.spawned')).toBe(false)
      expect(events.some((event) => event.type === 'shuttle.narrator.spawned')).toBe(false)

      // Nothing rewrote the brief: the engineer keeps it.
      expect(events.some((event) => event.type === 'shuttle.brief.amended')).toBe(false)
      expect(events.some((event) => event.type === 'shuttle.intake.started')).toBe(false)
    } finally {
      await looms.stop()
    }
  })

  test('follows the helper its engineer recruits, which holds only what it was asked to', async () => {
    const calls: Call[] = []
    let release: (() => void) | undefined

    const recruit = {
      id: 'call_recruit',
      name: 'recruit',
      arguments: {
        task: 'Count the tests',
        purpose: 'You count tests.',
        tools: ['read_file', 'grep', 'bash', 'ask_user'],
        read_only: true,
      },
    }

    const model: LlmAdapter = {
      complete: async (args) => {
        const call = callOf(args)

        calls.push(call)

        if (call.agent === 'engineer' && call.turn === 1) {
          return {
            message: { role: 'assistant', content: '', toolCalls: [recruit] },
            toolCalls: [recruit],
          }
        }

        if (call.agent === 'engineer-helper') {
          if (call.turn === 1) {
            await new Promise<void>((resolve) => {
              release = resolve
            })
          }

          return reply('Seven tests')
        }

        return reply('Done')
      },
    }

    const host = {
      env: fakeEnv(),
      teams: [teams.solo()],
      ports: { llm: { resolve: () => model } },
    }

    const looms = createLooms({ modules: shuttleModules(host, 'run_1') })
    const callsOf = (agent: string) => calls.filter((call) => call.agent === agent)

    try {
      const { runId } = await looms.launch(codingSession, {
        goal: 'How many tests are there?',
        lessons: [],
        playbookVersion: 0,
      })

      await waitFor(() => callsOf('engineer-helper').length === 1)

      const helper = callsOf('engineer-helper')[0]

      // Asked to only read, it holds no shell, and asking a person is never a helper's to do.
      expect(helper?.tools).toEqual(['read_file', 'grep'])
      expect(helper?.instructions).toContain('Your purpose: You count tests.')
      expect(helper?.instructions).toContain('you cannot run commands or change files')
      // Its task is its recruiter's words, with nothing put in front of them.
      expect(helper?.heard).toContain('Count the tests')
      expect(helper?.heard).not.toContain('Review task.')
      expect(helper?.heard).not.toContain('How many tests are there?')

      // The engineer has no repository to publish to, and it does hold the recruiting tool.
      expect(callsOf('engineer')[0]?.tools).toContain('recruit')
      expect(callsOf('engineer')[0]?.tools).not.toContain('propose_pull_request')

      // A message marked as an idea reaches the engineer and the helper at work for it. Not
      // awaited: the signal joins the wake that is waiting on the helper's turn.
      void looms
        .signal(runId, [say({ messageId: 'm1', text: 'only unit tests', forceKind: 'idea' })])
        .catch(() => undefined)

      await waitFor(async () => (await looms.project(runId, routing)).chips.length === 1)

      expect((await looms.project(runId, routing)).chips[0]?.summary).toBe('idea to 2 agents')

      release?.()

      // What the helper ended with reaches the engineer as a report, in a message of its own.
      await waitFor(() => callsOf('engineer').some((call) => call.heard.includes('Seven tests')))

      expect(callsOf('engineer').at(-1)?.heard).toContain('[Report from Engineer helper: finished]')

      expect((await startedIn(looms, runId)).map((thread) => thread.definitionName)).toEqual([
        'coding',
        'engineer',
        'engineer-helper',
      ])
    } finally {
      release?.()
      await looms.stop()
    }
  })
})

describe('a stop on the solo team', () => {
  test("abandons the engineer's turn and cancels the helper at work for it", async () => {
    let release: (() => void) | undefined
    const helperTurns: number[] = []

    const recruit = {
      id: 'call_recruit',
      name: 'recruit',
      arguments: { task: 'Count the tests' },
    }

    const model: LlmAdapter = {
      complete: async (args) => {
        if (args.agent.name === 'engineer' && args.turn === 1) {
          return {
            message: { role: 'assistant', content: '', toolCalls: [recruit] },
            toolCalls: [recruit],
          }
        }

        if (args.agent.name === 'engineer-helper') {
          helperTurns.push(args.turn)

          await new Promise<void>((resolve) => {
            release = resolve
          })

          return reply('Seven tests')
        }

        return reply('Done')
      },
    }

    const host = {
      env: fakeEnv(),
      teams: [teams.solo()],
      ports: { llm: { resolve: () => model } },
    }

    const looms = createLooms({ modules: shuttleModules(host, 'run_1') })

    try {
      const { runId } = await looms.launch(codingSession, {
        goal: 'How many tests are there?',
        lessons: [],
        playbookVersion: 0,
      })

      await waitFor(() => helperTurns.length === 1)

      const helper = (await startedIn(looms, runId)).find(
        (thread) => thread.definitionName === 'engineer-helper',
      )

      // Not awaited: the signal joins the wake that is waiting on the helper's turn.
      void looms.signal(runId, [say({ messageId: 'm1', text: 'stop' })]).catch(() => undefined)

      await waitFor(async () => (await looms.project(runId, routing)).chips.length === 1)

      expect((await looms.project(runId, routing)).chips[0]?.summary).toBe(
        'stopped engineer and its helpers',
      )

      release?.()

      await waitFor(async () =>
        (await looms.getEvents(runId)).some(
          (event) =>
            event.type === 'runtime.thread.cancelled' && event.threadId === helper?.threadId,
        ),
      )
    } finally {
      release?.()
      await looms.stop()
    }
  })
})

describe('reflection on the solo team', () => {
  test('waits for the engineer to answer the message, not for the message to be routed', async () => {
    let release: (() => void) | undefined
    const heard: string[] = []

    const model: LlmAdapter = {
      complete: async (args) => {
        const said = args.messages.map((message) => message.content).join('\n')

        heard.push(`${args.agent.name}: ${said}`)

        // The engineer's turn on the follow-up message stays open until the test lets it end.
        if (args.agent.name === 'engineer' && said.includes('add dark mode')) {
          await new Promise<void>((resolve) => {
            release = resolve
          })
        }

        return reply('Done')
      },
    }

    const host = {
      env: fakeEnv(),
      teams: [teams.solo()],
      ports: { llm: { resolve: () => model } },
    }

    const looms = createLooms({ modules: shuttleModules(host, 'run_1') })

    const typesOf = async (runId: string) =>
      (await looms.getEvents(runId)).map((event) => event.type)

    try {
      const { runId } = await looms.launch(codingSession, {
        goal: 'Build a todo app',
        lessons: [],
        playbookVersion: 0,
      })

      // The engineer answers the goal: no message beyond it yet, so nothing to reflect on.
      await waitFor(async () => (await typesOf(runId)).includes('shuttle.agent.replied'))

      // Not awaited: the signal joins the wake that is waiting on the engineer's turn.
      void looms
        .signal(runId, [say({ messageId: 'm1', text: 'add dark mode' })])
        .catch(() => undefined)

      await waitFor(() => heard.some((line) => line.includes('add dark mode')))
      await waitFor(async () => (await looms.project(runId, routing)).chips.length === 1)

      // Routed, and the engineer is working on it: the session has not gone quiet.
      await sleep(100)
      expect(await typesOf(runId)).not.toContain('shuttle.reflection.launched')

      release?.()

      await waitFor(async () => (await typesOf(runId)).includes('shuttle.reflection.launched'))

      const events = await looms.getEvents(runId)
      const at = (type: string) => events.findLastIndex((event) => event.type === type)

      // It launched after the reply to that message, and only once.
      expect(at('shuttle.reflection.launched')).toBeGreaterThan(at('shuttle.agent.replied'))

      expect(events.filter((event) => event.type === 'shuttle.reflection.launched')).toHaveLength(1)
    } finally {
      release?.()
      await looms.stop()
    }
  })
})

describe('a session on the conducted team', () => {
  test('still has intake label a message before anyone gets it', async () => {
    const looms = createLooms({
      modules: shuttleModules(
        { env: fakeEnv(), teams: [teams.conducted(), teams.solo()] },
        'run_1',
      ),
    })

    try {
      const { runId } = await looms.launch(codingSession, {
        goal: 'Build a todo app',
        lessons: [],
        playbookVersion: 0,
      })

      await waitFor(async () =>
        (await startedIn(looms, runId)).some((thread) => thread.definitionName === 'conductor'),
      )

      await looms.signal(runId, [say({ messageId: 'm1', text: 'is the build passing?' })])

      await waitFor(async () => (await looms.project(runId, routing)).chips.length === 1)

      const started = await startedIn(looms, runId)

      expect(started.filter((thread) => thread.kind === 'evaluator')).toMatchObject([
        { definitionName: 'intake' },
      ])

      expect(started.some((thread) => thread.definitionName === 'engineer')).toBe(false)

      expect(
        (await looms.getEvents(runId)).some((event) => event.type === 'shuttle.intake.started'),
      ).toBe(true)
    } finally {
      await looms.stop()
    }
  })
})

describe('a session a workspace is asked for', () => {
  const SessionInput = z.object({
    kind: z.literal('shuttle-session'),
    input: z.object({ team: z.string().optional() }),
  })

  test('starts on the team the request named, and on the default when it named none', async () => {
    const host = { env: fakeEnv(), teams: [teams.conducted(), teams.solo()] }
    const looms = createLooms({ modules: shuttleModules(host, 'run_1') })

    const asked = { folderId: NO_FOLDER, lessons: [], playbookVersion: 0, playbookRunId: null }

    try {
      const { runId } = await looms.launchRun({
        kind: 'shuttle-workspace',
        definitionName: workspaceDefinition.name,
        input: { title: 'Test workspace' },
      })

      await looms.signal(runId, [
        requestSession({ ...asked, runId: 'session_solo', goal: 'Fix it', team: 'solo' }),
        requestSession({ ...asked, runId: 'session_plain', goal: 'Fix it' }),
      ])

      const teamOf = async (session: string) =>
        (await looms.getEvents(session))
          .filter((event) => event.type === 'runtime.thread.started')
          .map((event) => SessionInput.safeParse(event.payload))
          .flatMap((parsed) => (parsed.success ? [parsed.data.input.team] : []))

      await waitFor(async () => (await teamOf('session_plain').catch(() => [])).length === 1)

      expect(await teamOf('session_solo')).toEqual(['solo'])
      expect(await teamOf('session_plain')).toEqual(['conducted'])
    } finally {
      await looms.stop()
    }
  })
})
