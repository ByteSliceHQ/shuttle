import {
  generateText,
  jsonSchema,
  streamText,
  tool,
  type FinishReason,
  type JSONSchema7,
  type LanguageModel,
  type LanguageModelUsage,
  type ModelMessage,
  type TextStreamPart,
  type ToolSet,
} from 'ai'

import {
  boundedThinking,
  type AgentFinishReason,
  type AgentTurnResult,
  type LlmAdapter,
  type LlmCompleteArgs,
  type LlmToolSpec,
  type Message,
  type ReasoningPart,
  type TokenUsage,
  type ToolCall,
} from '@swirls/looms/agent'
import {
  resolveAttachments,
  toLoomsReasoning,
  toLoomsToolCalls,
  toModelMessages,
  type AttachmentResolver,
} from '@swirls/looms/ai-vercel'
import { asJson, type JsonValue } from '@swirls/looms/core'

import { stallGuard } from './llm-stall'

export interface TurnThinkingObserver {
  /** Clears accumulated thinking when an LLM attempt restarts (e.g. after compaction). */
  reset(): void
  /** Keeps what was thought so far, for a turn that ends before `onComplete`. */
  onDelta(delta: string): void
  onComplete(text: string, durationMs: number): void
}

/** Per-attempt observers keyed by the AbortSignal Looms creates for each local effect. */
const thinkingObservers = new WeakMap<AbortSignal, TurnThinkingObserver>()

export function bindThinkingObserver(signal: AbortSignal, observer: TurnThinkingObserver): void {
  thinkingObservers.set(signal, observer)
}

export function getThinkingObserver(signal: AbortSignal): TurnThinkingObserver | undefined {
  return thinkingObservers.get(signal)
}

export function clearThinkingObserver(signal: AbortSignal): void {
  thinkingObservers.delete(signal)
}

/**
 * One thing a vendor agent (Codex, Claude Code) did during a turn, in the order it happened. The
 * agent plans and runs its own tools, so these are how its work becomes visible in the session.
 * Tool calls are shaped like Looms tool calls so the UI treats them alike.
 */
export type VendorStep =
  | {
      readonly type: 'started'
      readonly harness: string
      readonly label: string
      readonly model?: string
      /** The person whose sign-in the turn runs on. */
      readonly billedTo?: string
    }
  | { readonly type: 'message'; readonly text: string }
  | { readonly type: 'thought'; readonly text: string; readonly durationMs?: number }
  | {
      readonly type: 'tool_started'
      readonly toolCall: { id: string; name: string; arguments: Record<string, string> }
    }
  | {
      readonly type: 'tool_finished'
      readonly toolCallId: string
      readonly result: string
      readonly error?: string
    }
  /** The agent asked about the browser preview. Passed on live, never kept in the history. */
  | {
      readonly type: 'browser_query'
      readonly runKey: string
      readonly requestId: string
      readonly query: string
    }
/** The agent took a person's message while it worked. Passed on live, never kept. */

export interface TurnStepObserver {
  onStep(step: VendorStep): void | Promise<void>
}

const stepObservers = new WeakMap<AbortSignal, TurnStepObserver>()

export function bindStepObserver(signal: AbortSignal, observer: TurnStepObserver): void {
  stepObservers.set(signal, observer)
}

export function getStepObserver(signal: AbortSignal): TurnStepObserver | undefined {
  return stepObservers.get(signal)
}

export function clearStepObserver(signal: AbortSignal): void {
  stepObservers.delete(signal)
}

/** The Looms thread each running turn belongs to, keyed like the other per-turn observers. */
const turnThreads = new WeakMap<AbortSignal, string>()

export function bindTurnThread(signal: AbortSignal, threadId: string): void {
  turnThreads.set(signal, threadId)
}

export function getTurnThread(signal: AbortSignal | undefined): string | undefined {
  return signal ? turnThreads.get(signal) : undefined
}

