import { Predicate } from 'effect'

import { ASK_USER_SCHEMA_KEY, AskUserGateQuestions, type AskUserInput } from '@shuttle/api'
import { readRepoRef } from '@shuttle/core/repo-ref'
import { isJsonObject, type JsonObject, type JsonValue, type RunState } from '@swirls/looms/core'

import type { ApprovalKind } from '../ports/approvals'
import type { ChangeReview } from '../session/change-host'
import { sessionStacksOf } from '../session/stack-state'
import { deriveActivityFromRunState } from '../workspace/activity-state'
import type { SessionActivity } from '../workspace/module'

export type { ChangeReview } from '../session/change-host'

/** One branch the session published: a layer of one of its stacks in one repository. */
export interface SessionChange {
  /** RepoRef id. */
  readonly repo: string
  readonly dir: string
  readonly branch: string
  /** The commit the change was made on: the session's base for a first layer, the layer below's head otherwise. */
  readonly baseSha: string
  readonly headSha: string
  readonly review: ChangeReview
  /** The stack, for a repository's second stack and after; null for its first. */
  readonly stack: string | null
  readonly layer: number
}

export type QuestionKind = 'question' | ApprovalKind

/** The prefix of the approval id an agent gives a review it asks to submit. */
const REVIEW_APPROVAL = 'pr_review_'

/** A question the session has put to a person and cannot go on without. */
export interface SessionQuestion {
  /**
   * Pass this back to `answerHeadlessQuestion`. Null when the run is waiting on a person and does
   * not say for which approval, so there is nothing to answer by id.
   */
  readonly approvalId: string | null
  readonly title: string
  readonly description: string | null
  /**
   * What is being asked. A `question` is answered in words, or left to the agent's judgment. A
   * `publish-pull-request` is a proposal, and a `submit-review` a pull request review an agent
   * has drafted: each is approved or rejected.
   */
  readonly kind: QuestionKind
  /**
   * For a `question` an agent asked with `ask_user`: its questions, each with the options to
   * choose from. Null for other kinds, and when the run does not show what was asked.
   */
  readonly asks: AskUserInput | null
  /** When a decision stops being accepted, as epoch milliseconds. Null: it waits for as long as it takes. */
  readonly expiresAt: number | null
}

/**
 * Where a headless session stands, in the terms a host cares about:
 *
 * - `working`: it has more to do, and nothing for the host to act on yet.
 * - `completed`: it has finished what it was asked, with the changes it published (possibly
 *   none, when the brief did not call for changes).
 * - `blocked`: it cannot go on until `question` is answered.
 * - `failed`: it stopped on an error.
 *
 * Read it whenever the host wants to know, such as on a schedule or when it is told the session
 * went quiet. `completed` and `blocked` are states of an open session, not endings: a blocked
 * session goes on once answered, and a completed one takes another brief as a message.
 */
export type SessionOutcome =
  | { readonly state: 'working' }
  | { readonly state: 'completed'; readonly changes: readonly SessionChange[] }
  | {
      readonly state: 'blocked'
      readonly question: SessionQuestion
      readonly changes: readonly SessionChange[]
    }
  | {
      readonly state: 'failed'
      readonly error: string | null
      readonly changes: readonly SessionChange[]
    }

/** A question an agent asked with `ask_user`, as the run holds it: a wait on its answer. */
export interface AskedQuestion {
  readonly approvalId: string
  /** The question as the agent put it, when the run still shows the call that asked. */
  readonly title: string | null
  readonly description: string | null
  /** Its questions and their options, read from the gate's form schema. */
  readonly asks: AskUserInput | null
}

/** What the outcome is read from. */
export interface OutcomeSource {
  readonly activity: SessionActivity
  /** The session thread's own state: what the session knows about its pull requests. */
  readonly state: JsonObject
  /** What the session's agents are waiting on a person for. */
  readonly asked?: readonly AskedQuestion[]
}

function asObject(value: JsonValue | undefined): JsonObject {
  return isJsonObject(value) ? value : {}
}

/** The repository id and stack a stack key names: `<id>`, or `<id>#<stack>` for a later stack. */
function stackOfKey(key: string): { readonly repo: string; readonly stack: string | null } {
  const mark = key.indexOf('#')

  return mark === -1
    ? { repo: key, stack: null }
    : { repo: key.slice(0, mark), stack: key.slice(mark + 1) }
}

/** Every layer the session has published, with its repository named by id. */
export function changesOf(state: JsonObject): SessionChange[] {
  const repos = (Array.isArray(state.repos) ? state.repos : []).flatMap((entry) => {
    const repo = readRepoRef(entry)

    return repo === null ? [] : [repo]
  })

  return Object.entries(sessionStacksOf(state.stacks)).flatMap(([key, stack]) => {
    const { repo, stack: stackName } = stackOfKey(key)
    const dir = repos.find((entry) => entry.id === repo)?.dir ?? repo
    const layers = stack.layers.toSorted((a, b) => a.layer - b.layer)

    return layers.flatMap((layer, index) =>
      layer.review === null
        ? []
        : [
            {
              repo,
              dir,
              branch: layer.branch,
              // A layer an earlier release published did not record its base: the layer below's head.
              baseSha: layer.baseSha ?? layers[index - 1]?.remoteSha ?? '',
              headSha: layer.remoteSha,
              review: layer.review,
              stack: stackName,
              layer: layer.layer,
            },
          ],
    )
  })
}

/**
 * Everything the session is waiting on a person for. A pull request proposal comes first: it is
 * the session's own, and nothing else moves until it is decided.
 */
