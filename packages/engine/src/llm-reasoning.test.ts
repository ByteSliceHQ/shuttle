import { describe, expect, test } from 'bun:test'

import { simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'

import type { LlmCompleteArgs, Message } from '@swirls/looms/agent'

import { createReasoningLlm } from './llm'

const DETAILS = {
  openrouter: { reasoning_details: [{ type: 'reasoning.text', text: 'Off by one.' }] },
}

const USAGE = {
  inputTokens: { total: 100, noCache: 20, cacheRead: 80, cacheWrite: undefined },
  outputTokens: { total: 50, text: 10, reasoning: 40 },
}

const REASON = { unified: 'tool-calls' as const, raw: undefined }

/** A model that thinks, then asks for the diff. */
function thinker() {
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [
        { type: 'reasoning', text: 'Off by one.', providerMetadata: DETAILS },
        { type: 'tool-call', toolCallId: 'call_1', toolName: 'git_diff', input: '{}' },
      ],
      finishReason: REASON,
      usage: USAGE,
      warnings: [],
    }),
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: 'stream-start' as const, warnings: [] },
          { type: 'reasoning-start' as const, id: 'r' },
          { type: 'reasoning-delta' as const, id: 'r', delta: 'Off by one.' },
          { type: 'reasoning-end' as const, id: 'r', providerMetadata: DETAILS },
          {
            type: 'tool-call' as const,
            toolCallId: 'call_1',
            toolName: 'git_diff',
            input: '{}',
          },
          { type: 'finish' as const, finishReason: REASON, usage: USAGE },
        ],
      }),
    }),
  })
}

function ask(messages: Message[]): LlmCompleteArgs {
  return {
    run: { runId: 'run_1', threadId: 'thread_1', attributes: {}, secrets: {} },
    agent: { name: 'engineer', version: '1' },
    turn: 1,
    input: null,
    instructions: 'build it',
    messages,
    tools: [],
    toolSpecs: [
      { name: 'git_diff', description: 'Show the diff', inputJsonSchema: { type: 'object' } },
    ],
    onTextDelta: () => undefined,
  }
}

const TASK: Message = { role: 'user', content: 'fix the total' }

for (const stream of [true, false]) {
  describe(`what the model thought (stream: ${stream})`, () => {
    test('is kept with its reply and sent back on the next call', async () => {
      const model = thinker()
      const llm = createReasoningLlm({ model, stream })
      const first = await llm.complete(ask([TASK]))

      await llm.complete(
        ask([
          TASK,
          first.message,
          { role: 'tool', content: '"clean"', toolCallId: 'call_1', name: 'git_diff' },
        ]),
      )

      const calls = stream ? model.doStreamCalls : model.doGenerateCalls
      const sent = calls.at(-1)?.prompt.find((message) => message.role === 'assistant')

      expect(sent?.content).toMatchObject([
        { type: 'reasoning', text: 'Off by one.', providerOptions: DETAILS },
        { type: 'tool-call', toolCallId: 'call_1' },
      ])
    })

    test('is counted in the usage, with what the cache served', async () => {
      const { usage } = await createReasoningLlm({ model: thinker(), stream }).complete(ask([TASK]))

      expect(usage).toStrictEqual({ input: 100, output: 50, cacheRead: 80, reasoning: 40 })
    })
  })
}
