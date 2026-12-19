import { LoaderCircle } from 'lucide-react'
import { useState } from 'react'

import type { AskUserAnswer, AskUserAnswers, AskUserInput, AskUserQuestion } from '@shuttle/api'

import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { ToggleGroup, ToggleGroupItem } from '../../components/ui/toggle-group'

/** What the person has chosen and written so far, by question. */
export interface AskUserDraft {
  /** The labels chosen for each question, in the order of `asks.questions`. */
  readonly picked: readonly (readonly string[])[]
  /** What was written under "Other" for each question. */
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
export function askUserAnswersOf(asks: AskUserInput, draft: AskUserDraft): AskUserAnswers | null {
  const answers = asks.questions.map((question, index) =>
    answerOf(question, draft.picked[index] ?? [], draft.written[index] ?? ''),
  )

  return answers.every((answer) => answer.selected.length > 0 || answer.other !== undefined)
    ? { answers }
    : null
}

function replaced<T>(list: readonly T[], index: number, value: T, fill: T): T[] {
  const next = [...list]

  while (next.length <= index) {
    next.push(fill)
  }

  next[index] = value

  return next
}

const OPTION =
  'border-input hover:bg-accent/60 flex min-w-0 flex-col items-start gap-0.5 rounded-lg border px-2.5 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 data-[state=on]:border-brand/60 data-[state=on]:bg-brand/10'

function Options({
  question,
  picked,
  disabled,
  onPick,
}: {
  question: AskUserQuestion
  picked: readonly string[]
  disabled: boolean
  onPick: (labels: string[]) => void
}) {
  const items = question.options.map((option) => (
    <ToggleGroupItem key={option.label} value={option.label} disabled={disabled} className={OPTION}>
      <span className="text-foreground/95 text-[13px] font-medium">{option.label}</span>
      {option.description === '' ? null : (
        <span className="text-muted-foreground text-xs leading-snug">{option.description}</span>
      )}
    </ToggleGroupItem>
  ))

  const layout = 'grid grid-cols-1 gap-1.5 sm:grid-cols-2'

  return question.multiSelect ? (
    <ToggleGroup
      type="multiple"
      aria-label={question.question}
      value={[...picked]}
      onValueChange={onPick}
      className={layout}
    >
      {items}
    </ToggleGroup>
  ) : (
    <ToggleGroup
      type="single"
      aria-label={question.question}
      value={picked[0] ?? ''}
      onValueChange={(label) => onPick(label === '' ? [] : [label])}
      className={layout}
    >
      {items}
    </ToggleGroup>
  )
}

/**
 * The questions of an `ask_user` gate as choices: each question's options, with room under each
 * for an answer in the person's own words. Answering needs every question answered; "Use your
 * judgment" leaves them all to the agent.
 */
export function AskUserForm({
  asks,
  disabled,
  pending,
  error,
  onAnswer,
  onDefer,
}: {
  asks: AskUserInput
  disabled: boolean
  /** Which choice is on its way, while it is. */
  pending: 'answer' | 'defer' | null
  error?: string
  onAnswer: (answers: AskUserAnswers) => void
  onDefer: () => void
}) {
  const [draft, setDraft] = useState<AskUserDraft>({ picked: [], written: [] })
  const answers = askUserAnswersOf(asks, draft)
  const locked = disabled || pending !== null
  const several = asks.questions.length > 1

  return (
    <form
      className="mt-3 flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault()

        if (answers !== null) {
          onAnswer(answers)
        }
      }}
    >
      {asks.questions.map((question, index) => (
        <fieldset key={question.question} className="flex min-w-0 flex-col gap-1.5">
          <legend className="contents">
            <span className="text-muted-foreground text-[10.5px] font-medium tracking-wide uppercase">
              {question.header}
              {question.multiSelect ? ' · choose any' : null}
            </span>
            {several ? (
              <span className="text-foreground/95 block text-[13px] leading-relaxed">
                {question.question}
              </span>
            ) : null}
          </legend>
          <Options
            question={question}
            picked={draft.picked[index] ?? []}
            disabled={locked}
            onPick={(labels) =>
              setDraft((current) => ({
                ...current,
                picked: replaced(current.picked, index, labels, []),
              }))
            }
          />
          <Input
            aria-label={`Other answer: ${question.question}`}
            placeholder="Other…"
            value={draft.written[index] ?? ''}
            disabled={locked}
            onChange={(event) => {
              const text = event.target.value

              setDraft((current) => ({
                ...current,
                written: replaced(current.written, index, text, ''),
              }))
            }}
            className="h-8"
          />
        </fieldset>
      ))}
      <div className="flex items-center justify-end gap-2">
        {error !== undefined && error !== '' ? (
          <span className="text-status-failed mr-auto text-xs">{error}</span>
        ) : null}
        <Button type="button" variant="ghost" size="sm" disabled={locked} onClick={onDefer}>
          {pending === 'defer' ? <LoaderCircle className="animate-spin" /> : null}
          Use your judgment
        </Button>
        <Button type="submit" variant="brand" size="sm" disabled={locked || answers === null}>
          {pending === 'answer' ? <LoaderCircle className="animate-spin" /> : null}
          Answer
        </Button>
      </div>
    </form>
  )
}
