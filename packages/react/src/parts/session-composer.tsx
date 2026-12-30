import { createContext, useContext, type ReactNode } from 'react'

import { SignInGate } from '../features/connections/agent-sign-in'
import { ContextUsage } from '../features/sessions/context-usage-meter'
import { HarnessSwitcher } from '../features/sessions/harness-switcher'
import { HostModelSwitcher } from '../features/sessions/host-model-switcher'
import type { MentionOption } from '../features/sessions/mentions/mention-options'
import type { MentionMenuState } from '../features/sessions/mentions/use-composer-mentions'
import { ModelSwitcher } from '../features/sessions/model-switcher'
import { useSteadySession } from '../features/sessions/session'
import { SessionContextButtons } from '../features/sessions/session-context'
import { SessionRepos } from '../features/sessions/session-repos'
import {
  useSessionComposer,
  type SessionComposerOptions,
  type SessionComposerValue,
} from '../features/sessions/use-session-composer'
import { Composer } from './composer'
import { mergeProps, useRender, type PartProps } from './part'

const SessionComposerContext = createContext<SessionComposerValue | null>(null)

/** The message box of the nearest `SessionComposer.Root`, for a part of the host's own. */
export function useSessionComposerState(): SessionComposerValue {
  const composer = useContext(SessionComposerContext)

  if (composer === null) {
    throw new Error('SessionComposer parts must be used inside <SessionComposer.Root>')
  }

  return composer
}

interface RootProps extends SessionComposerOptions {
  readonly children?: ReactNode
}

/**
 * Keeps the session's message box and gives it to the parts inside, `Composer`'s among them. It draws
 * nothing, and nothing inside it either on a session that is only watched: there is nothing to say to
 * one. (The box also tells the session which model this browser prefers, which a watcher must not.)
 */
function Root(props: RootProps) {
  const { runId, readOnly } = useSteadySession()

  // A different session is a different box: its own draft, and nothing left over from the last.
  return readOnly ? null : <Box key={runId} {...props} />
}

function Box({ children, ...options }: RootProps) {
  const composer = useSessionComposer(options)

  return (
    <SessionComposerContext value={composer}>
      <Composer.Root composer={composer}>{children}</Composer.Root>
    </SessionComposerContext>
  )
}

/** What `@` offers, drawn by the function given. There only while it is being typed. */
function Mentions({
  render,
  children,
  ...props
}: Omit<PartProps<'div'>, 'children'> & {
  readonly children: (menu: MentionMenuState) => ReactNode
}) {
  const { mentions } = useSessionComposerState()

  return useRender({
    defaultTagName: 'div',
    render,
    enabled: mentions !== null,
    props: mergeProps<'div'>(
      {
        id: mentions?.id,
        role: 'listbox',
        'aria-label': 'Add to the message',
        children: mentions === null ? null : children(mentions),
      },
      props,
    ),
  })
}

type MentionState = {
  /** The one Enter picks. */
  readonly active: boolean
}

/** One of the things `@` offers. */
function Mention({
  option,
  render,
  ...props
}: PartProps<'div', MentionState> & { readonly option: MentionOption }) {
  const { mentions } = useSessionComposerState()
  const active = mentions?.active === option

  return useRender<MentionState, HTMLDivElement>({
    defaultTagName: 'div',
    render,
    ref: active ? scrollIntoViewIfNeeded : undefined,
    state: { active },
    props: mergeProps<'div'>(
      {
        id: mentions?.idOf(option),
        role: 'option',
        'aria-selected': active,
        // Keeps the focus in the text box, so typing carries on after a click.
        onMouseDown: (event) => event.preventDefault(),
        onClick: () => mentions?.pick(option),
        onMouseMove: () => mentions?.point(option),
      },
      props,
    ),
  })
}

function scrollIntoViewIfNeeded(element: HTMLDivElement | null) {
  element?.scrollIntoView({ block: 'nearest' })
}

/**
 * What is written again, with a `<mark>` around each mention in it, to lay behind the text box. Give it
 * the text box's own size, spacing and wrapping and no color, so that only the marks show and each sits
 * under its mention.
 */
