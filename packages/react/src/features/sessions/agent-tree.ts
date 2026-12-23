import type { ThreadNode } from '@swirls/looms/core'

import { isSystemAgent, type AgentIdentity } from './agents'

/** One thread of the tree as a row: how deep it is, from 0 for the session's own. */
export interface AgentTreeRow {
  readonly node: ThreadNode
  readonly depth: number
}

/** The threads that show, in tree order. */
export interface AgentTreeRows {
  readonly rows: readonly AgentTreeRow[]
  /** The session's housekeeping agents and what is under them, as one group beside the lead. */
  readonly system: readonly AgentTreeRow[]
}

/** How deep a housekeeping agent sits: under a group, which is under the session. */
const SYSTEM_DEPTH = 2

/** The rows under `root`, less what is folded away. A row that `leaves` is left out with its own. */
function flatten(
  root: ThreadNode,
  collapsed: ReadonlySet<string>,
  baseDepth: number,
  leaves: (row: AgentTreeRow) => boolean,
): AgentTreeRow[] {
  const rows: AgentTreeRow[] = []
  const stack: AgentTreeRow[] = [{ node: root, depth: baseDepth }]

  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    if (leaves(next)) {
      continue
    }

    rows.push(next)

    if (!collapsed.has(next.node.threadId)) {
      for (const child of next.node.children.toReversed()) {
        stack.push({ node: child, depth: next.depth + 1 })
      }
    }
  }

  return rows
}

/**
 * The session's threads as rows. Whoever answers beside the work and the reflector are rarely what
 * the reader came for, so they are kept apart from the rest.
 */
export function agentTreeRows(
  root: ThreadNode | null,
  collapsed: ReadonlySet<string>,
  identities: ReadonlyMap<string, AgentIdentity>,
): AgentTreeRows {
  if (root === null) {
    return { rows: [], system: [] }
  }

  const system: ThreadNode[] = []

  const rows = flatten(root, collapsed, 0, ({ node, depth }) => {
    // A thread's identity says whether its team keeps it for housekeeping; without one, its name does.
    const housekeeping =
      depth > 0 && (identities.get(node.threadId)?.system ?? isSystemAgent(node.definitionName))

    if (housekeeping) {
      system.push(node)
    }

    return housekeeping
  })

  return {
    rows,
    system: system.flatMap((node) => flatten(node, collapsed, SYSTEM_DEPTH, () => false)),
  }
}

/** How many housekeeping agents there are, not counting what is under them. */
export function systemAgentCount({ system }: AgentTreeRows): number {
  return system.filter((row) => row.depth === SYSTEM_DEPTH).length
}
