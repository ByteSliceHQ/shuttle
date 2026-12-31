import { describe, expect, test } from 'bun:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { z } from 'zod'

import { AskUserInput, askUserGate } from '@shuttle/api'
import {
  HOST_PLAN_OPENING,
  initialSessionProgress,
  type PlanItem,
  type SessionProgress,
  type SessionProgressKey,
} from '@shuttle/core/session-progress'
import type { EnvironmentPort, SetupRequest, SetupResult } from '@shuttle/sandbox/environment'
import {
  agent,
  asAgentTool,
  asEffectsTool,
  defineAgent,
  defineTool,
  LlmCallError,
  type AgentDefinition,
  type Message,
} from '@swirls/looms/agent'
import { approval, gate } from '@swirls/looms/approval'
import { invoke, type EventInput, type JsonValue } from '@swirls/looms/core'
import { createLooms, type Looms } from '@swirls/looms/runtime'

import { createUpdatePlanTool } from '../agents/tools/plan'
import { createProposePullRequestTool } from '../agents/tools/pulls'
import type { EngineEnv } from '../env'
import type { ApprovalDecisionRequest, ApprovalPolicy, ApprovalVerdict } from '../ports/approvals'
import type { ShuttleHost } from '../ports/host'
import type { ActingFor } from '../ports/identity'
import { codingSession, shuttleSession } from '../session/module'
import { planStore, recordHostPlan } from '../session/plan'
import { createSessionProgressProjector, readSessionProgress } from '../session/progress'
import { requestPullRequest } from '../session/signals'
import type { SessionAccess } from '../tenancy/access'
import { fakeEnv } from '../testing/fake-env'
import { STUB_TEAMS } from '../testing/stub-team'
import { workspace } from '../workspace/module'
import type { SessionOutcome } from './outcome'
import {
  answerHeadlessQuestion,
  headlessOutcome,
  headlessProgress,
  headlessSessions,
  sendHeadlessMessage,
  setHeadlessPlan,
  startHeadlessSession,
  stopHeadlessSession,
} from './start'

const TextInput = z.object({ text: z.string().optional() })
const Discarded = z.object({ approvalId: z.string(), message: z.string() })

function stubAgent(name: string) {
  return defineAgent({
    name,
    input: TextInput,
    instructions: name,
    conversational: name === 'lead',
    runTurn: () => ({
      message: { role: 'assistant', content: 'Done' },
      done: true,
      output: { ok: true },
    }),
  })
}

/**
 * A host with every run in one in-memory Looms: the workspace runs that list sessions and the
 * sessions they launch. `LOOMS_RUN` answers the calls a headless start, outcome and answer make.
 */
const DATABASE_QUESTION = {
  questions: [
    {
      header: 'Database',
      question: 'Which database?',
      options: [
        { label: 'Postgres', description: 'Already running.' },
        { label: 'SQLite', description: 'One file.' },
      ],
      multiSelect: false,
    },
  ],
}

/** A lead that asks one question before it does anything, and reports the answer. */
function askingLead(): AgentDefinition {
  let turns = 0

  const askUser = asEffectsTool({
    name: 'ask_user',
    description: 'Ask the person',
    input: AskUserInput,
    effects: () => gate({ approvalId: 'ask_1', ...askUserGate(DATABASE_QUESTION) }),
    waitOn: { type: 'approval.decided' },
  })

  const ask = { id: 'tc_ask', name: 'ask_user', arguments: DATABASE_QUESTION }

  return defineAgent({
    name: 'lead',
    input: TextInput,
    instructions: 'Conduct.',
    conversational: true,
    tools: [askUser],
    runTurn: ({ messages }) => {
      turns += 1

      if (turns === 1) {
        return { message: { role: 'assistant', content: '', toolCalls: [ask] }, toolCalls: [ask] }
      }

      return {
        message: { role: 'assistant', content: `Heard: ${messages.at(-1)?.content ?? ''}` },
        done: true,
      }
    },
  })
}

/** A lead that calls `tool` once, and is done when the call settles. */
function callingLead(
  tool: ReturnType<typeof asEffectsTool>,
  name: string,
  args: { readonly [key: string]: JsonValue } = {},
): AgentDefinition {
  let turns = 0
  const call = { id: 'tc_1', name, arguments: args }

  return defineAgent({
    name: 'lead',
    input: TextInput,
    instructions: 'Conduct.',
    conversational: true,
    tools: [tool],
    runTurn: () => {
      turns += 1

      return turns === 1
        ? { message: { role: 'assistant', content: '', toolCalls: [call] }, toolCalls: [call] }
        : { message: { role: 'assistant', content: 'Done' }, done: true }
    },
  })
}

const REVIEW = {
  approvalId: 'pr_review_1',
  // Not a repository of the session, so an approved review stops before it reaches GitHub.
  fullName: 'acme/elsewhere',
  number: 7,
  commitId: 'abc123',
  summary: 'Two small things',
  verdict: 'comment',
  comments: [{ path: 'a.ts', line: 3, side: 'RIGHT', body: 'Rename this' }],
} as const

/** A tool that asks to submit a review the way the reviewer's `submit_review` does. */
const submitReview = asEffectsTool({
  name: 'submit_review',
  description: 'Propose submitting the drafted review',
  input: z.object({}),
  effects: () => [
    ...gate({
      approvalId: REVIEW.approvalId,
      title: 'Submit pull request review?',
      description: REVIEW.summary,
      actions: [
        { id: 'submit', label: 'Submit review', outcome: 'approve' },
        { id: 'discard', label: 'Discard', outcome: 'reject' },
      ],
    }),
    invoke(
      'shuttle.decideReviewGate',
      { ...REVIEW, comments: REVIEW.comments.map((comment) => ({ ...comment })) },
      'decide_review_1',
    ),
  ],
  waitOn: { type: 'approval.decided' },
})

interface MemoryHostOptions {
  readonly approvals?: ApprovalPolicy
  readonly lead?: AgentDefinition
  readonly worker?: AgentDefinition
  /** The host's environment port. */
  readonly environment?: EnvironmentPort
  /** What the sandbox reports for a setup it is asked to run. */
  readonly setupResult?: SetupResult
  /** The storage of the one session a test starts, for what a session keeps beside its log. */
  readonly storage?: DurableObjectStorage
}

/** A run's storage, held in a map. */
function runStorage(): DurableObjectStorage {
  const store = new Map<string, JsonValue>()

  // SAFETY: a value is read back as the type it was stored under, and a session's effects, its
  // plan and its progress use only these calls.
  return {
    get: async <T>(key: string) => store.get(key) as T | undefined,
    put: async (key: string, value: JsonValue) => {
      store.set(key, value)
    },
    delete: async (key: string) => store.delete(key),
    list: async () => new Map(store),
  } as DurableObjectStorage
}