/**
 * Who pays for a turn's tokens: the person whose subscription or key it ran on, the organization
 * whose key it ran on, or nobody in particular (the deployment's own key, or no model at all).
 * Recorded on the session's log beside the turn's usage, as `shuttle.turn.billed`, so a host's
 * metering decides per turn.
 */
export type TurnPayer =
  | { readonly kind: 'person'; readonly id: string }
  | { readonly kind: 'organization'; readonly id: string }
  | { readonly kind: 'none' }

export const NO_PAYER: TurnPayer = { kind: 'none' }

/** Who pays for each running turn, keyed like the other per-turn observers. */
const turnPayers = new WeakMap<AbortSignal, TurnPayer>()

/** Says who pays for the turn `signal` belongs to. The last word for a turn stands. */
export function recordTurnPayer(signal: AbortSignal | undefined, payer: TurnPayer): void {
  if (signal) {
    turnPayers.set(signal, payer)
  }
}

/** Who pays for the turn, once: nobody when nothing said. */
export function takeTurnPayer(signal: AbortSignal): TurnPayer {
  const payer = turnPayers.get(signal) ?? NO_PAYER

  turnPayers.delete(signal)

  return payer
}

function isJsonSchema(value: unknown): value is JSONSchema7 {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toAiTools(specs: ReadonlyArray<LlmToolSpec>) {
  return Object.fromEntries(
    specs.map((spec) => {
      if (!isJsonSchema(spec.inputJsonSchema)) {
        throw new Error(`Invalid JSON Schema for tool "${spec.name}"`)
      }

      return [
        spec.name,
        tool({
          description: spec.description,
          inputSchema: jsonSchema(spec.inputJsonSchema),
        }),
      ]
    }),
  )
}

function toolCallInput(call: { input?: unknown }): JsonValue {
  const input = 'input' in call ? call.input : {}
  return asJson(input ?? {})
}

export type ReasoningEffort = 'high' | 'medium' | 'low'

/** Frontier high-effort models get more thinking; everything else stays medium. */
export function reasoningEffortFor(modelId: string): ReasoningEffort {
  const high = [
    'claude-fable',
    'claude-opus',
    'gpt-6-astra',
    'gemini-4-argon',
    'grok-4.7',
    'muse-wonder',
  ]

  if (high.some((marker) => modelId.includes(marker))) {
    return 'high'
  }

  return 'medium'
}

export interface ReasoningLlmOptions {
  readonly model: LanguageModel
  readonly stream?: boolean
  /** Reads the files attached to messages, for the ones the model is sent directly. */
  readonly resolveAttachment?: AttachmentResolver
  /**
   * How many characters the model may think before a reply. Past that it is stopped and made to
   * answer from what it thought. Left out, it thinks for as long as it likes.
   */
  readonly thinkingLimit?: number
  /** The same model with thinking turned off, for the answer it is made to give. */
  readonly modelWithoutThinking?: LanguageModel
}

/** What one call to the model came back with. */
interface Reply {
  readonly text: string
  readonly toolCalls: ToolCall[]
  readonly usage: TokenUsage
  /** What the model thought first, sent back to it on later calls. */
  readonly reasoning: readonly ReasoningPart[]
  readonly finishReason: FinishReason
}

/** What a call used. The cache and thinking parts are there only when the provider reports them. */
function tokenUsage(usage: LanguageModelUsage, text: string): TokenUsage {
  const { cacheReadTokens, cacheWriteTokens } = usage.inputTokenDetails
  const { reasoningTokens } = usage.outputTokenDetails

  return {
    input: usage.inputTokens ?? 0,
    output: usage.outputTokens ?? text.length,
    ...(cacheReadTokens !== undefined && { cacheRead: cacheReadTokens }),
    ...(cacheWriteTokens !== undefined && { cacheWrite: cacheWriteTokens }),
    ...(reasoningTokens !== undefined && { reasoning: reasoningTokens }),
  }
}

/** The assistant message of a reply, with the thinking behind it when the model showed any. */
function replyMessage(reply: Reply): Message {
  const message = { role: 'assistant' as const, content: reply.text, toolCalls: reply.toolCalls }

  return reply.reasoning.length === 0 ? message : { ...message, reasoning: reply.reasoning }
}

/** Why the model stopped, as Looms reads it: `length` has Looms ask it to go on. */
function agentFinishReason(reason: FinishReason): AgentFinishReason {
  switch (reason) {
    case 'stop':
    case 'length':
    case 'content-filter':
    case 'tool-calls':
    case 'error':
    case 'other':
      return reason
    case 'interrupted':
      return 'other'
  }
}

/** Whether a provider refused a call for the thinking settings it came with. */
export function rejectsReasoningParams(cause: unknown): boolean {
  const message = cause instanceof Error ? cause.message : String(cause)
  return /reasoning|effort|unsupported|invalid.*param/i.test(message)
}

/**
 * Shows the thinking of a turn's model to the observer bound to the turn. It goes around
 * everything that calls the model, so a turn that takes more than one call is one stretch of
 * thinking to whoever watches.
 */
function observedThinking(llm: LlmAdapter): LlmAdapter {
  return {
    complete: async (args) => {
      const observer = args.signal ? thinkingObservers.get(args.signal) : undefined

      if (observer === undefined) {
        return llm.complete(args)
      }

      observer.reset()

      let thinking = ''
      let startedAt = 0
      let endedAt = 0

      const result = await llm.complete({
        ...args,
        onThinkingDelta: async (delta) => {
          endedAt = Date.now()
          startedAt = thinking === '' ? endedAt : startedAt
          thinking += delta
          observer.onDelta(delta)
          await args.onThinkingDelta?.(delta)
        },
      })

      const text = thinking.trim()

      if (text !== '') {
        observer.onComplete(text, endedAt - startedAt)
      }

      return result
    },
  }
}

/**
 * OpenRouter-aware LLM adapter that streams reasoning deltas to a bound observer
 * and preserves real token usage from the AI SDK.
 */
export function createReasoningLlm(options: ReasoningLlmOptions): LlmAdapter {
  const { thinkingLimit, modelWithoutThinking } = options
  const thinks = reasoningLlm(options)

  if (thinkingLimit === undefined) {
    return observedThinking(thinks)
  }

  const answers =
    modelWithoutThinking === undefined
      ? thinks
      : reasoningLlm({ ...options, model: modelWithoutThinking })

  const llm: LlmAdapter = {
    complete: async (args) => {
      if (args.thinking !== 'off') {
        return thinks.complete(args)
      }

      try {
        return await answers.complete(args)
      } catch (cause) {
        // Some models cannot be asked not to think.
        if (answers === thinks || !rejectsReasoningParams(cause)) {
          throw cause
        }

        return thinks.complete(args)
      }
    },
  }

  return observedThinking(boundedThinking(llm, { maxChars: thinkingLimit }))
}

/** The adapter itself: one call to the model per `complete`. */
function reasoningLlm(options: ReasoningLlmOptions): LlmAdapter {
  const streamEnabled = options.stream !== false

  return {
    complete: async (args: LlmCompleteArgs): Promise<AgentTurnResult> => {
      const attachments = options.resolveAttachment
        ? await resolveAttachments(args.messages, options.resolveAttachment, args.run)
        : undefined

      const conversation = toModelMessages(args.messages, { attachments })

      const tools =
        args.toolSpecs && args.toolSpecs.length > 0 ? toAiTools(args.toolSpecs) : undefined

      let thought = false

      const noteThinking = async (delta: string) => {
        if (delta !== '') {
          thought = true
          await args.onThinkingDelta?.(delta)
        }
      }

      const handlePart = async (part: TextStreamPart<ToolSet>): Promise<void> => {
        if (part.type === 'reasoning-delta') {
          await noteThinking(part.text)
          return
        }

        if (part.type === 'text-delta' && part.text !== '') {
          await args.onTextDelta?.(part.text)
        }
      }

      const ask = async (messages: ModelMessage[]): Promise<Reply> => {
        if (streamEnabled && (args.onTextDelta || args.onThinkingDelta)) {
          // A provider that stops sending without closing the stream would hold this turn open
          // forever. The guard ends the call once it has been silent too long.
          const guard = stallGuard(args.signal)

          const result = tools
            ? streamText({
                model: options.model,
                instructions: args.instructions,
                messages,
                abortSignal: guard.signal,
                tools,
              })
            : streamText({
                model: options.model,
                instructions: args.instructions,
                messages,
                abortSignal: guard.signal,
              })

          try {
            for await (const part of result.stream) {
              guard.touch()
              await handlePart(part)
            }
          } catch (cause) {
            guard.done()

            throw guard.stalled() ? guard.signal.reason : cause
          }

          guard.done()

          try {
            const [text, rawToolCalls, step, usage, finishReason] = await Promise.all([
              result.text,
              result.toolCalls,
              result.finalStep,
              result.usage,
              result.finishReason,
            ])

            const { reasoningText } = step

            if (!thought && reasoningText !== undefined && reasoningText.trim() !== '') {
              await noteThinking(reasoningText)
            }

            const toolCalls = toLoomsToolCalls(
              rawToolCalls.map((call) => ({
                toolCallId: call.toolCallId,
                toolName: call.toolName,
                input: toolCallInput(call),
              })),
            )

            return {
              text,
              toolCalls,
              usage: tokenUsage(usage, text),
              reasoning: toLoomsReasoning(step.reasoning),
              finishReason,
            }
          } catch (cause) {
            if (!(cause instanceof Error && cause.message.includes('No output generated'))) {
              throw cause
            }

            // Fall through to generateText.
          }
        }

        const result = tools
          ? await generateText({
              model: options.model,
              instructions: args.instructions,
              messages,
              abortSignal: args.signal,
              tools,
            })
          : await generateText({
              model: options.model,
              instructions: args.instructions,
              messages,
              abortSignal: args.signal,
            })

        const { reasoningText } = result.finalStep

        if (!thought && reasoningText !== undefined && reasoningText.trim() !== '') {
          await noteThinking(reasoningText)
        }

        const toolCalls = toLoomsToolCalls(
          result.toolCalls.map((call) => ({
            toolCallId: call.toolCallId,
            toolName: call.toolName,
            input: toolCallInput(call),
          })),
        )

        return {
          text: result.text,
          toolCalls,
          usage: tokenUsage(result.usage, result.text),
          reasoning: toLoomsReasoning(result.finalStep.reasoning),
          finishReason: result.finishReason,
        }
      }

      const reply = await ask(conversation)

      return {
        message: replyMessage(reply),
        toolCalls: reply.toolCalls,
        usage: reply.usage,
        finishReason: agentFinishReason(reply.finishReason),
      }
    },
  }
}

/**
 * Offline stub that still emits a short thought so the UI can be exercised without a key. It never
 * stands in for a model by itself: a deployment asks for it with `SHUTTLE_LLM=stub`.
 */
export function createStubThinkingLlm(): LlmAdapter {
  return {
    complete: async (args) => {
      const last = args.messages.toReversed().find((message) => message.role === 'user')

      const text = last?.content ?? 'Stub LLM: set OPENROUTER_API_KEY for live model calls.'

      const thought = `Considering how to respond to: ${text.slice(0, 120)}`
      const observer = args.signal ? thinkingObservers.get(args.signal) : undefined
      const startedAt = Date.now()

      observer?.reset()
      observer?.onDelta(thought)
      await args.onThinkingDelta?.(thought)

      if (observer) {
        observer.onComplete(thought, Math.max(1, Date.now() - startedAt))
      }

      const content = `[stub] Acknowledged: ${text.slice(0, 240)}`
      await args.onTextDelta?.(content)

      return {
        message: {
          role: 'assistant',
          content,
        },
        done: true,
        output: { stub: true },
        usage: { input: text.length, output: content.length },
      }
    },
  }
}
