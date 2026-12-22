import { z } from 'zod'

import {
  AgentPolicy,
  askUserTextAnswers,
  orgOfRun,
  scopedRunId,
  type AskUserAnswers,
} from '@shuttle/api'
import { decodeRepoRefsSync, RepoRefInvalid, type RepoRef } from '@shuttle/core/repo-ref'
import {
  planProblem,
  type PlanItem,
  type SessionPlan,
  type SessionProgress,
} from '@shuttle/core/session-progress'
import {
  ENV_NAME,
  MAX_ENV_NAMES,
  MAX_SETUP_COMMAND,
  type SessionEnvironment,
} from '@shuttle/sandbox/environment'
import type { JsonValue, RunState } from '@swirls/looms/core'

import { ensureNamedWorkspace, ensureWorkspaceQuietly } from '../bootstrap'
import { personalWorkspaceRunId, workspaceRunId } from '../config'
import { parseHarness, type HarnessId } from '../harness'
import { loomsStub, type LoomsRunStub } from '../looms-stub'
import { resolveHost, type ShuttleHost } from '../ports/host'
import { actorOfActing, orgOfActing, ownerOfActing, type ActingFor } from '../ports/identity'
import { admitSessionStart } from '../ports/session-start'
import type { DefaultBranchesRefresh } from '../session/default-branches'
import { planItemJson, type JsonObjectBuilder } from '../session/json-object'
import {
  refreshAndReportSkills,
  type SessionSkills,
  type SkillsRefresh,
} from '../session/place-skills'
import { say, stopRequested } from '../session/signals'
import type { InterjectionKind } from '../session/thread'
import { canOpenSession, type Actor, type SessionAccess } from '../tenancy/access'
import { harnessOffered } from '../vendor/harnesses'
import { NO_FOLDER } from '../workspace/scope'
import { requestSession } from '../workspace/signals'
import {
  openQuestions,
  sessionOutcome,
  type QuestionKind,
  type SessionOutcome,
  type SessionQuestion,
} from './outcome'

/**
 * What a session gets besides its brief: a setup command per repository, and the environment
 * variable names whose values the host's `environment` port resolves for every agent run, command
 * and setup of the session. Names and commands only: values are never stored or sent in an event.
 */
export type HeadlessEnvironment = SessionEnvironment

export type {
  EnvironmentPort,
  EnvironmentRequest,
  SessionSetup,
} from '@shuttle/sandbox/environment'

export interface HeadlessSessionRequest {
  /** Who the session is for. A person's session is private to them; an organization's is open to it. */
  readonly acting: ActingFor
  /** What to do, in the words a person would give it. */
  readonly brief: string
  /**
   * 1..20, decoded with `decodeRepoRefs`: the repositories the session works in, as the host
   * names them. Shuttle reaches each through the host's ports (`git`, `store`,
   * `snapshots`), never by a name or a token it derives itself.
   */
  readonly repositories: readonly RepoRef[]
  /**
   * Per RepoRef id, the commit to start from: the snapshot is read and the checkout made at
   * exactly that commit, and the run fails at init ("<label> has no commit <sha>") when it cannot
   * be. A repository not named starts from the head of its `defaultBranch`. Every key must be an
   * id of `repositories`; values ^[0-9a-f]{40}$.
   */
  readonly baseShas?: Readonly<Record<string, string>>
  /**
   * Setup commands (at most one per repository, `repo` a RepoRef id of this request, run once in
   * the repository's worktree after the sandbox is prepared) and environment variable names
   * (^[A-Za-z_][A-Za-z0-9_]{0,127}$, at most 50) the host resolves through its `environment`
   * port. `scope` is handed to that port as it is.
   */
  readonly environment?: HeadlessEnvironment
  /**
   * Branches this session publishes are `<prefix>-<layer>`, or `<prefix>-<stack>-<layer>` for a
   * repository's second stack and after. Absent: Shuttle's own naming. Prefix:
   * ^[a-z0-9][a-z0-9/_-]{0,99}$, no "//", not ending in "/".
   */
  readonly changeBranches?: { readonly prefix: string }
  /**
   * What the host wants back later, such as the work item this session is for. Shuttle carries it
   * on the session and reads none of it. At most 32 entries; keys up to 64 characters, values up
   * to 2048.
   */
  readonly metadata?: Readonly<Record<string, string>>
  /** Names the session, so asking again with the same key finds it instead of starting another. */
  readonly idempotencyKey?: string
  /**
   * Which agent works the session. A vendor harness runs on the credential the host's
   * `credentials` port names, so a host that supplies an organization's own API keys picks the
   * vendor they are for. Left out, the session runs on the deployment's default harness.
   */
  readonly harness?: HarnessId
  /**
   * The name of the team of agents the session runs on: one of the teams the host offers
   * (`ShuttleHost.teams`). A name the host does not offer is refused. Left out, the session runs
   * on the host's default team.
   */
  readonly team?: string
  /** Applied before the first turn. Protected modes require an explicit native harness. */
  readonly initialPolicy?: AgentPolicy
  /**
   * The plan the host lays out for the session: its steps, in order, each with an id the host
   * chose. The session's lead is told to move them along with `update_plan`. It can add steps of
   * its own and change a step's status and detail, but it cannot remove or rename one of these.
   * Left out: the session has no plan until its lead writes one.
   */
  readonly plan?: readonly PlanItem[]
}

