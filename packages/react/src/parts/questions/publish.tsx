import { createContext, Fragment, useContext, type ReactNode } from 'react'

import { Link, useNavigate } from '../../shuttle'
import { drawChildren, type PartChildren } from '../children'
import { Choice, Choices } from '../choice'
import { mergeProps, useRender, type PartProps } from '../part'
import type { QuestionItem } from './kind'
import {
  usePublish,
  type OpenAs,
  type PublishAction,
  type PublishOptions,
  type PublishResult,
  type PublishStatus,
  type PublishUpdates,
  type PublishValue,
} from './use-publish'

const PublishContext = createContext<PublishValue | null>(null)

/** What the nearest `Publish.Root` holds, for a part of the host's own. */
export function usePublishState(): PublishValue {
  const publish = useContext(PublishContext)

  if (publish === null) {
    throw new Error('Publish parts must be used inside <Publish.Root>')
  }

  return publish
}

export type PublishState = {
  readonly status: PublishStatus
  /** A decision is on its way. */
  readonly pending: boolean
}

/**
 * A proposal to publish, from when it is made to what came of it. Its parts go inside, in any
 * order. `Header.Publish` scrolls to it.
 */
function Root({
  item,
  fallbackTitle,
  render,
  ...props
}: PartProps<'div', PublishState> & PublishOptions & { readonly item: QuestionItem }) {
  const publish = usePublish(item, { fallbackTitle })
  const { status, pending } = publish

  const own: PartProps<'div'> & { 'data-approval-id': string } = {
    // How the session's button for a pull request finds the proposal it asked for.
    'data-approval-id': item.approvalId,
  }

  const element = useRender({
    defaultTagName: 'div',
    render,
    state: { status, pending: pending !== null },
    props: mergeProps<'div'>(own, props),
  })

  return <PublishContext value={publish}>{element}</PublishContext>
}

/** Where it stands in a few words: `Publish pull requests`, `Opened 1 pull request`. */
function Heading({ render, ...props }: PartProps<'span'>) {
  const { heading } = usePublishState()

  return useRender({
    defaultTagName: 'span',
    render,
    props: mergeProps<'span'>({ children: heading }, props),
  })
}

/** What can be changed and decided. Not there once it is decided. */
function Proposal({ render, ...props }: PartProps<'div'>) {
  const { status } = usePublishState()

  return useRender({ defaultTagName: 'div', render, enabled: status === 'proposed', props })
}

/** The pull request or branch it pushes to, where the work was published before. */
function Updates({
  render,
  children,
  ...props
}: Omit<PartProps<'p'>, 'children'> & { readonly children?: PartChildren<PublishUpdates> }) {
  const { status, updates } = usePublishState()

  return useRender({
    defaultTagName: 'p',
    render,
    enabled: status === 'proposed' && updates !== null,
    props: mergeProps<'p'>(
      {
        children:
          updates === null
            ? null
            : drawChildren(children, updates, <PlainUpdates updates={updates} />),
      },
      props,
    ),
  })
}

function PlainUpdates({ updates }: { readonly updates: PublishUpdates }) {
  if (updates.kind === 'branch' || updates.url === null) {
    return `Pushes to ${updates.kind === 'branch' ? updates.name : updates.label}`
  }

  return (
    <>
      Pushes to{' '}
      <a href={updates.url} target="_blank" rel="noreferrer">
        {updates.label}
      </a>
    </>
  )
}

/** The pull request it is stacked on. */
function StacksOn({
  render,
  children,
  ...props
}: Omit<PartProps<'p'>, 'children'> & { readonly children?: PartChildren<string> }) {
  const { status, stacksOn } = usePublishState()

  return useRender({
    defaultTagName: 'p',
    render,
    enabled: status === 'proposed' && stacksOn !== null,
    props: mergeProps<'p'>(
      {
        children:
          stacksOn === null ? null : drawChildren(children, stacksOn, `Stacks on ${stacksOn}`),
      },
      props,
    ),
  })
}

