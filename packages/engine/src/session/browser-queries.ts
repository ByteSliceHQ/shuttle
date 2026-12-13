import { Effect } from 'effect'

import { executeToolEffect } from '@swirls/looms/agent'
import { onEffect, type EventInput } from '@swirls/looms/core'

/** The name of the tool Shuttle's own agents ask the browser preview with. */
export const INSPECT_BROWSER = 'inspect_browser'

/** How long a question waits for a browser to answer: as long as a browser will answer it. */
export const BROWSER_ANSWER_WAIT_MS = 20_000

/** What a browser sent back. Shuttle's own agents never ask for a screenshot, so it has none. */
export interface NativeBrowserAnswer {
  readonly text: string
  /** The page could not answer; `text` says why. */
  readonly failed?: boolean
}

/**
 * Questions waiting in this isolate, by run and request. The tool that asks and the run method
 * that answers both run in the session's own Durable Object, so the answer finds its waiter here.
 * Nothing is kept once a question is answered or given up on.
 */
const waiting = new Map<string, (answer: NativeBrowserAnswer) => void>()

function waiterKey(runId: string, requestId: string): string {
  return `${runId}\n${requestId}`
}

/**
 * Waits for the answer to `requestId`. Resolves to `undefined` when no browser answers within
 * `timeoutMs`, and rejects when `signal` aborts.
 */
export function awaitBrowserAnswer(input: {
  readonly runId: string
  readonly requestId: string
  readonly timeoutMs: number
  readonly signal?: AbortSignal
}): Promise<NativeBrowserAnswer | undefined> {
  const key = waiterKey(input.runId, input.requestId)

  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(timer)
      waiting.delete(key)
      input.signal?.removeEventListener('abort', onAbort)
    }

    const onAbort = () => {
      done()
      reject(new Error('Aborted'))
    }

    const timer = setTimeout(() => {
      done()
      resolve(undefined)
    }, input.timeoutMs)

    if (input.signal?.aborted === true) {
      onAbort()
      return
    }

    input.signal?.addEventListener('abort', onAbort, { once: true })

    waiting.set(key, (answer) => {
      done()
      resolve(answer)
    })
  })
}

/**
 * Hands an answer to the question waiting on it. Only the first answer is taken: `false` when
 * the question was answered already, given up on, or never asked here.
 */
export function deliverBrowserAnswer(
  runId: string,
  requestId: string,
  answer: NativeBrowserAnswer,
): boolean {
  const waiter = waiting.get(waiterKey(runId, requestId))

  if (waiter === undefined) {
    return false
  }

  waiter(answer)
  return true
}

/** Publishes an event live while a tool call runs. */
export type ToolEmitter = (event: EventInput) => Promise<void>

const emitters = new WeakMap<AbortSignal, ToolEmitter>()

/** The live emitter of the tool call running under `signal`, when one was bound. */
export function toolEmitter(signal: AbortSignal | undefined): ToolEmitter | undefined {
  return signal === undefined ? undefined : emitters.get(signal)
}

/** Binds `emit` to the tool call running under `signal`, as the browser middleware does. */
export function bindToolEmitter(signal: AbortSignal, emit: ToolEmitter): void {
  emitters.set(signal, emit)
}

export function clearToolEmitter(signal: AbortSignal): void {
  emitters.delete(signal)
}

/**
 * Wraps `agent.executeTool` for the browser tool: a function tool sees no emitter of its own, so
 * this lends it the effect's, which appends live, for the question it sends the browsers.
 */
export const browserQueryMiddleware = onEffect(executeToolEffect, (input, ctx, next) => {
  if (input.toolCall.name !== INSPECT_BROWSER) {
    return next()
  }

  return Effect.gen(function* () {
    bindToolEmitter(ctx.signal, (event) => ctx.emit(event))

    try {
      return yield* next()
    } finally {
      clearToolEmitter(ctx.signal)
    }
  })
})
