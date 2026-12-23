import { useCallback, useMemo, useState } from 'react'

import {
  agentTreeRows,
  systemAgentCount,
  type AgentTreeRow,
} from '../../features/sessions/agent-tree'
import { agentRole } from '../../features/sessions/agents'
import { useSteadySession, type SteadySession } from '../../features/sessions/session'
import { resolveThreadActivityTone } from '../../features/sessions/session-activity'
import { revealThread } from '../../features/sessions/timeline'
import { mergeProps, useRender, type PartProps } from '../part'
import {
  AgentActionsContext,
  AgentsContext,
  type AgentActions,
  type AgentItem,
  type AgentsValue,
} from './context'

/** The set with `id` in it, or without it if it was. */
function toggled(ids: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(ids)

  if (!next.delete(id)) {
    next.add(id)
  }

  return next
}

function agentItem(
  { node, depth }: AgentTreeRow,
  { activity, identities, readOnly }: Pick<SteadySession, 'activity' | 'identities' | 'readOnly'>,
  collapsed: ReadonlySet<string>,
  selectedThreadId: string | undefined,
): AgentItem {
  const { threadId, definitionName, kind, status } = node
  const role = agentRole(definitionName)
  const ended = status === 'completed' || status === 'failed' || status === 'cancelled'

  return {
    ...(identities.get(threadId) ?? { threadId, definitionName, label: role.label, role }),
    kind,
    level: depth + 1,
    activity: resolveThreadActivityTone(activity, node),
    selected: threadId === selectedThreadId,
    expandable: node.children.length > 0,
    expanded: node.children.length > 0 && !collapsed.has(threadId),
    // The session's own thread is not an agent to stop.
    stoppable: depth > 0 && !readOnly && !ended,
  }
}

/** The session's agents, held for the parts inside: what is folded away, and which is selected. */
export function Root({
  onPick,
  render,
  ...props
}: PartProps<'aside'> & {
  /**
   * Told when an agent is picked, or everyone (undefined), after its timeline is open: for a list in
   * something that closes then.
   */
  onPick?: (threadId: string | undefined) => void
}) {
  const { runId, root, activity, identities, readOnly, ...session } = useSteadySession()
  const { selectThread, selectEvent, openThread } = session
  const selectedThreadId = session.openThreadId ?? session.inspected.threadId
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const [systemOpen, setSystemOpen] = useState(false)
  const [lastSelection, setLastSelection] = useState(selectedThreadId)

  // An agent picked somewhere else, such as in the conversation, is not left folded away.
  if (lastSelection !== selectedThreadId) {
    setLastSelection(selectedThreadId)
    setCollapsed(revealThread(collapsed, selectedThreadId, root))
  }

  const rows = useMemo(
    () => agentTreeRows(root, collapsed, identities),
    [root, collapsed, identities],
  )

  const actions = useMemo<AgentActions>(
    () => ({
      runId,
      toggle: (threadId: string) => setCollapsed((folded) => toggled(folded, threadId)),
      pick: (threadId: string | undefined) => {
        selectThread(threadId)
        selectEvent(undefined)
        openThread(threadId)
        onPick?.(threadId)
      },
    }),
    [runId, selectThread, selectEvent, openThread, onPick],
  )

  const items = useCallback(
    (listed: readonly AgentTreeRow[]) =>
      listed.map((row) =>
        agentItem(row, { activity, identities, readOnly }, collapsed, selectedThreadId),
      ),
    [activity, identities, readOnly, collapsed, selectedThreadId],
  )

  const value = useMemo<AgentsValue>(() => {
    const system = items(rows.system)

    return {
      agents: items(rows.rows),
      system: {
        agents: system,
        count: systemAgentCount(rows),
        open: systemOpen || system.some((agent) => agent.selected),
        setOpen: setSystemOpen,
      },
      count: identities.size,
      selectedThreadId,
      pick: actions.pick,
      toggle: actions.toggle,
    }
  }, [items, rows, systemOpen, identities, selectedThreadId, actions])

  const element = useRender({
    defaultTagName: 'aside',
    render,
    props: mergeProps<'aside'>({ 'aria-label': 'Agents' }, props),
  })

  return (
    <AgentActionsContext value={actions}>
      <AgentsContext value={value}>{element}</AgentsContext>
    </AgentActionsContext>
  )
}