export function questionsOf(source: Omit<OutcomeSource, 'activity'>): SessionQuestion[] {
  const proposal = asObject(source.state.pendingPrPublish)

  const proposed: SessionQuestion[] =
    proposal.status === 'awaiting_approval' && Predicate.isString(proposal.approvalId)
      ? [
          {
            approvalId: proposal.approvalId,
            title: 'Publish this pull request?',
            description: Predicate.isString(proposal.title) ? proposal.title : null,
            kind: 'publish-pull-request',
            asks: null,
            expiresAt: Predicate.isNumber(proposal.expiresAt) ? proposal.expiresAt : null,
          },
        ]
      : []

  const asked = (source.asked ?? [])
    .filter((entry) => proposed.every((question) => question.approvalId !== entry.approvalId))
    .map((entry): SessionQuestion => ({
      approvalId: entry.approvalId,
      title: entry.title ?? 'Needs your decision',
      description: entry.description,
      kind: entry.approvalId.startsWith(REVIEW_APPROVAL) ? 'submit-review' : 'question',
      asks: entry.approvalId.startsWith(REVIEW_APPROVAL) ? null : entry.asks,
      expiresAt: null,
    }))

  return [...proposed, ...asked]
}

/** The question the session is blocked on: the first of {@link questionsOf}. */
export function questionOf(source: Omit<OutcomeSource, 'activity'>): SessionQuestion | null {
  return questionsOf(source)[0] ?? null
}

/** The approval requests an agent thread has made from its tool calls, by approval id. */
function requestsOf(threadState: JsonValue | undefined): Map<string, JsonObject> {
  const pending = asObject(threadState).pendingEffects

  const requests = (Array.isArray(pending) ? pending : [])
    .flatMap((entry) => {
      const effects = asObject(entry).effects

      return Array.isArray(effects) ? effects.map(asObject) : []
    })
    .filter((effect) => effect.type === 'approval.request')
    .map((effect) => asObject(effect.input))

  return new Map(
    requests.flatMap((request) =>
      Predicate.isString(request.approvalId) ? [[request.approvalId, request] as const] : [],
    ),
  )
}

/** The questions the run's agents have asked and are still waiting on. */
export function askedOf(run: RunState): AskedQuestion[] {
  return Object.values(run.waits).flatMap((wait) => {
    const owner = run.threads[wait.threadId]

    if (
      !('type' in wait.on) ||
      wait.on.type !== 'approval.decided' ||
      owner === undefined ||
      owner.status === 'completed' ||
      owner.status === 'failed' ||
      owner.status === 'cancelled'
    ) {
      return []
    }

    const approvalId = asObject(wait.on.match).approvalId

    if (!Predicate.isString(approvalId)) {
      return []
    }

    const { title, description, schema } = requestsOf(owner.state).get(approvalId) ?? {}
    const asks = AskUserGateQuestions.safeParse(schema)

    return [
      {
        approvalId,
        title: Predicate.isString(title) ? title : null,
        description: Predicate.isString(description) ? description : null,
        asks: asks.success ? asks.data[ASK_USER_SCHEMA_KEY] : null,
      },
    ]
  })
}

/**
 * The outcome for a session whose activity and state are known. An approval the session has open
 * is what it is blocked on, whatever else is going on: the agent that proposed a pull request is
 * still inside its tool call, and a proposal made from the session itself leaves nothing running.
 */
export function outcomeOf(source: OutcomeSource): SessionOutcome {
  const changes = changesOf(source.state)

  if (source.activity === 'error') {
    const error = asObject(source.state.error).message

    return { state: 'failed', error: Predicate.isString(error) ? error : null, changes }
  }

  const question = questionOf(source)

  if (question !== null) {
    return { state: 'blocked', question, changes }
  }

  switch (source.activity) {
    case 'working':
      return { state: 'working' }

    case 'needs_input':
      return {
        state: 'blocked',
        question: {
          approvalId: null,
          title: 'Needs your decision',
          description: null,
          kind: 'question',
          asks: null,
          expiresAt: null,
        },
        changes,
      }

    case 'idle':
      return { state: 'completed', changes }

    default: {
      const exhaustive: never = source.activity
      return exhaustive
    }
  }
}

/** Every question a session's run has open, for checking an answer against the one it names. */
export function openQuestions(run: RunState): SessionQuestion[] {
  const rootId = run.rootThreadId
  const root = rootId === null ? undefined : run.threads[rootId]

  return root === undefined ? [] : questionsOf({ state: asObject(root.state), asked: askedOf(run) })
}

/** The outcome of a session, read from its run. A run with no session thread yet is working. */
export function sessionOutcome(run: RunState): SessionOutcome {
  const rootId = run.rootThreadId
  const root = rootId === null ? undefined : run.threads[rootId]

  if (root === undefined) {
    return { state: 'working' }
  }

  const outcome = outcomeOf({
    activity: deriveActivityFromRunState(run),
    state: asObject(root.state),
    asked: askedOf(run),
  })

  // A session that failed outright, not in its lead, says why on its thread, or on the
  // thread or effect that failed under it (a model call refused, say).
  return outcome.state === 'failed' && outcome.error === null
    ? { ...outcome, error: root.error ?? failureOf(run) }
    : outcome
}

/** Why a run failed when its root thread does not say: a failed thread's error, else an effect's last. */
function failureOf(run: RunState): string | null {
  const threads = Object.values(run.threads)
  const thread = threads.find((record) => record.status === 'failed' && record.error !== null)

  if (thread?.error != null) {
    return thread.error
  }

  const effect = Object.values(run.effectExecutions).find((record) => record.lastError !== null)

  return effect?.lastError ?? null
}