function memoryHost({
  approvals,
  lead = stubAgent('lead'),
  worker = stubAgent('worker'),
  environment,
  setupResult = { status: 'skipped', exitCode: null, note: 'this sandbox runs no commands' },
  storage,
}: MemoryHostOptions = {}) {
  const setups: { runId: string; request: SetupRequest }[] = []
  const access = new Map<string, SessionAccess>()
  const started: Looms[] = []

  const looms = (): Looms => {
    const [running] = started

    if (running === undefined) {
      throw new Error('the run was reached before Looms started')
    }

    return running
  }

  const stubFor = (name: string) => ({
    getRun: () => looms().getRun(name),
    launch: async (args: { kind: string; definitionName: string; input?: JsonValue }) => {
      await looms().launchRun({ ...args, runId: name })
    },
    getAccess: async () => access.get(name) ?? null,
    setAccess: async (given: SessionAccess) => {
      access.set(name, given)
      return given
    },
    // A scheduled signal answers once its events are recorded, as the run's Durable Object does.
    signal: (events: readonly EventInput[], options?: { readonly wake?: 'await' | 'schedule' }) =>
      looms().signal(name, events, options),
    getSessionProgress: async () =>
      storage === undefined ? initialSessionProgress : readSessionProgress(storage),
    setHostPlan: (items: readonly PlanItem[]) =>
      recordHostPlan(
        {
          getRun: () => looms().getRun(name),
          signal: (events, options) => looms().signal(name, events, options),
        },
        planStore(storage),
        items,
      ),
  })

  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: the namespace answers getByName, the only method the headless API calls on it, and each stub answers the calls that API makes to a run.
  const namespace = { getByName: stubFor } as unknown as EngineEnv['LOOMS_RUN']

  // A sandbox with the session's repositories in place and nothing committed.
  const sandbox = {
    ensureRepos: async () => ({ ok: true }),
    hasWorktrees: async () => ({ here: true }),
    ensureWorktree: async () => ({ ok: true }),
    stackStatus: async (_runId: string, repo: string) => ({
      repo,
      currentStack: 1,
      currentLayer: 1,
      layers: [],
      stacks: [],
      pending: false,
    }),
    runSetup: async (runId: string, request: SetupRequest) => {
      setups.push({ runId, request })
      return setupResult
    },
  }

  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: the namespace answers getByName, and the sandbox the calls a pull request proposal makes to one.
  const sandboxes = { getByName: () => sandbox } as unknown as EngineEnv['SANDBOX']

  const env = fakeEnv(
    environment === undefined
      ? { LOOMS_RUN: namespace, SANDBOX: sandboxes }
      : { LOOMS_RUN: namespace, SANDBOX: sandboxes, ENVIRONMENT: environment },
  )

  started.push(
    createLooms({
      modules: [
        agent({
          definitions: [lead, worker, ...['aside', 'reflector'].map(stubAgent)],
        }),
        approval(),
        shuttleSession({
          teams: STUB_TEAMS,
          definitions: [codingSession],
          env,
          approvals,
          storage,
        }),
        workspace(),
      ],
    }),
  )

  const host: ShuttleHost = approvals === undefined ? { env } : { env, ports: { approvals } }

  return { host, access, looms: looms(), setups }
}

async function outcomeWhen(
  host: ShuttleHost,
  runId: string,
  state: SessionOutcome['state'],
): Promise<SessionOutcome> {
  const deadline = Date.now() + 5_000
  let last: SessionOutcome | null = null

  while (Date.now() < deadline) {
    // A run that has not been launched yet cannot be read.
    last = await headlessOutcome(host, runId).catch(() => null)

    if (last !== null && last.state === state) {
      return last
    }

    await sleep(20)
  }

  throw new Error(`the session never reached ${state}; last seen ${JSON.stringify(last)}`)
}

/** The run's events, once one of `type` is among them. */
async function eventsWhen(looms: Looms, runId: string, type: string) {
  const deadline = Date.now() + 5_000

  while (Date.now() < deadline) {
    const events = await looms.getEvents(runId)

    if (events.some((event) => event.type === type)) {
      return events
    }

    await sleep(20)
  }

  throw new Error(`the session never recorded ${type}`)
}

/** The run's events, once its plan has reached `revision`. */
async function eventsWhenPlan(looms: Looms, runId: string, revision: number) {
  const deadline = Date.now() + 5_000

  while (Date.now() < deadline) {
    const events = await looms.getEvents(runId)

    if (
      events.some(
        (event) =>
          event.type === 'shuttle.plan.updated' &&
          JSON.stringify(event.payload).includes(`"revision":${revision}`),
      )
    ) {
      return events
    }

    await sleep(20)
  }

  throw new Error(`the session's plan never reached revision ${revision}`)
}

/** An approvals port that answers every gate with `verdict`, and keeps what it was asked. */
function decidingPolicy(verdict: () => ApprovalVerdict) {
  const asked: ApprovalDecisionRequest[] = []

  const approvals: ApprovalPolicy = {
    expiresAfterMs: () => null,
    decide: async (opened) => {
      asked.push(opened)

      return verdict()
    },
  }

  return { approvals, asked }
}

const proposePullRequest = requestPullRequest({
  requestId: 'r1',
  title: 'Fix the test',
  body: '',
  draft: true,
})

const otherOrganization: ActingFor = { kind: 'organization', orgId: 'org2', service: 'build-host' }

const organization: ActingFor = { kind: 'organization', orgId: 'org1', service: 'build-host' }

/** Why a call was refused. Fails when it was not. */
async function refusal(call: Promise<unknown>): Promise<string> {
  try {
    await call
  } catch (cause) {
    return cause instanceof Error ? cause.message : String(cause)
  }

  throw new Error('expected the call to be refused')
}

const request = {
  acting: organization,
  brief: 'Fix the flaky checkout test',
  repositories: [
    {
      id: 'r1',
      dir: 'shop',
      label: 'acme/shop',
      defaultBranch: 'main',
      private: true,
      origin: {
        kind: 'github',
        owner: 'acme',
        name: 'shop',
        repositoryId: '42',
        installationId: 42,
      },
      store: null,
      hostRef: null,
    },
  ],
  metadata: { threadId: 'thr_1', workItemId: 'WI-7' },
  idempotencyKey: 'thr_1',
} as const

