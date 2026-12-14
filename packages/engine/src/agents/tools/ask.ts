import { z } from 'zod'

import { asEffectsTool } from '@swirls/looms/agent'
import { gate } from '@swirls/looms/approval'
import { isJsonObject, isJsonString } from '@swirls/looms/core'

/** Pauses the session on a question only a person can answer, as an approval gate. */
export function createAskUserTool() {
  return asEffectsTool({
    name: 'ask_user',
    description:
      'Pause the entire session to ask the human user a genuinely blocking clarifying question. NEVER call this for status updates, progress notes, or routine work — only call it when you cannot proceed without a human decision.',
    input: z.object({
      title: z
        .string()
        .describe('The specific question requiring the user to decide before work can continue'),
    }),
    effects: (input) => {
      const title =
        isJsonObject(input) && isJsonString(input.title) ? input.title : 'Need your decision'

      return gate({
        title,
        actions: [
          { id: 'answer', label: 'Answer', outcome: 'approve' },
          { id: 'defer', label: 'Use your judgment', outcome: 'reject' },
        ],
        schema: { type: 'object', properties: { answer: { type: 'string' } } },
      })
    },
    waitOn: { type: 'approval.decided' },
  })
}