export interface HeadlessSession {
  readonly runId: string
}

export const MAX_METADATA_ENTRIES = 32
export const MAX_METADATA_KEY = 64
export const MAX_METADATA_VALUE = 2048

export const MAX_REPOSITORIES = 20

const SHA = /^[0-9a-f]{40}$/
const CHANGE_PREFIX = /^[a-z0-9][a-z0-9/_-]{0,99}$/

/** The longest scope an environment may carry. */
export const MAX_ENVIRONMENT_SCOPE = 200
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{1,64}$/

export class HeadlessRequestError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HeadlessRequestError'
  }
}

function checkMetadata(metadata: Readonly<Record<string, string>>): void {
  const entries = Object.entries(metadata)

  if (entries.length > MAX_METADATA_ENTRIES) {
    throw new HeadlessRequestError(`metadata has more than ${MAX_METADATA_ENTRIES} entries`)
  }

  for (const [key, value] of entries) {
    if (key === '' || key.length > MAX_METADATA_KEY) {
      throw new HeadlessRequestError(`metadata keys are 1 to ${MAX_METADATA_KEY} characters`)
    }

    if (value.length > MAX_METADATA_VALUE) {
      throw new HeadlessRequestError(`metadata values are at most ${MAX_METADATA_VALUE} characters`)
    }
  }
}

/** The request's repositories, decoded; a request a session could not work from is refused. */
function requestRepos(repositories: readonly RepoRef[]): readonly RepoRef[] {
  if (repositories.length > MAX_REPOSITORIES) {
    throw new HeadlessRequestError(`a session works in at most ${MAX_REPOSITORIES} repositories`)
  }

  try {
    return decodeRepoRefsSync(repositories)
  } catch (cause) {
    if (cause instanceof RepoRefInvalid) {
      throw new HeadlessRequestError(cause.reason)
    }

    throw cause
  }
}

/** Refuses base shas that name no repository of the request, or are not full commit shas. */
function checkBaseShas(
  repos: readonly RepoRef[],
  baseShas: Readonly<Record<string, string>>,
): void {
  for (const [id, sha] of Object.entries(baseShas)) {
    if (!repos.some((repo) => repo.id === id)) {
      throw new HeadlessRequestError(
        `baseShas names "${id}", which is not a repository of this request`,
      )
    }

    if (!SHA.test(sha)) {
      throw new HeadlessRequestError(`the base sha for "${id}" is not a 40-character commit sha`)
    }
  }
}

/** Refuses an environment a session could not be given. */
function checkEnvironment(repos: readonly RepoRef[], environment: HeadlessEnvironment): void {
  if (environment.scope !== null && environment.scope.length > MAX_ENVIRONMENT_SCOPE) {
    throw new HeadlessRequestError(
      `an environment's scope is at most ${MAX_ENVIRONMENT_SCOPE} characters`,
    )
  }

  if (environment.env.length > MAX_ENV_NAMES) {
    throw new HeadlessRequestError(`an environment names at most ${MAX_ENV_NAMES} variables`)
  }

  for (const name of environment.env) {
    if (!ENV_NAME.test(name)) {
      throw new HeadlessRequestError(`"${name}" is not an environment variable name`)
    }
  }

  const seen = new Set<string>()

  for (const entry of environment.setup) {
    if (!repos.some((repo) => repo.id === entry.repo)) {
      throw new HeadlessRequestError(
        `the setup for "${entry.repo}" names no repository of this request`,
      )
    }

    if (seen.has(entry.repo)) {
      throw new HeadlessRequestError(`"${entry.repo}" has more than one setup command`)
    }

    seen.add(entry.repo)

    if (entry.command.trim() === '' || entry.command.length > MAX_SETUP_COMMAND) {
      throw new HeadlessRequestError(
        `a setup command is 1 to ${MAX_SETUP_COMMAND} characters (the one for "${entry.repo}" is not)`,
      )
    }
  }
}