describe('a headless session, from start to finished', () => {
  test('starts from a repository and a brief and reports completed', async () => {
    const { host, access, looms } = memoryHost()

    try {
      const { runId } = await startHeadlessSession(host, request)

      expect(runId).toBe('o-org1-session_thr_1')
      expect(access.get(runId)).toEqual({ ownerId: null, memberIds: [], visibility: 'public' })

      expect(await outcomeWhen(host, runId, 'completed')).toEqual({
        state: 'completed',
        changes: [],
      })

      const run = await looms.getRun(runId)
      const session = run.rootThreadId === null ? undefined : run.threads[run.rootThreadId]

      expect(session?.kind).toBe('shuttle-session')

      expect(session?.state).toMatchObject({
        goal: 'Fix the flaky checkout test',
        folderId: null,
        hostMetadata: { threadId: 'thr_1', workItemId: 'WI-7' },
        repos: [{ id: 'r1', dir: 'shop', origin: { kind: 'github', installationId: 42 } }],
      })
    } finally {
      await looms.stop()
    }
  })

  test('asking again with the same key finds the session it started', async () => {
    const { host, looms } = memoryHost()

    try {
      const first = await startHeadlessSession(host, request)

      await outcomeWhen(host, first.runId, 'completed')

      const again = await startHeadlessSession(host, request)

      expect(again.runId).toBe(first.runId)

      expect((await looms.listRuns()).filter((id) => id.includes('session_'))).toEqual([
        first.runId,
      ])
    } finally {
      await looms.stop()
    }
  })

  test('is blocked on a pull request proposal until the host decides it', async () => {
    const { host, looms } = memoryHost()

    try {
      const { runId } = await startHeadlessSession(host, request)

      await outcomeWhen(host, runId, 'completed')

      await looms.signal(runId, [
        requestPullRequest({ requestId: 'r1', title: 'Fix the test', body: '', draft: true }),
      ])

      const blocked = await outcomeWhen(host, runId, 'blocked')

      expect(blocked).toMatchObject({
        state: 'blocked',
        question: { approvalId: 'pr_publish_r1', kind: 'publish-pull-request', expiresAt: null },
      })

      await answerHeadlessQuestion(
        host,
        runId,
        'pr_publish_r1',
        { decision: 'reject' },
        organization,
      )

      expect(await outcomeWhen(host, runId, 'completed')).toEqual({
        state: 'completed',
        changes: [],
      })
    } finally {
      await looms.stop()
    }
  })

  test("is blocked on an agent's question until the host answers it", async () => {
    const { host, looms } = memoryHost({ lead: askingLead() })

    try {
      const { runId } = await startHeadlessSession(host, request)

      expect(await outcomeWhen(host, runId, 'blocked')).toEqual({
        state: 'blocked',
        question: {
          approvalId: 'ask_1',
          title: 'Which database?',
          description: null,
          kind: 'question',
          asks: DATABASE_QUESTION,
          expiresAt: null,
        },
        changes: [],
      })

      await answerHeadlessQuestion(host, runId, 'ask_1', { text: 'Postgres' }, organization)

      expect((await outcomeWhen(host, runId, 'completed')).state).toBe('completed')

      const answered = (await looms.getEvents(runId)).find(
        (event) => event.type === 'approval.decided',
      )

      expect(answered).toMatchObject({
        origin: { type: 'external', actorId: 'service_build-host' },
        payload: {
          approvalId: 'ask_1',
          outcome: 'approve',
          payload: { answers: [{ question: 'Which database?', selected: [], other: 'Postgres' }] },
        },
      })
    } finally {
      await looms.stop()
    }
  })

  test("an approval after the host's expiry publishes nothing", async () => {
    const { host, looms } = memoryHost({ approvals: { expiresAfterMs: () => 1 } })

    try {
      const { runId } = await startHeadlessSession(host, request)

      await outcomeWhen(host, runId, 'completed')

      await looms.signal(runId, [
        requestPullRequest({ requestId: 'r1', title: 'Fix the test', body: '', draft: true }),
      ])

      const blocked = await outcomeWhen(host, runId, 'blocked')

      expect(blocked.state === 'blocked' && blocked.question.expiresAt).toBeNumber()

      await sleep(10)

      await answerHeadlessQuestion(
        host,
        runId,
        'pr_publish_r1',
        { decision: 'approve' },
        organization,
      )

      await outcomeWhen(host, runId, 'completed')

      const events = await looms.getEvents(runId)

      expect(events.some((event) => event.type === 'shuttle.pr.published')).toBe(false)

      const discarded = Discarded.parse(
        events.find((event) => event.type === 'shuttle.pr.discarded')?.payload,
      )

      expect(discarded.approvalId).toBe('pr_publish_r1')
      expect(discarded.message).toContain('expired')
    } finally {
      await looms.stop()
    }
  })

  test('words do not decide a pull request proposal, and it stays open', async () => {
    const { host, looms } = memoryHost()

    try {
      const { runId } = await startHeadlessSession(host, request)

      await outcomeWhen(host, runId, 'completed')

      await looms.signal(runId, [
        requestPullRequest({ requestId: 'r1', title: 'Fix the test', body: '', draft: true }),
      ])

      await outcomeWhen(host, runId, 'blocked')

      expect(
        await refusal(
          answerHeadlessQuestion(host, runId, 'pr_publish_r1', { text: 'Not yet' }, organization),
        ),
      ).toContain('decided with { decision }')

      expect(
        await refusal(answerHeadlessQuestion(host, runId, 'pr_publish_r1', null, organization)),
      ).toContain('decided with { decision }')

      expect((await headlessOutcome(host, runId)).state).toBe('blocked')

      const events = await looms.getEvents(runId)

      expect(events.some((event) => event.type === 'approval.decided')).toBe(false)
    } finally {
      await looms.stop()
    }
  })

  test("a decision does not answer an agent's question", async () => {
    const { host, looms } = memoryHost({ lead: askingLead() })

    try {
      const { runId } = await startHeadlessSession(host, request)

      await outcomeWhen(host, runId, 'blocked')

      expect(
        await refusal(
          answerHeadlessQuestion(host, runId, 'ask_1', { decision: 'approve' }, organization),
        ),
      ).toContain('answered with { answers } or { text }')

      expect((await headlessOutcome(host, runId)).state).toBe('blocked')
    } finally {
      await looms.stop()
    }
  })

  test('an answer to a question the session does not have open is refused', async () => {
    const { host, looms } = memoryHost()

    try {
      const { runId } = await startHeadlessSession(host, request)

      await outcomeWhen(host, runId, 'completed')

      expect(
        await refusal(
          answerHeadlessQuestion(host, runId, 'ask_9', { text: 'Postgres' }, organization),
        ),
      ).toContain('no open question')
    } finally {
      await looms.stop()
    }
  })

  test("a person's session is not answered by someone it is not shared with", async () => {
    const { host, looms } = memoryHost({ lead: askingLead() })

    const actor = { orgId: 'org1', role: 'member', email: '' } as const
    const ada: ActingFor = { kind: 'person', actor: { ...actor, userId: 'u1', name: 'Ada' } }
    const grace: ActingFor = { kind: 'person', actor: { ...actor, userId: 'u2', name: 'Grace' } }

    try {
      const { runId } = await startHeadlessSession(host, { ...request, acting: ada })

      await outcomeWhen(host, runId, 'blocked')

      expect(
        await refusal(answerHeadlessQuestion(host, runId, 'ask_1', { text: 'Postgres' }, grace)),
      ).toContain('private to someone else')

      expect(
        await refusal(
          answerHeadlessQuestion(host, runId, 'ask_1', { text: 'Postgres' }, organization),
        ),
      ).toContain('private to someone else')

      await answerHeadlessQuestion(host, runId, 'ask_1', { text: 'Postgres' }, ada)

      expect((await outcomeWhen(host, runId, 'completed')).state).toBe('completed')
    } finally {
      await looms.stop()
    }
  })

  test("answering for another organization's session is refused", async () => {
    const { host, looms } = memoryHost()

    try {
      const { runId } = await startHeadlessSession(host, request)

      expect(
        answerHeadlessQuestion(host, runId, 'pr_publish_r1', null, {
          kind: 'organization',
          orgId: 'org2',
          service: 'build-host',
        }),
      ).rejects.toThrow('another organization')
    } finally {
      await looms.stop()
    }
  })
})

