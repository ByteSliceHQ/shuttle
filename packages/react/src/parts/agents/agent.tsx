import { useMutation } from '@tanstack/react-query'
import { useContext } from 'react'

import { statusLabel } from '../../components/status'
import { AgentAvatar } from '../../features/sessions/agent-avatar'
import { useSessionLog } from '../../features/sessions/session'
import type { ThreadActivityTone } from '../../features/sessions/session-activity'
import { useApi } from '../../shuttle'
import { mergeProps, useRender, type PartProps } from '../part'
import { AgentContext, useAgent, useAgentActions, type AgentItem } from './context'
import { useInTree, useTreeItem } from './list'

export type AgentState = {
  readonly level: number
  readonly activity: ThreadActivityTone
  readonly selected: boolean
  readonly expanded: boolean
  readonly system: boolean
  readonly stopping: boolean
}

/** One agent. Its parts go inside, in any order. */
export function Row({ agent, render, ...props }: PartProps<'div', AgentState> & AgentRow) {
  const { runId } = useAgentActions()
  const { mutate, isPending, error } = useMutation(useApi().sessions.stopThread.mutationOptions())
  const { threadId, role, kind, definitionName, level, activity, selected, expanded } = agent

  const element = useRender({
    defaultTagName: 'div',
    render,
    state: {
      level,
      activity,
      selected,
      expanded,
      system: agent.system === true,
      stopping: isPending,
    },
    props: mergeProps<'div'>(
      { title: `${role.blurb}\n${kind}:${definitionName} · ${statusLabel(activity)}` },
      props,
    ),
  })

  const value = {
    ...agent,
    stopping: isPending,
    stopError: error === null || error.message === '' ? undefined : error.message,
    stop: () => {
      if (agent.stoppable && !isPending) {
        mutate({ id: runId, threadId })
      }
    },
  }

  return <AgentContext value={value}>{element}</AgentContext>
}

interface AgentRow {
  readonly agent: AgentItem
}

/**
 * Opens the agent's timeline, and its events where those show. For a row that is all one button, it
 * is what the row is drawn with: `<Agents.Row agent={agent} render={<Agents.Item />}>`.
 */
export function Item({ render, ...props }: PartProps<'button', { selected: boolean }>) {
  const { threadId, label, level, selected, expandable, expanded } = useAgent()
  const { pick, toggle } = useAgentActions()

  return useRender({
    defaultTagName: 'button',
    render,
    state: { selected },
    props: mergeProps<'button'>(
      { type: 'button', children: label, onClick: () => pick(threadId) },
      useTreeItem({
        level,
        selected,
        expanded: expandable ? expanded : undefined,
        toggle: () => toggle(threadId),
      }),
      props,
    ),
  })
}

/** Folds away the agents under this one. Nothing where there are none. */
export function Toggle({ render, ...props }: PartProps<'button', { expanded: boolean }>) {
  const { threadId, expandable, expanded } = useAgent()
  const { toggle } = useAgentActions()
  const inTree = useInTree()

  return useRender({
    defaultTagName: 'button',
    render,
    enabled: expandable,
    state: { expanded },
    props: mergeProps<'button'>(
      {
        type: 'button',
        'aria-label': expanded ? 'Collapse thread' : 'Expand thread',
        'aria-expanded': expanded,
        children: expanded ? '−' : '+',
        onClick: () => toggle(threadId),
      },
      // In a tree the row itself says that it folds, and the arrow keys fold it.
      inTree
        ? {
            'aria-hidden': true,
            tabIndex: -1,
            onMouseDown: (event) => event.preventDefault(),
          }
        : {},
      props,
    ),
  })
}

/** What the agent is called. */
export function Name({ render, ...props }: PartProps<'span'>) {
  const { label } = useAgent()

  return useRender({
    defaultTagName: 'span',
    render,
    props: mergeProps<'span'>({ children: label }, props),
  })
}

/** What the agent is for: its place on the team, with what that does as its title. */
export function Role({ render, ...props }: PartProps<'span'>) {
  const { role } = useAgent()

  return useRender({
    defaultTagName: 'span',
    render,
    props: mergeProps<'span'>({ title: role.blurb, children: role.label }, props),
  })
}

/** The icon of its role, alone. `useAgent().role.tone` is the class of its colour. */
export function Icon({ render, ...props }: PartProps<'svg'>) {
  const { icon: RoleIcon } = useAgent().role

  return useRender({ render: render ?? <RoleIcon />, props })
}

/** Its icon on a tile of its colour, as the conversation has it. A whole widget. */
export function Avatar({ className }: { className?: string }) {
  const agent = useAgent()

  return <AgentAvatar identity={agent} threadId={agent.threadId} className={className} />
}

/** What the agent is doing, in a word. `data-activity` is the same for a stylesheet. */
export function Activity({
  render,
  ...props
}: PartProps<'span', { activity: ThreadActivityTone }>) {
  const { activity } = useAgent()

  return useRender({
    defaultTagName: 'span',
    render,
    state: { activity },
    props: mergeProps<'span'>({ children: statusLabel(activity) }, props),
  })
}

/** How many events the agent has, or everyone when it is not in a row, as in `Agents.All`. */
export function EventCount({ render, ...props }: PartProps<'span'>) {
  const agent = useContext(AgentContext)
  const { events, eventCounts } = useSessionLog()

  return useRender({
    defaultTagName: 'span',
    render,
    props: mergeProps<'span'>(
      { children: agent === null ? events.length : (eventCounts.get(agent.threadId) ?? 0) },
      props,
    ),
  })
}

/**
 * Stops the agent and everything under it. Nothing for one that has ended, for the session's own
 * thread, or while the session is only being watched. `data-failed` is there when it could not be
 * stopped, and the reason is its title.
 */
export function Stop({
  render,
  ...props
}: PartProps<'button', { stopping: boolean; failed: boolean }>) {
  const { label, expandable, stoppable, stopping, stopError, stop } = useAgent()
  const words = expandable ? `Stop ${label} and the agents under it` : `Stop ${label}`

  return useRender({
    defaultTagName: 'button',
    render,
    enabled: stoppable,
    state: { stopping, failed: stopError !== undefined },
    props: mergeProps<'button'>(
      {
        type: 'button',
        'aria-label': words,
        title: stopError ?? words,
        disabled: stopping,
        children: 'Stop',
        onClick: stop,
      },
      props,
    ),
  })
}