/** Refuses a branch prefix that could not name a branch. */
function checkChangePrefix(prefix: string): void {
  if (!CHANGE_PREFIX.test(prefix) || prefix.includes('//') || prefix.endsWith('/')) {
    throw new HeadlessRequestError(`"${prefix}" cannot begin a branch name`)
  }
}

function checkPlan(items: readonly PlanItem[]): void {
  const problem = planProblem(items)

  if (problem !== null) {
    throw new HeadlessRequestError(problem)
  }
}

function accessFor(acting: ActingFor): SessionAccess {
  const owner = ownerOfActing(acting)

  return owner === null
    ? { ownerId: null, memberIds: [], visibility: 'public' }
    : { ownerId: owner, memberIds: [], visibility: 'private' }
}

/** Whether a session already recorded as `recorded` is the one `access` would start. */
function sameAccess(recorded: SessionAccess, access: SessionAccess): boolean {
  return recorded.ownerId === access.ownerId && recorded.visibility === access.visibility
}

/**
 * Starts a session from a repository and a brief, with no folder. The session works the way one a
 * person starts does: the same agents, in a sandbox of its own, publishing through the same
 * approval. It answers once the session is requested, not when it has finished; read where it
 * stands with {@link headlessOutcome}.
 *
 * The host's `sessionStart` port decides first, and a refusal is thrown as
 * `SessionStartRefusedError` before anything is created. Asking again with the same idempotency
 * key returns the session already started, changes nothing on it and does not ask the port again;
 * a key that names a session someone else started is refused.
 */