describe("a gate the host's approvals port decides", () => {
  test('an approved proposal goes on to publish with no answer from the host', async () => {
    const { approvals, asked } = decidingPolicy(() => 'approve')
    const { host, looms } = memoryHost({ approvals })

    try {
      const { runId } = await startHeadlessSession(host, request)

      await outcomeWhen(host, runId, 'completed')
      await looms.signal(runId, [proposePullRequest])

      // The sandbox here has no commits and no GitHub behind it, so the publish that the approval
      // starts ends in `publish_failed`. That it ran at all is what the approval decides.
      const events = await eventsWhen(looms, runId, 'shuttle.pr.publish_failed')

      expect(asked).toHaveLength(1)

      expect(asked[0]).toMatchObject({
        kind: 'publish-pull-request',
        approvalId: 'pr_publish_r1',
        orgId: 'org1',
        ownerId: null,
        hostMetadata: { threadId: 'thr_1', workItemId: 'WI-7' },
        proposal: {
          title: 'Fix the test',
          draft: true,
          repositories: [{ id: 'r1', label: 'acme/shop', origin: 'github' }],
          baseBranch: 'main',
          stack: { id: 1, layer: 1, parentPullRequest: null, restacks: [] },
          existingPullRequest: null,
        },
      })

      const decisions = events.filter((event) => event.type === 'approval.decided')

      expect(decisions).toHaveLength(1)

      expect(decisions[0]).toMatchObject({
        origin: { type: 'external', actorId: 'host-policy' },
        payload: { approvalId: 'pr_publish_r1', actionId: 'approve', outcome: 'approve' },
      })

      expect(events.some((event) => event.type === 'approval.requested')).toBe(true)
      expect(events.some((event) => event.type === 'shuttle.pr.discarded')).toBe(false)
      expect((await headlessOutcome(host, runId)).state).not.toBe('blocked')
    } finally {
      await looms.stop()
    }
  })

  test('a rejected proposal publishes nothing, and the session says so', async () => {
    const { approvals } = decidingPolicy(() => 'reject')
    const { host, looms } = memoryHost({ approvals })

    try {
      const { runId } = await startHeadlessSession(host, request)

      await outcomeWhen(host, runId, 'completed')
      await looms.signal(runId, [proposePullRequest])

      const events = await eventsWhen(looms, runId, 'shuttle.pr.discarded')

      expect(events.find((event) => event.type === 'approval.decided')).toMatchObject({
        origin: { type: 'external', actorId: 'host-policy' },
        payload: { approvalId: 'pr_publish_r1', actionId: 'discard', outcome: 'reject' },
      })

      const discarded = Discarded.parse(
        events.find((event) => event.type === 'shuttle.pr.discarded')?.payload,
      )

      expect(discarded.approvalId).toBe('pr_publish_r1')
      expect(discarded.message).toContain("host's approval policy rejected")

      expect(events.some((event) => event.type.startsWith('shuttle.pr.publish'))).toBe(false)

      expect(await outcomeWhen(host, runId, 'completed')).toEqual({
        state: 'completed',
        changes: [],
      })
    } finally {
      await looms.stop()
    }
  })

  test('an undecided proposal waits for the host, as one with no policy does', async () => {
    const { approvals, asked } = decidingPolicy(() => 'undecided')
    const { host, looms } = memoryHost({ approvals })

    try {
      const { runId } = await startHeadlessSession(host, request)

      await outcomeWhen(host, runId, 'completed')
      await looms.signal(runId, [proposePullRequest])

      expect(await outcomeWhen(host, runId, 'blocked')).toMatchObject({
        state: 'blocked',
        question: { approvalId: 'pr_publish_r1', kind: 'publish-pull-request', expiresAt: null },
      })

      expect(asked).toHaveLength(1)

      const events = await looms.getEvents(runId)

      expect(events.some((event) => event.type === 'approval.decided')).toBe(false)

      await answerHeadlessQuestion(
        host,
        runId,
        'pr_publish_r1',
        { decision: 'reject' },
        organization,
      )

      expect((await outcomeWhen(host, runId, 'completed')).state).toBe('completed')
      // Asked when the gate opened, and not again when someone answered it.
      expect(asked).toHaveLength(1)
    } finally {
      await looms.stop()
    }
  })

  test('a policy that throws leaves the proposal waiting, with its expiry', async () => {
    const { host, looms } = memoryHost({
      approvals: {
        expiresAfterMs: () => 60_000,
        decide: async () => {
          throw new Error('the policy service is down')
        },
      },
    })

    try {
      const { runId } = await startHeadlessSession(host, request)

      await outcomeWhen(host, runId, 'completed')
      await looms.signal(runId, [proposePullRequest])

      const blocked = await outcomeWhen(host, runId, 'blocked')

      expect(blocked).toMatchObject({
        state: 'blocked',
        question: { approvalId: 'pr_publish_r1', kind: 'publish-pull-request' },
      })

      expect(blocked.state === 'blocked' && blocked.question.expiresAt).toBeNumber()

      const events = await looms.getEvents(runId)

      expect(events.some((event) => event.type === 'approval.decided')).toBe(false)
    } finally {
      await looms.stop()
    }
  })
})

