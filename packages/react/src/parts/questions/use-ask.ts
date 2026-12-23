import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'

import type { AskUserAnswers, AskUserInput, AskUserOption } from '@shuttle/api'

import { answerQuestion } from '../../features/sessions/signals'
import { useShuttleHost } from '../../shuttle'
import { useConversation } from '../conversation/context'
import { draftAnswers, replaced, type AskDraft } from './ask-draft'
import { reasonOf, type QuestionItem } from './kind'

/** One thing an agent asks, with what the reader has chosen and written for it so far. */
export interface AskedQuestion {
  /** A word or two for it. Empty where the agent gave none. */
  readonly header: string
  readonly text: string
  /** What there is to choose from. Empty for a question answered only in words. */
  readonly options: readonly AskUserOption[]
  /** Whether more than one option may be chosen. */
  readonly multiple: boolean
  /** The labels of the options chosen. */
  readonly picked: readonly string[]
  readonly pick: (labels: readonly string[]) => void
  /** What the reader wrote in their own words. */
  readonly written: string
  readonly write: (text: string) => void
}

export interface AskValue {
  readonly item: QuestionItem
  /** What is asked: one question, or several to be answered together. */
  readonly questions: readonly AskedQuestion[]
  /** What the draft answers. Null until every question has a choice or words. */
  readonly answers: AskUserAnswers | null
  /** Sends what the draft answers, or the answers given. Nothing while there are none. */
  readonly submit: (answers?: AskUserAnswers) => void
  /** Leaves it to the agent's judgment. */
  readonly defer: () => void
  /** Whether it cannot be answered: by a reader who only watches, or once an answer is sent. */
  readonly disabled: boolean
  /**
   * What was chosen, from when it is sent. It stays once the session has it: the item then
   * carries the `decision` in place of the question.
   */
  readonly pending: 'answer' | 'defer' | null
  /** Why the answer did not go. */
  readonly error: string | undefined
}

/** The questions of an item. One asked in plain words is a question with nothing to choose from. */
function asksOf({ asks, title }: QuestionItem): AskUserInput {
  return asks ?? { questions: [{ header: '', question: title, options: [], multiSelect: false }] }
}

/** A question an agent asked: what is chosen and written so far, and the ways to answer it. */
export function useAsk(item: QuestionItem): AskValue {
  const host = useShuttleHost()
  const { runId, readOnly, withNames } = useConversation()
  const [draft, setDraft] = useState<AskDraft>({ picked: [], written: [] })
  const asks = asksOf(item)
  const drafted = draftAnswers(asks, draft)

  // `null` leaves the question to the agent's judgment.
  const { mutate, variables, isPending, isSuccess, error } = useMutation({
    mutationFn: (answers: AskUserAnswers | null) =>
      answerQuestion(host, runId, item.approvalId, answers),
  })

  const sent = isPending || isSuccess
  const disabled = readOnly || sent || item.decision !== undefined

  return {
    item,
    questions: asks.questions.map((question, index) => ({
      header: question.header,
      text: withNames(question.question),
      options: question.options,
      multiple: question.multiSelect,
      picked: draft.picked[index] ?? [],
      pick: (labels) =>
        setDraft((current) => ({
          ...current,
          picked: replaced(current.picked, index, labels, []),
        })),
      written: draft.written[index] ?? '',
      write: (text) =>
        setDraft((current) => ({
          ...current,
          written: replaced(current.written, index, text, ''),
        })),
    })),
    answers: drafted,
    submit: (answers = drafted ?? undefined) => {
      if (!disabled && answers !== undefined) {
        mutate(answers)
      }
    },
    defer: () => {
      if (!disabled) {
        mutate(null)
      }
    },
    disabled,
    pending: sent ? (variables === null ? 'defer' : 'answer') : null,
    error: reasonOf(error),
  }
}