export async function startHeadlessSession(
  host: ShuttleHost,
  request: HeadlessSessionRequest,
): Promise<HeadlessSession> {
  const { env, ports, teams } = resolveHost(host)
  const brief = request.brief.trim()

  if (request.team !== undefined && !teams.some((team) => team.name === request.team)) {
    throw new HeadlessRequestError(`"${request.team}" is not a team this host offers`)
  }

  if (request.initialPolicy !== undefined) {
    const policy = AgentPolicy.safeParse(request.initialPolicy)

    if (!policy.success) {
      throw new HeadlessRequestError('Invalid initial agent policy')
    }

    if (policy.data.mode !== 'build' && request.harness !== 'shuttle') {
      throw new HeadlessRequestError('Plan and Review require the Shuttle harness')
    }
  }

  if (brief === '') {
    throw new HeadlessRequestError('a session needs a brief')
  }

  if (request.repositories.length === 0) {
    throw new HeadlessRequestError('a session needs at least one repository')
  }

  if (request.idempotencyKey !== undefined && !IDEMPOTENCY_KEY.test(request.idempotencyKey)) {
    throw new HeadlessRequestError('an idempotency key is letters, digits, "_" and "-"')
  }

  if (request.metadata !== undefined) {
    checkMetadata(request.metadata)
  }

  if (request.harness !== undefined && parseHarness(request.harness) === null) {
    throw new HeadlessRequestError(`"${request.harness}" is not a harness Shuttle can run`)
  }

  if (request.harness !== undefined && !harnessOffered(env, request.harness)) {
    throw new HeadlessRequestError(`"${request.harness}" is not offered by this host`)
  }

  const repos = requestRepos(request.repositories)

  if (request.baseShas !== undefined) {
    checkBaseShas(repos, request.baseShas)
  }

  if (request.environment !== undefined) {
    checkEnvironment(repos, request.environment)
  }

  if (request.changeBranches !== undefined) {
    checkChangePrefix(request.changeBranches.prefix)
  }

  if (request.plan !== undefined) {
    checkPlan(request.plan)
  }

  const orgId = orgOfActing(request.acting)
  const runId = scopedRunId(orgId, `session_${request.idempotencyKey ?? crypto.randomUUID()}`)
  const access = accessFor(request.acting)

  // Only a key can name a session that is already there. Without one the session is new, and
  // nothing is reached before the host has allowed it.
  const recorded =
    request.idempotencyKey === undefined ? null : await loomsStub(env.LOOMS_RUN, runId).getAccess()

  if (recorded !== null && !sameAccess(recorded, access)) {
    // A key names one session in the organization. Someone else's is not theirs to take over.
    throw new HeadlessRequestError('that idempotency key names a session someone else started')
  }

  // The host is asked once for a session: asking again with the same key is not another start,
  // so a port that counts starts counts this one once.
  if (recorded === null) {
    await admitSessionStart(ports.sessionStart, {
      kind: 'host',
      orgId,
      acting: request.acting,
      repos: repos.map((repo) => repo.id),
      metadata: request.metadata,
    })
  }

  const owner = ownerOfActing(request.acting)

  // A person's session is listed in their own workspace; an organization's, in the shared one.
  const listedIn =
    owner === null ? workspaceRunId(env, orgId) : personalWorkspaceRunId(env, orgId, owner)

  await Promise.all([ensureWorkspaceQuietly(env, orgId), ensureNamedWorkspace(env, listedIn)])

  if (recorded === null) {
    const session = loomsStub(env.LOOMS_RUN, runId)

    // Recorded before the session exists, so there is no moment when it is open to everyone, and
    // its first turn already runs on the harness the host chose.
    if (request.initialPolicy !== undefined) {
      await session.initializeAgentPolicy(request.initialPolicy)
    }

    if (request.harness !== undefined) {
      await session.setHarness(request.harness)
    }

    await session.setAccess(access)
  }

  // Asking again leaves the session's access and harness as they are. The request is sent again,
  // which the workspace ignores for a session it already has, so a start that stopped before it
  // got this far is finished.

  await loomsStub(env.LOOMS_RUN, listedIn).signal([
    requestSession({
      runId,
      folderId: NO_FOLDER,
      goal: brief,
      lessons: [],
      playbookVersion: 0,
      playbookRunId: null,
      ownerId: owner ?? undefined,
      repos,
      hostMetadata: request.metadata,
      team: request.team,
      baseShas: request.baseShas,
      environment:
        request.environment === undefined
          ? undefined
          : {
              scope: request.environment.scope,
              setup: request.environment.setup.map((entry) => ({
                repo: entry.repo,
                command: entry.command,
              })),
              env: [...request.environment.env],
            },
      changeBranches:
        request.changeBranches === undefined
          ? undefined
          : { prefix: request.changeBranches.prefix },
      plan:
        request.plan === undefined || request.plan.length === 0
          ? undefined
          : request.plan.map(planItemJson),
    }),
  ])

  return { runId }
}

/**
 * Where a headless session stands: working, completed with the changes it published, or blocked. It
 * answers for any run it is given: the host decides who may read which session before it calls.
 */
export async function headlessOutcome(host: ShuttleHost, runId: string): Promise<SessionOutcome> {
  const { env } = resolveHost(host)

  return sessionOutcome(await loomsStub(env.LOOMS_RUN, runId).getRun())
}

/**
 * An answer to a blocked session's question: for a `question`, the options chosen and words of
 * their own for each of its questions (`answers`), or words alone (`text`), which answer every
 * question as "Other"; a decision for a `publish-pull-request` or a `submit-review`; or null to
 * leave it to the agent's judgment.
 */
export type HeadlessAnswer =
  | AskUserAnswers
  | { readonly text: string }
  | { readonly decision: 'approve' | 'reject' }
  | null

/** The action a decision takes on each kind of question, as the approval itself names them. */
const DECISION_ACTIONS: Record<
  Exclude<QuestionKind, 'question'>,
  { readonly approve: string; readonly reject: string }
> = {
  'publish-pull-request': { approve: 'approve', reject: 'discard' },
  'submit-review': { approve: 'submit', reject: 'discard' },
}

/**
 * The decision `answer` makes on `question`. An answer of the wrong shape is refused, so words
 * meant for an agent never approve a pull request, and a bare approval never stands in for an
 * answer in words.
 */