describe("a gate an agent opens, decided by the host's approvals port", () => {
  test("an agent's rejected proposal is discarded, and the agent goes on", async () => {
    const { approvals, asked } = decidingPolicy(() => 'reject')

    const { host, looms } = memoryHost({
      approvals,
      lead: callingLead(createProposePullRequestTool(), 'propose_pull_request', {
        title: 'Fix the test',
        body: '',
      }),
    })

    try {
      const { runId } = await startHeadlessSession(host, request)
      const events = await eventsWhen(looms, runId, 'shuttle.pr.discarded')

      expect(asked).toHaveLength(1)
      expect(asked[0]).toMatchObject({ kind: 'publish-pull-request', orgId: 'org1' })

      expect(events.find((event) => event.type === 'approval.decided')).toMatchObject({
        origin: { type: 'external', actorId: 'host-policy' },
        payload: { outcome: 'reject' },
      })

      // The proposal comes round again in the session's mailbox after it was decided, and is not
      // taken for a new one: the session ends up with nothing open.
      expect(await outcomeWhen(host, runId, 'completed')).toEqual({
        state: 'completed',
        changes: [],
      })
    } finally {
      await looms.stop()
    }
  })

  test("an agent's approved proposal goes on to publish", async () => {
    const { approvals } = decidingPolicy(() => 'approve')

    const { host, looms } = memoryHost({
      approvals,
      lead: callingLead(createProposePullRequestTool(), 'propose_pull_request', {
        title: 'Fix the test',
        body: '',
      }),
    })

    try {
      const { runId } = await startHeadlessSession(host, request)
      const events = await eventsWhen(looms, runId, 'shuttle.pr.publish_failed')

      expect(events.some((event) => event.type === 'shuttle.pr.discarded')).toBe(false)
      expect((await outcomeWhen(host, runId, 'completed')).state).toBe('completed')
    } finally {
      await looms.stop()
    }
  })

  test('an approved review is submitted as the agent drafted it', async () => {
    const { approvals, asked } = decidingPolicy(() => 'approve')

    const { host, looms } = memoryHost({
      approvals,
      lead: callingLead(submitReview, 'submit_review'),
    })

    try {
      const { runId } = await startHeadlessSession(host, request)

      // The session takes the approval as the go-ahead and tries to send the review, which stops
      // at a repository this session does not have.
      const events = await eventsWhen(looms, runId, 'shuttle.review.submit_failed')

      expect(asked).toEqual([
        {
          kind: 'submit-review',
          approvalId: 'pr_review_1',
          orgId: 'org1',
          ownerId: null,
          hostMetadata: { threadId: 'thr_1', workItemId: 'WI-7' },
          proposal: {
            repository: 'acme/elsewhere',
            number: 7,
            verdict: 'comment',
            summary: 'Two small things',
            commentCount: 1,
          },
        },
      ])

      expect(events.find((event) => event.type === 'approval.decided')).toMatchObject({
        origin: { type: 'external', actorId: 'host-policy' },
        payload: {
          approvalId: 'pr_review_1',
          actionId: 'submit',
          outcome: 'approve',
          payload: { summary: 'Two small things', verdict: 'comment', number: 7 },
        },
      })

      expect((await outcomeWhen(host, runId, 'completed')).state).toBe('completed')
    } finally {
      await looms.stop()
    }
  })

  test('a rejected review is not submitted', async () => {
    const { approvals } = decidingPolicy(() => 'reject')

    const { host, looms } = memoryHost({
      approvals,
      lead: callingLead(submitReview, 'submit_review'),
    })

    try {
      const { runId } = await startHeadlessSession(host, request)
      const events = await eventsWhen(looms, runId, 'approval.decided')

      expect(events.find((event) => event.type === 'approval.decided')).toMatchObject({
        origin: { type: 'external', actorId: 'host-policy' },
        payload: { approvalId: 'pr_review_1', actionId: 'discard', outcome: 'reject' },
      })

      expect((await outcomeWhen(host, runId, 'completed')).state).toBe('completed')

      const after = await looms.getEvents(runId)

      expect(after.some((event) => event.type.startsWith('shuttle.review.'))).toBe(false)
    } finally {
      await looms.stop()
    }
  })

  test('an undecided review waits for the host', async () => {
    const { approvals } = decidingPolicy(() => 'undecided')

    const { host, looms } = memoryHost({
      approvals,
      lead: callingLead(submitReview, 'submit_review'),
    })

    try {
      const { runId } = await startHeadlessSession(host, request)

      expect(await outcomeWhen(host, runId, 'blocked')).toMatchObject({
        state: 'blocked',
        question: { approvalId: 'pr_review_1', kind: 'submit-review' },
      })
    } finally {
      await looms.stop()
    }
  })
})

describe('a message to a headless session', () => {
  test('is recorded as from whoever the host acts for, and the session takes it up', async () => {
    const { host, looms } = memoryHost()

    try {
      const { runId } = await startHeadlessSession(host, request)

      await outcomeWhen(host, runId, 'completed')

      const sent = await headlessSessions(host).message(
        runId,
        { text: 'Also fix the cart test', messageId: 'm1', kind: 'task' },
        organization,
      )

      expect(sent).toEqual({ messageId: 'm1' })

      const events = await eventsWhen(looms, runId, 'shuttle.routed')

      expect(events.find((event) => event.type === 'shuttle.user.said')).toMatchObject({
        origin: { type: 'external', actorId: 'service_build-host' },
        payload: {
          messageId: 'm1',
          text: 'Also fix the cart test',
          forceKind: 'task',
          author: { id: 'service_build-host', name: 'build-host' },
        },
      })

      // The same message again adds nothing.
      await sendHeadlessMessage(
        host,
        runId,
        { text: 'Also fix the cart test', messageId: 'm1' },
        organization,
      )

      const said = (await looms.getEvents(runId)).filter(
        (event) => event.type === 'shuttle.user.said',
      )

      expect(said).toHaveLength(1)
      expect((await outcomeWhen(host, runId, 'completed')).state).toBe('completed')
    } finally {
      await looms.stop()
    }
  })

  test('is given a message id when the host names none', async () => {
    const { host, looms } = memoryHost()

    try {
      const { runId } = await startHeadlessSession(host, request)

      await outcomeWhen(host, runId, 'completed')

      const { messageId } = await sendHeadlessMessage(host, runId, { text: 'Thanks' }, organization)

      expect(messageId).not.toBe('')
    } finally {
      await looms.stop()
    }
  })

  test('is refused with no text, from another organization, or for a session not shared', async () => {
    const { host, looms } = memoryHost()

    const actor = { orgId: 'org1', role: 'member', email: '' } as const
    const ada: ActingFor = { kind: 'person', actor: { ...actor, userId: 'u1', name: 'Ada' } }

    try {
      const { runId } = await startHeadlessSession(host, { ...request, acting: ada })

      await outcomeWhen(host, runId, 'completed')

      const send = async (text: string, acting: ActingFor) => {
        await sendHeadlessMessage(host, runId, { text }, acting)
      }

      expect(await refusal(send('  ', ada))).toContain('needs text')
      expect(await refusal(send('Hello', otherOrganization))).toContain('another organization')
      expect(await refusal(send('Hello', organization))).toContain('private to someone else')

      const events = await looms.getEvents(runId)

      expect(events.some((event) => event.type === 'shuttle.user.said')).toBe(false)
    } finally {
      await looms.stop()
    }
  })
})

