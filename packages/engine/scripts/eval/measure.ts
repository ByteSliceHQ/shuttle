import { z } from 'zod'

import type { SessionEvent } from './deployment'

/** What a session's log says about the stretch of it being judged. */
export interface Measured {
  /** Model turns begun, by every agent of the session. */
  readonly turns: number
  /** Null when the log carries no usage for any turn. */
  readonly inputTokens: number | null
  readonly outputTokens: number | null
  /** The part of `inputTokens` the provider's cache served. Null when no turn reports one. */
  readonly cachedTokens: number | null
  /** The part of `outputTokens` the model spent thinking. Null when no turn reports one. */
  readonly thinkingTokens: number | null
  /** Agents started under another agent: workers, members and recruited helpers. */
  readonly helpers: number
  /** The models the turns ran on, where the log says. */
  readonly models: readonly string[]
  /** Model calls that failed and were tried again. */
  readonly retries: number
  readonly toolCalls: number
  /** Replies that made more than one tool call. Few of these beside many turns is slow work. */
  readonly batchedReplies: number
  readonly toolErrors: number
  readonly firstToolError: string | null
  /** Why each agent thread that failed did. */
  readonly failures: readonly string[]
  /** What the agents that talk to the person said, oldest first. */
  readonly replies: readonly string[]
  readonly pullRequestProposed: boolean
}

/** Events that begin a model turn, on Shuttle's own loop or a vendor agent's. */
export const TURN_STARTS: ReadonlySet<string> = new Set([
  'agent.turn.started',
  'shuttle.vendor.turn_started',
])

const ThreadStarted = z.object({
  threadId: z.string(),
  kind: z.string(),
  parentThreadId: z.string().nullable(),
})

const ThreadFailed = z.object({ threadId: z.string(), error: z.string() })

const Usage = z.object({
  input: z.number(),
  output: z.number(),
  cacheRead: z.number().optional(),
  reasoning: z.number().optional(),
  model: z.string().optional(),
})

const Message = z.object({
  message: z.object({
    role: z.string(),
    content: z.string(),
    toolCalls: z.array(z.unknown()).optional(),
  }),
})

const Spawned = z.object({ childThreadId: z.string(), role: z.string() })

const VendorMessage = z.object({ text: z.string() })

const ToolResult = z.object({ error: z.string().nullable() })

/** The threads of a run, as its log starts them. */
function threadsOf(events: readonly SessionEvent[]) {
  return events.flatMap((event) => {
    if (event.type !== 'runtime.thread.started') {
      return []
    }

    const started = ThreadStarted.safeParse(event.payload)

    return started.success ? [{ ...started.data, seq: event.seq }] : []
  })
}

/** The sum of what some turns report, or null when none does. */
function reported(values: readonly (number | undefined)[]): number | null {
  const known = values.filter((value) => value !== undefined)

  return known.length === 0 ? null : known.reduce((sum, value) => sum + value, 0)
}

/** The helpers an agent recruited. The session starts them itself, so no parent tells them apart. */
function recruitedIn(events: readonly SessionEvent[]): ReadonlySet<string> {
  return new Set(
    events.flatMap((event) => {
      const spawned =
        event.type === 'shuttle.agent.spawned' ? Spawned.safeParse(event.payload) : null

      return spawned?.success === true && spawned.data.role === 'helper'
        ? [spawned.data.childThreadId]
        : []
    }),
  )
}

/**
 * Reads the events after `afterSeq` (the whole log's threads are still used to tell who talks to
 * the person: the agents the session itself starts, not the ones they start in turn).
 */
export function measure(events: readonly SessionEvent[], afterSeq: number): Measured {
  const threads = threadsOf(events)
  const root = threads.find((thread) => thread.parentThreadId === null)?.threadId ?? null
  const agents = threads.filter((thread) => thread.kind === 'agent')

  const recruited = recruitedIn(events)

  const facing = new Set(
    agents
      .filter((thread) => thread.parentThreadId === root && !recruited.has(thread.threadId))
      .map((thread) => thread.threadId),
  )

  const judged = events.filter((event) => event.seq > afterSeq)
  const usage: z.infer<typeof Usage>[] = []
  const failures: string[] = []
  const replies: string[] = []
  const toolErrors: string[] = []
  let toolCalls = 0
  let batchedReplies = 0
  let retries = 0

  for (const event of judged) {
    switch (event.type) {
      case 'agent.turn.usage': {
        const read = Usage.safeParse(event.payload)

        if (read.success) {
          usage.push(read.data)
        }

        break
      }

      case 'agent.turn.retrying':
        retries += 1
        break

      case 'agent.tool.result': {
        const result = ToolResult.safeParse(event.payload)

        toolCalls += 1

        if (result.success && result.data.error !== null) {
          toolErrors.push(result.data.error)
        }

        break
      }

      case 'runtime.thread.failed': {
        const failed = ThreadFailed.safeParse(event.payload)

        failures.push(failed.success ? failed.data.error : 'a thread failed')
        break
      }

      case 'agent.message': {
        const said = Message.safeParse(event.payload)

        if (said.success && (said.data.message.toolCalls ?? []).length > 1) {
          batchedReplies += 1
        }

        if (
          said.success &&
          said.data.message.role === 'assistant' &&
          said.data.message.content.trim() !== '' &&
          event.threadId !== null &&
          facing.has(event.threadId)
        ) {
          replies.push(said.data.message.content)
        }

        break
      }

      case 'shuttle.vendor.message': {
        const said = VendorMessage.safeParse(event.payload)

        if (
          said.success &&
          said.data.text.trim() !== '' &&
          event.threadId !== null &&
          facing.has(event.threadId)
        ) {
          replies.push(said.data.text)
        }

        break
      }

      default:
        break
    }
  }

  return {
    turns: judged.filter((event) => TURN_STARTS.has(event.type)).length,
    inputTokens: usage.length === 0 ? null : usage.reduce((sum, turn) => sum + turn.input, 0),
    outputTokens: usage.length === 0 ? null : usage.reduce((sum, turn) => sum + turn.output, 0),
    cachedTokens: reported(usage.map((turn) => turn.cacheRead)),
    thinkingTokens: reported(usage.map((turn) => turn.reasoning)),
    helpers: agents.filter(
      (thread) =>
        thread.seq > afterSeq && thread.parentThreadId !== null && !facing.has(thread.threadId),
    ).length,
    models: [...new Set(usage.flatMap((turn) => (turn.model === undefined ? [] : [turn.model])))],
    retries,
    toolCalls,
    batchedReplies,
    toolErrors: toolErrors.length,
    firstToolError: toolErrors[0] ?? null,
    failures,
    replies,
    pullRequestProposed: judged.some((event) => event.type === 'shuttle.pr.proposed'),
  }
}