function decisionFor(question: SessionQuestion, answer: HeadlessAnswer): JsonObjectBuilder {
  if (question.kind === 'question') {
    if (answer === null) {
      return { actionId: 'defer', outcome: 'reject' }
    }

    if ('answers' in answer) {
      return { actionId: 'answer', outcome: 'approve', payload: { answers: answer.answers } }
    }

    if ('text' in answer) {
      // A gate that does not show its questions is answered as the one question its title asks.
      const asked = question.asks?.questions ?? [{ question: question.title }]

      return {
        actionId: 'answer',
        outcome: 'approve',
        payload: askUserTextAnswers(asked, answer.text),
      }
    }

    throw new HeadlessRequestError('a question is answered with { answers } or { text }, or null')
  }

  if (answer === null || !('decision' in answer)) {
    throw new HeadlessRequestError(`a ${question.kind} is decided with { decision }`)
  }

  return { actionId: DECISION_ACTIONS[question.kind][answer.decision], outcome: answer.decision }
}

/** The question `approvalId` names among those `run` has open. */
function openQuestion(run: RunState, approvalId: string): SessionQuestion {
  const question = openQuestions(run).find((open) => open.approvalId === approvalId)

  if (question === undefined) {
    throw new HeadlessRequestError('that session has no open question with that id')
  }

  return question
}

/**
 * Answers the question a blocked session is waiting on. `null` has the agent use its own
 * judgment, as a person choosing "use your judgment" does. A pull request proposal, or a review
 * an agent asks to submit, is decided with `approve` or `reject`. An answer that does not fit the
 * question, or names one the session does not have open, is refused with `HeadlessRequestError`.
 *
 * `acting` has to be able to open the session: anyone in its organization for an organization's
 * session, and for a person's only that person or someone they shared it with.
 */
export async function answerHeadlessQuestion(
  host: ShuttleHost,
  runId: string,
  approvalId: string,
  answer: HeadlessAnswer,
  acting: ActingFor,
): Promise<void> {
  const { session, actor } = await openSession(host, runId, acting)

  const decided: JsonObjectBuilder = {
    approvalId,
    ...decisionFor(openQuestion(await session.getRun(), approvalId), answer),
  }

  // Recorded as decided by whoever the host acts for, as a decision made in the app is.
  await session.signal([
    {
      type: 'approval.decided',
      payload: decided,
      origin: { type: 'external', actorId: actor.userId },
    },
  ])
}

/**
 * The session `runId` names, for `acting` to act on. Refused with `HeadlessRequestError` when it
 * is another organization's, or a person's that `acting` cannot open.
 */
async function openSession(
  host: ShuttleHost,
  runId: string,
  acting: ActingFor,
): Promise<{ readonly session: LoomsRunStub; readonly actor: Actor }> {
  const { env } = resolveHost(host)

  if (orgOfActing(acting) !== orgOfRun(runId)) {
    throw new HeadlessRequestError('that session belongs to another organization')
  }

  const actor = actorOfActing(acting)
  const session = loomsStub(env.LOOMS_RUN, runId)

  if (!canOpenSession(await session.getAccess(), actor)) {
    throw new HeadlessRequestError('that session is private to someone else')
  }

  return { session, actor }
}

/** A message to a session, as a person types one into it. */
export interface HeadlessMessage {
  readonly text: string
  /** Names the message, so sending it again with the same id adds nothing. Left out, one is made. */
  readonly messageId?: string
  /**
   * What the message is, when the host already knows: a `task` is more work, a `correction`
   * redirects what is under way, a `stop` ends it. Left out, the session works it out.
   */
  readonly kind?: InterjectionKind
}

/**
 * Sends a session a message, as a person typing into it does: more work for a completed session,
 * or a correction to one that is working. It answers once the message is recorded, not when the
 * session has acted on it; read where it stands with {@link headlessOutcome}. A question the
 * session is blocked on is answered with {@link answerHeadlessQuestion}, not with a message.
 *
 * The message is recorded as from whoever the host acts for, and `acting` has to be able to open
 * the session, as for an answer.
 */