/** The pull requests above it whose branches it pushes over. Worth saying wherever it is there. */
function ForceUpdates({
  render,
  children,
  ...props
}: Omit<PartProps<'p'>, 'children'> & { readonly children?: PartChildren<string> }) {
  const { status, forceUpdates } = usePublishState()

  return useRender({
    defaultTagName: 'p',
    render,
    enabled: status === 'proposed' && forceUpdates !== null,
    props: mergeProps<'p'>(
      {
        children:
          forceUpdates === null
            ? null
            : drawChildren(children, forceUpdates, `Will force-update ${forceUpdates}`),
      },
      props,
    ),
  })
}

/** The title it is published with. Left empty, it is published with the one proposed. */
function Title({ render, ...props }: PartProps<'input'>) {
  const { status, title, setTitle, disabled } = usePublishState()

  return useRender({
    defaultTagName: 'input',
    render,
    enabled: status === 'proposed',
    props: mergeProps<'input'>(
      {
        'aria-label': 'Title',
        value: title,
        disabled,
        onChange: (event) => setTitle(event.target.value),
      },
      props,
    ),
  })
}

function Body({ render, ...props }: PartProps<'textarea'>) {
  const { status, body, setBody, disabled } = usePublishState()

  return useRender({
    defaultTagName: 'textarea',
    render,
    enabled: status === 'proposed',
    props: mergeProps<'textarea'>(
      {
        'aria-label': 'Description',
        value: body,
        disabled,
        onChange: (event) => setBody(event.target.value),
      },
      props,
    ),
  })
}

/**
 * Who opens the pull request. It holds a `Publish.Opener` for each unless given its own. Nothing
 * where there is no choice to make.
 */
function OpenAsChoices(props: PartProps<'div'>) {
  const { openAs } = usePublishState()

  if (openAs === null) {
    return null
  }

  return (
    <Choices
      picked={[openAs.value]}
      onPick={([value]) => {
        // Pressing the one that is chosen keeps it: somebody has to open it.
        if (value === 'you' || value === 'shuttle') {
          openAs.choose(value)
        }
      }}
      host={mergeProps<'div'>(
        {
          'aria-label': 'Open as',
          children: (
            <>
              <Opener value="you" />
              <Opener value="shuttle" />
            </>
          ),
        },
        props,
      )}
    />
  )
}

/** One who can open it, inside `Publish.OpenAs`: the person approving it (`you`), or `shuttle`. */
function Opener({
  value,
  disabled,
  ...props
}: Omit<PartProps<'button', { picked: boolean }>, 'value'> & { readonly value: OpenAs }) {
  const publish = usePublishState()

  return (
    <Choice
      value={value}
      picked={publish.openAs?.value === value}
      host={{
        children: value === 'you' ? `@${publish.openAs?.login ?? 'you'}` : 'Shuttle',
        ...props,
        disabled: publish.disabled || disabled,
      }}
    />
  )
}

/** A link to connect a GitHub account, where that would let the person open it as themselves. */
function ConnectGithub({ render, ...props }: PartProps<'a'>) {
  const { connectable } = usePublishState()
  const navigate = useNavigate()
  const to = { page: 'github' } as const

  return useRender({
    enabled: connectable,
    render: render ?? <Link to={to} />,
    props: mergeProps<'a'>(
      {
        children: 'Connect GitHub',
        // The host's own element does not know where that is, so pressing it goes there.
        onClick: render === undefined ? undefined : () => navigate(to),
      },
      props,
    ),
  })
}

type DecisionProps = PartProps<'button', { pending: boolean }>

/** A button for one decision. Nothing where this proposal cannot be decided that way. */
function useDecision(action: PublishAction, label: string, { render, ...props }: DecisionProps) {
  const { actions, decide, disabled, pending } = usePublishState()

  return useRender({
    defaultTagName: 'button',
    render,
    enabled: actions.includes(action),
    state: { pending: pending === action },
    props: mergeProps<'button'>(
      { type: 'button', disabled, children: label, onClick: () => decide(action) },
      props,
    ),
  })
}

/** Publishes work that was not published before. */
function PublishNew(props: DecisionProps) {
  return useDecision('publish', 'Publish', props)
}

/** Opens the pull request as a draft. Nothing where only branches are published. */
function Draft(props: DecisionProps) {
  return useDecision('draft', 'Publish as draft', props)
}

/** Pushes to the pull request or branch there is. In the place of `Publish` and `Draft`. */
function Update(props: DecisionProps) {
  return useDecision('update', 'Push update', props)
}

