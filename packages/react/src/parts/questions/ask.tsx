import { createContext, Fragment, useContext, type ReactNode } from 'react'

import type { AskUserOption } from '@shuttle/api'

import { drawChildren, type PartChildren } from '../children'
import { Choice, Choices } from '../choice'
import { useConversation } from '../conversation/context'
import { mergeProps, useRender, type PartProps } from '../part'
import { unansweredText, type QuestionItem } from './kind'
import { useAsk, type AskedQuestion, type AskValue } from './use-ask'

const AskContext = createContext<AskValue | null>(null)
const AskedQuestionContext = createContext<AskedQuestion | null>(null)

/** What the nearest `Ask.Root` holds, for a part of the host's own. */
export function useAskState(): AskValue {
  const ask = useContext(AskContext)

  if (ask === null) {
    throw new Error('Ask parts must be used inside <Ask.Root>')
  }

  return ask
}

/** The question the nearest `Ask.Questions` draws, for a part of the host's own. */
export function useAskedQuestion(): AskedQuestion {
  const question = useContext(AskedQuestionContext)

  if (question === null) {
    throw new Error('The parts of a question must be used inside <Ask.Questions>')
  }

  return question
}

export type AskState = {
  readonly decided: boolean
  /** An answer is on its way. */
  readonly pending: boolean
}

/** What an agent asks, and once it is decided, what it was told. Its parts go inside, in any order. */
function Root({ item, render, ...props }: PartProps<'div', AskState> & { item: QuestionItem }) {
  const ask = useAsk(item)

  const element = useRender({
    defaultTagName: 'div',
    render,
    state: { decided: item.decision !== undefined, pending: ask.pending !== null },
    props,
  })

  return <AskContext value={ask}>{element}</AskContext>
}

/** What is filled in to answer, which sends it. Not there once it is decided. */
function Form({ render, ...props }: PartProps<'form'>) {
  const { item, submit } = useAskState()

  return useRender({
    defaultTagName: 'form',
    render,
    enabled: item.decision === undefined,
    props: mergeProps<'form'>(
      {
        onSubmit: (event) => {
          event.preventDefault()
          submit()
        },
      },
      props,
    ),
  })
}

/** Draws each thing asked with the function inside, and no element of its own. */
function Questions({ children }: { readonly children: (question: AskedQuestion) => ReactNode }) {
  const { questions } = useAskState()

  return questions.map((question) => (
    <AskedQuestionContext key={question.text} value={question}>
      {children(question)}
    </AskedQuestionContext>
  ))
}

/** One question and what answers it. A `legend` in it names it. */
function Question({ render, ...props }: PartProps<'fieldset'>) {
  return useRender({ defaultTagName: 'fieldset', render, props })
}

/** The word or two an agent gave the question. Nothing where it gave none. */
function Header({ render, ...props }: PartProps<'span'>) {
  const { header } = useAskedQuestion()

  return useRender({
    defaultTagName: 'span',
    render,
    enabled: header !== '',
    props: mergeProps<'span'>({ children: header }, props),
  })
}

/**
 * What is asked. Outside `Ask.Questions` it is there when that is one thing, decided or not, and
 * leaves several to say theirs each in its own place.
 */
function Text({ render, ...props }: PartProps<'span'>) {
  const { withNames } = useConversation()
  const { item, questions } = useAskState()
  const question = useContext(AskedQuestionContext)

  return useRender({
    defaultTagName: 'span',
    render,
    enabled: question !== null || questions.length === 1,
    props: mergeProps<'span'>({ children: question?.text ?? withNames(item.title) }, props),
  })
}

/**
 * What there is to choose from: one of them, or any number where `multiple` says so. One tab
 * stop, with the arrow keys inside. It holds an `Ask.Option` for each unless given a function.
 * Nothing for a question answered only in words.
 */
function Options({
  children = (option) => <Option option={option} />,
  ...props
}: Omit<PartProps<'div'>, 'children'> & {
  readonly children?: (option: AskUserOption) => ReactNode
}) {
  const { options, multiple, picked, pick, text } = useAskedQuestion()

  if (options.length === 0) {
    return null
  }

  return (
    <Choices
      multiple={multiple}
      picked={picked}
      onPick={pick}
      host={mergeProps<'div'>(
        {
          'aria-label': text,
          children: options.map((option) => (
            <Fragment key={option.label}>{children(option)}</Fragment>
          )),
        },
        props,
      )}
    />
  )
}

