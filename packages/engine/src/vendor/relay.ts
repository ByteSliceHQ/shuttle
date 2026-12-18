import { z } from 'zod'

import type { BridgeAskAnswer, BridgeQuestion, BridgeSteer } from '@shuttle/sandbox/bridge/protocol'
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
 * which sees every event the run commits, hands the run the message or answer through its
 * sandbox. The turn and the projector both run in the session's own Durable Object, so they meet
 * in this isolate, as a browser question and its answer do (`session/browser-queries.ts`).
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
  /** Hands the agent the answer to its questions. */
  readonly answer: (questionId: string, answer: BridgeAskAnswer) => Promise<boolean>
}

interface Registered {
  readonly run: LiveVendorRun
  /** The agent's open questions, by their id, with what they asked. */
  readonly questions: Map<string, readonly BridgeQuestion[]>
}

/** Runs being followed in this isolate, by Looms run and thread. */
const live = new Map<string, Registered>()

function liveKey(runId: string, threadId: string): string {
  return `${runId}\n${threadId}`
}

export interface LiveRunHandle {
  /** Records a question the agent asked, so its answer finds the run. */
  readonly asked: (questionId: string, questions: readonly BridgeQuestion[]) => void
  /** The questions asked and not answered yet. */
  readonly openQuestions: () => readonly string[]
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
  const entry: Registered = { run, questions: new Map() }

  live.set(key, entry)

  return {
    asked: (questionId, questions) => {
      entry.questions.set(questionId, questions)
    },
    openQuestions: () => [...entry.questions.keys()],
    release: () => {
      if (live.get(key) === entry) {
        live.delete(key)
      }
    },
  }
}

/** The run a vendor turn on the thread is following, if one is. */
export function liveVendorRun(runId: string, threadId: string): LiveVendorRun | undefined {
  return live.get(liveKey(runId, threadId))?.run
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

const AnswersPayload = z.object({
  answers: z
    .array(
      z.object({
        question: z.string(),
        selected: z.array(z.string()).catch([]),
        other: z.string().optional().catch(undefined),
      }),
    )
    .catch([]),
})

/** The answer the agent gets for a decision on its gate. */
export function askAnswerOf(decision: z.infer<typeof DecidedPayload>): BridgeAskAnswer {
  if (decision.outcome === 'reject') {
    return { kind: 'deferred' }
  }

  const answers = AnswersPayload.safeParse(decision.payload).data?.answers ?? []

  return {
    kind: 'answered',
    answers: answers.map((answer) =>
      answer.other === undefined
        ? { question: answer.question, selected: answer.selected }
        : { question: answer.question, selected: answer.selected, other: answer.other },
    ),
  }
}

/** What the relay does with one committed event. Exported for tests. */
export async function relayEvent(runId: string, event: EventEnvelope): Promise<void> {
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

    await run.steer({ messageId: steered.data.messageId, text: steered.data.message.content })
    return
  }

  if (event.type === 'approval.decided') {
    const decided = DecidedPayload.safeParse(event.payload)

    if (!decided.success || !decided.data.approvalId.startsWith(VENDOR_ASK_PREFIX)) {
      return
    }

    const questionId = decided.data.approvalId.slice(VENDOR_ASK_PREFIX.length)

    for (const entry of live.values()) {
      if (entry.questions.has(questionId)) {
        entry.questions.delete(questionId)
        await entry.run.answer(questionId, askAnswerOf(decided.data))
        return
      }
    }
  }
}

/**
 * The session's projector that relays messages and answers to its live vendor runs. A failure to
 * reach the sandbox is left at that: the message waits for the agent's next turn, as it would
 * have without this, and a question stays open.
 */
export function createVendorRelayProjector(runId: string): Projector {
  return {
    name: 'vendor-relay',
    version: '1',
    async project(events: ReadonlyArray<EventEnvelope>): Promise<void> {
      for (const event of events) {
        await relayEvent(runId, event).catch(() => {})
      }
    },
  }
}
