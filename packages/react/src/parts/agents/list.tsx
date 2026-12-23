import {
  createContext,
  memo,
  useContext,
  type ComponentProps,
  type ComponentType,
  type KeyboardEvent,
  type ReactNode,
} from 'react'

import { useTreeKeys } from '../../components/ui/tree'
import { drawChildren, type PartChildren } from '../children'
import { mergeProps, useRender, type PartProps } from '../part'
import { useAgentActions, useAgents, type AgentItem, type SystemAgents } from './context'

const InTree = createContext(false)

/**
 * Puts the rows inside in a tree for the keyboard and for assistive technology. It is one tab stop:
 * Up and Down walk the rows, Right and Left unfold and fold them, Home and End go to the ends, and
 * Enter opens an agent. Each `Agents.All`, `Agents.Item` and `Agents.System` in it is an item of the
 * tree. Rows that are not in one, such as cards, are plain buttons, each a tab stop of its own.
 */
export function Tree({ render, ...props }: PartProps<'div'>) {
  const { tabIndex, onKeyDown, onFocus, onBlur } = useTreeKeys()

  const element = useRender({
    defaultTagName: 'div',
    render,
    props: mergeProps<'div'>(
      { role: 'tree', 'aria-label': 'Agents', tabIndex, onKeyDown, onFocus, onBlur },
      props,
    ),
  })

  return <InTree value>{element}</InTree>
}

/** Whether a row is in an `Agents.Tree`, where the tree has the keyboard. */
export function useInTree(): boolean {
  return useContext(InTree)
}

interface TreeItemOptions {
  readonly level: number
  readonly selected?: boolean
  /** Whether what is under it shows. Undefined with nothing under it. */
  readonly expanded?: boolean
  readonly toggle?: () => void
}

/** What makes a row's button an item of the tree it is in. Nothing outside of one. */
export function useTreeItem({
  level,
  selected,
  expanded,
  toggle,
}: TreeItemOptions): ComponentProps<'button'> {
  if (!useInTree()) {
    return {}
  }

  return {
    role: 'treeitem',
    'aria-level': level,
    'aria-selected': selected,
    'aria-expanded': expanded,
    // Focus reaches it through the tree, which is the tab stop.
    tabIndex: -1,
    onKeyDown: (event: KeyboardEvent) => {
      const folds = event.key === (expanded === true ? 'ArrowLeft' : 'ArrowRight')

      // Pressing the row opens the agent, so folding it is not a press, as it is in a tree of files.
      if (expanded !== undefined && folds && !(event.altKey || event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        toggle?.()
      }
    },
  }
}

export interface AgentRowProps {
  readonly agent: AgentItem
}

export type AgentsRowsProps = {
  /** Lists the session's housekeeping agents, while `Agents.System` has them open, and not the rest. */
  readonly system?: boolean
  /** Shown before the session has any agent. */
  readonly empty?: ReactNode
} & (
  | {
      /** What draws each agent, such as an `Agents.Row` with its parts. */
      readonly row: ComponentType<AgentRowProps>
      readonly children?: undefined
    }
  | { readonly row?: undefined; readonly children: (agent: AgentItem) => ReactNode }
)

/**
 * The agents that show, in the tree's order, each drawn with `row` or by the function inside. A `row`
 * is drawn again only when its own agent has changed. It draws nothing around them.
 */
export function Rows({ system = false, empty, row, children }: AgentsRowsProps) {
  const agents = useAgents()
  const listed = system ? shownSystem(agents.system) : agents.agents

  if (listed.length === 0) {
    return system ? null : empty
  }

  return listed.map((agent) => <Drawn key={agent.threadId} row={row} draw={children} {...agent} />)
}

function shownSystem({ open, agents }: SystemAgents): readonly AgentItem[] {
  return open ? agents : []
}

/** The agent is given field by field, so one that is the same is not drawn again for a new object. */
const Drawn = memo(function Drawn({
  row: Row,
  draw,
  ...agent
}: AgentItem & {
  row: ComponentType<AgentRowProps> | undefined
  draw: ((agent: AgentItem) => ReactNode) | undefined
}) {
  return Row === undefined ? draw?.(agent) : <Row agent={agent} />
})

/** The session as a whole: closes any agent's timeline, and shows everyone's events. */
export function All({ render, ...props }: PartProps<'button', { selected: boolean }>) {
  const selected = useAgents().selectedThreadId === undefined
  const { pick } = useAgentActions()

  return useRender({
    defaultTagName: 'button',
    render,
    state: { selected },
    props: mergeProps<'button'>(
      { type: 'button', children: 'All agents', onClick: () => pick(undefined) },
      useTreeItem({ level: 1, selected }),
      props,
    ),
  })
}

/**
 * Opens and closes the group of the session's housekeeping agents, which `<Agents.Rows system>` lists.
 * Nothing in a session that has none.
 */
export function System({
  render,
  children,
  ...props
}: Omit<PartProps<'button', { open: boolean }>, 'children'> & {
  children?: PartChildren<Pick<SystemAgents, 'count' | 'open'>>
}) {
  const { count, open, setOpen } = useAgents().system
  const toggle = () => setOpen(!open)

  return useRender({
    defaultTagName: 'button',
    render,
    enabled: count > 0,
    state: { open },
    props: mergeProps<'button'>(
      {
        type: 'button',
        'aria-expanded': open,
        title: 'Agents that route and answer messages, and learn from the session',
        children: drawChildren(children, { count, open }, 'System'),
        onClick: toggle,
      },
      useTreeItem({ level: 2, expanded: open, toggle }),
      props,
    ),
  })
}

/** How many agents the session has. Nothing before the first. */
export function Count({ render, ...props }: PartProps<'span'>) {
  const { count } = useAgents()

  return useRender({
    defaultTagName: 'span',
    render,
    enabled: count > 0,
    props: mergeProps<'span'>({ children: count }, props),
  })
}
