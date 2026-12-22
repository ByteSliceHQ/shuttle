import { describe, expect, test } from 'bun:test'

import { simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'

import type { LlmCompleteArgs } from '@swirls/looms/agent'

import { bindThinkingObserver, createReasoningLlm } from './llm'

const USAGE = {
  inputTokens: { total: 100, noCache: 100, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
}

const STOP = { unified: 'stop' as const, raw: undefined }

/** A model that says `thoughts` pieces of thinking, then answers. */
function model(thoughts: number, answer: string) {
  return new MockLanguageModelV4({
    doStream: async ({ abortSignal }) => ({
      stream: simulateReadableStream({
        chunks: [
          { type: 'stream-start' as const, warnings: [] },
          { type: 'reasoning-start' as const, id: 'r' },
          ...Array.from({ length: thoughts }, () => ({
            type: 'reasoning-delta' as const,
            id: 'r',
            delta: 'hmm, again',
          })),
          { type: 'reasoning-end' as const, id: 'r' },
          { type: 'text-start' as const, id: 't' },
          { type: 'text-delta' as const, id: 't', delta: answer },
          { type: 'text-end' as const, id: 't' },
          { type: 'finish' as const, finishReason: STOP, usage: USAGE },
        ],
      }).pipeThrough(
        new TransformStream({
          transform: (chunk, controller) => {
            if (abortSignal?.aborted === true) {
              controller.error(abortSignal.reason)
            } else {
              controller.enqueue(chunk)
            }
          },
        }),
      ),
    }),
  })
}

function review(signal: AbortSignal, onTextDelta: (delta: string) => void): LlmCompleteArgs {
  return {
    run: { runId: 'run_1', threadId: 'thread_1', attributes: {}, secrets: {} },
    agent: { name: 'engineer-helper', version: '1' },
    turn: 1,
    input: null,
    instructions: 'review it',
    messages: [{ role: 'user', content: 'Is this right?' }],
    tools: [],
    onTextDelta,
    signal,
  }
}

/** A provider whose model always thinks. */
function refuse(): Promise<never> {
  return Promise.reject(
    new Error('Reasoning is mandatory for this endpoint and cannot be disabled.'),
  )
}

/** What someone watching the session sees of one turn. */
function watched() {
  const { signal } = new AbortController()
  const seen: string[] = []
  const said: string[] = []

  bindThinkingObserver(signal, {
    reset: () => void seen.push('reset'),
    onDelta: () => undefined,
    onComplete: (text) => void seen.push(text),
  })

  return { args: review(signal, (delta) => void said.push(delta)), seen, said }
}

describe('a model that thinks past its limit', () => {
  test('is stopped and answers without thinking, in one turn to whoever watches', async () => {
    const thinks = model(1_000, 'never said')
    const answers = model(0, 'Nothing wrong.')
    const { args, seen, said } = watched()

    const result = await createReasoningLlm({
      model: thinks,
      modelWithoutThinking: answers,
      thinkingLimit: 30,
    }).complete(args)

    const thought = 'hmm, again'.repeat(4)

    expect(result.message).toMatchObject({
      content: 'Nothing wrong.',
      reasoning: [{ text: thought }],
    })

    expect(said).toEqual(['Nothing wrong.'])
    expect(seen).toEqual(['reset', thought])
    expect(thinks.doStreamCalls).toHaveLength(1)
    expect(JSON.stringify(answers.doStreamCalls[0]?.prompt)).toContain(thought)
  })

  test('answers with thinking on when it cannot be turned off', async () => {
    let calls = 0
    const long = model(1_000, 'never said')
    const short = model(1, 'Nothing wrong.')

    const thinks = new MockLanguageModelV4({
      doStream: (options) => {
        calls += 1

        return calls === 1 ? long.doStream(options) : short.doStream(options)
      },
    })

    const mandatory = new MockLanguageModelV4({ doStream: refuse, doGenerate: refuse })

    const result = await createReasoningLlm({
      model: thinks,
      modelWithoutThinking: mandatory,
      thinkingLimit: 30,
    }).complete(watched().args)

    expect(result.message.content).toBe('Nothing wrong.')
    expect(calls).toBe(2)
  })

  test('is left alone when it has no limit', async () => {
    const thinks = model(1_000, 'Done.')
    const { args, seen } = watched()

    expect((await createReasoningLlm({ model: thinks }).complete(args)).message.content).toBe(
      'Done.',
    )

    expect(seen).toEqual(['reset', 'hmm, again'.repeat(1_000)])
  })
})
