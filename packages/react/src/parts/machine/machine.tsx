import { createContext, Fragment, useContext, type ReactNode } from 'react'

import { useSessionTitle } from '../../features/pulls/linked-session'
import { Link, useNavigate } from '../../shuttle'
import { mergeProps, useRender, type PartProps } from '../part'
import {
  canDelete,
  useMachine,
  type MachineStatus,
  type MachineValue,
  type UnsavedWork,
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
              Files git ignores, such as .env files, are not saved. Neither are dependencies, caches
              and build output, such as dist folders, even when git does not ignore them, or
              anything outside your sessions’ repositories.
            </li>
            <li>
              Every session’s work is saved first: its own branches, the branch it is on, and its
              changed files. It comes back when you next use the session. If there is other work in
              its repositories, such as a stash or a commit on another branch, the machine is kept.
            </li>
            <li>
              These are deleted without a check: checkpoints, commits you amended or that were
              replaced or dropped in a rebase, tags on commits that were not made here, and commits
              in a submodule you removed.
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
        : 'The machine was kept, because this work is not known to be saved:'
    case 'failed':
      return `The machine could not be deleted: ${standing.error}`
    case 'unknown':
      return `Whether you have a cloud machine could not be checked: ${standing.error}`
    case 'none':
    case 'ready':
      return null
  }
}

/** What kept the machine, each drawn by the function inside or as its name and why. */
function Unsaved({
  render,
  children = (work) => <PlainUnsaved work={work} />,
  ...props
}: Omit<PartProps<'ul'>, 'children'> & {
  readonly children?: (work: UnsavedWork) => ReactNode
}) {
  const { standing } = useMachineState()

  const works: UnsavedWork[] =
    standing.status === 'kept' && standing.kept.reason === 'unsaved'
      ? [...standing.kept.sessions, ...standing.kept.repositories]
      : []

  return useRender({
    defaultTagName: 'ul',
    render,
    enabled: works.length > 0,
    props: mergeProps<'ul'>(
      {
        children: works.map((work) => (
          <Fragment key={'sessionId' in work ? work.sessionId : `repository ${work.name}`}>
            {children(work)}
          </Fragment>
        )),
      },
      props,
    ),
  })
}

/**
 * What to do when a repository kept the machine, in words that can be given to an agent. They name
 * the commits: other sessions' work is in the same repository on the machine, and an agent told to
 * look for what is not saved could bring that over too.
 */
function NextStep({ render, ...props }: PartProps<'p'>) {
  const { standing } = useMachineState()

  const repositories =
    standing.status === 'kept' && standing.kept.reason === 'unsaved'
      ? standing.kept.repositories
      : []

  const toKeep = repositories.filter(({ commits }) => commits.length > 0)

  return useRender({
    defaultTagName: 'p',
    render,
    enabled: repositories.length > 0,
    props: mergeProps<'p'>(
      {
        children: [
          ...toKeep.map(
            ({ name, commits }) =>
              `To save the commits and stashes in ${name}, open a session on it that only you can open and tell the agent: “Make a branch at each of these commits, and at no others: ${commits.map((commit) => commit.slice(0, 12)).join(', ')}. Name each one after this session’s own branch, followed by -kept- and the commit. That branch is shuttle/ and the last two folders of this worktree’s path, whichever branch is checked out. If one of them is a stash, drop that stash once its branch is made. Change nothing else.”`,
          ),
          ...(toKeep.length > 0 ? ['Sharing that session later shares everything put in it.'] : []),
          'A tag, or a change in another worktree, is for the session that made it to save and remove.',
          'After that, delete the machine again.',
        ].join(' '),
      },
      props,
    ),
  })
}

function PlainUnsaved({ work }: { readonly work: UnsavedWork }) {
  return (
    <li>
      <UnsavedName work={work} /> {work.why}
    </li>
  )
}

/** The name of one of them: a link to the session, or the repository's name. */
function UnsavedName({ work, ...props }: PartProps<'a'> & { readonly work: UnsavedWork }) {
  return 'sessionId' in work ? (
    <SessionLink sessionId={work.sessionId} {...props} />
  ) : (
    <span dir="auto" className={props.className}>
      {work.name}
    </span>
  )
}

/** A link to a session, by its title where that is known. */
function SessionLink({
  sessionId,
  render,
  ...props
}: PartProps<'a'> & { readonly sessionId: string }) {
  const title = useSessionTitle(sessionId)
  const navigate = useNavigate()
  const to = { page: 'session', sessionId } as const

  return useRender({
    render: render ?? <Link to={to} />,
    props: mergeProps<'a'>(
      {
        dir: 'auto',
        children: title ?? sessionId,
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
 *       <Machine.NextStep />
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
  UnsavedName,
  NextStep,
}
