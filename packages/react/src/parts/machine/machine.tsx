import { createContext, Fragment, useContext, type ReactNode } from 'react'

import { useSessionTitle } from '../../features/pulls/linked-session'
import { Link, useNavigate } from '../../shuttle'
import { mergeProps, useRender, type PartProps } from '../part'
import {
  canDelete,
  useMachine,
  type MachineStatus,
  type MachineValue,
  type UnsavedSession,
} from './use-machine'

export const MachineContext = createContext<MachineValue | null>(null)

/** What the nearest `Machine.Root` holds, for a part of the host's own. */
export function useMachineState(): MachineValue {
  const machine = useContext(MachineContext)

  if (machine === null) {
    throw new Error('Machine parts must be used inside <Machine.Root>')
  }

  return machine
}

export type MachineRootState = { readonly status: MachineStatus }

/**
 * The person's own cloud machine. Nothing at all where they have none, so what is written about it
 * goes inside.
 */
function Root({ render, ...props }: PartProps<'section', MachineRootState>) {
  const machine = useMachine()
  const { status } = machine.standing

  const element = useRender({
    defaultTagName: 'section',
    render,
    enabled: status !== 'none',
    state: { status },
    props,
  })

  return <MachineContext value={machine}>{element}</MachineContext>
}

/** Asks the person to confirm. It deletes nothing by itself. */
function Delete({ render, ...props }: PartProps<'button'>) {
  const { standing, ask } = useMachineState()

  return useRender({
    defaultTagName: 'button',
    render,
    enabled: standing.status === 'deleting' || canDelete(standing.status),
    props: mergeProps<'button'>(
      {
        type: 'button',
        disabled: standing.status === 'deleting',
        children: 'Delete machine',
        onClick: ask,
      },
      props,
    ),
  })
}

/** What to confirm, there only while the person is asked. For a dialog, read `confirming`. */
function Confirm({ render, ...props }: PartProps<'div'>) {
  const { confirming } = useMachineState()

  return useRender({
    defaultTagName: 'div',
    render,
    enabled: confirming,
    props: mergeProps<'div'>({ role: 'group', 'aria-label': 'Delete your cloud machine?' }, props),
  })
}

/** What goes with the machine and what does not, as a list. */
function Losses({ render, ...props }: PartProps<'ul'>) {
  return useRender({
    defaultTagName: 'ul',
    render,
    props: mergeProps<'ul'>(
      {
        children: (
          <>
            <li>The machine and everything on its disk are deleted, and cannot be brought back.</li>
            <li>You are signed out of your coding agents in the cloud.</li>
            <li>
              Files git ignores, such as .env files, dependencies and build output, are not saved.
              Neither is anything outside your sessions’ repositories.
            </li>
            <li>
              The rest of every session’s work is saved first: its branches, commits and changed
              files. It comes back when you next use the session. If any of it cannot be saved, such
              as a stash, the machine is kept.
            </li>
          </>
        ),
      },
      props,
    ),
  })
}

function Cancel({ render, ...props }: PartProps<'button'>) {
  const { cancel } = useMachineState()

  return useRender({
    defaultTagName: 'button',
    render,
    props: mergeProps<'button'>({ type: 'button', children: 'Cancel', onClick: cancel }, props),
  })
}

/** Deletes the machine. */
function ConfirmDelete({ render, ...props }: PartProps<'button'>) {
  const { confirm } = useMachineState()

  return useRender({
    defaultTagName: 'button',
    render,
    props: mergeProps<'button'>(
      { type: 'button', children: 'Delete machine', onClick: confirm },
      props,
    ),
  })
}

/** What is going on, or what came of it, in a sentence. Nothing before it is asked to go. */
function Outcome({ render, ...props }: PartProps<'p', MachineRootState>) {
  const { standing } = useMachineState()
  const words = outcomeOf(standing)

  return useRender({
    defaultTagName: 'p',
    render,
    enabled: words !== null,
    state: { status: standing.status },
    props: mergeProps<'p'>({ role: 'status', children: words }, props),
  })
}

function outcomeOf(standing: MachineValue['standing']): string | null {
  switch (standing.status) {
    case 'deleting':
      return 'Saving the work of your sessions, then deleting the machine. This can take a few minutes.'
    case 'deleted':
      return 'Your cloud machine and its disk are deleted.'
    case 'kept':
      return standing.kept.reason === 'in-use'
        ? 'The machine was kept: something is using it, such as an agent, a command or a terminal. Stop it, then try again.'
        : 'The machine was kept, because the work of these sessions is not known to be saved:'
    case 'failed':
      return `The machine could not be deleted: ${standing.error}`
    case 'unknown':
      return `Whether you have a cloud machine could not be checked: ${standing.error}`
    case 'none':
    case 'ready':
      return null
  }
}

/** The sessions that kept the machine, each drawn by the function inside or as a link and why. */
function Unsaved({
  render,
  children = (session) => <PlainUnsaved session={session} />,
  ...props
}: Omit<PartProps<'ul'>, 'children'> & {
  readonly children?: (session: UnsavedSession) => ReactNode
}) {
  const { standing } = useMachineState()

  const sessions =
    standing.status === 'kept' && standing.kept.reason === 'unsaved' ? standing.kept.sessions : []

  return useRender({
    defaultTagName: 'ul',
    render,
    enabled: sessions.length > 0,
    props: mergeProps<'ul'>(
      {
        children: sessions.map((session) => (
          <Fragment key={session.sessionId}>{children(session)}</Fragment>
        )),
      },
      props,
    ),
  })
}

function PlainUnsaved({ session }: { readonly session: UnsavedSession }) {
  return (
    <li>
      <SessionLink session={session} /> {session.why}
    </li>
  )
}

/** A link to one of them, by its title where that is known. */
function SessionLink({
  session,
  render,
  ...props
}: PartProps<'a'> & { readonly session: UnsavedSession }) {
  const title = useSessionTitle(session.sessionId)
  const navigate = useNavigate()
  const to = { page: 'session', sessionId: session.sessionId } as const

  return useRender({
    render: render ?? <Link to={to} />,
    props: mergeProps<'a'>(
      {
        dir: 'auto',
        children: title ?? session.sessionId,
        // The host's own element does not know where the session is, so pressing it goes there.
        onClick: render === undefined ? undefined : () => navigate(to),
      },
      props,
    ),
  })
}

/**
 * The person's own cloud machine and the way to delete it, in parts with no look of their own:
 *
 *     <Machine.Root>
 *       <Machine.Delete />
 *       <Machine.Confirm>
 *         <Machine.Losses />
 *         <Machine.Cancel />
 *         <Machine.ConfirmDelete />
 *       </Machine.Confirm>
 *       <Machine.Outcome />
 *       <Machine.Unsaved />
 *     </Machine.Root>
 */
export const Machine = {
  Root,
  Delete,
  Confirm,
  Losses,
  Cancel,
  ConfirmDelete,
  Outcome,
  Unsaved,
  SessionLink,
}
