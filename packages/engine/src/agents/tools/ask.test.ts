import { describe, expect, test } from 'bun:test'

import { z } from 'zod'

import { ASK_USER_SCHEMA_KEY, AskUserGateQuestions } from '@shuttle/api'

import { askUserEffects, createAskUserTool } from './ask'

const asks = {
  questions: [
    {
      header: 'Database',
      question: 'Which database?',
      options: [
        { label: 'Redis', description: 'Fast, one more service.' },
        { label: 'Postgres', description: 'Already running.' },
      ],
      multiSelect: false,
    },
  ],
}

describe('ask_user', () => {
  test("raises the session's question gate, carrying the questions for the page to draw", () => {
    const [request] = askUserEffects(asks)

    const { input } = z
      .object({
        type: z.literal('approval.request'),
        input: z.object({ title: z.string(), schema: AskUserGateQuestions }),
      })
      .parse(request)

    expect(input.title).toBe('Which database?')
    expect(input.schema[ASK_USER_SCHEMA_KEY]).toEqual(asks)
  })

  test('takes the shared question shape and waits for the decision', () => {
    const tool = createAskUserTool()

    expect(tool.name).toBe('ask_user')
    expect(tool.waitOn).toEqual({ type: 'approval.decided' })
  })
})