export async function sendHeadlessMessage(
  host: ShuttleHost,
  runId: string,
  message: HeadlessMessage,
  acting: ActingFor,
): Promise<{ readonly messageId: string }> {
  const { session, actor } = await openSession(host, runId, acting)

  if (message.text.trim() === '') {
    throw new HeadlessRequestError('a message needs text')
  }

  const messageId = message.messageId ?? crypto.randomUUID()

  const said = say({
    messageId,
    text: message.text,
    forceKind: message.kind,
    author: { id: actor.userId, name: actor.name === '' ? actor.email : actor.name },
  })

  await session.signal([{ ...said, origin: { type: 'external', actorId: actor.userId } }], {
    wake: 'schedule',
  })

  return { messageId }
}

/**
 * Where a session stands, as one typed snapshot: its activity, its open question, its pull
 * requests and changes, the pages its agents opened, its agents and its plan. The same snapshot a
 * host's `progress` is called with, read on demand. It answers for any run it is given: the host
 * decides who may read which session before it calls.
 */
export async function headlessProgress(host: ShuttleHost, runId: string): Promise<SessionProgress> {
  return loomsStub(resolveHost(host).env.LOOMS_RUN, runId).getSessionProgress()
}

/**
 * Replaces a session's plan with the host's: the whole list, in order. What the host lists is
 * the host's from then on (an agent moves a step along but cannot remove or rename it), and a
 * step an agent added that the host leaves out is gone. Answers with the plan as it stands.
 * Refused with `HeadlessRequestError` for a plan that breaks a rule (two steps with one id, say)
 * and for a session that has not started yet, whose plan belongs on its start request.
 */
export async function setHeadlessPlan(
  host: ShuttleHost,
  runId: string,
  items: readonly PlanItem[],
  acting: ActingFor,
): Promise<SessionPlan> {
  checkPlan(items)

  const { session } = await openSession(host, runId, acting)
  const written = await session.setHostPlan(items.map(planItemJson))

  if (written === null) {
    throw new HeadlessRequestError('that session has not started yet')
  }

  if (!written.ok) {
    throw new HeadlessRequestError(written.problem)
  }

  return { revision: written.record.revision, items: written.record.items, source: 'host' }
}

/** The skills a session has in its sandbox, and what the host offered that was left out. */
export async function headlessSkills(host: ShuttleHost, runId: string): Promise<SessionSkills> {
  return loomsStub(resolveHost(host).env.LOOMS_RUN, runId).getSkills()
}

/**
 * Asks the host's `skills` port which skills a running session gets now, and makes its sandbox
 * hold those: for a host whose skills changed after the session started. Otherwise a session is
 * asked for again only when its sandbox is next prepared. Agents have what the port answers
 * from their next turn, and a change is recorded on the session as from whoever the host acts
 * for. `failed` says why, when the port or the sandbox could not be reached; the session keeps
 * the skills it had.
 */
export async function refreshHeadlessSkills(
  host: ShuttleHost,
  runId: string,
  acting: ActingFor,
): Promise<SkillsRefresh> {
  const { session, actor } = await openSession(host, runId, acting)

  return refreshAndReportSkills(session, actor.userId)
}

/**
 * Fetches each linked repository's default branch into a session's sandbox, as `origin/<branch>`:
 * for a host that landed something there after the session started and is about to tell the
 * session to build on it. The session's agents hold no credential to fetch with; once this
 * answers they can `git merge origin/<branch>`, and what they merge is not counted as the
 * session's own change. Safe while an agent works: nothing of the session's moves. It starts a
 * sandbox that is asleep. A repository that could not be fetched is in `failed`, not thrown.
 */
export async function refreshHeadlessDefaultBranches(
  host: ShuttleHost,
  runId: string,
  acting: ActingFor,
): Promise<DefaultBranchesRefresh> {
  const { session } = await openSession(host, runId, acting)

  return session.refreshDefaultBranches()
}

const ENDED = new Set(['completed', 'failed', 'cancelled'])

/** What of a Looms agent thread's state says whether it is in a turn. */
const AgentTurnState = z.object({
  needsLlmCall: z.boolean(),
  pendingToolCalls: z.array(z.unknown()),
  executingToolCalls: z.array(z.unknown()),
  pendingSpawns: z.array(z.unknown()),
  pendingEffects: z.array(z.unknown()),
  awaitingReply: z.array(z.unknown()).optional(),
})

/**
 * Whether an agent is in a turn: it has a model call to make, a tool call or a child it waits on,
 * or a message it has not answered. An agent at rest has no turn to stop. A state that does not
 * read as a Looms agent's (a vendor agent's, say) counts as in a turn.
 */
