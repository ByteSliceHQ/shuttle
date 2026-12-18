import { z } from 'zod'

/**
 * The questions an agent puts to a person with `ask_user`, and the person's answers. One shape for
 * every agent that asks: Shuttle's own (`ask_user` in the engine) and a vendor agent (the same
 * tool on Shuttle's MCP server in the sandbox). Either way the question becomes an approval gate
 * (`askUserGate`), which the session shows and the person answers.
 */

/** The name of the tool, for Shuttle's own agents and for a vendor agent alike. */
export const ASK_USER_TOOL = 'ask_user'

/** One choice for a question. The person may always answer "Other" with text of their own. */
export const AskUserOption = z.object({
  /** What the choice says, a few words. */
  label: z.string().trim().min(1).max(80),
  /** What choosing it means. */
  description: z.string().trim().max(500),
})
export type AskUserOption = z.infer<typeof AskUserOption>

export const AskUserQuestion = z.object({
  /** A very short label for the question, such as `Database` or `Approach`. */
  header: z.string().trim().min(1).max(30),
  /** The whole question, ending with a question mark. */
  question: z.string().trim().min(1).max(1_000),
  options: z.array(AskUserOption).min(2).max(4).readonly(),
  /** Whether the person may pick more than one option. */
  multiSelect: z.boolean(),
})
export type AskUserQuestion = z.infer<typeof AskUserQuestion>

/** What `ask_user` takes: one to four questions, asked together. */
export const AskUserInput = z.object({
  questions: z.array(AskUserQuestion).min(1).max(4).readonly(),
})
export type AskUserInput = z.infer<typeof AskUserInput>

/** The person's answer to one question. */
export const AskUserAnswer = z.object({
  /** The question answered, as it was asked. */
  question: z.string(),
  /** The labels of the options picked. Empty when the person only wrote their own answer. */
  selected: z.array(z.string()).readonly(),
  /** What the person wrote under "Other". */
  other: z.string().optional(),
})
export type AskUserAnswer = z.infer<typeof AskUserAnswer>

/** The payload of the gate's `answer` decision. */
export const AskUserAnswers = z.object({ answers: z.array(AskUserAnswer).readonly() })
export type AskUserAnswers = z.infer<typeof AskUserAnswers>

/** The gate's actions: answer the questions, or leave the decision to the agent. */
export const ASK_USER_ACTIONS = [
  { id: 'answer', label: 'Answer', outcome: 'approve' },
  { id: 'defer', label: 'Use your judgment', outcome: 'reject' },
] as const

/** One of the gate's actions, as an approval gate takes it. */
export type AskUserAction = {
  readonly id: (typeof ASK_USER_ACTIONS)[number]['id']
  readonly label: string
  readonly outcome: 'approve' | 'reject'
}

/** The key on the gate's form schema that carries the questions as they were asked. */
export const ASK_USER_SCHEMA_KEY = 'x-shuttle-ask-user'

/** What the approval gate for a set of questions asks: `approval.requested` without its id. */
// Type aliases, not interfaces, so a gate is a JSON value as an event payload needs.
export type AskUserGate = {
  readonly title: string
  readonly description?: string
  readonly actions: AskUserAction[]
  /**
   * A JSON Schema of the answer payload (`AskUserAnswers`), with the questions themselves under
   * `ASK_USER_SCHEMA_KEY` for a page that draws them as choices.
   */
  readonly schema: AskUserGateSchema
}

export type AskUserGateSchema = {
  readonly type: 'object'
  readonly required: readonly ['answers']
  readonly properties: {
    readonly answers: {
      readonly type: 'array'
      readonly items: {
        readonly type: 'object'
        readonly required: readonly ['question', 'selected']
        readonly properties: {
          readonly question: { readonly type: 'string' }
          readonly selected: { readonly type: 'array'; readonly items: { readonly type: 'string' } }
          readonly other: { readonly type: 'string' }
        }
      }
    }
  }
  readonly [ASK_USER_SCHEMA_KEY]: AskUserInput
}

/** The approval gate that asks `input`, the same whichever agent asked. */
export function askUserGate(input: AskUserInput): AskUserGate {
  const [first] = input.questions
  const title = input.questions.length === 1 && first !== undefined ? first.question : 'Questions'

  const description =
    input.questions.length === 1
      ? undefined
      : input.questions.map((question) => `${question.header}: ${question.question}`).join('\n')

  const schema: AskUserGateSchema = {
    type: 'object',
    required: ['answers'],
    properties: {
      answers: {
        type: 'array',
        items: {
          type: 'object',
          required: ['question', 'selected'],
          properties: {
            question: { type: 'string' },
            selected: { type: 'array', items: { type: 'string' } },
            other: { type: 'string' },
          },
        },
      },
    },
    [ASK_USER_SCHEMA_KEY]: input,
  }

  return description === undefined
    ? { title, actions: [...ASK_USER_ACTIONS], schema }
    : { title, description, actions: [...ASK_USER_ACTIONS], schema }
}

/**
 * The part of a gate's form schema that says it asks `ask_user`'s questions, and what they are.
 * A page parses a gate's schema with it to draw the questions as choices.
 */
export const AskUserGateQuestions = z.object({ [ASK_USER_SCHEMA_KEY]: AskUserInput })

/**
 * An answer in words: what a person wrote in place of choosing, given as their "Other" answer to
 * every question. Where a reply comes as plain text, such as from a headless host.
 */
export function askUserTextAnswers(
  questions: readonly { readonly question: string }[],
  text: string,
): AskUserAnswers {
  return {
    answers: questions.map((question) => ({
      question: question.question,
      selected: [],
      other: text,
    })),
  }
}

/**
 * The answers as the session shows them: what was chosen and written, one line per question, each
 * line led by its question when there were several.
 */
export function askUserAnswerText(answers: AskUserAnswers): string {
  const lines = answers.answers.map((answer) => {
    const other = answer.other?.trim() ?? ''
    const chosen = other === '' ? [...answer.selected] : [...answer.selected, other]
    const said = chosen.length === 0 ? '(no answer)' : chosen.join(', ')

    return answers.answers.length === 1 ? said : `${answer.question} ${said}`
  })

  return lines.join('\n')
}
