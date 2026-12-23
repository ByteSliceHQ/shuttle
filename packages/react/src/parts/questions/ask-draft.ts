import type { AskUserAnswer, AskUserAnswers, AskUserInput, AskUserQuestion } from '@shuttle/api'

/** What the person has chosen and written so far, by question. */
export interface AskDraft {
  /** The labels chosen for each question, in the order of `asks.questions`. */
  readonly picked: readonly (readonly string[])[]
  /** What was written in the person's own words for each question. */
  readonly written: readonly string[]
}

function answerOf(
  question: AskUserQuestion,
  picked: readonly string[],
  written: string,
): AskUserAnswer {
  const other = written.trim()

  // In the order the agent offered them, and only what it offered.
  const selected = question.options
    .map((option) => option.label)
    .filter((label) => picked.includes(label))

  return other === ''
    ? { question: question.question, selected }
    : { question: question.question, selected, other }
}

/**
 * The answers a draft gives, or null while a question has neither a choice nor words of the
 * person's own: every question is answered, as the agent asked them together.
 */
export function draftAnswers(asks: AskUserInput, draft: AskDraft): AskUserAnswers | null {
  const answers = asks.questions.map((question, index) =>
    answerOf(question, draft.picked[index] ?? [], draft.written[index] ?? ''),
  )

  return answers.every((answer) => answer.selected.length > 0 || answer.other !== undefined)
    ? { answers }
    : null
}

/** A list with one place changed, and the places before it filled where it was shorter. */
export function replaced<T>(list: readonly T[], index: number, value: T, fill: T): T[] {
  const next = [...list]

  while (next.length <= index) {
    next.push(fill)
  }

  next[index] = value

  return next
}