describe('stopping a headless session', () => {
  test("stops the turn its agent is in, recorded as the host's doing", async () => {
    const { host, looms } = memoryHost({ lead: askingLead() })

    try {
      const { runId } = await startHeadlessSession(host, request)

      await outcomeWhen(host, runId, 'blocked')

      const { stopped } = await headlessSessions(host).stop(runId, organization)

      expect(stopped).toHaveLength(1)

      const stops = (await looms.getEvents(runId)).filter(
        (event) => event.type === 'agent.turn.stopped',
      )

      expect(stops).toHaveLength(1)

      expect(stops[0]).toMatchObject({
        threadId: stopped[0],
        origin: { type: 'external', actorId: 'service_build-host' },
      })
    } finally {
      await looms.stop()
    }
  })

  test('stops nothing in a session whose agents have finished', async () => {
    const { host, looms } = memoryHost()

    try {
      const { runId } = await startHeadlessSession(host, request)

      await outcomeWhen(host, runId, 'completed')

      // Its lead is still open for the next message, but at rest: no turn to stop.
      const { stopped } = await stopHeadlessSession(host, runId, organization)

      expect(stopped).toEqual([])

      expect(
        (await looms.getEvents(runId)).some((event) => event.type === 'agent.turn.stopped'),
      ).toBe(false)

      expect(
        await refusal(stopHeadlessSession(host, runId, organization, 'thr_missing').then(() => {})),
      ).toContain('no agent at work')
    } finally {
      await looms.stop()
    }
  })

  test('stopped again, stops nothing more: an agent at rest has no turn to stop', async () => {
    const { lead, heard } = stallingLead()
    const { host, looms } = memoryHost({ lead })

    try {
      const { runId } = await startHeadlessSession(host, request)

      while (heard.length === 0) {
        await sleep(20)
      }

      expect((await stopHeadlessSession(host, runId, organization)).stopped).toHaveLength(1)
      expect((await stopHeadlessSession(host, runId, organization)).stopped).toEqual([])

      const stops = (await looms.getEvents(runId)).filter(
        (event) => event.type === 'agent.turn.stopped',
      )

      expect(stops).toHaveLength(1)
    } finally {
      await looms.stop()
    }
  })

  test('is refused from another organization, or for a session not shared', async () => {
    const { host, looms } = memoryHost({ lead: askingLead() })

    const actor = { orgId: 'org1', role: 'member', email: '' } as const
    const ada: ActingFor = { kind: 'person', actor: { ...actor, userId: 'u1', name: 'Ada' } }

    try {
      const { runId } = await startHeadlessSession(host, { ...request, acting: ada })

      await outcomeWhen(host, runId, 'blocked')

      const stop = async (acting: ActingFor) => {
        await stopHeadlessSession(host, runId, acting)
      }

      expect(await refusal(stop(otherOrganization))).toContain('another organization')
      expect(await refusal(stop(organization))).toContain('private to someone else')

      const events = await looms.getEvents(runId)

      expect(events.some((event) => event.type === 'agent.turn.stopped')).toBe(false)
      expect((await headlessOutcome(host, runId)).state).toBe('blocked')
    } finally {
      await looms.stop()
    }
  })
})

describe('a headless session with an environment', () => {
  const SECRET = 'npm_s3cr3t_value_that_must_not_leak'

  const environment = {
    scope: 'team-1',
    setup: [{ repo: 'r1', command: 'bun install' }],
    env: ['NPM_TOKEN', 'MISSING'],
  }

  test('runs each setup once in the sandbox with the values, and reports it on the session', async () => {
    const asked: { runId: string; scope: string | null; names: readonly string[] }[] = []

    const port: EnvironmentPort = {
      values: async (asking) => {
        asked.push({ runId: asking.runId, scope: asking.scope, names: [...asking.names] })
        return { NPM_TOKEN: SECRET, UNASKED: 'never' }
      },
    }

    const { host, looms, setups } = memoryHost({
      environment: port,
      setupResult: { status: 'ok', exitCode: 0, note: 'installed 12 packages' },
    })

    try {
      const { runId } = await startHeadlessSession(host, {
        ...request,
        environment,
        changeBranches: { prefix: 'changes/t1-s1' },
      })

      const events = await eventsWhen(looms, runId, 'shuttle.setup.ran')
      const ran = events.filter((event) => event.type === 'shuttle.setup.ran')

      expect(ran.map((event) => event.payload)).toEqual([
        { repo: 'r1', status: 'ok', exitCode: 0, note: 'installed 12 packages' },
      ])

      // In the session's worktree of that repository, with only the names asked for.
      expect(setups[0]).toEqual({
        runId,
        request: { dir: 'shop', command: 'bun install', env: { NPM_TOKEN: SECRET } },
      })

      expect(asked[0]).toEqual({ runId, scope: 'team-1', names: ['NPM_TOKEN', 'MISSING'] })

      const run = await looms.getRun(runId)
      const session = run.rootThreadId === null ? undefined : run.threads[run.rootThreadId]

      expect(session?.state).toMatchObject({
        environment,
        changeBranches: { prefix: 'changes/t1-s1' },
        setupReported: true,
      })

      // The value is in no event and no state of the session.
      const everything = JSON.stringify([events, run, await looms.getEvents(runId)])

      expect(everything).toContain('NPM_TOKEN')
      expect(everything).not.toContain(SECRET)
    } finally {
      await looms.stop()
    }
  })

  test('a session with no setup runs none and reports none', async () => {
    const { host, looms, setups } = memoryHost()

    try {
      const { runId } = await startHeadlessSession(host, {
        ...request,
        environment: { scope: null, setup: [], env: ['NPM_TOKEN'] },
      })

      await outcomeWhen(host, runId, 'completed')

      expect(setups).toEqual([])

      expect(
        (await looms.getEvents(runId)).some((event) => event.type === 'shuttle.setup.ran'),
      ).toBe(false)
    } finally {
      await looms.stop()
    }
  })
})

/**
 * A lead whose first turn lasts until it is stopped, and whose second answers the last line
 * it heard once `release` is called. It keeps the lines each turn was given.
 */
function stallingLead() {
  const heard: string[][] = []
  const { promise: released, resolve: release } = Promise.withResolvers<void>()

  const lead = defineAgent({
    name: 'lead',
    input: TextInput,
    instructions: 'Conduct.',
    conversational: true,
    runTurn: async ({ messages, signal }) => {
      heard.push(messages.map((message) => message.content))

      if (heard.length === 1) {
        await new Promise((resolve) => {
          signal?.addEventListener('abort', resolve)
        })

        return { message: { role: 'assistant', content: 'Cut short' } }
      }

      await released

      return {
        message: { role: 'assistant', content: `Heard: ${String(messages.at(-1)?.content)}` },
        done: true,
      }
    },
  })

  return { lead, heard, release }
}