function Discard(props: DecisionProps) {
  return useDecision('discard', 'Discard', props)
}

/** Why the decision did not go, or why publishing failed. */
function Problem({ render, ...props }: PartProps<'p'>) {
  const { status, error } = usePublishState()

  return useRender({
    defaultTagName: 'p',
    render,
    enabled: (status === 'proposed' || status === 'failed') && error !== undefined,
    props: mergeProps<'p'>(
      // A failure scrolled back to is not news, so only one that follows a press is announced.
      { role: status === 'proposed' ? 'alert' : undefined, children: error },
      props,
    ),
  })
}

/** What is going on while there is no result, and that none is coming once that is so. */
function Pending({ render, ...props }: PartProps<'p', { unreported: boolean }>) {
  const { status, progress } = usePublishState()
  const unreported = status === 'unreported'

  return useRender({
    defaultTagName: 'p',
    render,
    enabled: unreported || status === 'publishing',
    state: { unreported },
    props: mergeProps<'p'>(
      {
        children: unreported
          ? 'No publish result was recorded. Ask the agent to propose publishing again.'
          : progress,
      },
      props,
    ),
  })
}

/**
 * Asks for a publish that failed again, which brings a new proposal to approve. Nothing where a
 * later one has taken its place.
 */
function TryAgain({ render, ...props }: PartProps<'button', { pending: boolean }>) {
  const { again } = usePublishState()
  const pending = again?.pending === true

  return useRender({
    defaultTagName: 'button',
    render,
    enabled: again !== null,
    state: { pending },
    props: mergeProps<'button'>(
      { type: 'button', disabled: pending, children: 'Try again', onClick: () => again?.ask() },
      props,
    ),
  })
}

/** Why asking again did not go. */
function TryAgainError({ render, ...props }: PartProps<'span'>) {
  const error = usePublishState().again?.error

  return useRender({
    defaultTagName: 'span',
    render,
    enabled: error !== undefined,
    props: mergeProps<'span'>({ role: 'alert', children: error }, props),
  })
}

/** What was opened and updated, once it is, each drawn by the function inside or as a link. */
function Results({
  render,
  children = (result) => <PlainResult result={result} />,
  ...props
}: Omit<PartProps<'ul'>, 'children'> & {
  readonly children?: (result: PublishResult) => ReactNode
}) {
  const { results } = usePublishState()

  return useRender({
    defaultTagName: 'ul',
    render,
    enabled: results.length > 0,
    props: mergeProps<'ul'>(
      {
        children: results.map((result) => (
          <Fragment key={resultKey(result)}>{children(result)}</Fragment>
        )),
      },
      props,
    ),
  })
}

function resultKey(result: PublishResult): string {
  return result.kind === 'pull'
    ? `${result.fullName}#${result.number}`
    : `${result.label}:${result.branch}`
}

function PlainResult({ result }: { readonly result: PublishResult }) {
  return (
    <li>
      {result.kind === 'pull' ? (
        <a href={result.url} target="_blank" rel="noreferrer">
          {result.fullName}#{result.number}
        </a>
      ) : (
        `${result.label} ${result.branch}`
      )}
    </li>
  )
}

/**
 * A proposal to publish, in parts with no look of their own. Each is there only where it applies,
 * so one list of them does for a new pull request, an update, a branch and what came of each:
 *
 *     <Publish.Root item={item}>
 *       <Publish.Heading />
 *       <Publish.Updates />
 *       <Publish.ForceUpdates />
 *       <Publish.Title />
 *       <Publish.Body />
 *       <Publish.OpenAs />
 *       <Publish.Discard />
 *       <Publish.Draft />
 *       <Publish.Publish />
 *       <Publish.Update />
 *       <Publish.Pending />
 *       <Publish.Results />
 *       <Publish.Error />
 *       <Publish.TryAgain />
 *     </Publish.Root>
 */
export const Publish = {
  Root,
  Heading,
  Proposal,
  Updates,
  StacksOn,
  ForceUpdates,
  Title,
  Body,
  OpenAs: OpenAsChoices,
  Opener,
  ConnectGithub,
  Discard,
  Draft,
  Publish: PublishNew,
  Update,
  Error: Problem,
  Pending,
  Results,
  TryAgain,
  TryAgainError,
}