function inTurn(state: JsonValue): boolean {
  const parsed = AgentTurnState.safeParse(state)

  if (!parsed.success) {
    return true
  }

  const turn = parsed.data

  return (
    turn.needsLlmCall ||
    [
      turn.pendingToolCalls,
      turn.executingToolCalls,
      turn.pendingSpawns,
      turn.pendingEffects,
      turn.awaitingReply ?? [],
    ].some((open) => open.length > 0)
  )
}

/**
 * Stops the turn each of a session's agents is in, as the stop button does: what they were doing
 * is abandoned, and the session stays open for the next message. With `threadId`, only that
 * agent's turn is stopped. It answers with the agent threads it stopped, which is none for a
 * session whose agents had all finished or are at rest.
 *
 * `acting` has to be able to open the session, as for an answer.
 */
export async function stopHeadlessSession(
  host: ShuttleHost,
  runId: string,
  acting: ActingFor,
  threadId?: string,
): Promise<{ readonly stopped: readonly string[] }> {
  const { session, actor } = await openSession(host, runId, acting)
  const run = await session.getRun()

  // Only an agent in a turn is stopped, so a session stopped twice, or ended after a stop, is
  // not told again that its agents stopped.
  const agents = Object.values(run.threads)
    .filter(
      (thread) => thread.kind === 'agent' && !ENDED.has(thread.status) && inTurn(thread.state),
    )
    .map((thread) => thread.threadId)

  if (threadId !== undefined && !agents.includes(threadId)) {
    throw new HeadlessRequestError('that session has no agent at work with that thread id')
  }

  const stopped = threadId === undefined ? agents : [threadId]

  if (stopped.length > 0) {
    const at = Date.now()

    const origin = { type: 'external' as const, actorId: actor.userId }

    // The session is told first, so what it started for a stopped lead ends without a report
    // and nothing wakes the lead behind the stop.
    await session.signal([
      { ...stopRequested({ threadId, key: `headless:${at}` }), origin },
      ...stopped.map((id) => ({
        type: 'agent.turn.stopped' as const,
        threadId: id,
        payload: {},
        idempotencyKey: `headless-stop:${id}:${at}`,
        origin,
      })),
    ])
  }

  return { stopped }
}

/** The headless API of one host, for whatever launches its sessions. */
export interface HeadlessSessions {
  start(request: HeadlessSessionRequest): Promise<HeadlessSession>
  outcome(runId: string): Promise<SessionOutcome>
  answer(
    runId: string,
    approvalId: string,
    answer: HeadlessAnswer,
    acting: ActingFor,
  ): Promise<void>
  message(
    runId: string,
    message: HeadlessMessage,
    acting: ActingFor,
  ): Promise<{ readonly messageId: string }>
  stop(
    runId: string,
    acting: ActingFor,
    threadId?: string,
  ): Promise<{ readonly stopped: readonly string[] }>
  skills(runId: string): Promise<SessionSkills>
  refreshSkills(runId: string, acting: ActingFor): Promise<SkillsRefresh>
  refreshDefaultBranches(runId: string, acting: ActingFor): Promise<DefaultBranchesRefresh>
  progress(runId: string): Promise<SessionProgress>
  setPlan(runId: string, items: readonly PlanItem[], acting: ActingFor): Promise<SessionPlan>
}

export function headlessSessions(host: ShuttleHost): HeadlessSessions {
  return {
    start: (request) => startHeadlessSession(host, request),
    outcome: (runId) => headlessOutcome(host, runId),
    answer: (runId, approvalId, answer, acting) =>
      answerHeadlessQuestion(host, runId, approvalId, answer, acting),
    message: (runId, message, acting) => sendHeadlessMessage(host, runId, message, acting),
    stop: (runId, acting, threadId) => stopHeadlessSession(host, runId, acting, threadId),
    skills: (runId) => headlessSkills(host, runId),
    refreshSkills: (runId, acting) => refreshHeadlessSkills(host, runId, acting),
    refreshDefaultBranches: (runId, acting) => refreshHeadlessDefaultBranches(host, runId, acting),
    progress: (runId) => headlessProgress(host, runId),
    setPlan: (runId, items, acting) => setHeadlessPlan(host, runId, items, acting),
  }
}