/** One choice. Pressing the one that is chosen gives it up. */
function Option({
  option,
  disabled,
  ...props
}: PartProps<'button', { picked: boolean }> & { readonly option: AskUserOption }) {
  const ask = useAskState()
  const { label, description } = option

  return (
    <Choice
      value={label}
      picked={useAskedQuestion().picked.includes(label)}
      host={{
        children: description === '' ? label : `${label}: ${description}`,
        ...props,
        disabled: ask.disabled || disabled,
      }}
    />
  )
}

/**
 * An answer in the reader's own words, beside the options or in place of them. Enter answers, and
 * Shift and Enter is a new line in a box that has lines: `render={<textarea />}`.
 */
function Other({ render, ...props }: PartProps<'input'>) {
  const { disabled } = useAskState()
  const { options, text, written, write } = useAskedQuestion()
  const chosen = options.length > 0

  return useRender({
    defaultTagName: 'input',
    render,
    props: mergeProps<'input'>(
      {
        'aria-label': chosen ? `Other answer: ${text}` : text,
        placeholder: chosen ? 'Other…' : undefined,
        value: written,
        disabled,
        onChange: (event) => write(event.target.value),
        onKeyDown: (event) => {
          if (
            event.key === 'Enter' &&
            !event.defaultPrevented &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }
        },
      },
      props,
    ),
  })
}

/** Sends the answers. Off until every question has one. */
function Submit({ render, ...props }: PartProps<'button', { pending: boolean }>) {
  const { item, answers, disabled, pending } = useAskState()

  return useRender({
    defaultTagName: 'button',
    render,
    enabled: item.decision === undefined,
    state: { pending: pending === 'answer' },
    props: mergeProps<'button'>(
      { type: 'submit', disabled: disabled || answers === null, children: 'Answer' },
      props,
    ),
  })
}

/** Leaves it to the agent's judgment. */
function Defer({ render, ...props }: PartProps<'button', { pending: boolean }>) {
  const { item, defer, disabled, pending } = useAskState()

  return useRender({
    defaultTagName: 'button',
    render,
    enabled: item.decision === undefined,
    state: { pending: pending === 'defer' },
    props: mergeProps<'button'>(
      { type: 'button', disabled, children: 'Use your judgment', onClick: defer },
      props,
    ),
  })
}

/** Why the answer did not go. Not there while nothing went wrong. */
function Problem({ render, ...props }: PartProps<'span'>) {
  const { item, error } = useAskState()

  return useRender({
    defaultTagName: 'span',
    render,
    enabled: item.decision === undefined && error !== undefined,
    props: mergeProps<'span'>({ role: 'alert', children: error }, props),
  })
}

/**
 * What was answered, once it is. A function is given the words, or null where it was left to the
 * agent's judgment or the agent stopped waiting for it (the item's `decision.closed`).
 */
function Answered({
  render,
  children,
  ...props
}: Omit<PartProps<'p', { deferred: boolean }>, 'children'> & {
  readonly children?: PartChildren<string | null>
}) {
  const { decision } = useAskState().item
  const answer = decision?.answer ?? null

  return useRender({
    defaultTagName: 'p',
    render,
    enabled: decision !== undefined,
    state: { deferred: answer === null },
    props: mergeProps<'p'>(
      { children: drawChildren(children, answer, answer ?? unansweredText(decision)) },
      props,
    ),
  })
}

/**
 * A question an agent asks, in parts with no look of their own:
 *
 *     <Ask.Root item={item}>
 *       <Ask.Text />
 *       <Ask.Form>
 *         <Ask.Questions>
 *           {() => (
 *             <Ask.Question>
 *               <Ask.Options />
 *               <Ask.Other />
 *             </Ask.Question>
 *           )}
 *         </Ask.Questions>
 *         <Ask.Defer />
 *         <Ask.Submit />
 *       </Ask.Form>
 *       <Ask.Answered />
 *     </Ask.Root>
 */
export const Ask = {
  Root,
  Form,
  Questions,
  Question,
  Header,
  Text,
  Options,
  Option,
  Other,
  Submit,
  Defer,
  Error: Problem,
  Answered,
}