function Highlights({ render, ...props }: PartProps<'div'>) {
  const { spans, highlightRef, text } = useSessionComposerState()

  return useRender({
    defaultTagName: 'div',
    render,
    ref: highlightRef,
    props: mergeProps<'div'>(
      {
        'aria-hidden': true,
        children: (
          <>
            {spans.map((span) =>
              span.reference === undefined ? (
                span.text
              ) : (
                // Where it starts in the text keys it: the same mention can appear twice.
                <mark key={span.start}>{span.text}</mark>
              ),
            )}
            {/* A last line break needs something after it to take up its line, as the text box does. */}
            {text.endsWith('\n') ? '\u200b' : null}
          </>
        ),
      },
      props,
    ),
  })
}

type AsideState = {
  readonly asking: boolean
}

/** Asks the next message beside the work, which goes on. Not there for a team with nobody to ask. */
function Aside({ render, ...props }: PartProps<'button', AsideState>) {
  const { aside, disabled, focus } = useSessionComposerState()
  const asking = aside?.asking === true

  return useRender<AsideState, HTMLButtonElement, boolean>({
    defaultTagName: 'button',
    render,
    enabled: aside !== null,
    state: { asking },
    props: mergeProps<'button'>(
      {
        type: 'button',
        disabled,
        'aria-pressed': asking,
        'aria-label': 'Ask without interrupting',
        onClick: () => {
          aside?.setAsking(!asking)
          focus()
        },
      },
      props,
    ),
  })
}

interface WidgetProps {
  /** Added to the classes it has. */
  readonly className?: string | undefined
}

/** Signs the agent in where the session runs. There only while it has to be. */
function SignIn({ className }: WidgetProps) {
  const { signIn } = useSessionComposerState()

  return signIn === null ? null : <SignInGate {...signIn} className={className} />
}

/** Which agent the session runs on. Not there where there is no other to choose. */
function AgentPicker({ className }: WidgetProps) {
  const { agentChoice: choice, disabled } = useSessionComposerState()

  return choice === null ? null : (
    <HarnessSwitcher
      value={choice.harness}
      onChange={choice.setHarness}
      team={choice.team}
      onTeamChange={choice.team === undefined ? undefined : choice.setTeam}
      disabled={disabled}
      place={choice.place}
      provider={choice.provider}
      unavailable={choice.unavailable}
      onOpen={choice.refresh}
      className={className}
    />
  )
}

/** Which model the agent runs on. Not there where there is no other to choose. */
function ModelPicker({ className }: WidgetProps) {
  const { modelChoice: choice, disabled } = useSessionComposerState()

  if (choice === null) {
    return null
  }

  return choice.kind === 'host' ? (
    <HostModelSwitcher
      provider={choice.provider}
      value={choice.model}
      onChange={choice.setModel}
      disabled={disabled}
      className={className}
    />
  ) : (
    <ModelSwitcher
      harness={choice.harness}
      team={choice.team}
      value={choice.model}
      onChange={choice.setModel}
      vendorChoices={choice.vendorModels}
      onVendorChoiceChange={choice.setVendorModel}
      disabled={disabled}
      className={className}
    />
  )
}

/** How full the agent's context is. Not there for one that keeps its own. */
function Usage() {
  const { usage } = useSessionComposerState()
  const { runId } = useSteadySession()

  return usage === null ? null : (
    <ContextUsage runId={runId} modelId={usage.model} contextWindow={usage.window} />
  )
}

/** What the session works from: its repositories, and the brief it was given. */
function Sources() {
  const { feed, folder } = useSteadySession()

  return (
    <>
      <SessionRepos repos={feed.repos} folder={folder} align="start" />
      <SessionContextButtons feed={feed} />
    </>
  )
}

/**
 * What a session adds to a message box, to use with `Composer`'s parts:
 *
 *     <SessionComposer.Root>
 *       <Composer.Form>
 *         <SessionComposer.SignIn />
 *         <Composer.Input />
 *         <SessionComposer.ModelPicker />
 *         <Composer.Submit>Send</Composer.Submit>
 *       </Composer.Form>
 *     </SessionComposer.Root>
 */
export const SessionComposer = {
  Root,
  Mentions,
  Mention,
  Highlights,
  Aside,
  SignIn,
  AgentPicker,
  ModelPicker,
  Usage,
  Sources,
}
