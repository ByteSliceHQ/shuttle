import { createContext, Fragment, useContext, type ReactNode } from 'react'

import { mergeProps, useRender, type PartProps } from '../part'
import type { QuestionItem } from './kind'
import {
  usePullReview,
  type PullReviewComment,
  type PullReviewValue,
  type ReviewVerdict,
} from './use-pull-review'

const PullReviewContext = createContext<PullReviewValue | null>(null)

/** What the nearest `PullReview.Root` holds, for a part of the host's own. */
export function usePullReviewState(): PullReviewValue {
  const review = useContext(PullReviewContext)

  if (review === null) {
    throw new Error('PullReview parts must be used inside <PullReview.Root>')
  }

  return review
}

export type PullReviewState = {
  readonly decided: boolean
  /** A decision is on its way. */
  readonly pending: boolean
}

/** A review an agent asks to submit. Its parts go inside, in any order. */
function Root({
  item,
  render,
  ...props
}: PartProps<'div', PullReviewState> & { readonly item: QuestionItem }) {
  const review = usePullReview(item)

  const element = useRender({
    defaultTagName: 'div',
    render,
    state: { decided: item.decision !== undefined, pending: review.pending !== null },
    props,
  })

  return <PullReviewContext value={review}>{element}</PullReviewContext>
}

function useUndecided(): boolean {
  return usePullReviewState().item.decision === undefined
}

/** What can be changed and decided. Not there once it is decided. */
function Draft({ render, ...props }: PartProps<'div'>) {
  return useRender({ defaultTagName: 'div', render, enabled: useUndecided(), props })
}

/** What the review says, above its comments. */
function Summary({ render, ...props }: PartProps<'textarea'>) {
  const { summary, setSummary, disabled } = usePullReviewState()

  return useRender({
    defaultTagName: 'textarea',
    render,
    enabled: useUndecided(),
    props: mergeProps<'textarea'>(
      {
        'aria-label': 'Review summary',
        value: summary,
        disabled,
        onChange: (event) => setSummary(event.target.value),
      },
      props,
    ),
  })
}

/** The comments it was drafted with, each drawn by the function inside. Nothing without any. */
function Comments({
  render,
  children,
  ...props
}: Omit<PartProps<'ul'>, 'children'> & {
  readonly children: (comment: PullReviewComment) => ReactNode
}) {
  const { comments } = usePullReviewState()

  return useRender({
    defaultTagName: 'ul',
    render,
    enabled: useUndecided() && comments.length > 0,
    props: mergeProps<'ul'>(
      {
        children: comments.map((comment) => (
          <Fragment key={comment.commentId}>{children(comment)}</Fragment>
        )),
      },
      props,
    ),
  })
}

/** Whether a comment goes with the review: a checkbox. */
function Keep({
  comment,
  render,
  ...props
}: PartProps<'input'> & { readonly comment: PullReviewComment }) {
  const { keep, disabled } = usePullReviewState()

  return useRender({
    defaultTagName: 'input',
    render,
    enabled: useUndecided(),
    props: mergeProps<'input'>(
      {
        type: 'checkbox',
        'aria-label': `Keep the comment on ${comment.path}:${comment.line}`,
        checked: comment.kept,
        disabled,
        onChange: (event) => keep(comment.commentId, event.target.checked),
      },
      props,
    ),
  })
}

const verdictLabels = {
  comment: 'Comment',
  approve: 'Approve',
  request_changes: 'Request changes',
} satisfies Record<ReviewVerdict, string>

/** What the review comes to. It holds a `PullReview.Verdict` for each unless given its own. */
function Verdicts({ render, ...props }: PartProps<'div'>) {
  return useRender({
    defaultTagName: 'div',
    render,
    enabled: useUndecided(),
    props: mergeProps<'div'>(
      {
        role: 'group',
        'aria-label': 'Verdict',
        children: (
          <>
            <Verdict value="comment" />
            <Verdict value="approve" />
            <Verdict value="request_changes" />
          </>
        ),
      },
      props,
    ),
  })
}

/** Chooses one verdict. */
function Verdict({
  value,
  render,
  ...props
}: Omit<PartProps<'button', { active: boolean }>, 'value'> & { readonly value: ReviewVerdict }) {
  const { verdict, setVerdict, disabled } = usePullReviewState()
  const active = verdict === value

  return useRender({
    defaultTagName: 'button',
    render,
    enabled: useUndecided(),
    state: { active },
    props: mergeProps<'button'>(
      {
        type: 'button',
        disabled,
        'aria-pressed': active,
        children: verdictLabels[value],
        onClick: () => setVerdict(value),
      },
      props,
    ),
  })
}

/** Sends the review, with the comments that are kept. */
function Submit({ render, ...props }: PartProps<'button', { pending: boolean }>) {
  const { submit, disabled, pending } = usePullReviewState()

  return useRender({
    defaultTagName: 'button',
    render,
    enabled: useUndecided(),
    state: { pending: pending === 'submit' },
    props: mergeProps<'button'>(
      { type: 'button', disabled, children: 'Submit review', onClick: () => submit() },
      props,
    ),
  })
}

function Discard({ render, ...props }: PartProps<'button', { pending: boolean }>) {
  const { discard, disabled, pending } = usePullReviewState()

  return useRender({
    defaultTagName: 'button',
    render,
    enabled: useUndecided(),
    state: { pending: pending === 'discard' },
    props: mergeProps<'button'>(
      { type: 'button', disabled, children: 'Discard', onClick: discard },
      props,
    ),
  })
}

/** Why the decision did not go. */
function Problem({ render, ...props }: PartProps<'span'>) {
  const { error } = usePullReviewState()

  return useRender({
    defaultTagName: 'span',
    render,
    enabled: useUndecided() && error !== undefined,
    props: mergeProps<'span'>({ role: 'alert', children: error }, props),
  })
}

/** What became of it, once it is decided. */
function Outcome({ render, ...props }: PartProps<'p', { discarded: boolean }>) {
  const { decision } = usePullReviewState().item
  const answer = decision?.answer ?? null

  return useRender({
    defaultTagName: 'p',
    render,
    enabled: decision !== undefined,
    state: { discarded: answer === null },
    props: mergeProps<'p'>({ children: answer ?? 'Discarded' }, props),
  })
}

/**
 * A review an agent drafted, in parts with no look of their own:
 *
 *     <PullReview.Root item={item}>
 *       <PullReview.Summary />
 *       <PullReview.Comments>
 *         {(comment) => (
 *           <li>
 *             <PullReview.Keep comment={comment} /> {comment.body}
 *           </li>
 *         )}
 *       </PullReview.Comments>
 *       <PullReview.Verdicts />
 *       <PullReview.Discard />
 *       <PullReview.Submit />
 *       <PullReview.Outcome />
 *     </PullReview.Root>
 */
export const PullReview = {
  Root,
  Draft,
  Summary,
  Comments,
  Keep,
  Verdicts,
  Verdict,
  Submit,
  Discard,
  Error: Problem,
  Outcome,
}
