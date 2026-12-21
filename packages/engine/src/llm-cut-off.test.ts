import { describe, expect, test } from 'bun:test'

import { simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'

import type { LlmCompleteArgs } from '@swirls/looms/agent'

import { createReasoningLlm } from './llm'

interface Reply {
  readonly text?: string
  readonly call?: string
  readonly end: 'stop' | 'length' | 'tool-calls'
}

/** A model that gives these replies, one a call, and keeps what it was asked. */
function model(replies: readonly Reply[]) {
  const usage = {
    inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 5, text: 5, reasoning: undefined },
  }

  const next = (index: number): Reply => {
    const reply = replies[index]

    if (reply === undefined) {
      throw new Error(`the model was asked ${index + 1} times`)
    }

    return reply
  }

  const mock: MockLanguageModelV4 = new MockLanguageModelV4({
    doGenerate: async () => {
      const reply = next(mock.doGenerateCalls.length - 1)

      return {
        content: reply.text === undefined ? [] : [{ type: 'text', text: reply.text }],
        finishReason: { unified: reply.end, raw: undefined },
        usage,
        warnings: [],
      }
    },
    doStream: async () => {
      const reply = next(mock.doStreamCalls.length - 1)

      return {
        stream: simulateReadableStream({
          chunks: [
            { type: 'stream-start' as const, warnings: [] },
            ...(reply.text === undefined
              ? []
              : [
                  { type: 'text-start' as const, id: 't' },
                  { type: 'text-delta' as const, id: 't', delta: reply.text },
                  { type: 'text-end' as const, id: 't' },
                ]),
            ...(reply.call === undefined
              ? []
              : [
                  {
                    type: 'tool-call' as const,
                    toolCallId: 'call_1',
                    toolName: reply.call,
                    input: '{}',
                  },
                ]),
            {
              type: 'finish' as const,
              finishReason: { unified: reply.end, raw: undefined },
              usage,
            },
          ],
        }),
      }
    },
  })

  return mock
}

function ask(onTextDelta: (delta: string) => void = () => undefined): LlmCompleteArgs {
  return {
    run: { runId: 'run_1', threadId: 'thread_1', attributes: {}, secrets: {} },
    agent: { name: 'engineer', version: '1' },
    turn: 1,
    input: null,
    instructions: 'build it',
    messages: [{ role: 'user', content: 'build the scheduler' }],
    tools: [],
    toolSpecs: [
      { name: 'git_diff', description: 'Show the diff', inputJsonSchema: { type: 'object' } },
    ],
    onTextDelta,
  }
}

// Looms asks the model to go on when a reply says it reached the output limit.
describe('a reply cut off at the output limit', () => {
  test('is reported to Looms as cut off, after one call', async () => {
    const mock = model([{ text: 'The scheduler is bu', end: 'length' }])
    const result = await createReasoningLlm({ model: mock }).complete(ask())

    expect(result.finishReason).toBe('length')
    expect(result.message.content).toBe('The scheduler is bu')
    expect(mock.doStreamCalls).toHaveLength(1)
  })

  test('runs the tool calls it finished before the cut', async () => {
    const mock = model([{ call: 'git_diff', end: 'length' }])
    const result = await createReasoningLlm({ model: mock }).complete(ask())

    expect(result.toolCalls).toHaveLength(1)
    expect(mock.doStreamCalls).toHaveLength(1)
  })

  test('is reported the same way when nothing is streamed', async () => {
    const mock = model([{ text: 'Half ', end: 'length' }])
    const result = await createReasoningLlm({ model: mock, stream: false }).complete(ask())

    expect(result.finishReason).toBe('length')
    expect(result.message.content).toBe('Half ')
  })

  test('a finished reply says it stopped', async () => {
    const mock = model([{ text: 'Done.', end: 'stop' }])
    const result = await createReasoningLlm({ model: mock }).complete(ask())

    expect(result.finishReason).toBe('stop')
  })
})