describe('a stopped headless session, sent a message', () => {
  test('reads as working until it has done what it was sent, and goes on with its conversation', async () => {
    const { lead, heard, release } = stallingLead()
    const { host, looms } = memoryHost({ lead })

    try {
      const { runId } = await startHeadlessSession(host, request)

      // The lead is inside its first turn.
      while (heard.length === 0) {
        await sleep(20)
      }

      await sleep(100)

      const { stopped } = await stopHeadlessSession(host, runId, organization)

      expect(stopped).toHaveLength(1)

      await sendHeadlessMessage(
        host,
        runId,
        { text: 'Carry on from where you stopped.', messageId: 'm_resume', kind: 'task' },
        organization,
      )

      // From the moment the message is recorded until the lead answers it, never finished.
      const seen = new Set<string>()

      while (heard.length < 2) {
        seen.add((await headlessOutcome(host, runId)).state)
        await sleep(5)
      }

      seen.add((await headlessOutcome(host, runId)).state)
      expect([...seen]).toEqual(['working'])

      release()

      expect(await outcomeWhen(host, runId, 'completed')).toEqual({
        state: 'completed',
        changes: [],
      })

      // The second turn was given the brief the session started with, then the message.
      expect(heard[1]?.[0]).toContain('Fix the flaky checkout test')
      expect(heard[1]?.at(-1)).toBe('Carry on from where you stopped.')
    } finally {
      await looms.stop()
    }
  })

  test('answers once more and comes to rest when it was stopped with a message waiting', async () => {
    const { lead, heard, release } = stallingLead()
    const { host, looms } = memoryHost({ lead })

    try {
      const { runId } = await startHeadlessSession(host, request)

      while (heard.length === 0) {
        await sleep(20)
      }

      // A message the lead has not answered yet, waiting behind the turn it is in.
      await sendHeadlessMessage(
        host,
        runId,
        { text: 'Also check the cart page.', messageId: 'm_waiting', kind: 'task' },
        organization,
      )

      await sleep(100)

      const { stopped } = await stopHeadlessSession(host, runId, organization)

      expect(stopped).toHaveLength(1)

      await sendHeadlessMessage(
        host,
        runId,
        { text: 'Carry on from where you stopped.', messageId: 'm_resume', kind: 'task' },
        organization,
      )

      release()

      await outcomeWhen(host, runId, 'completed')

      expect(heard.at(-1)?.at(-1)).toBe('Carry on from where you stopped.')

      // The stopped turn answered the waiting message once. Session events stay still, although
      // the reflection child can settle after the headless outcome.
      const settled = await looms.getEvents(runId)

      await sleep(200)

      const after = await looms.getEvents(runId)

      expect(after.filter((event) => event.type !== 'runtime.child.settled')).toEqual(
        settled.filter((event) => event.type !== 'runtime.child.settled'),
      )

      const stoppedReplies = settled.filter(
        (event) =>
          event.type === 'agent.reply' &&
          event.threadId === stopped[0] &&
          JSON.stringify(event.payload).includes('"status":"stopped"'),
      )

      expect(stoppedReplies).toHaveLength(1)
    } finally {
      await looms.stop()
    }
  })
})

/**
 * Refuses a conversation as a model provider does when a tool call is not followed directly by
 * its result: with a 400 that no retry gets past.
 */
function refuseUnansweredToolCalls(messages: readonly Message[]): void {
  messages.forEach((message, index) => {
    const calls = message.role === 'assistant' ? (message.toolCalls ?? []) : []
    const after = messages.slice(index + 1, index + 1 + calls.length)

    const unanswered = calls.filter(
      (call) => !after.some((next) => next.role === 'tool' && next.toolCallId === call.id),
    )

    if (unanswered.length > 0) {
      throw new LlmCallError(
        `messages.${index + 1}: tool_use ids were found without tool_result blocks immediately after: ${unanswered.map((call) => call.id).join(', ')}`,
        { status: 400, retryable: false },
      )
    }
  })
}

/**
 * A lead that delegates to a worker whose one tool call lasts until it is stopped. Both
 * check their conversation as a provider does before they answer, and keep what was refused.
 */
function delegatingLead() {
  const heard: string[][] = []
  const refused: string[] = []
  const { promise: toolRunning, resolve: toolStarted } = Promise.withResolvers<void>()
  const { promise: finished, resolve: finish } = Promise.withResolvers<void>()

  const longTool = defineTool({
    name: 'run_suite',
    description: 'Runs the whole test suite',
    handler: async (_input, { signal }) => {
      toolStarted()

      await Promise.race([
        finished,
        new Promise((resolve) => {
          signal?.addEventListener('abort', resolve)
        }),
      ])

      return { ok: false }
    },
  })

  const checked = (messages: readonly Message[]) => {
    try {
      refuseUnansweredToolCalls(messages)
    } catch (cause) {
      refused.push(cause instanceof Error ? cause.message : String(cause))
      throw cause
    }
  }

  const worker = defineAgent({
    name: 'worker',
    input: TextInput,
    instructions: 'Work.',
    tools: [longTool],
    runTurn: ({ messages }) => {
      checked(messages)

      const call = { id: 'tc_suite', name: 'run_suite', arguments: {} }

      return messages.some((message) => message.role === 'tool')
        ? { message: { role: 'assistant', content: 'Stopped' }, done: true, output: { ok: false } }
        : { message: { role: 'assistant', content: '', toolCalls: [call] }, toolCalls: [call] }
    },
  })

  const delegate = asAgentTool({ name: 'delegate', input: TextInput, agent: worker })
  const call = { id: 'tc_delegate', name: 'delegate', arguments: { text: 'Run the suite' } }

  const lead = defineAgent({
    name: 'lead',
    input: TextInput,
    instructions: 'Conduct.',
    conversational: true,
    tools: [delegate],
    runTurn: ({ messages }) => {
      checked(messages)
      heard.push(messages.map((message) => message.content))

      if (heard.length === 1) {
        return { message: { role: 'assistant', content: '', toolCalls: [call] }, toolCalls: [call] }
      }

      return {
        message: { role: 'assistant', content: `Heard: ${String(messages.at(-1)?.content)}` },
        done: true,
      }
    },
  })

  return { lead, worker, heard, refused, toolRunning, finish }
}

describe('a headless session stopped while its worker runs a tool, with a message steered to both', () => {
  test('goes on when sent a new message: the stopped call is answered where the model expects it', async () => {
    const { lead, worker, heard, refused, toolRunning, finish } = delegatingLead()
    const { host, looms } = memoryHost({ lead, worker })

    try {
      const { runId } = await startHeadlessSession(host, request)

      await toolRunning

      // An idea is steered to the lead, waiting on its delegate call, and to the worker.
      await sendHeadlessMessage(
        host,
        runId,
        { text: 'Skip the slow tests.', messageId: 'm_idea', kind: 'idea' },
        organization,
      )

      const deadline = Date.now() + 5_000

      while (
        (await looms.getEvents(runId)).filter((event) => event.type === 'agent.steered').length <
          2 &&
        Date.now() < deadline
      ) {
        await sleep(20)
      }

      await sleep(100)

      const { stopped } = await stopHeadlessSession(host, runId, organization)

      // The lead, waiting on its delegate call, and the worker, inside its tool call.
      expect(stopped).toHaveLength(2)

      await sendHeadlessMessage(
        host,
        runId,
        { text: 'Carry on from where you stopped.', messageId: 'm_resume', kind: 'task' },
        organization,
      )

      await outcomeWhen(host, runId, 'completed')

      expect(refused).toEqual([])
      expect(heard.at(-1)?.at(-1)).toBe('Carry on from where you stopped.')
    } finally {
      finish()
      await looms.stop()
    }
  })
})

/** A lead that writes the plan once: it finishes the build, renames it, and adds a step. */
function planningLead(): AgentDefinition {
  return callingLead(createUpdatePlanTool(), 'update_plan', {
    items: [
      { id: 'build', title: 'Something else', status: 'completed', detail: 'Tests pass.' },
      { id: 'tests', title: 'Write the tests', status: 'in_progress' },
    ],
  })
}

