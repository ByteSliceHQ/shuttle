import { z } from 'zod'

import { AskUserAnswers } from '@shuttle/api'
import type { BridgeAskAnswer, BridgeSteer } from '@shuttle/sandbox/bridge/protocol'
import type { EventEnvelope } from '@swirls/looms/core'
import type { Projector } from '@swirls/looms/projectors'

/**
 * Passes what happens in a session to the vendor agent run working in it: a person's message for
 * the agent (`agent.steered` without `interrupt`), and a person's answer to the questions the
 * agent asked (`approval.decided` on its gate).
 *
 * A vendor turn runs inside one model call of its Looms thread, so Looms never shows the agent a
 * message that arrives meanwhile: it keeps it for the thread's next turn. A turn that follows a
 * run registers it here for its thread, and the session's projector (`createVendorRelayProjector`),
 * which sees every event the run commits, hands the run the message through its sandbox. The turn
 * and the projector both run in the session's own Durable Object, so they meet in this isolate, as
 * a browser question and its answer do (`session/browser-queries.ts`).
 *
 * An answer is worth more than that: the agent waits for it, and a message it never gets is only
 * read later. So the projector writes it to the object's storage, and the turn that follows the
 * run takes it from there, tries again when the sandbox cannot be reached, and finds an answer
 * given while no turn was following the run.
 */

/** The prefix of the approval id of a vendor agent's questions. */
export const VENDOR_ASK_PREFIX = 'vendor_ask_'

/** The approval id of the gate that asks a vendor agent's questions. */
export function vendorAskApprovalId(questionId: string): string {
  return `${VENDOR_ASK_PREFIX}${questionId}`
}

export interface LiveVendorRun {
  readonly runKey: string
  /** Whether the agent takes a message at its next step. Otherwise messages wait for its next turn. */
  readonly midRunSteer: boolean
  /**
   * When the run started (ms since the epoch). A message committed before it was already in the
   * run's prompt, or waits for the next turn.
   */
  readonly since: number
  /** Leaves a message for the agent. Resolves false when it was not written (seen before, gone). */
  readonly steer: (steer: BridgeSteer) => Promise<boolean>
}

/** Runs being followed in this isolate, by Looms run and thread. */
const live = new Map<string, LiveVendorRun>()

function liveKey(runId: string, threadId: string): string {
  return `${runId}\n${threadId}`
}

export interface LiveRunHandle {
  /** The run is no longer followed here. */
  readonly release: () => void
}

/** Registers the run a vendor turn on `threadId` is following. */
export function registerLiveVendorRun(
  runId: string,
  threadId: string,
  run: LiveVendorRun,
): LiveRunHandle {
  const key = liveKey(runId, threadId)

  live.set(key, run)

  return {
    release: () => {
      if (live.get(key) === run) {
        live.delete(key)
      }
    },
  }
}

/** The run a vendor turn on the thread is following, if one is. */
export function liveVendorRun(runId: string, threadId: string): LiveVendorRun | undefined {
  return live.get(liveKey(runId, threadId))
}

const SteeredPayload = z.object({
  interrupt: z.boolean().optional(),
  messageId: z.string().optional(),
  message: z.object({ role: z.string(), content: z.string() }),
})

const DecidedPayload = z.object({
  approvalId: z.string(),
  outcome: z.enum(['approve', 'reject']),
  payload: z.unknown().optional(),
})

/** The answer the agent gets for a decision on its gate. */
export function askAnswerOf(decision: z.infer<typeof DecidedPayload>): BridgeAskAnswer {
  if (decision.outcome === 'reject') {
    return { kind: 'deferred' }
  }

  const answers = AskUserAnswers.safeParse(decision.payload).data?.answers ?? []

  return {
    kind: 'answered',
    answers: answers.map((answer) =>
      answer.other === undefined
        ? { question: answer.question, selected: answer.selected }
        : { question: answer.question, selected: answer.selected, other: answer.other },
    ),
  }
}

/** Where the answers to vendor agents' questions wait for the turn that hands them over. */
export type AskAnswerStorage = Pick<DurableObjectStorage, 'get' | 'put' | 'delete'>

function askAnswerKey(questionId: string): string {
  return `shuttle:vendor-answer:${questionId}`
}

/** The person's answer to a vendor agent's question, once there is one. */
export function readAskAnswer(
  storage: AskAnswerStorage,
  questionId: string,
): Promise<BridgeAskAnswer | undefined> {
  return storage.get<BridgeAskAnswer>(askAnswerKey(questionId))
}

/** Forgets the answer to a question whose agent has it, or no longer waits for one. */
export async function forgetAskAnswer(
  storage: AskAnswerStorage,
  questionId: string,
): Promise<void> {
  await storage.delete(askAnswerKey(questionId))
}

/** What the relay does with one committed event. Exported for tests. */
export async function relayEvent(
  runId: string,
  storage: AskAnswerStorage,
  event: EventEnvelope,
): Promise<void> {
  if (event.ephemeral === true) {
    return
  }

  if (event.type === 'agent.steered' && event.threadId !== null) {
    const steered = SteeredPayload.safeParse(event.payload)
    const run = liveVendorRun(runId, event.threadId)

    if (
      !steered.success ||
      steered.data.interrupt === true ||
      steered.data.message.role !== 'user' ||
      steered.data.messageId === undefined ||
      run === undefined ||
      !run.midRunSteer ||
      event.ts < run.since
    ) {
      return
    }

    // A message that cannot be left for the agent waits for its next turn, as it would without this.
    await run
      .steer({ messageId: steered.data.messageId, text: steered.data.message.content })
      .catch(() => false)

    return
  }

  if (event.type === 'approval.decided') {
    const decided = DecidedPayload.safeParse(event.payload)

    if (!decided.success || !decided.data.approvalId.startsWith(VENDOR_ASK_PREFIX)) {
      return
    }

    const questionId = decided.data.approvalId.slice(VENDOR_ASK_PREFIX.length)

    await storage.put(askAnswerKey(questionId), askAnswerOf(decided.data))
  }
}

/**
 * The session's projector that relays messages and answers to its vendor runs. It fails only when
 * an answer could not be stored, and Looms then projects the same events again: a message already
 * left for the agent is left once.
 */
export function createVendorRelayProjector(runId: string, storage: AskAnswerStorage): Projector {
  return {
    name: 'vendor-relay',
    version: '1',
    async project(events: ReadonlyArray<EventEnvelope>): Promise<void> {
      for (const event of events) {
        await relayEvent(runId, storage, event)
      }
    },
  }
}