describe("a headless session's plan and progress", () => {
  const design: PlanItem = { id: 'design', title: 'Agree the design', status: 'completed' }
  const build: PlanItem = { id: 'build', title: 'Build the page', status: 'pending' }

  test('starts with the plan its host laid out, which its lead moves along', async () => {
    const storage = runStorage()
    const { host, looms } = memoryHost({ lead: planningLead(), storage })
    const reports: { progress: SessionProgress; changed: readonly SessionProgressKey[] }[] = []

    try {
      const { runId } = await startHeadlessSession(host, { ...request, plan: [design, build] })

      await outcomeWhen(host, runId, 'completed')

      const plans = (await looms.getEvents(runId)).filter(
        (event) => event.type === 'shuttle.plan.updated',
      )

      expect(plans.map((event) => event.payload)).toMatchObject([
        { revision: 1, source: 'host', by: 'host', items: [design, build] },
        {
          revision: 2,
          source: 'agent',
          toolCallId: 'tc_1',
          items: [
            // The host's steps stay, under the host's titles, where the host put them.
            design,
            { id: 'build', title: 'Build the page', status: 'completed', detail: 'Tests pass.' },
            { id: 'tests', title: 'Write the tests', status: 'in_progress' },
          ],
        },
      ])

      // The run's progress projector, given the session's log as the run's object gives it.
      const projector = createSessionProgressProjector(
        host.env,
        runId,
        storage,
        async (progress, changed) => {
          reports.push({ progress, changed })
        },
      )

      await projector.project(await looms.getEvents(runId))

      const progress = await headlessProgress(host, runId)

      expect(progress).toMatchObject({
        version: 1,
        activity: 'idle',
        question: null,
        previews: [],
        plan: { revision: 2, source: 'agent' },
      })

      expect(progress.plan.items.map((item) => `${item.id}:${item.status}`)).toEqual([
        'design:completed',
        'build:completed',
        'tests:in_progress',
      ])

      expect(reports).toEqual([{ progress, changed: ['agents', 'plan'] }])

      // The host lays the plan out anew: its list is the plan, and the agent's own step is gone.
      const replaced = await headlessSessions(host).setPlan(
        runId,
        [
          design,
          { ...build, status: 'completed' },
          { id: 'ship', title: 'Ship it', status: 'pending' },
        ],
        organization,
      )

      expect(replaced).toMatchObject({ revision: 3, source: 'host' })

      await projector.project(await eventsWhenPlan(looms, runId, 3))

      expect((await headlessSessions(host).progress(runId)).plan).toEqual(replaced)
      expect(reports.at(-1)?.changed).toEqual(['plan'])
    } finally {
      await looms.stop()
    }
  })

  test("tells its lead the host's steps and their ids: at the start, in each answer, and when the host replaces them", async () => {
    const heard: string[][] = []

    // A lead that writes a plan of its own, under an id of its own, as one that was never told
    // the host's ids would.
    const call = {
      id: 'tc_1',
      name: 'update_plan',
      arguments: { items: [{ id: 'mine', title: 'A step of my own', status: 'in_progress' }] },
    }

    const lead = defineAgent({
      name: 'lead',
      input: TextInput,
      instructions: 'Conduct.',
      conversational: true,
      tools: [createUpdatePlanTool()],
      runTurn: ({ messages }) => {
        heard.push(messages.map((message) => message.content))

        return heard.length === 1
          ? { message: { role: 'assistant', content: '', toolCalls: [call] }, toolCalls: [call] }
          : { message: { role: 'assistant', content: 'Noted' } }
      },
    })

    const { host, looms } = memoryHost({ lead, storage: runStorage() })

    const turns = async (count: number) => {
      const deadline = Date.now() + 5_000

      while (heard.length < count && Date.now() < deadline) {
        await sleep(20)
      }

      expect(heard.length).toBeGreaterThanOrEqual(count)
    }

    try {
      const { runId } = await startHeadlessSession(host, { ...request, plan: [design, build] })

      await turns(2)

      // What the lead starts with names the host's steps by the ids it moves them along under.
      const brief = heard[0]?.[0] ?? ''

      expect(brief).toContain(HOST_PLAN_OPENING)
      expect(brief).toContain('- design (completed): Agree the design')
      expect(brief).toContain('- build (pending): Build the page')

      // The answer to its call is the plan as recorded: its own step, and the host's put back.
      const answer = heard[1]?.at(-1) ?? ''

      expect(answer).toContain('"mine"')
      expect(answer).toContain('"design"')
      expect(answer).toContain('"build"')
      expect(answer).toContain('"revision":2')

      await headlessSessions(host).setPlan(
        runId,
        [{ id: 'ship', title: 'Ship it', status: 'pending' }],
        organization,
      )

      await turns(3)

      // The host's new steps reach the lead as a message, which starts its next turn.
      const notice = heard[2]?.at(-1) ?? ''

      expect(notice).toContain(HOST_PLAN_OPENING)
      expect(notice).toContain('- ship (pending): Ship it')
      expect(notice).not.toContain('design')

      const told = (await looms.getEvents(runId)).filter(
        (event) =>
          event.type === 'agent.steered' &&
          JSON.stringify(event.payload).includes('Plan from the host'),
      )

      // Once for the replacement, and not for the plan the session started with being recorded.
      expect(told).toHaveLength(1)
    } finally {
      await looms.stop()
    }
  })

  test("refuses a lead's plan that would pass the limit with the host's steps put back, and says why", async () => {
    const own = Array.from({ length: 50 }, (_, index) => ({
      id: `own-${index}`,
      title: `Step ${index}`,
      status: 'pending',
    }))

    const given: PlanItem[] = Array.from({ length: 40 }, (_, index) => ({
      id: `host-${index}`,
      title: `Step ${index}`,
      status: 'pending',
    }))

    const { host, looms } = memoryHost({
      lead: callingLead(createUpdatePlanTool(), 'update_plan', { items: own }),
      storage: runStorage(),
    })

    try {
      const { runId } = await startHeadlessSession(host, { ...request, plan: given })

      await outcomeWhen(host, runId, 'completed')

      const events = await looms.getEvents(runId)

      // The plan is the host's forty, as it was: nothing of ninety steps was recorded.
      expect(
        events
          .filter((event) => event.type === 'shuttle.plan.updated')
          .map((event) => event.payload),
      ).toMatchObject([{ revision: 1, source: 'host' }])

      const refusals = events
        .filter((event) => event.type === 'shuttle.plan.refused')
        .map((event) => JSON.stringify(event.payload))

      expect(refusals).toHaveLength(1)
      expect(refusals[0]).toContain('"toolCallId":"tc_1"')
      expect(refusals[0]).toContain('would hold 90')
    } finally {
      await looms.stop()
    }
  })

  test("a plan is the host's to set only for a session it may act on, and only a whole one", async () => {
    const { host, looms } = memoryHost({ storage: runStorage() })

    try {
      const { runId } = await startHeadlessSession(host, request)

      await outcomeWhen(host, runId, 'completed')

      expect(await refusal(setHeadlessPlan(host, runId, [build, build], organization))).toContain(
        'Two items',
      )

      expect(await refusal(setHeadlessPlan(host, runId, [build], otherOrganization))).toContain(
        'another organization',
      )

      expect(
        await refusal(
          startHeadlessSession(host, {
            ...request,
            idempotencyKey: 'thr_2',
            plan: [{ id: 'not an id', title: 'Build', status: 'pending' }],
          }),
        ),
      ).toContain('not an item id')
    } finally {
      await looms.stop()
    }
  })
})
